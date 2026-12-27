import { afterAll, afterEach, describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OpenCodeEvent } from "@opencode/client"
import {
  CLAUDE_MEM_MAX_RESPONSE_BYTES,
  CLAUDE_MEM_USER_AGENT,
  createClaudeMemClient,
  deriveClaudeMemProject,
  extractStructuralTimelineIds,
  getClaudeMemMcpPresets,
  parseSafeJson,
  redactClaudeMemSecrets,
  sanitizeClaudeMemMetadata,
  sanitizeClaudeMemText,
  stripPrivateTags,
  validateClaudeMemProject,
  validateClaudeMemWorkerUrl,
} from "./claude-mem"
import { createV1PluginHooks } from "./index"
import { createV2Notifier } from "./v2"

interface RecordedReq {
  method: string
  url: string
  redirect: string
  headers: Record<string, string>
  bodyText: string
  body: unknown
}

function makeFakeFetch(responder: (req: RecordedReq) => Response | Promise<Response>) {
  const requests: RecordedReq[] = []
  const fetchFn: typeof globalThis.fetch = async (input, init) => {
    const req = new Request(input, init)
    const bodyText = req.method === "GET" || req.method === "HEAD" ? "" : await req.text()
    const record: RecordedReq = {
      method: req.method,
      url: req.url,
      redirect: req.redirect,
      headers: Object.fromEntries(req.headers.entries()),
      bodyText,
      body: bodyText ? JSON.parse(bodyText) : undefined,
    }
    requests.push(record)
    return responder(record)
  }
  return { fetchFn, requests }
}

const tempDir = mkdtempSync(join(tmpdir(), "opencode-notifier-claude-mem-"))
const tempConfigPath = join(tempDir, "opencode-notifier.json")

afterEach(() => {
  delete process.env.OPENCODE_NOTIFIER_CONFIG_PATH
  delete process.env.CLAUDE_MEM_PROJECT
  delete process.env.CLAUDE_MEM_TOKEN
  delete process.env.CLAUDE_MEM_URL
})

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true })
})

