import { afterAll, afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createNotifier } from "./notifier"
import { loadState, saveState, toggleNotifications } from "./state"
import tui from "./tui"

const directory = mkdtempSync(join(tmpdir(), "notifier-state-test-"))
const configPath = join(directory, "config.json")
const statePath = join(directory, "opencode-notifier-state.json")
let previousConfig: string | undefined

beforeEach(() => {
  previousConfig = process.env.OPENCODE_NOTIFIER_CONFIG_PATH
  process.env.OPENCODE_NOTIFIER_CONFIG_PATH = configPath
  writeFileSync(configPath, JSON.stringify({
    sound: false, bell: false, suppressWhenFocused: false, notificationSystem: "ghostty",
    events: { client_connected: false }, messages: { question: "STATE_QUESTION {turn}" },
  }))
  rmSync(statePath, { force: true })
})
afterEach(() => {
  if (previousConfig === undefined) delete process.env.OPENCODE_NOTIFIER_CONFIG_PATH
  else process.env.OPENCODE_NOTIFIER_CONFIG_PATH = previousConfig
})
afterAll(() => rmSync(directory, { recursive: true, force: true }))

test("alerts are on without a state file, and an old turn-only file keeps them on", () => {
  expect(loadState()).toEqual({ turn: 0, enabled: true })
  writeFileSync(statePath, JSON.stringify({ turn: 7 }))
  expect(loadState()).toEqual({ turn: 7, enabled: true })
})

test("a turn write keeps the switch and a toggle keeps the turn", () => {
  saveState({ turn: 3 })
  expect(toggleNotifications().variant).toBe("warning")
  saveState({ turn: 4 })
  expect(JSON.parse(readFileSync(statePath, "utf-8"))).toEqual({ turn: 4, enabled: false })
  expect(toggleNotifications().variant).toBe("success")
  expect(loadState()).toEqual({ turn: 4, enabled: true })
})

test("an unwritable state path reports the failure", () => {
  process.env.OPENCODE_NOTIFIER_CONFIG_PATH = join(configPath, "nested", "config.json")
  expect(toggleNotifications().variant).toBe("error")
})

test("turning alerts off silences every channel until turned back on", async () => {
  const writes: string[] = []
  const previousWrite = process.stdout.write
  process.stdout.write = ((chunk: unknown, ...args: unknown[]) => {
    writes.push(String(chunk))
    const callback = args.find(value => typeof value === "function") as (() => void) | undefined
    callback?.()
    return true
  }) as typeof process.stdout.write
  const notifier = createNotifier({
    info: async () => ({ isChild: false, title: null }),
    elapsed: async () => null,
    permissionPending: async () => true,
  }, directory)
  try {
    saveState({ enabled: false })
    await notifier.notify("question")
    expect(writes.some(value => value.includes("STATE_QUESTION"))).toBe(false)
    saveState({ enabled: true })
    await notifier.notify("question")
    expect(writes.some(value => value.includes("STATE_QUESTION"))).toBe(true)
  } finally {
    notifier.dispose()
    process.stdout.write = previousWrite
  }
})

test("OpenCode 2 terminal registers /notify in the palette and slash list", async () => {
  let layer: (() => { commands?: readonly { slash?: { name: string }; palette?: true; run: () => unknown }[] }) | undefined
  const toasts: string[] = []
  const dispose = await tui.setup({
    location: { directory: "/project" },
    client: { session: { get: async () => ({}) } },
    data: { listen: () => () => {} },
    keymap: { layer: (factory: typeof layer) => { layer = factory } },
    ui: { toast: { show: ({ message }: { message: string }) => toasts.push(message) } },
  } as never)
  try {
    const command = layer?.().commands?.[0]
    expect(command?.slash?.name).toBe("notify")
    expect(command?.palette).toBe(true)
    command?.run()
    expect(loadState().enabled).toBe(false)
    expect(toasts).toEqual(["Notifications off until you run /notify again"])
  } finally {
    await dispose?.()
  }
})

test("OpenCode 1 terminal registers /notify, falling back to the legacy command API", async () => {
  let registered: { slashName: string; run(): void } | undefined
  await tui.tui({ keymap: { registerLayer: ({ commands }) => { registered = commands[0]; return () => {} } } })
  expect(registered?.slashName).toBe("notify")
  registered?.run()
  expect(loadState().enabled).toBe(false)

  let legacy: { slash: { name: string }; onSelect(): void } | undefined
  await tui.tui({ command: { register: commands => { legacy = commands()[0]; return () => {} } } })
  expect(legacy?.slash.name).toBe("notify")
  legacy?.onSelect()
  expect(loadState().enabled).toBe(true)
})
