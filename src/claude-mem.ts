import { createHash } from "node:crypto"
import http from "node:http"
import https from "node:https"
import type { EventType, NotifierConfig } from "./config"

export const CLAUDE_MEM_DEFAULT_URL = "http://127.0.0.1:37777"
export const CLAUDE_MEM_USER_AGENT = "claude-mem-opencode-notifier/0.1.0"
export const CLAUDE_MEM_MAX_RESPONSE_BYTES = 1024 * 1024
export const CLAUDE_MEM_DEFAULT_TIMEOUT_MS = 2_500
export const CLAUDE_MEM_MIN_SEMANTIC_CHARS = 20
export const CLAUDE_MEM_MAX_JSON_DEPTH = 64
export const CLAUDE_MEM_MAX_INT_DIGITS = 4300
export const CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS = 200_000
export const CLAUDE_MEM_DEFAULT_MAX_SCAN_STEPS = CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS * 4 + 64
const CLAUDE_MEM_MAX_SCRUB_PASSES = 8

export const CLAUDE_MEM_STDIO_MCP_PRESET = {
  name: "claude-mem",
  transport: "stdio",
  command: "npx",
  args: ["-y", "claude-mem@17.18.1", "mcp"],
  installCommand: "npx claude-mem install",
  requirements: "Node ^20.19.0 || >=22.12.0 and Bun >=1.2.16",
  requiresApiKey: false,
} as const

export const CLAUDE_MEM_HOSTED_MCP_PRESET = {
  name: "claude-mem-hosted",
  transport: "streamable-http",
  url: "https://cmem.ai/api/mcp",
  authMode: "oauth2-pkce-dcr",
  oauthRegisterUrl: "https://cmem.ai/oauth/register",
  requiresStaticApiKey: false,
} as const

export interface ClaudeMemMcpPresets {
  stdio: {
    name: string
    transport: "stdio"
    command: string
    args: string[]
    installCommand: string
    requirements: string
    requiresApiKey: boolean
  }
  hosted: {
    name: string
    transport: "streamable-http"
    url: string
    authMode: "oauth2-pkce-dcr"
    oauthRegisterUrl: string
    requiresStaticApiKey: boolean
  }
}

export function getClaudeMemMcpPresets(): ClaudeMemMcpPresets {
  return {
    stdio: { ...CLAUDE_MEM_STDIO_MCP_PRESET, args: [...CLAUDE_MEM_STDIO_MCP_PRESET.args] },
    hosted: { ...CLAUDE_MEM_HOSTED_MCP_PRESET },
  }
}

export interface ClaudeMemClientConfig {
  enabled?: boolean
  workerUrl?: string
  baseUrl?: string
  allowRemote?: boolean
  allowSave?: boolean
  project?: string
  workspaceDir?: string
  token?: string
  timeoutMs?: number
  fetch?: typeof globalThis.fetch
}

export interface ClaudeMemRecord {
  project?: unknown
  [key: string]: unknown
}

export interface ClaudeMemResult<T> {
  ok: boolean
  offline: boolean
  disabled?: boolean
  securityError?: boolean
  status?: number
  error?: string
  data?: T
}

export interface ClaudeMemSearchParams {
  project?: string
  query?: string
  obsType?: string
  resultType?: string
  limit?: number
  offset?: number
}

export interface ClaudeMemSearchResult {
  observations: ClaudeMemRecord[]
  sessions: ClaudeMemRecord[]
  prompts: ClaudeMemRecord[]
  results: ClaudeMemRecord[]
  totalResults: number
}

export interface ClaudeMemSemanticParams {
  project?: string
  query: string
  limit?: number
}

export interface ClaudeMemSemanticResult extends ClaudeMemSearchResult {
  context: string
  count: number
  fallback: boolean
}

export interface ClaudeMemTimelineParams {
  project?: string
  anchor?: number | string
  query?: string
  depthBefore?: number
  depthAfter?: number
}

export interface ClaudeMemTimelineResult {
  observationIds: number[]
  observations: ClaudeMemRecord[]
  rawText?: string
}

export interface ClaudeMemBatchParams {
  project?: string
  ids: Array<number | string>
}

export interface ClaudeMemSaveParams {
  project?: string
  text: string
  title?: string
  metadata?: Record<string, unknown>
  allowSave?: boolean
}

export interface ClaudeMemSaveResult {
  saved: boolean
  truncated?: boolean
  id?: string | number
}

export interface NotifierClaudeMemEvent {
  event: EventType
  projectName: string | null
  elapsedSeconds?: number | null
  sessionTitle?: string | null
  sessionID?: string | null
  agentName?: string | null
  directory?: string | null
}

const FORBIDDEN_REQUEST_HEADERS = new Set(["origin", "referer"])

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, "[REDACTED_PEM]"],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*/gi, "[REDACTED_PEM]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "[REDACTED]"],
  [/(?<![A-Za-z0-9])sk-(?:proj-|ant-[a-z0-9]+-|live-|test-)?[A-Za-z0-9_-]{8,}(?![A-Za-z0-9])/gi, "[REDACTED]"],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{12,}(?![A-Za-z0-9])/gi, "[REDACTED]"],
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9_]{8,}(?![A-Za-z0-9])/gi, "[REDACTED]"],
  [/(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{12,}(?![A-Za-z0-9])/gi, "[REDACTED]"],
  [/(?<![A-Za-z0-9])AKIA[A-Z0-9]{12,}(?![A-Za-z0-9])/gi, "[REDACTED]"],
  [/(?<![A-Za-z0-9])xox[bpas]-[A-Za-z0-9-]{8,}(?![A-Za-z0-9])/gi, "[REDACTED]"],
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 32 || code === 127) return true
  }
  return false
}

function isAsciiWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f"
}

export function deriveClaudeMemProject(workspaceDir: string): string {
  if (typeof workspaceDir !== "string" || hasControlChars(workspaceDir)) {
    throw new Error("Claude-Mem workspaceDir must be a valid path without control characters")
  }
  const trimmed = workspaceDir.trim()
  if (!trimmed) throw new Error("Claude-Mem workspaceDir must not be empty")
  const unixNormalized = trimmed.replaceAll("\\", "/").replace(/\/+$/, "") || "/"
  const parts = unixNormalized.split("/").filter(Boolean)
  const rawBase = parts.at(-1) || "workspace"
  const base = rawBase.replace(/[^A-Za-z0-9._-]/g, "-") || "workspace"
  const hash8 = createHash("sha256").update(unixNormalized).digest("hex").slice(0, 8)
  return `${base}-${hash8}`
}