describe("claude-mem transport, routing, redaction & isolation", () => {
  test("disabled by default performs zero HTTP calls and exposes pinned MCP presets", async () => {
    const { fetchFn, requests } = makeFakeFetch(() => new Response("{}"))
    const client = createClaudeMemClient({ project: "proj-a", fetch: fetchFn })

    expect(await client.health()).toMatchObject({ ok: false, disabled: true })
    expect(await client.search({ query: "hello" })).toMatchObject({ ok: false, disabled: true })
    expect(await client.semanticContext({ query: "more than twenty chars query" })).toMatchObject({ ok: false, disabled: true })
    expect(await client.timeline({ query: "hello" })).toMatchObject({ ok: false, disabled: true })
    expect(await client.getObservationsBatch({ ids: [1] })).toMatchObject({ ok: false, disabled: true })
    expect(await client.saveMemory({ text: "hello", allowSave: true })).toMatchObject({ ok: false, disabled: true, data: { saved: false } })
    expect(requests).toHaveLength(0)

    const presets = getClaudeMemMcpPresets()
    expect(presets.stdio.command).toBe("npx")
    expect(presets.stdio.args).toEqual(["-y", "claude-mem@17.18.1", "mcp"])
    expect(presets.stdio.requiresApiKey).toBe(false)
    expect(presets.hosted.url).toBe("https://cmem.ai/api/mcp")
    expect(presets.hosted.oauthRegisterUrl).toBe("https://cmem.ai/oauth/register")
    expect(presets.hosted.requiresStaticApiKey).toBe(false)
  })

  test("health omits auth headers even when token is configured and sends clean User-Agent", async () => {
    const { fetchFn, requests } = makeFakeFetch(() => Response.json({ status: "ok" }))
    const client = createClaudeMemClient({
      enabled: true,
      project: "proj-a",
      token: "secret-tok",
      fetch: fetchFn,
    })

    const res = await client.health()
    expect(res.ok).toBe(true)
    expect(requests).toHaveLength(1)
    expect(requests[0]!.url).toBe("http://127.0.0.1:37777/api/health")
    expect(requests[0]!.redirect).toBe("manual")
    expect(requests[0]!.headers["user-agent"]).toBe(CLAUDE_MEM_USER_AGENT)
    expect(requests[0]!.headers["x-claude-mem-token"]).toBeUndefined()
    expect(requests[0]!.headers.authorization).toBeUndefined()
    expect(requests[0]!.headers.origin).toBeUndefined()
    expect(requests[0]!.headers.referer).toBeUndefined()
  })

  test("search maps obs_type vs type and drops mismatched or missing project rows", async () => {
    const { fetchFn, requests } = makeFakeFetch(() =>
      Response.json({
        observations: [
          { id: 1, project: "proj-a", title: "keep" },
          { id: 2, project: "proj-b", title: "drop-other" },
          { id: 3, project: null, title: "drop-null" },
          { id: 4, title: "drop-missing" },
        ],
      }),
    )
    const client = createClaudeMemClient({ enabled: true, project: "proj-a", token: "tok", fetch: fetchFn })
    const res = await client.search({ query: "hook", obsType: "decision", resultType: "observation", limit: 5 })

    expect(res.ok).toBe(true)
    expect(res.data?.observations).toHaveLength(1)
    expect(res.data?.observations[0]?.id).toBe(1)
    const url = new URL(requests[0]!.url)
    expect(url.pathname).toBe("/api/search")
    expect(url.searchParams.get("format")).toBe("json")
    expect(url.searchParams.get("obs_type")).toBe("decision")
    expect(url.searchParams.get("type")).toBe("observation")
    expect(url.searchParams.get("project")).toBe("proj-a")
  })

  test("semanticContext short-circuits blank, uses >=20-char threshold, preserves {context, count}, and falls back on <20 chars or error", async () => {
    let mode: "ok" | "fail-semantic" = "ok"
    const { fetchFn, requests } = makeFakeFetch((req) => {
      if (req.url.includes("/api/context/semantic")) {
        if (mode === "fail-semantic") return new Response("unavailable", { status: 503 })
        return Response.json({
          context: "Synthesized semantic memory",
          count: 4,
          observations: [
            { id: 10, project: "proj-a", text: "match" },
            { id: 11, project: "other", text: "drop" },
          ],
        })
      }
      return Response.json({ observations: [{ id: 12, project: "proj-a", text: "fallback-hit" }] })
    })
    const client = createClaudeMemClient({ enabled: true, project: "proj-a", fetch: fetchFn })

    const blank = await client.semanticContext({ query: "   \n  " })
    expect(blank.ok).toBe(true)
    expect(blank.data?.count).toBe(0)
    expect(requests).toHaveLength(0)

    const shortRes = await client.semanticContext({ query: "19-char-short-query" })
    expect(shortRes.ok).toBe(true)
    expect(shortRes.data?.fallback).toBe(true)
    expect(requests[0]!.url).toContain("/api/search?format=json")

    const longRes = await client.semanticContext({ query: "twenty-plus-char-semantic-query" })
    expect(longRes.ok).toBe(true)
    expect(longRes.data?.fallback).toBe(false)
    expect(longRes.data?.context).toBe("Synthesized semantic memory")
    expect(longRes.data?.count).toBe(4)
    expect(longRes.data?.observations).toHaveLength(1)
    expect((requests[1]!.body as Record<string, unknown>).q).toBe("twenty-plus-char-semantic-query")

    mode = "fail-semantic"
    const fallbackRes = await client.semanticContext({ query: "twenty-plus-char-semantic-query" })
    expect(fallbackRes.ok).toBe(true)
    expect(fallbackRes.data?.fallback).toBe(true)
    expect(fallbackRes.data?.observations[0]?.id).toBe(12)
  })

  test("timeline enforces anchor XOR query, rejects isError before ID parsing, ignores User Prompt blocks & inline prose #n", async () => {
    const { fetchFn, requests } = makeFakeFetch((req) => {
      if (req.url.includes("query=err")) {
        return Response.json({
          isError: true,
          markdown: "| #999 | should not parse |",
        })
      }
      return Response.json({
        observations: [
          { id: 41, project: "proj-a" },
          { id: 42, project: "wrong" },
        ],
        markdown: [
          "### User Prompt #100",
          "- #101 inside multiline prompt block",
          "Fixed issue #200 in inline prose #201.",
          "### Observations",
          "| #43 | decision |",
          "- #44: summary",
          "Observation #45 note",
        ].join("\n"),
      })
    })
    const client = createClaudeMemClient({ enabled: true, project: "proj-a", fetch: fetchFn })

    expect((await client.timeline({})).ok).toBe(false)
    expect((await client.timeline({ anchor: 1, query: "both" })).ok).toBe(false)
    expect(requests).toHaveLength(0)

    const errRes = await client.timeline({ query: "err" })
    expect(errRes.ok).toBe(false)

    const okRes = await client.timeline({ anchor: 41 })
    expect(okRes.ok).toBe(true)
    expect(okRes.data?.observationIds).toEqual([41, 43, 44, 45])
    expect(okRes.data?.observations).toHaveLength(1)

    expect(extractStructuralTimelineIds("## User Prompt #7\n- #8\nInline #9\n## Next\n| #10 | row |")).toEqual([10])
  })

  test("getObservationsBatch always sends countAccess: false and filters project", async () => {
    const { fetchFn, requests } = makeFakeFetch(() =>
      Response.json({
        observations: [
          { id: 1, project: "proj-a" },
          { id: 2, project: "proj-b" },
        ],
      }),
    )
    const client = createClaudeMemClient({ enabled: true, project: "proj-a", fetch: fetchFn })
    const res = await client.getObservationsBatch({ ids: [1, 2] })
    expect(res.ok).toBe(true)
    expect(res.data?.observations).toHaveLength(1)
    expect(requests[0]!.body).toEqual({ ids: [1, 2], project: "proj-a", countAccess: false })
  })

  test("saveMemory is opt-in only, checks 2xx refusal flags, and enforces per-request URL/token revalidation", async () => {
    let liveCfg = {
      enabled: true,
      workerUrl: "http://127.0.0.1:37777",
      project: "proj-a",
      token: "tok-1",
      allowSave: false,
      allowRemote: false,
    }
    let serverBody: unknown = { success: true, id: 77 }
    const { fetchFn, requests } = makeFakeFetch(() => Response.json(serverBody))
    const client = createClaudeMemClient(() => ({ ...liveCfg, fetch: fetchFn }))

    const denied = await client.saveMemory({ text: "hello world" })
    expect(denied.ok).toBe(false)
    expect(denied.data?.saved).toBe(false)
    expect(requests).toHaveLength(0)

    liveCfg.allowSave = true
    liveCfg.token = "tok-2"
    liveCfg.workerUrl = "http://localhost:37777"
    const saved = await client.saveMemory({ text: "Decision recorded" })
    expect(saved.ok).toBe(true)
    expect(saved.data?.saved).toBe(true)
    expect(requests[0]!.url).toBe("http://localhost:37777/api/memory/save")
    expect(requests[0]!.headers["x-claude-mem-token"]).toBe("tok-2")
    expect(requests[0]!.headers.authorization).toBe("Bearer tok-2")

    serverBody = { ok: false, saved: false }
    const refused = await client.saveMemory({ text: "Server refusal" })
    expect(refused.ok).toBe(false)
    expect(refused.data?.saved).toBe(false)

    liveCfg.workerUrl = "http://example.com:37777"
    await expect(client.saveMemory({ text: "blocked remote http" })).rejects.toThrow()
  })

  test("URL validation enforces loopback/HTTPS and rejects creds, query, fragment, and control chars", () => {
    expect(validateClaudeMemWorkerUrl("http://127.0.0.1:37777").hostname).toBe("127.0.0.1")
    expect(validateClaudeMemWorkerUrl("http://[::1]:37777").hostname).toBe("[::1]")
    expect(validateClaudeMemWorkerUrl("https://cmem.example.com", { allowRemote: true }).protocol).toBe("https:")
    expect(() => validateClaudeMemWorkerUrl("http://cmem.example.com")).toThrow()
    expect(() => validateClaudeMemWorkerUrl("http://cmem.example.com", { allowRemote: true })).toThrow()
    expect(() => validateClaudeMemWorkerUrl("http://user:pass@127.0.0.1:37777")).toThrow()
    expect(() => validateClaudeMemWorkerUrl("http://127.0.0.1:37777?x=1")).toThrow()
    expect(() => validateClaudeMemWorkerUrl("http://127.0.0.1:37777#frag")).toThrow()
    expect(() => validateClaudeMemWorkerUrl("http://127.0.0.1:37777\r\n")).toThrow()
  })

  test("project isolation fails closed on empty/unconfigured/CR-LF/mismatched projects", async () => {
    const { fetchFn, requests } = makeFakeFetch(() => Response.json({}))
    const unconfigured = createClaudeMemClient({ enabled: true, fetch: fetchFn })
    await expect(unconfigured.search({ query: "x" })).rejects.toThrow()

    const locked = createClaudeMemClient({ enabled: true, project: "locked-proj", fetch: fetchFn })
    await expect(locked.search({ project: "other-proj" })).rejects.toThrow()

    expect(() => validateClaudeMemProject("")).toThrow()
    expect(() => validateClaudeMemProject("   ")).toThrow()
    expect(() => validateClaudeMemProject("bad\nproj")).toThrow()
    expect(deriveClaudeMemProject("/tmp/my-repo")).toMatch(/^my-repo-[0-9a-f]{8}$/)
    expect(requests).toHaveLength(0)
  })

  test("linear-time quote-aware <private> scrubber blocks reconstructed closers and refuses real un-monkeypatched oversized inputs with 0 HTTP calls", async () => {
    expect(stripPrivateTags('<private note="</private>">secret</private>public')).toEqual({
      text: "public",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("outer <private>a </priv<private>x</private>ate> still-hidden</private> visible")).toEqual({
      text: "outer  visible",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("keep </private> tail")).toEqual({
      text: "keep  tail",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("before <private>unclosed to eof")).toEqual({
      text: "before ",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("<private attr=<x>secret</private>")).toEqual({
      text: "",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("safe <private attr=<x>secret</private> after")).toEqual({
      text: "safe  after",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("</private <private>secret</private> after")).toEqual({
      text: "</private  after",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("<private <private>inner</private>>SECRET</private>")).toEqual({
      text: "",
      ok: true,
      truncated: false,
    })
    expect(stripPrivateTags("<private x='1'<private>2</private>>SECRET</private>")).toEqual({
      text: "",
      ok: true,
      truncated: false,
    })

    const { fetchFn, requests } = makeFakeFetch(() => Response.json({ saved: true }))
    const client = createClaudeMemClient({ enabled: true, allowSave: true, project: "proj-a", fetch: fetchFn })

    // Empty post-redaction refuses locally with 0 HTTP calls
    const onlyPrivate = await client.saveMemory({ text: "<private>top secret</private>" })
    expect(onlyPrivate.ok).toBe(false)
    expect(requests).toHaveLength(0)

    // Real un-monkeypatched oversized inputs (>200k-600k chars) across text, title, and metadata keys/values
    const huge = "a".repeat(250_000)
    const huge600k = "b".repeat(600_000)
    expect((await client.saveMemory({ text: huge600k })).data).toEqual({ saved: false, truncated: true })
    expect((await client.saveMemory({ text: "ok", title: huge })).data).toEqual({ saved: false, truncated: true })
    expect((await client.saveMemory({ text: "ok", metadata: { [huge]: "v" } })).data).toEqual({ saved: false, truncated: true })
    expect((await client.saveMemory({ text: "ok", metadata: { nested: [huge] } })).data).toEqual({ saved: false, truncated: true })
    expect(requests).toHaveLength(0)

    // Secret redaction across text, title, and metadata keys & values
    const redacted = redactClaudeMemSecrets(
      "bearer tok_abcdef123 sk-ant-api03-1234567890 ghp_1234567890 AIza1234567890123 AKIA123456789012 xoxb-1234567890",
    )
    expect(redacted).not.toContain("tok_abcdef123")
    expect(redacted).not.toContain("sk-ant-api03")
    expect(redacted).not.toContain("ghp_1234567890")
    expect(redacted).not.toContain("AIza1234567890123")
    expect(redacted).not.toContain("AKIA123456789012")
    expect(redacted).not.toContain("xoxb-1234567890")

    const metaRes = sanitizeClaudeMemMetadata({
      "key-ghp_1234567890": "-----BEGIN RSA PRIVATE KEY-----\nABC\n-----END RSA PRIVATE KEY-----",
      nested: { token: "Bearer secret_token_12345" },
    })
    expect(metaRes.ok).toBe(true)
    expect(JSON.stringify(metaRes.metadata)).not.toContain("ghp_1234567890")
    expect(JSON.stringify(metaRes.metadata)).not.toContain("BEGIN RSA PRIVATE KEY")
    expect(JSON.stringify(metaRes.metadata)).not.toContain("secret_token_12345")
    expect(sanitizeClaudeMemText("ok").ok).toBe(true)
  })

  test("bounded response reads, redirects, huge JSON ints, deep JSON nesting, and real node:http transport (ignoring env proxies)", async () => {
    expect(parseSafeJson(`{"n": ${"9".repeat(4301)}}`).ok).toBe(false)
    expect(parseSafeJson(`${"[".repeat(65)}1${"]".repeat(65)}`).ok).toBe(false)

    const { fetchFn: redirectFetch } = makeFakeFetch(() => new Response("", { status: 302, headers: { location: "http://evil" } }))
    const redirectClient = createClaudeMemClient({ enabled: true, project: "proj-a", fetch: redirectFetch })
    expect(await redirectClient.health()).toMatchObject({ ok: false, securityError: true, status: 302 })

    const { fetchFn: hugeFetch } = makeFakeFetch(
      () => new Response("{}", { status: 200, headers: { "content-length": String(CLAUDE_MEM_MAX_RESPONSE_BYTES + 1) } }),
    )
    const hugeClient = createClaudeMemClient({ enabled: true, project: "proj-a", fetch: hugeFetch })
    expect(await hugeClient.health()).toMatchObject({ ok: false, securityError: true })

    // Real local HTTP server via node:http transport with proxy env vars set
    let seenHeaders: http.IncomingHttpHeaders = {}
    let mode: "ok" | "redirect" | "truncated" = "ok"
    const server = http.createServer((req, res) => {
      seenHeaders = req.headers
      if (mode === "redirect") {
        res.writeHead(302, { Location: "http://127.0.0.1:9" })
        res.end()
        return
      }
      if (mode === "truncated") {
        res.writeHead(200, { "Content-Length": "100", "Content-Type": "application/json" })
        res.write('{"ok":')
        res.destroy()
        return
      }
      res.writeHead(200, { "Content-Type": "application/json" })
      res.end(JSON.stringify({ status: "ok" }))
    })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    const addr = server.address()
    const port = typeof addr === "object" && addr ? addr.port : 0
    const prevProxy = process.env.HTTP_PROXY
    process.env.HTTP_PROXY = "http://127.0.0.1:9"
    try {
      const liveClient = createClaudeMemClient({
        enabled: true,
        workerUrl: `http://127.0.0.1:${port}`,
        project: "proj-a",
        token: "tok-live",
      })
      const okRes = await liveClient.health()
      expect(okRes.ok).toBe(true)
      expect(seenHeaders["user-agent"]).toBe(CLAUDE_MEM_USER_AGENT)
      expect(seenHeaders["x-claude-mem-token"]).toBeUndefined()
      expect(seenHeaders.authorization).toBeUndefined()

      mode = "redirect"
      expect(await liveClient.health()).toMatchObject({ ok: false, securityError: true, status: 302 })

      mode = "truncated"
      expect(await liveClient.health()).toMatchObject({ ok: false, securityError: true })
    } finally {
      if (prevProxy === undefined) delete process.env.HTTP_PROXY
      else process.env.HTTP_PROXY = prevProxy
      await new Promise<void>(resolve => server.close(() => resolve()))
    }

    // Offline server degrades gracefully
    const offlineClient = createClaudeMemClient({
      enabled: true,
      workerUrl: `http://127.0.0.1:${port}`,
      project: "proj-a",
      timeoutMs: 500,
    })
    expect(await offlineClient.health()).toMatchObject({ ok: false, offline: true })
  })

  test("OpenCode V1 & V2 interop stays disabled by default and saves only when opted in on server delivery", async () => {
    const { fetchFn, requests } = makeFakeFetch(() => Response.json({ saved: true, id: 1 }))
    process.env.OPENCODE_NOTIFIER_CONFIG_PATH = tempConfigPath

    // 1. Default config: zero HTTP calls from V1 and V2
    writeFileSync(tempConfigPath, JSON.stringify({
      suppressWhenFocused: false,
      sound: false,
      notification: false,
      bell: false,
      command: { enabled: false, path: "" },
    }))
    const v1Default = createV1PluginHooks({
      session: {
        get: async () => ({ data: { parentID: null, title: "Default V1" } }),
        messages: async () => ({ data: [] }),
      },
    } as never, tempDir, { claudeMemFetch: fetchFn })
    await v1Default.event({ event: { type: "session.idle", properties: { sessionID: "s1" } } })
    await v1Default.dispose()

    const v2Default = createV2Notifier({
      session: {
        get: async () => ({ id: "s2", title: "Default V2" }),
        context: async () => [],
      },
      permission: { list: async () => [] },
    } as never, { directory: tempDir }, "command", { claudeMemFetch: fetchFn })
    await v2Default.event({ id: "e1", type: "session.execution.succeeded", data: { sessionID: "s2" } } as OpenCodeEvent)
    v2Default.dispose()
    await Bun.sleep(20)
    expect(requests).toHaveLength(0)

    // 2. Opt-in enabled + allowSave + locked project: V1 and V2 server ("command") save once; V2 terminal ("terminal") does not duplicate
    writeFileSync(tempConfigPath, JSON.stringify({
      suppressWhenFocused: false,
      sound: false,
      notification: false,
      bell: false,
      showSessionTitle: true,
      command: { enabled: false, path: "" },
      claudeMem: {
        enabled: true,
        allowSave: true,
        project: "opencode-notifier-test",
        token: "tok-v1v2",
        events: ["complete"],
      },
    }))

    const v1OptIn = createV1PluginHooks({
      session: {
        get: async () => ({ data: { parentID: null, title: "Fix <private>secret</private> ghp_1234567890" } }),
        messages: async () => ({ data: [] }),
      },
    } as never, tempDir, { claudeMemFetch: fetchFn })
    await v1OptIn.event({ event: { type: "session.idle", properties: { sessionID: "s1-opt" } } })
    await Bun.sleep(20)
    await v1OptIn.dispose()

    const v2Server = createV2Notifier({
      session: {
        get: async () => ({ id: "s2-opt", title: "V2 Task" }),
        context: async () => [],
      },
      permission: { list: async () => [] },
    } as never, { directory: tempDir }, "command", { claudeMemFetch: fetchFn })
    await v2Server.event({ id: "e2", type: "session.execution.succeeded", data: { sessionID: "s2-opt" } } as OpenCodeEvent)

    const v2Terminal = createV2Notifier({
      session: {
        get: async () => ({ id: "s2-opt", title: "V2 Task" }),
        context: async () => [],
      },
      permission: { list: async () => [] },
    } as never, { directory: tempDir }, "terminal", { claudeMemFetch: fetchFn })
    await v2Terminal.event({ id: "e3", type: "session.execution.succeeded", data: { sessionID: "s2-opt" } } as OpenCodeEvent)

    await Bun.sleep(30)
    v2Server.dispose()
    v2Terminal.dispose()

    expect(requests).toHaveLength(2)
    expect(requests[0]!.url).toBe("http://127.0.0.1:37777/api/memory/save")
    expect(requests[0]!.headers["user-agent"]).toBe(CLAUDE_MEM_USER_AGENT)
    expect(requests[0]!.headers["x-claude-mem-token"]).toBe("tok-v1v2")
    expect(JSON.stringify(requests[0]!.body)).not.toContain("secret")
    expect(JSON.stringify(requests[0]!.body)).not.toContain("ghp_1234567890")
    expect((requests[1]!.body as Record<string, unknown>).project).toBe("opencode-notifier-test")
  })
})
