import { describe, expect, test } from "bun:test"
import { join } from "path"
import { chooseWslTerminalWindow, decideWslFocus, parseWslFocusFacts } from "./focus-wsl"
import type { WslFocusFacts } from "./focus-wsl"

const origin = { handle: 100, pid: 10 }
const other = { handle: 200, pid: 10 }
const facts: WslFocusFacts = { foreground: 100, windows: [origin, other] }

describe("WSL focus facts", () => {
  test("parses PowerShell output including warnings and no foreground window", () => {
    expect(parseWslFocusFacts(`#< CLIXML\r\n${JSON.stringify(facts)}\r\n`)).toEqual(facts)
    expect(parseWslFocusFacts('{"foreground":0,"windows":[]}')).toEqual({ foreground: 0, windows: [] })
  })

  test("rejects missing, malformed and mistyped facts", () => {
    for (const output of [null, "", "{", "null", '{"foreground":"100","windows":[]}',
      '{"foreground":-1,"windows":[]}', '{"foreground":100,"windows":[null]}',
      '{"foreground":100,"windows":[{"handle":0,"pid":10}]}',
      '{"foreground":100,"windows":[{"handle":100,"pid":"10"}]}']) {
      expect(parseWslFocusFacts(output)).toBe(null)
    }
  })

  test("captures the foreground terminal or the only terminal, but not an ambiguous one", () => {
    expect(chooseWslTerminalWindow(facts)).toEqual(origin)
    expect(chooseWslTerminalWindow({ foreground: 999, windows: [origin] })).toEqual(origin)
    expect(chooseWslTerminalWindow({ ...facts, foreground: 999 })).toBe(null)
    expect(chooseWslTerminalWindow({ foreground: 999, windows: [] })).toBe(null)
  })

  test("requires the same window and process, not just another terminal in front", () => {
    expect(decideWslFocus(facts, origin).focused).toBe(true)
    expect(decideWslFocus({ ...facts, foreground: other.handle }, origin).focused).toBe(false)
    expect(decideWslFocus({ ...facts, foreground: 999 }, origin).focused).toBe(false)
    expect(decideWslFocus({ ...facts, windows: [{ ...origin, pid: 20 }] }, origin).focused).toBe(false)
    expect(decideWslFocus({ ...facts, windows: [] }, origin).focused).toBe(false)
    expect(decideWslFocus(null, origin).focused).toBe(false)
    expect(decideWslFocus(facts, null).focused).toBe(false)
  })
})

// Isolate module state and child_process mocks. No test calls real PowerShell,
// changes window focus, reads the user's config or delivers a notification.
async function runFocus(script: string, env: Record<string, string | undefined> = {}) {
  const child = Bun.spawn([process.execPath, "--eval", `
    const { mock } = await import("bun:test")
    const childProcess = { ...await import("child_process") }
    let facts = ${JSON.stringify(facts)}
    let probeError = false, probeThrows = false, probeOutput, calls = 0, paneOutput = "1 1 1"
    mock.module("is-wsl", () => ({ default: true }))
    mock.module("child_process", () => ({
      ...childProcess,
      execSync: () => "",
      execFileSync: () => paneOutput,
      execFile(command, args, options, callback) {
        if (command !== "powershell.exe" || options.timeout !== 5000) throw new Error("Unexpected probe")
        if (!args.includes("-EncodedCommand")) throw new Error("Expected encoded PowerShell script")
        calls++
        if (probeThrows) throw new Error("spawn failed")
        const output = probeOutput ?? JSON.stringify(facts)
        setTimeout(() => callback(probeError ? new Error("PowerShell unavailable or timed out") : null, output), 10)
      },
    }))
    const focus = await import(${JSON.stringify(join(import.meta.dir, "focus.ts"))})
    const wsl = await import(${JSON.stringify(join(import.meta.dir, "focus-wsl.ts"))})
    ${script}
  `], {
    env: {
      ...process.env, WT_SESSION: "fixture", SSH_CONNECTION: undefined, SSH_TTY: undefined,
      KDE_SESSION_VERSION: undefined, WAYLAND_DISPLAY: undefined, DISPLAY: undefined,
      TMUX: undefined, WEZTERM_PANE: undefined, ZELLIJ_SESSION_NAME: undefined, ZELLIJ_PANE_ID: undefined,
      OPENCODE_NOTIFIER_DEBUG: undefined, ...env,
    },
    stdout: "pipe", stderr: "pipe",
  })
  const output = await new Response(child.stdout).text()
  const error = await new Response(child.stderr).text()
  expect(await child.exited, error).toBe(0)
  return output.trim()
}

