import { basename } from "path"
import { loadConfig } from "./config"
import type { EventType, NotifierConfig } from "./config"
import { claimDelivery } from "./claim"
import { isMuted } from "./mute"
import { deliversAny, extractAgentNameFromSessionTitle, handleEvent, shouldResolveSessionContextForEvent } from "./delivery"
import { debugFocusState as debug } from "./focus"
import { shouldSuppressPermissionAlert, prunePermissionAlertState } from "./permission-dedupe"
import { recordNotifierEventToClaudeMem } from "./claude-mem"

// Allow immediate auto-approval to settle before checking the pending list.
export const PERMISSION_PENDING_GRACE_MS = 300
const IDLE_COMPLETE_DELAY_MS = 350
// OpenCode resumes a parent with its children's results right after the last one stops. 2 s leaves
// room for the parent's busy event while still alerting soon for a parent that never resumes.
export const CHILDREN_SETTLE_MS = 2000

export interface SessionInfo {
  // A failed lookup must never turn a deleted child into a parent.
  isChild: boolean | null
  title: string | null
  agentName?: string | null
  // Selected primary agent of a top-level session. V1 omits it.
  agent?: string | null
}

export interface SessionAccess {
  info(sessionID: string): Promise<SessionInfo>
  elapsed(sessionID: string, now: number): Promise<number | null>
  permissionPending(sessionID: string | null, permissionID: string): Promise<boolean>
}

export type Delivery = "all" | "terminal" | "command"

export interface DeliveryHooks {
  // valid() is checked right before the claim is recorded, so a canceled alert leaves its key free for a retry.
  claim?: (key: string, sessionID: string | null, valid: () => boolean) => Promise<boolean>
  focusSession?: (sessionID: string) => void
  claudeMemFetch?: typeof globalThis.fetch
}

// key identifies the host event behind an alert. Terminals on one machine share it, so only one delivers.
interface NotifyOptions {
  title?: string | null
  now?: number
  key?: string
  // Checked after lookups and again around the claim. False skips the alert. Must not change state.
  valid?: () => boolean
  // Runs once the alert passed every check and is about to be delivered.
  commit?: () => void
}

