import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from "bun:test"
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from "fs"
import { join } from "path"
import { homedir } from "os"

const testConfigDir = join(homedir(), ".config", "opencode-test")
const testConfigPath = join(testConfigDir, "opencode-notifier.json")

function setTestEnv() {
  process.env.OPENCODE_NOTIFIER_CONFIG_PATH = testConfigPath
}

function unsetTestEnv() {
  delete process.env.OPENCODE_NOTIFIER_CONFIG_PATH
}

function cleanupTestConfig() {
  if (existsSync(testConfigPath)) {
    rmSync(testConfigPath, { force: true })
  }
  if (existsSync(testConfigDir)) {
    rmSync(testConfigDir, { recursive: true, force: true })
  }
}

describe("Config", () => {
  beforeAll(() => {
    setTestEnv()
    mkdirSync(testConfigDir, { recursive: true })
  })

  afterAll(() => {
    unsetTestEnv()
    cleanupTestConfig()
  })

  beforeEach(() => {
    cleanupTestConfig()
    mkdirSync(testConfigDir, { recursive: true })
  })

  afterEach(() => {
    cleanupTestConfig()
  })

  test("loadConfig returns default config when no config file exists", async () => {
    const { loadConfig } = await import("./config")
    const config = loadConfig()
    
    expect(config.sound).toBe(true)
    expect(config.notification).toBe(true)
    expect(config.bell).toBe(false)
    expect(config.timeout).toBe(5)
    expect(config.notificationTitle).toBeNull()
    expect(config.showProjectName).toBe(true)
    expect(config.showIcon).toBe(true)
    expect(config.notificationSystem).toBe("osascript")
  })

  test("click commands default off and validate executable arguments", async () => {
    const { loadConfig } = await import("./config")
    expect(loadConfig().onClickCommand.enabled).toBe(false)
    expect(loadConfig().focusOnClick).toBe(true)
    writeFileSync(testConfigPath, JSON.stringify({
      focusOnClick: false,
      onClickCommand: { enabled: true, path: "/script", args: ["{sessionID}", 42, null] },
    }))
    expect(loadConfig().focusOnClick).toBe(false)
    expect(loadConfig().onClickCommand).toMatchObject({ enabled: true, path: "/script", args: ["{sessionID}"] })
    writeFileSync(testConfigPath, JSON.stringify({ focusOnClick: "false", onClickCommand: { enabled: "true", path: 42, args: false } }))
    expect(loadConfig().focusOnClick).toBe(true)
    expect(loadConfig().onClickCommand).toMatchObject({ enabled: false, path: "", args: undefined })
  })

  test("loadConfig parses existing config file", async () => {
    const testConfig = {
      sound: false,
      notification: true,
      bell: true,
      timeout: 10,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))
    
    const { loadConfig } = await import("./config")
    const config = loadConfig()
    
    expect(config.sound).toBe(false)
    expect(config.notification).toBe(true)
    expect(config.bell).toBe(true)
    expect(config.timeout).toBe(10)
  })

  test("loadConfig handles missing optional fields with defaults", async () => {
    const testConfig = {
      sound: false,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))
    
    const { loadConfig } = await import("./config")
    const config = loadConfig()
    
    expect(config.sound).toBe(false)
    expect(config.notification).toBe(true) // default
    expect(config.timeout).toBe(5) // default
  })

  test("loadConfig accepts a title template and falls back for invalid values", async () => {
    const { loadConfig } = await import("./config")
    writeFileSync(testConfigPath, JSON.stringify({ notificationTitle: "{projectName}: {sessionTitle}" }))
    expect(loadConfig().notificationTitle).toBe("{projectName}: {sessionTitle}")

    for (const notificationTitle of ["", "  ", 42, null]) {
      writeFileSync(testConfigPath, JSON.stringify({ notificationTitle }))
      expect(loadConfig().notificationTitle).toBeNull()
    }
  })

  test("loadConfig handles invalid JSON gracefully", async () => {
    writeFileSync(testConfigPath, "invalid json{")
    
    const { loadConfig } = await import("./config")
    const config = loadConfig()
    
    expect(config.sound).toBe(true) // default
    expect(config.notification).toBe(true) // default
  })

  test("loadConfig logs why it ignored an invalid file when debugging", async () => {
    writeFileSync(testConfigPath, "{ \"sound\": false, }")
    const { loadConfig } = await import("./config")
    const original = console.error
    const lines: string[] = []
    console.error = (...args: unknown[]) => { lines.push(args.join(" ")) }
    process.env.OPENCODE_NOTIFIER_DEBUG = "1"
    try {
      expect(loadConfig().sound).toBe(true)
    } finally {
      delete process.env.OPENCODE_NOTIFIER_DEBUG
      console.error = original
    }
    expect(lines.some(line => line.includes("config: ignoring") && line.includes(testConfigPath) && line.endsWith("invalid JSON"))).toBe(true)
  })

  test("loadConfig parses event-specific config", async () => {
    const testConfig = {
      sound: true,
      events: {
        complete: { sound: false, notification: true },
        error: { sound: true, notification: false, bell: true },
      },
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))
    
    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled, isEventBellEnabled } = await import("./config")
    const config = loadConfig()
    
    expect(isEventSoundEnabled(config, "complete")).toBe(false)
    expect(isEventNotificationEnabled(config, "complete")).toBe(true)
    expect(isEventSoundEnabled(config, "error")).toBe(true)
    expect(isEventNotificationEnabled(config, "error")).toBe(false)
    expect(isEventBellEnabled(config, "error")).toBe(true)
  })

  test("loadConfig keeps bell disabled for boolean event shorthand", async () => {
    const testConfig = {
      events: {
        complete: true,
      },
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig, isEventBellEnabled } = await import("./config")
    const config = loadConfig()

    expect(isEventBellEnabled(config, "complete")).toBe(false)
  })

  test("loadConfig inherits bell from global config", async () => {
    const testConfig = {
      bell: true,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig, isEventBellEnabled } = await import("./config")
    const config = loadConfig()

    expect(isEventBellEnabled(config, "permission")).toBe(true)
    expect(isEventBellEnabled(config, "complete")).toBe(true)
  })

  test("loadConfig defaults user_cancelled to silent", async () => {
    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled } = await import("./config")
    const config = loadConfig()

    expect(isEventSoundEnabled(config, "user_cancelled")).toBe(false)
    expect(isEventNotificationEnabled(config, "user_cancelled")).toBe(false)
    expect(config.messages.user_cancelled).toBe("Session was cancelled by user: {sessionTitle}")
    expect(isEventSoundEnabled(config, "plan_exit")).toBe(true)
    expect(isEventNotificationEnabled(config, "plan_exit")).toBe(true)
    expect(config.messages.plan_exit).toBe("Plan ready for review: {sessionTitle}")
  })

  test("loadConfig parses plan_exit event config from file", async () => {
    const testConfig = {
      events: {
        plan_exit: { sound: false, notification: true, command: false },
      },
      messages: {
        plan_exit: "Plan is ready",
      },
      sounds: {
        plan_exit: "/tmp/plan.wav",
      },
      volumes: {
        plan_exit: 0.35,
      },
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled, getMessage, getSoundPath, getSoundVolume } = await import("./config")
    const config = loadConfig()

    expect(isEventSoundEnabled(config, "plan_exit")).toBe(false)
    expect(isEventNotificationEnabled(config, "plan_exit")).toBe(true)
    expect(getMessage(config, "plan_exit")).toBe("Plan is ready")
    expect(getSoundPath(config, "plan_exit")).toBe("/tmp/plan.wav")
    expect(getSoundVolume(config, "plan_exit")).toBe(0.35)
  })

  test("plan_exit uses a custom complete sound until it has its own", async () => {
    const { loadConfig, getSoundPath } = await import("./config")

    writeFileSync(testConfigPath, JSON.stringify({ sounds: { complete: "/tmp/done.wav", plan_exit: null } }))
    expect(getSoundPath(loadConfig(), "plan_exit")).toBe("/tmp/done.wav")

    writeFileSync(testConfigPath, JSON.stringify({ sounds: { complete: "/tmp/done.wav", plan_exit: "/tmp/plan.wav" } }))
    expect(getSoundPath(loadConfig(), "plan_exit")).toBe("/tmp/plan.wav")
  })

  test("loadConfig defaults new high-frequency events to sound only", async () => {
    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled } = await import("./config")
    const config = loadConfig()

    expect(isEventSoundEnabled(config, "session_started")).toBe(true)
    expect(isEventNotificationEnabled(config, "session_started")).toBe(false)
    expect(isEventSoundEnabled(config, "user_message")).toBe(true)
    expect(isEventNotificationEnabled(config, "user_message")).toBe(false)
    expect(isEventSoundEnabled(config, "client_connected")).toBe(true)
    expect(isEventNotificationEnabled(config, "client_connected")).toBe(false)
  })

  test("loadConfig parses new events config from file", async () => {
    const testConfig = {
      events: {
        session_started: { sound: false, notification: true, command: false },
        user_message: { sound: false, notification: false, command: false },
        client_connected: { sound: true, notification: true, command: true },
      },
      messages: {
        session_started: "Started",
        user_message: "User spoke",
        client_connected: "Connected",
      },
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled, getMessage } = await import("./config")
    const config = loadConfig()

    expect(isEventSoundEnabled(config, "session_started")).toBe(false)
    expect(isEventNotificationEnabled(config, "session_started")).toBe(true)
    expect(isEventSoundEnabled(config, "user_message")).toBe(false)
    expect(isEventNotificationEnabled(config, "user_message")).toBe(false)
    expect(isEventSoundEnabled(config, "client_connected")).toBe(true)
    expect(isEventNotificationEnabled(config, "client_connected")).toBe(true)
    expect(getMessage(config, "session_started")).toBe("Started")
    expect(getMessage(config, "user_message")).toBe("User spoke")
    expect(getMessage(config, "client_connected")).toBe("Connected")
  })

  test("loadConfig parses user_cancelled event config from file", async () => {
    const testConfig = {
      events: {
        user_cancelled: { sound: true, notification: true },
      },
      messages: {
        user_cancelled: "Cancelled: {sessionTitle}",
      },
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled } = await import("./config")
    const config = loadConfig()

    expect(isEventSoundEnabled(config, "user_cancelled")).toBe(true)
    expect(isEventNotificationEnabled(config, "user_cancelled")).toBe(true)
    expect(config.messages.user_cancelled).toBe("Cancelled: {sessionTitle}")
  })

  test("loadConfig keeps user_cancelled silent when global sound/notification are set", async () => {
    const testConfig = {
      sound: true,
      notification: true,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig, isEventSoundEnabled, isEventNotificationEnabled } = await import("./config")
    const config = loadConfig()

    expect(isEventSoundEnabled(config, "user_cancelled")).toBe(false)
    expect(isEventNotificationEnabled(config, "user_cancelled")).toBe(false)
  })

  test("loadConfig defaults suppressWhenFocused to true", async () => {
    const { loadConfig } = await import("./config")
    const config = loadConfig()

    expect(config.suppressWhenFocused).toBe(true)
  })

  test("loadConfig parses suppressWhenFocused from config file", async () => {
    const testConfig = {
      suppressWhenFocused: false,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig } = await import("./config")
    const config = loadConfig()

    expect(config.suppressWhenFocused).toBe(false)
  })

  test("loadConfig keeps known channels from a suppressWhenFocused list", async () => {
    writeFileSync(testConfigPath, JSON.stringify({ suppressWhenFocused: ["notification", "popup", "bell", 1] }))

    const { loadConfig } = await import("./config")

    expect(loadConfig().suppressWhenFocused).toEqual(["notification", "bell"])
  })

  test("loadConfig defaults an invalid suppressWhenFocused to true", async () => {
    writeFileSync(testConfigPath, JSON.stringify({ suppressWhenFocused: "sound" }))

    const { loadConfig } = await import("./config")

    expect(loadConfig().suppressWhenFocused).toBe(true)
  })

  test("loadConfig defaults minDuration to 0", async () => {
    const { loadConfig } = await import("./config")
    const config = loadConfig()

    expect(config.minDuration).toBe(0)
  })

  test("loadConfig parses minDuration from config file", async () => {
    const testConfig = {
      minDuration: 10,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig } = await import("./config")
    const config = loadConfig()

    expect(config.minDuration).toBe(10)
  })

  test("loadConfig rejects negative minDuration", async () => {
    const testConfig = {
      minDuration: -5,
    }
    writeFileSync(testConfigPath, JSON.stringify(testConfig))

    const { loadConfig } = await import("./config")
    const config = loadConfig()

    expect(config.minDuration).toBe(0)
  })

  test("loadConfig defaults the Windows toast scenario to default", async () => {
    const { loadConfig } = await import("./config")

    expect(loadConfig().windows).toEqual({ appID: "opencode", scenario: "default" })
  })

  test("loadConfig parses the reminder Windows toast scenario", async () => {
    writeFileSync(testConfigPath, JSON.stringify({ windows: { appID: "my-app", scenario: "reminder" } }))

    const { loadConfig } = await import("./config")

    expect(loadConfig().windows).toEqual({ appID: "my-app", scenario: "reminder" })
  })

  test("loadConfig falls back for an unknown Windows toast scenario", async () => {
    writeFileSync(testConfigPath, JSON.stringify({ windows: { scenario: "alarm" } }))

    const { loadConfig } = await import("./config")

    expect(loadConfig().windows.scenario).toBe("default")
  })

  test("interpolateMessage substitutes {timestamp} placeholder", async () => {
    const { interpolateMessage } = await import("./config")
    const result = interpolateMessage("Event at {timestamp}", { timestamp: "14:30:05" })

    expect(result).toBe("Event at 14:30:05")
  })

  test("interpolateMessage substitutes {turn} placeholder", async () => {
    const { interpolateMessage } = await import("./config")
    const result = interpolateMessage("Question {turn}: {sessionTitle}", { sessionTitle: "Fix bug", turn: 3 })

    expect(result).toBe("Question 3: Fix bug")
  })

  test("interpolateMessage substitutes {agentName} placeholder", async () => {
    const { interpolateMessage } = await import("./config")
    const result = interpolateMessage("Subagent: {agentName}", { agentName: "builder" })

    expect(result).toBe("Subagent: builder")
  })

  test("interpolateMessage handles empty {agentName}", async () => {
    const { interpolateMessage } = await import("./config")
    const result = interpolateMessage("Subagent: {agentName}", {})

    expect(result).toBe("Subagent")
  })

  test("interpolateMessage cleans up empty {timestamp} and {turn}", async () => {
    const { interpolateMessage } = await import("./config")
    const result = interpolateMessage("Event {turn} at {timestamp}", {})

    expect(result).toBe("Event at")
  })

  test("getStatePath returns path next to config file", async () => {
    const { getStatePath } = await import("./config")
    const statePath = getStatePath()

    expect(statePath).toEndWith("opencode-notifier-state.json")
  })

  test("loadConfig defaults claudeMem off and parses opt-in settings", async () => {
    const { loadConfig } = await import("./config")
    const defaults = loadConfig()
    expect(defaults.claudeMem).toEqual({
      enabled: false,
      workerUrl: "http://127.0.0.1:37777",
      project: null,
      token: null,
      allowRemote: false,
      allowSave: false,
      events: ["complete", "error", "plan_exit"],
      timeoutMs: 2500,
    })

    writeFileSync(testConfigPath, JSON.stringify({
      claudeMem: {
        enabled: true,
        allowSave: true,
        project: "my-proj",
        events: ["complete", "not_an_event", "error"],
        timeoutMs: 4000,
      },
    }))
    const parsed = loadConfig()
    expect(parsed.claudeMem.enabled).toBe(true)
    expect(parsed.claudeMem.allowSave).toBe(true)
    expect(parsed.claudeMem.allowRemote).toBe(false)
    expect(parsed.claudeMem.project).toBe("my-proj")
    expect(parsed.claudeMem.events).toEqual(["complete", "error"])
    expect(parsed.claudeMem.timeoutMs).toBe(4000)
  })
})