test.skipIf(process.platform !== "linux")("WSL routing captures once and checks Windows rather than Linux desktop focus", async () => {
  expect(await runFocus(`
    await focus.captureStartupWindowId()
    console.log(await focus.isTerminalFocused())
    await wsl.captureWslTerminalWindow()
    console.log(await focus.isTerminalFocused())
    facts.foreground = 200
    console.log(await focus.isTerminalFocused())
    await focus.captureStartupWindowId()
    facts.foreground = 100
    console.log(await focus.isTerminalFocused(), calls)
  `)).toBe("false\ntrue\nfalse\ntrue 4")
})

test.skipIf(process.platform !== "linux")("ambiguous startup does not recapture another terminal at event time", async () => {
  expect(await runFocus(`
    facts.foreground = 999
    await focus.captureStartupWindowId(); await wsl.captureWslTerminalWindow()
    facts.foreground = 100
    console.log(await focus.isTerminalFocused(), calls)
  `)).toBe("false 1")
})

test.skipIf(process.platform !== "linux")("failed startup and failed or malformed later probes fail open", async () => {
  expect(await runFocus(`
    probeError = true
    await focus.captureStartupWindowId(); await wsl.captureWslTerminalWindow()
    probeError = false
    console.log(await focus.isTerminalFocused(), calls)
  `)).toBe("false 1")
  expect(await runFocus(`
    await focus.captureStartupWindowId(); await wsl.captureWslTerminalWindow()
    probeError = true
    console.log(await focus.isTerminalFocused())
    probeError = false
    probeOutput = "not JSON"
    console.log(await focus.isTerminalFocused())
    probeOutput = undefined
    probeThrows = true
    console.log(await focus.isTerminalFocused())
  `)).toBe("false\nfalse\nfalse")
})

test.skipIf(process.platform !== "linux")("concurrent probes share asynchronous work without caching stale decisions", async () => {
  expect(await runFocus(`
    const first = wsl.probeWslFocus()
    const second = wsl.probeWslFocus()
    console.log(first === second, calls)
    await first
    facts.foreground = 999
    console.log((await wsl.probeWslFocus()).foreground, calls)
  `)).toBe("true 1\n999 2")
})

test.skipIf(process.platform !== "linux")("SSH and unsupported WSL terminals do not query Windows focus", async () => {
  for (const env of [{ SSH_CONNECTION: "fixture" }, { SSH_TTY: "/dev/pts/1" }, { WT_SESSION: undefined }]) {
    expect(await runFocus(`
      await focus.captureStartupWindowId()
      console.log(await focus.isTerminalFocused(), calls)
    `, env)).toBe("false 0")
  }
})

test.skipIf(process.platform !== "linux")("a Windows-focused terminal still respects inactive tmux, WezTerm and Zellij panes", async () => {
  for (const env of [{ TMUX: "fixture", TMUX_PANE: "%1" }, { WEZTERM_PANE: "1" },
    { ZELLIJ_SESSION_NAME: "fixture", ZELLIJ_PANE_ID: "1" }]) {
    expect(await runFocus(`
      await focus.captureStartupWindowId(); await wsl.captureWslTerminalWindow()
      paneOutput = ""
      console.log(await focus.isTerminalFocused(), calls)
    `, env)).toBe("false 1")
  }
})