export function validateClaudeMemProject(project: unknown, lockedProject?: string): string {
  if (typeof project !== "string" || hasControlChars(project)) {
    throw new Error("Claude-Mem project must be a non-empty string without control characters")
  }
  const trimmed = project.trim()
  if (!trimmed) throw new Error("Claude-Mem project must not be empty")
  if (lockedProject !== undefined && trimmed !== lockedProject) {
    throw new Error("Claude-Mem project does not match the configured project lock")
  }
  return trimmed
}

function isIpv4Loopback(host: string): boolean {
  const parts = host.split(".")
  if (parts.length !== 4) return false
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return false
    const n = Number(part)
    if (n < 0 || n > 255) return false
  }
  return Number(parts[0]) === 127
}

function isMappedIpv4Loopback(tail: string): boolean {
  if (isIpv4Loopback(tail)) return true
  const hexParts = tail.split(":")
  if (hexParts.length !== 2 || !hexParts.every(p => /^[0-9a-f]{1,4}$/.test(p))) return false
  return Number.parseInt(hexParts[0]!, 16) >> 8 === 127
}

function isIpv6Loopback(rawHost: string): boolean {
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost
  const lower = host.toLowerCase()
  if (lower === "::1" || lower === "0:0:0:0:0:0:0:1") return true
  if (lower.startsWith("::ffff:")) return isMappedIpv4Loopback(lower.slice(7))
  if (lower.startsWith("0:0:0:0:0:ffff:")) return isMappedIpv4Loopback(lower.slice(15))
  return false
}

export function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase()
  if (!lower) return false
  if (lower === "localhost") return true
  return isIpv4Loopback(lower) || isIpv6Loopback(lower)
}

export function validateClaudeMemWorkerUrl(
  rawUrl = CLAUDE_MEM_DEFAULT_URL,
  options: { allowRemote?: boolean } = {},
): URL {
  if (typeof rawUrl !== "string" || hasControlChars(rawUrl)) {
    throw new Error("Claude-Mem worker URL contains invalid control characters")
  }
  const trimmed = rawUrl.trim()
  if (!trimmed) throw new Error("Claude-Mem worker URL must not be empty")
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new Error("Claude-Mem worker URL is invalid")
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Claude-Mem worker URL must use http:// or https://")
  }
  if (parsed.username || parsed.password) throw new Error("Claude-Mem worker URL must not embed credentials")
  if (parsed.search || parsed.hash) throw new Error("Claude-Mem worker URL must not include query or fragment")
  if (!parsed.hostname) throw new Error("Claude-Mem worker URL is missing a hostname")
  const loopback = isLoopbackHostname(parsed.hostname)
  if (!loopback && !options.allowRemote) {
    throw new Error("Claude-Mem worker URL must be a loopback address unless allowRemote is true")
  }
  if (!loopback && parsed.protocol !== "https:") {
    throw new Error("Remote Claude-Mem worker URLs require https://")
  }
  return parsed
}

function validateOptionalToken(token: unknown): string | undefined {
  if (token === undefined || token === null) return undefined
  if (typeof token !== "string" || hasControlChars(token)) {
    throw new Error("Claude-Mem token contains invalid control characters")
  }
  const trimmed = token.trim()
  return trimmed || undefined
}

function matchesIgnoreCaseAt(input: string, index: number, lowerAscii: string): boolean {
  if (index + lowerAscii.length > input.length) return false
  for (let i = 0; i < lowerAscii.length; i += 1) {
    const code = input.charCodeAt(index + i)
    const lowerCode = code >= 65 && code <= 90 ? code + 32 : code
    if (lowerCode !== lowerAscii.charCodeAt(i)) return false
  }
  return true
}

function isPrivateTokenAt(input: string, ltPos: number): boolean {
  const len = input.length
  if (ltPos + 1 >= len) return false
  const nextCode = input.charCodeAt(ltPos + 1)
  if (nextCode === 47 && matchesIgnoreCaseAt(input, ltPos + 2, "private")) {
    const after = ltPos + 9
    const ch = after < len ? input[after]! : ""
    return after === len || ch === ">" || isAsciiWhitespace(ch)
  }
  if ((nextCode === 112 || nextCode === 80) && matchesIgnoreCaseAt(input, ltPos + 1, "private")) {
    const after = ltPos + 8
    const ch = after < len ? input[after]! : ""
    return after === len || ch === ">" || ch === "/" || isAsciiWhitespace(ch)
  }
  return false
}

function scanTagEnd(
  input: string,
  startPos: number,
  stepsRef: { count: number },
  maxSteps: number,
  allowSelfClosing: boolean,
  breakOnLt: boolean,
): { exceeded?: boolean; closed?: boolean; hitLt?: boolean; pos: number; selfClosing?: boolean } {
  let pos = startPos
  let quote: '"' | "'" | null = null
  let prevNonSpace = ""
  while (pos < input.length) {
    if (++stepsRef.count > maxSteps) return { exceeded: true, pos }
    const ch = input[pos]!
    if (quote !== null) {
      if (ch === quote) quote = null
      pos += 1
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      prevNonSpace = ch
      pos += 1
      continue
    }
    if (ch === ">") return { closed: true, pos: pos + 1, selfClosing: allowSelfClosing && prevNonSpace === "/" }
    if (ch === "<" && (breakOnLt || isPrivateTokenAt(input, pos))) return { closed: false, hitLt: true, pos }
    if (!isAsciiWhitespace(ch)) prevNonSpace = ch
    pos += 1
  }
  return { closed: false, hitLt: false, pos }
}

function isReconstructedSpan(origIndex: Int32Array, start: number, endExclusive: number): boolean {
  if (endExclusive <= start) return false
  return origIndex[endExclusive - 1]! - origIndex[start]! !== endExclusive - 1 - start
}

function appendRange(charsOut: string[], idxOut: number[], input: string, origIndex: Int32Array, start: number, end: number) {
  if (start < 0 || end <= start) return
  for (let i = start; i < end; i += 1) {
    charsOut.push(input[i]!)
    idxOut.push(origIndex[i]!)
  }
}

