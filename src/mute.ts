import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "fs"
import { dirname, join } from "path"
import { getStatePath } from "./config"

// `/notify` mutes alerts by creating this file next to the config, so every terminal and server
// reading that config sees it. No other writer touches it, and a missing file means alerts are on.
export function getMutePath(): string {
  return join(dirname(getStatePath()), "opencode-notifier-muted")
}

export function isMuted(): boolean {
  return existsSync(getMutePath())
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

// Flips the switch and says what happened.
export function toggleNotifications(): ToggleResult {
  const path = getMutePath()
  try {
    if (existsSync(path)) {
      unlinkSync(path)
      return { message: "Notifications on", variant: "success" }
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, "")
    return { message: "Notifications off until you run /notify again", variant: "warning" }
  } catch {
    return { message: `Could not change ${path}`, variant: "error" }
  }
}
