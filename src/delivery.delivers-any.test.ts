import { test, expect } from "bun:test"
import { fileURLToPath } from "url"
import { loadConfig } from "./config"
import { deliversAny } from "./delivery"

const bundledWav = fileURLToPath(new URL("../sounds/complete.wav", import.meta.url))

function defaults() {
  const old = process.env.OPENCODE_NOTIFIER_CONFIG_PATH
  process.env.OPENCODE_NOTIFIER_CONFIG_PATH = "/nonexistent/opencode-notifier.json"
  try {
    return structuredClone(loadConfig())
  } finally {
    if (old === undefined) delete process.env.OPENCODE_NOTIFIER_CONFIG_PATH
    else process.env.OPENCODE_NOTIFIER_CONFIG_PATH = old
  }
}

test("a sound with no bundled or custom file delivers nothing", () => {
  expect(deliversAny(defaults(), "session_started")).toBe(false)
})

test("a bundled sound delivers", () => {
  const config = defaults()
  config.events.complete.notification = false
  expect(deliversAny(config, "complete")).toBe(true)
})

test("a custom sound file makes an event without a bundled sound deliver", () => {
  const config = defaults()
  config.sounds.session_started = bundledWav
  expect(deliversAny(config, "session_started")).toBe(true)
})