interface ScrubState {
  input: string
  charsOut: string[]
  idxOut: number[]
  keepStart: number
  stack: boolean[]
  cursor: number
  removed: boolean
  removedClosed: boolean
}

function tryCloseFrame(state: ScrubState, lt: number, endPos: number, origIndex: Int32Array) {
  if (state.stack.length === 0) {
    appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt)
    state.keepStart = endPos
    state.removed = true
    state.removedClosed = true
    return
  }
  const closerReconstructed = isReconstructedSpan(origIndex, lt, endPos)
  const topReconstructed = state.stack[state.stack.length - 1]!
  // Reconstructed </private> closers must never pop an original outer <private> scope.
  if (!topReconstructed && closerReconstructed) return
  state.stack.pop()
  if (state.stack.length === 0) {
    state.keepStart = endPos
    state.removed = true
    state.removedClosed = true
  }
}

function handleOpenPrivate(
  state: ScrubState,
  lt: number,
  tag: { closed?: boolean; hitLt?: boolean; pos: number; selfClosing?: boolean },
  origIndex: Int32Array,
) {
  if (tag.closed) {
    if (state.stack.length === 0) {
      appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt)
    }
    if (!tag.selfClosing) {
      state.stack.push(isReconstructedSpan(origIndex, lt, tag.pos))
      state.keepStart = -1
    } else if (state.stack.length === 0) {
      state.keepStart = tag.pos
      state.removedClosed = true
    }
    state.removed = true
    state.cursor = tag.pos
    return
  }
  if (tag.hitLt) {
    if (state.stack.length === 0) {
      appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt)
    }
    state.stack.push(isReconstructedSpan(origIndex, lt, tag.pos))
    state.keepStart = -1
    state.removed = true
    state.cursor = tag.pos
    return
  }
  if (state.stack.length === 0) {
    appendRange(state.charsOut, state.idxOut, state.input, origIndex, state.keepStart, lt)
  }
  state.keepStart = -1
  state.removed = true
  state.cursor = state.input.length
}

function runPrivateScrubPass(
  input: string,
  origIndex: Int32Array,
  stepsRef: { count: number },
  maxSteps: number,
): { ok: true; removed: boolean; removedClosed: boolean; text: string; origIndex: Int32Array } | { ok: false; truncated: boolean } {
  const len = input.length
  const state: ScrubState = {
    input,
    charsOut: [],
    idxOut: [],
    keepStart: 0,
    stack: [],
    cursor: 0,
    removed: false,
    removedClosed: false,
  }
  while (state.cursor < len) {
    if (++stepsRef.count > maxSteps) return { ok: false, truncated: true }
    const lt = input.indexOf("<", state.cursor)
    if (lt === -1) break
    const nextCode = lt + 1 < len ? input.charCodeAt(lt + 1) : 0
    if (nextCode === 47 && matchesIgnoreCaseAt(input, lt + 2, "private")) {
      const nextCh = lt + 9 < len ? input[lt + 9]! : ""
      if (nextCh === ">" || isAsciiWhitespace(nextCh)) {
        const tag = scanTagEnd(input, lt + 9, stepsRef, maxSteps, false, true)
        if (tag.exceeded) return { ok: false, truncated: true }
        if (tag.closed) tryCloseFrame(state, lt, tag.pos, origIndex)
        state.cursor = tag.pos
        continue
      }
    }
    if ((nextCode === 112 || nextCode === 80) && matchesIgnoreCaseAt(input, lt + 1, "private")) {
      const after = lt + 8
      const nextCh = after < len ? input[after]! : ""
      if (after === len || nextCh === ">" || nextCh === "/" || isAsciiWhitespace(nextCh)) {
        const tag = scanTagEnd(input, after, stepsRef, maxSteps, true, false)
        if (tag.exceeded) return { ok: false, truncated: true }
        handleOpenPrivate(state, lt, tag, origIndex)
        continue
      }
    }
    state.cursor = lt + 1
  }
  if (state.stack.length === 0 && state.keepStart !== -1) {
    appendRange(state.charsOut, state.idxOut, input, origIndex, state.keepStart, len)
  } else if (state.stack.length > 0) {
    state.removed = true
  }
  return {
    ok: true,
    removed: state.removed,
    removedClosed: state.removedClosed,
    text: state.charsOut.join(""),
    origIndex: Int32Array.from(state.idxOut),
  }
}

export function stripPrivateTags(
  input: string,
  options: { maxSteps?: number; maxPasses?: number; maxChars?: number } = {},
): { text: string; ok: boolean; truncated: boolean; passExhausted?: boolean } {
  if (typeof input !== "string") return { text: "", ok: false, truncated: false }
  if (input.length === 0) return { text: "", ok: true, truncated: false }
  const maxChars = options.maxChars ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS
  if (options.maxSteps === undefined && input.length > maxChars) {
    return { text: "", ok: false, truncated: true }
  }
  const maxSteps = options.maxSteps ?? Math.min(input.length * 4 + 64, CLAUDE_MEM_DEFAULT_MAX_SCAN_STEPS)
  const maxPasses = options.maxPasses ?? CLAUDE_MEM_MAX_SCRUB_PASSES
  const stepsRef = { count: 0 }
  let current = input
  let origIndex: Int32Array = new Int32Array(input.length)
  for (let i = 0; i < input.length; i += 1) origIndex[i] = i

  for (let pass = 0; pass < maxPasses; pass += 1) {
    const res = runPrivateScrubPass(current, origIndex, stepsRef, maxSteps)
    if (!res.ok) return { text: "", ok: false, truncated: res.truncated }
    current = res.text
    origIndex = res.origIndex
    if (!current || !res.removedClosed) return { text: current, ok: true, truncated: false }
  }
  const finalCheck = runPrivateScrubPass(current, origIndex, stepsRef, maxSteps)
  if (!finalCheck.ok || finalCheck.removedClosed) {
    return { text: "", ok: false, truncated: !finalCheck.ok ? finalCheck.truncated : false, passExhausted: true }
  }
  return { text: finalCheck.text, ok: true, truncated: false }
}

export function redactClaudeMemSecrets(text: string): string {
  let result = text
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    result = result.replace(pattern, replacement)
  }
  return result
}