// Each host instance owns its timers and session state. The adapters only translate API data.
export function createNotifier(access: SessionAccess, directory: string, delivery: Delivery = "all", hooks: DeliveryHooks = {}) {
  const children = new Set<string>()
  const sequences = new Map<string, number>()
  const errors = new Set<string>()
  const touched = new Map<string, number>()
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const parents = new Map<string, string>()
  const running = new Set<string>()
  // timer drops the alert at deferredCompleteTimeout; grace runs while no descendant is running. The
  // entry stays until delivery, so dropping it or clearing grace cancels an alert already in flight.
  const pending = new Map<string, {
    event: EventType
    title: string | null
    key?: string
    timer: ReturnType<typeof setTimeout>
    grace?: ReturnType<typeof setTimeout>
  }>()
  let disposed = false

  function config(): NotifierConfig {
    const value = loadConfig()
    if (delivery === "all") return value
    const local = structuredClone(value)
    if (delivery === "command") {
      local.suppressWhenFocused = false
      for (const event of Object.values(local.events)) {
        event.notification = false
        event.sound = false
        event.bell = false
      }
    } else {
      local.command.enabled = false
    }
    return local
  }

  function invalidate(sessionID: string): number {
    touched.set(sessionID, Date.now())
    const sequence = (sequences.get(sessionID) ?? 0) + 1
    sequences.set(sessionID, sequence)
    clearTimeout(idleTimers.get(sessionID))
    idleTimers.delete(sessionID)
    drop(sessionID)
    return sequence
  }

  function drop(sessionID: string) {
    const deferred = pending.get(sessionID)
    if (!deferred) return
    clearTimeout(deferred.timer)
    clearTimeout(deferred.grace)
    pending.delete(sessionID)
  }

  async function notify(event: EventType, sessionID: string | null = null, { title, now = Date.now(), key, valid = () => true, commit }: NotifyOptions = {}) {
    if (disposed) return
    // The `/notify` switch mutes every channel. A dropped alert still commits, so deferred state clears.
    if (isMuted()) {
      debug(`${event}: notifications turned off with /notify, skipping`)
      if (valid()) commit?.()
      return
    }
    const current = config()
    const runCommand =
      delivery !== "command" ||
      (current.command.enabled && Boolean(current.command.path) && current.events[event].command)
    const runClaudeMem =
      delivery !== "terminal" &&
      current.claudeMem.enabled &&
      current.claudeMem.allowSave &&
      current.claudeMem.events.includes(event)
    // Do not count a server event that has neither a command nor an enabled Claude-Mem hook to run.
    if (!runCommand && !runClaudeMem) return
    const lifecycleEvent = event === "session_started" || event === "user_message"
    let elapsed: number | null = null
    if (
      !lifecycleEvent &&
      sessionID &&
      (runClaudeMem || current.minDuration > 0 || (current.command.enabled && (current.command.minDuration ?? 0) > 0))
    ) {
      elapsed = await access.elapsed(sessionID, now)
    }
    let sessionTitle = title ?? null
    let agentName: string | null = null
    if (
      sessionID &&
      ((!sessionTitle && current.showSessionTitle) || (runCommand && shouldResolveSessionContextForEvent(current, event)))
    ) {
      const info = await access.info(sessionID)
      sessionTitle ??= info.title
      agentName = info.agentName ?? null
    }
    if (disposed || !valid()) return
    if (key && delivery === "terminal") {
      if (!deliversAny(current, event)) {
        debug(`${event}: no channel enabled in this terminal, leaving the event to other terminals`)
        return
      }
      const identity = `${directory}\0${key}`
      if (!(hooks.claim ? await hooks.claim(identity, sessionID, () => !disposed && valid()) : claimDelivery(identity))) return
    }
    if (disposed || !valid()) return
    commit?.()
    const project = directory ? (current.showFullPath ? directory : basename(directory)) : null
    const resolvedAgentName = agentName ?? extractAgentNameFromSessionTitle(sessionTitle)
    if (runClaudeMem) {
      void recordNotifierEventToClaudeMem(
        current,
        {
          event,
          projectName: project,
          elapsedSeconds: elapsed,
          sessionTitle: current.showSessionTitle ? sessionTitle : null,
          sessionID,
          agentName: resolvedAgentName,
          directory,
        },
        hooks.claudeMemFetch,
      ).catch(() => undefined)
    }
    if (runCommand) {
      await handleEvent(current, event, project, elapsed, sessionTitle, sessionID, resolvedAgentName, hooks.focusSession)
    }
  }

  function track(sessionID: string, parentID?: string | null) {
    touched.set(sessionID, Date.now())
    if (parentID) {
      children.add(sessionID)
      parents.set(sessionID, parentID)
      // A session can be running before its parent is known.
      holdGrace()
    }
  }

  function hasRunningChildren(parentID: string): boolean {
    for (const id of running) {
      const seen = new Set<string>([id])
      let ancestor = parents.get(id)
      while (ancestor && !seen.has(ancestor)) {
        if (ancestor === parentID) return true
        seen.add(ancestor)
        ancestor = parents.get(ancestor)
      }
    }
    return false
  }

  // A parent whose descendants all stopped alerts after a grace, unless it resumes first. Its next
  // busy drops the alert and its next idle decides again.
  function startGrace() {
    for (const [id, deferred] of pending) {
      if (deferred.grace || hasRunningChildren(id)) continue
      const grace = setTimeout(() => {
        const valid = () => pending.get(id) === deferred && deferred.grace === grace
        void notify(deferred.event, id, { title: deferred.title, key: deferred.key, valid, commit: () => drop(id) }).catch(() => undefined)
      }, CHILDREN_SETTLE_MS)
      grace.unref()
      deferred.grace = grace
    }
  }

  // A descendant that starts during grace holds the alert until it stops again.
  function holdGrace() {
    for (const [id, deferred] of pending) {
      if (!deferred.grace || !hasRunningChildren(id)) continue
      clearTimeout(deferred.grace)
      deferred.grace = undefined
    }
  }

  // V2 has no plan-exit tool. A top-level session on the Plan agent reports a plan-ready event when its run ends.
  function completionEvent(info: SessionInfo): EventType {
    if (info.isChild) return "subagent_complete"
    return info.agent === "plan" ? "plan_exit" : "complete"
  }

  async function complete(sessionID: string, sequence: number, now: number, key?: string) {
    if (disposed || sequences.get(sessionID) !== sequence) return
    if (errors.delete(sessionID)) return
    if (children.has(sessionID)) {
      await notify("subagent_complete", sessionID, { now, key })
      return
    }
    const info = await access.info(sessionID)
    if (disposed || sequences.get(sessionID) !== sequence || errors.delete(sessionID)) return
    if (info.isChild === null) return
    if (info.isChild) children.add(sessionID)
    const current = config()
    const event = completionEvent(info)
    if (!info.isChild && current.deferCompleteUntilChildrenIdle && hasRunningChildren(sessionID)) {
      if (!deliversAny(current, event)) return
      // Expiry drops the pending alert; it must not claim completion while work is still active.
      const timer = setTimeout(() => drop(sessionID), current.deferredCompleteTimeout)
      timer.unref()
      pending.set(sessionID, { event, title: info.title, key, timer })
      return
    }
    await notify(event, sessionID, { title: info.title, now, key })
  }

  // Bound tombstones and run state without discarding a live lookup or pending idle.
  const cleanup = setInterval(() => {
    const cutoff = Date.now() - 5 * 60_000
    prunePermissionAlertState(cutoff)
    for (const [id, lastSeen] of touched) {
      if (lastSeen >= cutoff || idleTimers.has(id) || running.has(id) || pending.has(id) || hasRunningChildren(id)) continue
      touched.delete(id)
      children.delete(id)
      sequences.delete(id)
      errors.delete(id)
      parents.delete(id)
    }
  }, 5 * 60_000)
  cleanup.unref()

  return {
    notify,
    track,
    async created(id: string | null, parentID: string | null, title: string | null, key?: string) {
      if (id) track(id, parentID)
      if (id && parentID) {
        running.add(id)
        holdGrace()
      }
      if (!parentID) await notify("session_started", id, { title, key })
    },
    busy(id: string) {
      invalidate(id)
      errors.delete(id)
      running.add(id)
      holdGrace()
    },
    async idle(id: string | null, immediate = true, key?: string) {
      if (disposed) return
      if (!id) return notify("complete")
      // Its busy would have dropped the alert, so this is a repeated idle. Keep the current wait.
      if (pending.has(id)) return
      const sequence = invalidate(id)
      running.delete(id)
      const now = Date.now()
      if (immediate) {
        await complete(id, sequence, now, key)
        startGrace()
        return
      }
      idleTimers.set(id, setTimeout(() => {
        idleTimers.delete(id)
        void complete(id, sequence, now, key).then(startGrace).catch(() => undefined)
      }, IDLE_COMPLETE_DELAY_MS))
    },
    stopped(id: string) {
      invalidate(id)
      running.delete(id)
      startGrace()
    },
    async failed(id: string | null, event: "error" | "user_cancelled", key?: string) {
      if (id) {
        invalidate(id)
        errors.add(id)
        running.delete(id)
      }
      await notify(event, id, { key })
      startGrace()
    },
    async permission(id: string | null, requestID: string | null, legacyHook = false, key?: string) {
      if (requestID) {
        await new Promise(resolve => setTimeout(resolve, PERMISSION_PENDING_GRACE_MS))
        if (disposed || !(await access.permissionPending(id, requestID))) return
      }
      if (disposed) return
      // V1 has two permission sources. V2 adapters dedupe by request identity.
      if (legacyHook && shouldSuppressPermissionAlert(id)) return
      await notify("permission", id, { key })
    },
    async userMessage(id: string | null, verifyParent = false, key?: string) {
      if (id && children.has(id)) return
      if (id && verifyParent) {
        const info = await access.info(id)
        if (info.isChild !== false) return
      }
      await notify("user_message", id, { key })
    },
    dispose() {
      disposed = true
      clearInterval(cleanup)
      for (const timer of idleTimers.values()) clearTimeout(timer)
      idleTimers.clear()
      children.clear()
      sequences.clear()
      errors.clear()
      touched.clear()
      for (const id of [...pending.keys()]) drop(id)
      parents.clear()
      running.clear()
    },
  }
}
