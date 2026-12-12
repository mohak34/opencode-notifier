import type { Plugin } from "@opencode/plugin/tui"
import { captureStartupWindowId } from "./focus"
import { disposeLinuxNotifications } from "./notify"
import { createV2Notifier } from "./v2"
import { createTerminalClients } from "./terminal-clients"
import { TOGGLE_COMMAND, toggleNotifications } from "./state"
import type { ToggleResult } from "./state"

const setup: Plugin.Definition["setup"] = async (ctx) => {
  let location = ctx.location ?? ctx.data.location.default()
  await captureStartupWindowId()
  const clients = createTerminalClients(() => {
    let sessions: string[] | null = null
    try {
      const route = ctx.ui?.router?.current?.()
      const tabs = ctx.ui?.tabs?.list?.()
      if (tabs) sessions = tabs.map(tab => tab.sessionID)
      if (route?.type === "session") {
        // A child route also owns its family, so publish its root alongside it.
        (sessions ??= []).push(route.sessionID)
        sessions.push(ctx.data.session.root(route.sessionID) || route.sessionID)
      }
    } catch {}
    return { location: ctx.location ?? ctx.data.location.default(), sessions }
  }, sessionID => ctx.data.session.root(sessionID))
  await clients.refresh()
  const hooks = {
    claim: clients.claim,
    focusSession(sessionID: string) {
      if (disposed) return
      let root = sessionID
      try { root = ctx.data.session.root(sessionID) || sessionID } catch {}
      if (!ctx.ui?.tabs?.focus?.(root) || root !== sessionID) ctx.ui?.router?.navigate?.({ type: "session", sessionID })
    },
  }
  let notifier = createV2Notifier(ctx.client, location, "terminal", hooks)
  let disposed = false
  try {
    ctx.keymap?.layer?.(() => ({
      mode: "global",
      commands: [{
        id: TOGGLE_COMMAND.id,
        title: TOGGLE_COMMAND.title,
        description: TOGGLE_COMMAND.description,
        group: TOGGLE_COMMAND.group,
        palette: true,
        slash: { name: TOGGLE_COMMAND.slash },
        run() {
          const { message, variant } = toggleNotifications()
          try { ctx.ui?.toast?.show({ title: "opencode-notifier", message, variant }) } catch {}
        },
      }],
    }))
  } catch {}
  const stop = ctx.data.listen(({ details }) => {
    if (disposed) return
    void clients.refresh()
    const current = ctx.location ?? ctx.data.location.default()
    if (current.directory !== location.directory || current.workspaceID !== location.workspaceID) {
      notifier.dispose()
      location = current
      notifier = createV2Notifier(ctx.client, location, "terminal", hooks)
    }
    void notifier.event(details)
  })
  void notifier.connected().catch(() => undefined)
  return () => {
    disposed = true
    clients.dispose()
    disposeLinuxNotifications()
    stop()
    notifier.dispose()
  }
}

type V1Toast = { title?: string; message: string; variant?: ToggleResult["variant"] }

// The slice of the OpenCode 1 TUI API the toggle uses. Releases before keymap.registerLayer only
// have the deprecated api.command, so both are optional.
interface V1Api {
  keymap?: {
    registerLayer?(layer: {
      commands: { namespace: string; name: string; title: string; desc: string; category: string; slashName: string; run(): void }[]
    }): () => void
  }
  command?: {
    register(commands: () => { value: string; title: string; description: string; category: string; slash: { name: string }; onSelect(): void }[]): () => void
  }
  ui?: { toast?(toast: V1Toast): void }
  lifecycle?: { onDispose?(dispose: () => void): void }
}

// V1 delivers from its server entrypoint. Its TUI only adds the /notify toggle.
async function v1(api: V1Api) {
  try {
    const run = () => {
      const { message, variant } = toggleNotifications()
      try { api.ui?.toast?.({ title: "opencode-notifier", message, variant }) } catch {}
    }
    const { id, slash, title, description, group } = TOGGLE_COMMAND
    const off = api.keymap?.registerLayer
      ? api.keymap.registerLayer({ commands: [{ namespace: "palette", name: id, title, desc: description, category: group, slashName: slash, run }] })
      : api.command?.register(() => [{ value: id, title, description, category: group, slash: { name: slash }, onSelect: run }])
    if (off) api.lifecycle?.onDispose?.(off)
  } catch {}
}

export default {
  id: "opencode-notifier",
  tui: v1,
  setup,
}