export function sanitizeClaudeMemText(
  text: string,
  options: { maxSteps?: number; maxPasses?: number; maxChars?: number; budgetRef?: { remaining: number } } = {},
): { text: string; ok: boolean; truncated: boolean; passExhausted?: boolean } {
  if (options.budgetRef) {
    if (text.length > options.budgetRef.remaining) {
      return { text: "", ok: false, truncated: true }
    }
    options.budgetRef.remaining -= text.length
  }
  const scrubbed = stripPrivateTags(text, options)
  if (!scrubbed.ok) return { text: "", ok: false, truncated: scrubbed.truncated, passExhausted: scrubbed.passExhausted }
  return { text: redactClaudeMemSecrets(scrubbed.text), ok: true, truncated: false }
}

function sanitizeMetadataValue(
  value: unknown,
  seen: WeakSet<object>,
  depth: number,
  options: { maxSteps?: number; maxPasses?: number; maxChars?: number; budgetRef?: { remaining: number } },
): { value: unknown; ok: boolean; truncated?: boolean; passExhausted?: boolean } {
  if (depth > 32) return { value: "[TRUNCATED]", ok: true }
  if (typeof value === "string") {
    const cleaned = sanitizeClaudeMemText(value, options)
    return cleaned.ok
      ? { value: cleaned.text, ok: true }
      : { value: undefined, ok: false, truncated: cleaned.truncated, passExhausted: cleaned.passExhausted }
  }
  if (value === null || typeof value !== "object") return { value, ok: true }
  if (seen.has(value)) return { value: "[CIRCULAR]", ok: true }
  seen.add(value)
  if (Array.isArray(value)) {
    const next: unknown[] = []
    for (const item of value) {
      const cleaned = sanitizeMetadataValue(item, seen, depth + 1, options)
      if (!cleaned.ok) return cleaned
      next.push(cleaned.value)
    }
    return { value: next, ok: true }
  }
  const out: Record<string, unknown> = {}
  for (const [rawKey, rawVal] of Object.entries(value)) {
    const cleanedKey = sanitizeClaudeMemText(rawKey, options)
    if (!cleanedKey.ok) {
      return { value: undefined, ok: false, truncated: cleanedKey.truncated, passExhausted: cleanedKey.passExhausted }
    }
    const cleanedVal = sanitizeMetadataValue(rawVal, seen, depth + 1, options)
    if (!cleanedVal.ok) return cleanedVal
    out[cleanedKey.text] = cleanedVal.value
  }
  return { value: out, ok: true }
}

export function sanitizeClaudeMemMetadata(
  metadata: Record<string, unknown>,
  options: { maxSteps?: number; maxPasses?: number; maxChars?: number; budgetRef?: { remaining: number } } = {},
): { metadata: Record<string, unknown>; ok: boolean; truncated: boolean; passExhausted?: boolean } {
  const budgetRef = options.budgetRef ?? { remaining: options.maxChars ?? CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS }
  const cleaned = sanitizeMetadataValue(metadata, new WeakSet(), 0, { ...options, budgetRef })
  if (!cleaned.ok || !isRecord(cleaned.value)) {
    return { metadata: {}, ok: false, truncated: Boolean(cleaned.truncated), passExhausted: cleaned.passExhausted }
  }
  return { metadata: cleaned.value, ok: true, truncated: false }
}

export function filterByClaudeMemProject<T extends ClaudeMemRecord>(items: unknown[], project: string): T[] {
  return items.filter(
    (item): item is T => isRecord(item) && typeof item.project === "string" && item.project === project,
  )
}

export function parseSafeJson(
  rawText: string,
  { maxDepth = CLAUDE_MEM_MAX_JSON_DEPTH, maxIntDigits = CLAUDE_MEM_MAX_INT_DIGITS } = {},
): { ok: true; data: unknown } | { ok: false; error: string } {
  if (!rawText.trim()) return { ok: true, data: {} }
  let depth = 0
  let inString = false
  let escaped = false
  let digits = 0
  let inNumber = false
  let seenDec = false

  for (let i = 0; i < rawText.length; i += 1) {
    const ch = rawText[i]!
    if (inString) {
      if (escaped) escaped = false
      else if (ch === "\\") escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      inNumber = false
      continue
    }
    if (ch >= "0" && ch <= "9") {
      if (!inNumber) {
        inNumber = true
        seenDec = false
        digits = 1
      } else if (!seenDec && ++digits > maxIntDigits) {
        return { ok: false, error: "Claude-Mem JSON integer exceeds digit limit" }
      }
      continue
    }
    if (inNumber && (ch === "." || ch === "e" || ch === "E")) {
      seenDec = true
      continue
    }
    inNumber = false
    if (ch === "{" || ch === "[") {
      if (++depth > maxDepth) return { ok: false, error: "Claude-Mem JSON exceeds maximum nesting depth" }
    } else if (ch === "}" || ch === "]") {
      depth = Math.max(0, depth - 1)
    }
  }
  try {
    return { ok: true, data: JSON.parse(rawText) }
  } catch {
    return { ok: false, error: "Claude-Mem returned malformed JSON" }
  }
}

function buildSafeHeaders(options: { includeAuth: boolean; token?: string; hasJsonBody: boolean }): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": CLAUDE_MEM_USER_AGENT,
  }
  if (options.hasJsonBody) headers["Content-Type"] = "application/json"
  if (options.includeAuth && options.token) {
    headers["X-Claude-Mem-Token"] = options.token
    headers.Authorization = `Bearer ${options.token}`
  }
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase()
    if (FORBIDDEN_REQUEST_HEADERS.has(lower) || lower.startsWith("sec-fetch-")) delete headers[key]
  }
  return headers
}

function parseContentLength(rawLen: string | string[] | undefined | null): { valid: boolean; value: number | null; error?: string } {
  if (rawLen === undefined || rawLen === null) return { valid: true, value: null }
  const first = Array.isArray(rawLen) ? rawLen[0] : rawLen
  if (typeof first !== "string") return { valid: false, value: null, error: "Claude-Mem response had an invalid Content-Length header" }
  const trimmedLen = first.trim()
  if (!/^\d+$/.test(trimmedLen)) {
    return { valid: false, value: null, error: "Claude-Mem response had an invalid Content-Length header" }
  }
  const expected = Number(trimmedLen)
  if (!Number.isSafeInteger(expected) || expected > CLAUDE_MEM_MAX_RESPONSE_BYTES) {
    return { valid: false, value: null, error: "Claude-Mem response exceeded 1 MiB limit" }
  }
  return { valid: true, value: expected }
}

