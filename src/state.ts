import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs"
import { dirname } from "path"
import { getStatePath } from "./config"

// Runtime state in a small JSON file next to the config, shared by every host and process on the
// machine: the `{turn}` counter and the on/off switch behind `/notify`.
export interface NotifierState {
  turn: number
  enabled: boolean
}

export function loadState(): NotifierState {
  let raw: Record<string, unknown> = {}
  try { raw = JSON.parse(readFileSync(getStatePath(), "utf-8")) ?? {} } catch {}
  const turn = raw.turn
  return {
    turn: typeof turn === "number" && Number.isFinite(turn) && turn >= 0 ? turn : 0,
    enabled: raw.enabled !== false,
  }
}

// Read-merge-write, so a turn increment and a toggle from another process keep each other's value.
// The rename means readers never see a half-written file. Returns false when nothing was written.
export function saveState(patch: Partial<NotifierState>): boolean {
  const path = getStatePath()
  const serialized = JSON.stringify({ ...loadState(), ...patch })
  const temp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(temp, serialized)
    renameSync(temp, path)
    return true
  } catch {
    try { unlinkSync(temp) } catch {}
    // Windows refuses the rename while another process holds the file open.
    try {
      writeFileSync(path, serialized)
      return true
    } catch {
      return false
    }
  }
}

export const TOGGLE_COMMAND = {
  id: "opencode-notifier.toggle",
  slash: "notify",
  title: "Toggle notifications",
  description: "Turn every opencode-notifier alert on or off",
  group: "Notifier",
} as const

export interface ToggleResult {
  message: string
  variant: "success" | "warning" | "error"
}

// Flips the switch for every terminal and server on this machine, and says what happened.
export function toggleNotifications(): ToggleResult {
  const enabled = !loadState().enabled
  if (!saveState({ enabled })) return { message: `Could not save the switch to ${getStatePath()}`, variant: "error" }
  return enabled
    ? { message: "Notifications on", variant: "success" }
    : { message: "Notifications off until you run /notify again", variant: "warning" }
}