async function readBoundedFetchResponseJson(
  response: Response,
  maxBytes = CLAUDE_MEM_MAX_RESPONSE_BYTES,
): Promise<{ ok: true; data: unknown } | { ok: false; error: string }> {
  const cl = parseContentLength(response.headers.get("content-length"))
  if (!cl.valid) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, error: cl.error! }
  }
  const expectedLength = cl.value

  let rawText = ""
  let totalBytes = 0
  if (response.body) {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        totalBytes += value.byteLength
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined)
          return { ok: false, error: "Claude-Mem response exceeded 1 MiB limit" }
        }
        chunks.push(value)
      }
    } catch {
      await reader.cancel().catch(() => undefined)
      return { ok: false, error: "Claude-Mem response stream was interrupted" }
    } finally {
      reader.releaseLock()
    }
    if (expectedLength !== null && totalBytes !== expectedLength) {
      return { ok: false, error: "Claude-Mem response stream was truncated before Content-Length" }
    }
    const combined = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      combined.set(chunk, offset)
      offset += chunk.byteLength
    }
    rawText = new TextDecoder().decode(combined)
  } else {
    rawText = await response.text()
    totalBytes = new TextEncoder().encode(rawText).byteLength
    if (totalBytes > maxBytes) return { ok: false, error: "Claude-Mem response exceeded 1 MiB limit" }
    if (expectedLength !== null && totalBytes !== expectedLength) {
      return { ok: false, error: "Claude-Mem response was truncated before Content-Length" }
    }
  }
  return parseSafeJson(rawText)
}

async function performNodeHttpRequest(
  endpoint: URL,
  opts: {
    method: "GET" | "POST"
    headers: Record<string, string>
    body?: string
    signal: AbortSignal
  },
): Promise<ClaudeMemResult<unknown>> {
  const transport = endpoint.protocol === "https:" ? https : http
  return new Promise(resolve => {
    let settled = false
    const finish = (res: ClaudeMemResult<unknown>) => {
      if (settled) return
      settled = true
      resolve(res)
    }

    const req = transport.request(
      endpoint,
      {
        method: opts.method,
        headers: opts.headers,
        agent: false,
        signal: opts.signal,
      },
      res => {
        const status = res.statusCode ?? 0
        if (status >= 300 && status < 400) {
          res.destroy()
          finish({ ok: false, offline: false, securityError: true, status, error: `Claude-Mem rejected redirect (${status})` })
          return
        }
        const cl = parseContentLength(res.headers["content-length"])
        if (!cl.valid) {
          res.destroy()
          finish({ ok: false, offline: false, securityError: true, status, error: cl.error })
          return
        }
        const expectedLength = cl.value
        const chunks: Buffer[] = []
        let totalBytes = 0

        res.on("data", (chunk: Buffer | string) => {
          const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk
          totalBytes += buf.byteLength
          if (totalBytes > CLAUDE_MEM_MAX_RESPONSE_BYTES) {
            res.destroy()
            finish({ ok: false, offline: false, securityError: true, status, error: "Claude-Mem response exceeded 1 MiB limit" })
            return
          }
          chunks.push(buf)
        })

        res.on("error", () => {
          finish({ ok: false, offline: false, securityError: true, status, error: "Claude-Mem response stream was interrupted" })
        })

        res.on("aborted", () => {
          finish({ ok: false, offline: false, securityError: true, status, error: "Claude-Mem response stream was truncated" })
        })

        res.on("close", () => {
          if (!res.complete) {
            finish({ ok: false, offline: false, securityError: true, status, error: "Claude-Mem response stream was truncated" })
          }
        })

        res.on("end", () => {
          if (!res.complete) {
            finish({ ok: false, offline: false, securityError: true, status, error: "Claude-Mem response stream was truncated" })
            return
          }
          if (expectedLength !== null && totalBytes !== expectedLength) {
            finish({ ok: false, offline: false, securityError: true, status, error: "Claude-Mem response stream was truncated before Content-Length" })
            return
          }
          const parsed = parseSafeJson(Buffer.concat(chunks).toString("utf8"))
          if (!parsed.ok) {
            if (status >= 400 && parsed.error === "Claude-Mem returned malformed JSON") {
              finish({ ok: false, offline: false, status, error: `HTTP ${status}` })
              return
            }
            finish({ ok: false, offline: false, securityError: true, status, error: parsed.error })
            return
          }
          finish({ ok: true, offline: false, status, data: parsed.data })
        })
      },
    )

    req.on("error", () => {
      finish({ ok: false, offline: true, error: "Claude-Mem worker unreachable" })
    })

    if (opts.body !== undefined) {
      req.write(opts.body)
    }
    req.end()
  })
}

function normalizeSearchPayload(data: unknown, project: string): ClaudeMemSearchResult {
  if (Array.isArray(data)) {
    const filtered = filterByClaudeMemProject(data, project)
    return { observations: filtered, sessions: [], prompts: [], results: filtered, totalResults: filtered.length }
  }
  if (!isRecord(data)) return { observations: [], sessions: [], prompts: [], results: [], totalResults: 0 }
  const observations = Array.isArray(data.observations) ? filterByClaudeMemProject(data.observations, project) : []
  const sessions = Array.isArray(data.sessions) ? filterByClaudeMemProject(data.sessions, project) : []
  const prompts = Array.isArray(data.prompts) ? filterByClaudeMemProject(data.prompts, project) : []
  const results = Array.isArray(data.results)
    ? filterByClaudeMemProject(data.results, project)
    : [...observations, ...sessions, ...prompts]
  const bucketCount = observations.length + sessions.length + prompts.length
  return { observations, sessions, prompts, results, totalResults: bucketCount > 0 ? bucketCount : results.length }
}

function extractTimelineText(data: Record<string, unknown>): string | undefined {
  if (typeof data.timeline === "string") return data.timeline
  if (typeof data.markdown === "string") return data.markdown
  if (Array.isArray(data.content)) {
    const texts = data.content
      .filter((item): item is { type: "text"; text: string } => isRecord(item) && item.type === "text" && typeof item.text === "string")
      .map(item => item.text)
    if (texts.length > 0) return texts.join("\n")
  }
  return undefined
}

export function extractStructuralTimelineIds(text: string): number[] {
  const ids = new Set<number>()
  let inUserPromptBlock = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^(?:#{1,6}\s+)?User\s+Prompt\s*#\d+\b/i.test(line)) {
      inUserPromptBlock = true
      continue
    }
    if (inUserPromptBlock) {
      if (/^#{1,6}\s+/.test(line) || /^---+$/.test(line) || /^\|\s*(?:ID|#)\s*\|/i.test(line)) {
        inUserPromptBlock = false
      } else {
        continue
      }
    }
    const tableMatch = /^\|\s*#(\d+)\s*\|/.exec(line)
    const bulletMatch = !tableMatch ? /^(?:[-*]\s+)?(?:\*\*)?#(\d+)(?:\*\*)?(?=\s*(?:\||:|—|-|$))/.exec(line) : null
    const explicitMatch = !tableMatch && !bulletMatch ? /^(?:[-*]\s+)?Observation\s*#(\d+)\b/i.exec(line) : null
    const match = tableMatch ?? bulletMatch ?? explicitMatch
    if (match) {
      const n = Number(match[1])
      if (Number.isSafeInteger(n) && n > 0) ids.add(n)
    }
  }
  return [...ids]
}

function resolveLiveConfig(configOrGetter: ClaudeMemClientConfig | (() => ClaudeMemClientConfig)): ClaudeMemClientConfig {
  const raw = typeof configOrGetter === "function" ? configOrGetter() : configOrGetter
  return isRecord(raw) ? (raw as ClaudeMemClientConfig) : {}
}

function resolveProjectForCall(cfg: ClaudeMemClientConfig, requestedProject?: string): string {
  let locked: string | undefined
  if (cfg.project !== undefined) locked = validateClaudeMemProject(cfg.project)
  else if (cfg.workspaceDir !== undefined) locked = deriveClaudeMemProject(cfg.workspaceDir)
  if (!locked && requestedProject === undefined) {
    throw new Error("Claude-Mem project must be configured")
  }
  return validateClaudeMemProject(requestedProject ?? locked, locked)
}

async function performRequest(
  configOrGetter: ClaudeMemClientConfig | (() => ClaudeMemClientConfig),
  opts: {
    method: "GET" | "POST"
    path: string
    query?: Record<string, string | number | undefined>
    body?: unknown
    includeAuth: boolean
    signal?: AbortSignal
  },
): Promise<ClaudeMemResult<unknown>> {
  const cfg = resolveLiveConfig(configOrGetter)
  if (cfg.enabled !== true) {
    return { ok: false, offline: false, disabled: true, error: "Claude-Mem integration is disabled" }
  }
  const allowRemote = cfg.allowRemote === true
  const rawUrl = cfg.workerUrl ?? cfg.baseUrl ?? CLAUDE_MEM_DEFAULT_URL
  const baseUrl = validateClaudeMemWorkerUrl(rawUrl, { allowRemote })
  const token = validateOptionalToken(cfg.token)
  const timeoutMs = typeof cfg.timeoutMs === "number" && cfg.timeoutMs > 0 ? cfg.timeoutMs : CLAUDE_MEM_DEFAULT_TIMEOUT_MS
  const pathClean = opts.path.startsWith("/") ? opts.path : `/${opts.path}`
  const endpoint = new URL(`${baseUrl.origin}${baseUrl.pathname.replace(/\/+$/, "")}${pathClean}`)
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined) endpoint.searchParams.set(k, String(v))
    }
  }
  const serialized = opts.body === undefined ? undefined : JSON.stringify(opts.body)
  const headers = buildSafeHeaders({ includeAuth: opts.includeAuth, token, hasJsonBody: serialized !== undefined })
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combinedSignal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal

  if (!cfg.fetch) {
    return performNodeHttpRequest(endpoint, { method: opts.method, headers, body: serialized, signal: combinedSignal })
  }

  let response: Response
  try {
    response = await cfg.fetch(endpoint.toString(), {
      method: opts.method,
      headers,
      body: serialized,
      redirect: "manual",
      signal: combinedSignal,
    })
  } catch {
    return { ok: false, offline: true, error: "Claude-Mem worker unreachable" }
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined)
    return { ok: false, offline: false, securityError: true, status: response.status, error: `Claude-Mem rejected redirect (${response.status})` }
  }
  const parsed = await readBoundedFetchResponseJson(response)
  if (!parsed.ok) {
    if (response.status >= 400 && parsed.error === "Claude-Mem returned malformed JSON") {
      return { ok: false, offline: false, status: response.status, error: `HTTP ${response.status}` }
    }
    return { ok: false, offline: false, securityError: true, status: response.status, error: parsed.error }
  }
  return { ok: true, offline: false, status: response.status, data: parsed.data }
}

export interface ClaudeMemClient {
  getMcpPresets: () => ClaudeMemMcpPresets
  health: (signal?: AbortSignal) => Promise<ClaudeMemResult<unknown>>
  search: (params?: ClaudeMemSearchParams, signal?: AbortSignal) => Promise<ClaudeMemResult<ClaudeMemSearchResult>>
  semanticContext: (params: ClaudeMemSemanticParams, signal?: AbortSignal) => Promise<ClaudeMemResult<ClaudeMemSemanticResult>>
  timeline: (params: ClaudeMemTimelineParams, signal?: AbortSignal) => Promise<ClaudeMemResult<ClaudeMemTimelineResult>>
  getObservationsBatch: (params: ClaudeMemBatchParams, signal?: AbortSignal) => Promise<ClaudeMemResult<{ observations: ClaudeMemRecord[] }>>
  saveMemory: (params: ClaudeMemSaveParams, signal?: AbortSignal) => Promise<ClaudeMemResult<ClaudeMemSaveResult>>
}

export function createClaudeMemClient(configOrGetter: ClaudeMemClientConfig | (() => ClaudeMemClientConfig) = {}): ClaudeMemClient {
  const client: ClaudeMemClient = {
    getMcpPresets: getClaudeMemMcpPresets,

    async health(signal) {
      const res = await performRequest(configOrGetter, { method: "GET", path: "/api/health", includeAuth: false, signal })
      if (!res.ok) return res
      if ((res.status ?? 0) >= 400) return { ok: false, offline: false, status: res.status, error: `Health failed (${res.status})` }
      return res
    },

    async search(params = {}, signal) {
      const cfg = resolveLiveConfig(configOrGetter)
      if (cfg.enabled !== true) return { ok: false, offline: false, disabled: true, error: "Claude-Mem integration is disabled" }
      const project = resolveProjectForCall(cfg, params.project)
      const res = await performRequest(configOrGetter, {
        method: "GET",
        path: "/api/search",
        query: {
          format: "json",
          project,
          ...(params.query !== undefined ? { query: params.query } : {}),
          ...(params.obsType !== undefined ? { obs_type: params.obsType } : {}),
          ...(params.resultType !== undefined ? { type: params.resultType } : {}),
          ...(params.limit !== undefined ? { limit: params.limit } : {}),
          ...(params.offset !== undefined ? { offset: params.offset } : {}),
        },
        includeAuth: true,
        signal,
      })
      if (!res.ok) return res as ClaudeMemResult<ClaudeMemSearchResult>
      if ((res.status ?? 0) >= 400) return { ok: false, offline: false, status: res.status, error: `Search failed (${res.status})` }
      return { ok: true, offline: false, status: res.status, data: normalizeSearchPayload(res.data, project) }
    },

    async semanticContext(params, signal) {
      const cfg = resolveLiveConfig(configOrGetter)
      if (cfg.enabled !== true) return { ok: false, offline: false, disabled: true, error: "Claude-Mem integration is disabled" }
      const project = resolveProjectForCall(cfg, params?.project)
      const trimmed = String(params?.query ?? "").trim()
      if (!trimmed) {
        return {
          ok: true,
          offline: false,
          status: 200,
          data: { observations: [], sessions: [], prompts: [], results: [], totalResults: 0, context: "", count: 0, fallback: false },
        }
      }
      if ([...trimmed].length >= CLAUDE_MEM_MIN_SEMANTIC_CHARS) {
        const body: Record<string, unknown> = { q: trimmed, project }
        if (params?.limit !== undefined) body.limit = params.limit
        const res = await performRequest(configOrGetter, { method: "POST", path: "/api/context/semantic", body, includeAuth: true, signal })
        if (res.securityError) return res as ClaudeMemResult<ClaudeMemSemanticResult>
        if (res.ok && (res.status ?? 0) < 400) {
          const norm = normalizeSearchPayload(res.data, project)
          const rec = isRecord(res.data) ? res.data : {}
          const context = typeof rec.context === "string" ? rec.context : ""
          const count = typeof rec.count === "number" && Number.isFinite(rec.count) && rec.count >= 0 ? rec.count : norm.totalResults
          return { ok: true, offline: false, status: res.status, data: { ...norm, context, count, fallback: false } }
        }
      }
      const fallback = await client.search({ project, query: trimmed, limit: params?.limit }, signal)
      if (!fallback.ok || !fallback.data) return fallback as ClaudeMemResult<ClaudeMemSemanticResult>
      return {
        ok: true,
        offline: false,
        status: fallback.status,
        data: { ...fallback.data, context: "", count: fallback.data.totalResults, fallback: true },
      }
    },

    async timeline(params, signal) {
      const cfg = resolveLiveConfig(configOrGetter)
      if (cfg.enabled !== true) return { ok: false, offline: false, disabled: true, error: "Claude-Mem integration is disabled" }
      const project = resolveProjectForCall(cfg, params.project)
      const hasAnchor = params.anchor !== undefined && params.anchor !== null && String(params.anchor).trim() !== ""
      const hasQuery = params.query !== undefined && params.query !== null && String(params.query).trim() !== ""
      if (hasAnchor === hasQuery) return { ok: false, offline: false, error: "Claude-Mem timeline requires anchor XOR query" }
      const query: Record<string, string | number | undefined> = { project }
      if (hasAnchor) query.anchor = typeof params.anchor === "number" ? params.anchor : String(params.anchor).trim()
      else query.query = String(params.query).trim()
      if (params.depthBefore !== undefined) query.depth_before = params.depthBefore
      if (params.depthAfter !== undefined) query.depth_after = params.depthAfter
      const res = await performRequest(configOrGetter, { method: "GET", path: "/api/timeline", query, includeAuth: true, signal })
      if (!res.ok) return res as ClaudeMemResult<ClaudeMemTimelineResult>
      if ((res.status ?? 0) >= 400) return { ok: false, offline: false, status: res.status, error: `Timeline failed (${res.status})` }
      if (isRecord(res.data) && res.data.isError === true) {
        return { ok: false, offline: false, status: res.status, error: "Claude-Mem timeline returned isError: true" }
      }
      const rec = isRecord(res.data) ? res.data : {}
      const rawItems = Array.isArray(rec.observations) ? rec.observations : Array.isArray(rec.items) ? rec.items : []
      const observations = filterByClaudeMemProject(rawItems, project)
      const rawText = extractTimelineText(rec)
      const idSet = new Set<number>()
      for (const item of observations) {
        const id = item.id ?? item.observation_id
        if (typeof id === "number" && Number.isSafeInteger(id) && id > 0) idSet.add(id)
      }
      if (rawText) {
        for (const id of extractStructuralTimelineIds(rawText)) idSet.add(id)
      }
      return {
        ok: true,
        offline: false,
        status: res.status,
        data: { observationIds: [...idSet], observations, ...(rawText !== undefined ? { rawText } : {}) },
      }
    },

    async getObservationsBatch(params, signal) {
      const cfg = resolveLiveConfig(configOrGetter)
      if (cfg.enabled !== true) return { ok: false, offline: false, disabled: true, error: "Claude-Mem integration is disabled" }
      const project = resolveProjectForCall(cfg, params.project)
      const ids = Array.isArray(params.ids) ? params.ids : []
      if (ids.length === 0) return { ok: true, offline: false, status: 200, data: { observations: [] } }
      const res = await performRequest(configOrGetter, {
        method: "POST",
        path: "/api/observations/batch",
        body: { ids, project, countAccess: false },
        includeAuth: true,
        signal,
      })
      if (!res.ok) return res as ClaudeMemResult<{ observations: ClaudeMemRecord[] }>
      if ((res.status ?? 0) >= 400) return { ok: false, offline: false, status: res.status, error: `Observations batch failed (${res.status})` }
      const rawList = Array.isArray(res.data) ? res.data : isRecord(res.data) && Array.isArray(res.data.observations) ? res.data.observations : []
      return { ok: true, offline: false, status: res.status, data: { observations: filterByClaudeMemProject(rawList, project) } }
    },

    async saveMemory(params, signal) {
      const cfg = resolveLiveConfig(configOrGetter)
      if (cfg.enabled !== true) return { ok: false, offline: false, disabled: true, data: { saved: false }, error: "Claude-Mem disabled" }
      if (cfg.allowSave !== true || params?.allowSave === false) {
        return { ok: false, offline: false, data: { saved: false }, error: "Claude-Mem saveMemory requires allowSave: true" }
      }
      const project = resolveProjectForCall(cfg, params?.project)
      const budgetRef = { remaining: CLAUDE_MEM_DEFAULT_MAX_SCAN_CHARS }
      const cleanText = sanitizeClaudeMemText(String(params?.text ?? ""), { budgetRef })
      if (!cleanText.ok) {
        return { ok: false, offline: false, data: { saved: false, truncated: cleanText.truncated }, error: "Claude-Mem refused write: <private> scan aborted" }
      }
      if (!cleanText.text.trim()) {
        return { ok: false, offline: false, data: { saved: false }, error: "Claude-Mem refused write: empty text after redaction" }
      }
      const payload: Record<string, unknown> = { project, text: cleanText.text }
      if (params?.title !== undefined) {
        const cleanTitle = sanitizeClaudeMemText(String(params.title), { budgetRef })
        if (!cleanTitle.ok) {
          return { ok: false, offline: false, data: { saved: false, truncated: cleanTitle.truncated }, error: "Claude-Mem refused write: title scan aborted" }
        }
        if (cleanTitle.text.trim()) payload.title = cleanTitle.text
      }
      if (params?.metadata && isRecord(params.metadata)) {
        const cleanMeta = sanitizeClaudeMemMetadata(params.metadata, { budgetRef })
        if (!cleanMeta.ok) {
          return { ok: false, offline: false, data: { saved: false, truncated: cleanMeta.truncated }, error: "Claude-Mem refused write: metadata scan aborted" }
        }
        payload.metadata = cleanMeta.metadata
      }
      const res = await performRequest(configOrGetter, { method: "POST", path: "/api/memory/save", body: payload, includeAuth: true, signal })
      if (!res.ok) return { ...res, data: { saved: false } }
      if ((res.status ?? 0) >= 400) return { ok: false, offline: false, status: res.status, data: { saved: false }, error: `Save failed (${res.status})` }
      const body = isRecord(res.data) ? res.data : {}
      if (body.success === false || body.saved === false || body.ok === false || body.isError === true) {
        return { ok: false, offline: false, status: res.status, data: { saved: false }, error: "Claude-Mem worker refused memory save" }
      }
      return {
        ok: true,
        offline: false,
        status: res.status,
        data: { saved: true, ...(typeof body.id === "string" || typeof body.id === "number" ? { id: body.id } : {}) },
      }
    },
  }
  return client
}

function resolveNotifierClaudeMemProject(config: NotifierConfig): string | undefined {
  const envProj = process.env.CLAUDE_MEM_PROJECT
  const cfgProj = config.claudeMem.project
  if (envProj !== undefined && cfgProj !== null) {
    return validateClaudeMemProject(cfgProj, validateClaudeMemProject(envProj))
  }
  if (envProj !== undefined) return envProj
  return cfgProj ?? undefined
}

export function resolveLiveNotifierClaudeMemConfig(
  config: NotifierConfig,
  fetchImpl?: typeof globalThis.fetch,
): ClaudeMemClientConfig {
  return {
    enabled: config.claudeMem.enabled,
    workerUrl: process.env.CLAUDE_MEM_URL?.trim() || config.claudeMem.workerUrl || CLAUDE_MEM_DEFAULT_URL,
    allowRemote: config.claudeMem.allowRemote,
    allowSave: config.claudeMem.allowSave,
    project: resolveNotifierClaudeMemProject(config),
    token: process.env.CLAUDE_MEM_TOKEN ?? config.claudeMem.token ?? undefined,
    timeoutMs: config.claudeMem.timeoutMs,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  }
}

export async function recordNotifierEventToClaudeMem(
  config: NotifierConfig,
  input: NotifierClaudeMemEvent,
  fetchImpl?: typeof globalThis.fetch,
): Promise<ClaudeMemResult<ClaudeMemSaveResult>> {
  try {
    if (!config.claudeMem.enabled || !config.claudeMem.allowSave) {
      return { ok: false, offline: false, disabled: true, data: { saved: false }, error: "Claude-Mem disabled" }
    }
    if (!config.claudeMem.events.includes(input.event)) {
      return { ok: false, offline: false, disabled: true, data: { saved: false }, error: "Event not enabled for Claude-Mem" }
    }
    const client = createClaudeMemClient(() => resolveLiveNotifierClaudeMemConfig(config, fetchImpl))
    const parts = [`OpenCode event: ${input.event}`]
    if (input.projectName) parts.push(`project=${input.projectName}`)
    if (input.sessionTitle) parts.push(`session=${input.sessionTitle}`)
    if (input.agentName) parts.push(`agent=${input.agentName}`)
    if (typeof input.elapsedSeconds === "number" && Number.isFinite(input.elapsedSeconds)) {
      parts.push(`elapsed=${input.elapsedSeconds.toFixed(1)}s`)
    }
    const title = input.sessionTitle ? `OpenCode ${input.event}: ${input.sessionTitle}` : `OpenCode ${input.event}`
    return await client.saveMemory({
      title,
      text: parts.join(" | "),
      metadata: {
        source: "opencode-notifier",
        event: input.event,
        ...(input.sessionID ? { sessionID: input.sessionID } : {}),
        ...(input.projectName ? { projectName: input.projectName } : {}),
        ...(input.agentName ? { agentName: input.agentName } : {}),
      },
    })
  } catch (error) {
    if (process.env.OPENCODE_NOTIFIER_DEBUG) {
      console.error(`[opencode-notifier] claude-mem: ${error instanceof Error ? error.message : String(error)}`)
    }
    return {
      ok: false,
      offline: false,
      data: { saved: false },
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
