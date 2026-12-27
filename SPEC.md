# Behavior spec

What the plugin promises. The README explains every option; this file says how the parts must behave together. When intended behavior changes, change this file in the same commit.

## Hosts

One package serves two hosts. Users add the same package name; nothing selects a version.

| | OpenCode 1 | OpenCode 2 |
|---|---|---|
| Config key in `opencode.json` | `plugin` | `plugins` |
| Entry | default export `server` (`src/index.ts`) | default export `setup` (`src/v2.ts`) plus `./tui` (`src/tui.ts`) |
| Sound, popup, bell, focus | server plugin | terminal component |
| Event commands | server plugin, subject to focus suppression | server, once per event, even with no terminal open, not subject to focus |
| Click commands | server plugin | terminal component |
| `/notify` toggle | terminal (`./tui`) | terminal component |

On V2 one server can feed several clients. Each client and the server plugin handle only events for sessions in their own directory and workspace, taken from the event's location or, when it has none, from the session. If the session lookup fails, the event is delivered.

## Events

| Event | Fires when | Default channels |
|---|---|---|
| `permission` | a tool needs approval | sound, popup |
| `complete` | a top-level session goes idle after work | sound, popup |
| `subagent_complete` | a child session finishes | none |
| `error` | a session fails | sound, popup |
| `user_cancelled` | the user aborts (ESC) | none |
| `question` | the question tool opens | sound, popup |
| `plan_exit` | the V1 plan-exit tool runs, or a V2 session using the Plan agent finishes a run | sound, popup |
| `session_started` | a new top-level session is created | none |
| `user_message` | the user submits a message in a top-level session | none |
| `client_connected` | best effort, on plugin or terminal start | none |

`command` is on for every event by default but only runs when `command.enabled` is true. `bell` is off by default.

Only `permission`, `complete`, `error`, `question` and `subagent_complete` ship a sound file; `plan_exit` reuses the `complete` sound, including a custom `sounds.complete`, unless `sounds.plan_exit` is set. `session_started`, `user_message` and `client_connected` have no sound file but keep `sound` on by default, so setting a custom file under `sounds` is enough to hear them. Until then they play nothing.

## Suppression

An event is delivered on a channel only if every check passes. The numbering groups the checks; it is not the order the code runs them in.

1. The event and channel are enabled in config, and `/notify` has not turned alerts off. Off means a file named `opencode-notifier-muted` exists next to the config, checked on every event; no file means on. It mutes every channel on every host that uses that config folder, and lasts until toggled back.
2. `complete`, `subagent_complete` and `plan_exit`: the session ran longer than `minDuration`.
3. `complete` with `deferCompleteUntilChildrenIdle`: a parent that goes idle with tracked child sessions running waits for them, at most `deferredCompleteTimeout`. Once none run, it waits a further 2 seconds for the parent to resume. A parent run cancels the alert, and the parent's next idle decides again, so a parent that resumes within those 2 seconds alerts once, after its final turn. A parent that resumes later alerts early and again after its final turn. A child that starts during those 2 seconds restarts the wait when it stops. An expired wait drops the alert.
4. `permission`: the request is still pending after a 300 ms grace (auto-approved requests stay silent), and the same request has not already alerted.
5. OpenCode 2 terminals: eligible clients with the session's family open in a tab or current route take priority over unrelated clients in the same project/workspace. They publish temporary presence with a one-second heartbeat; dead processes and presence older than five seconds are ignored. Among open-session owners, only the first to claim the event delivers. A terminal whose config enables no channel for the event does not claim it; a sound at volume 0, or with no custom or bundled file, counts as off. Focus is checked after the claim, so a focused winner stays silent and other terminals do not alert. Without an owner, a client still claims after a brief grace. Unavailable UI state or registry fails open to the existing claim. Claims and presence live in a directory under the user's temp directory. If that directory is not a real directory owned by the user and closed to writes by others, or a claim cannot be written, every terminal delivers. The temp directory itself is trusted.
6. Focus: with `suppressWhenFocused`, skip when the OpenCode terminal (and its pane, under tmux, WezTerm or Zellij) is in front. `true` skips every channel; a list of channels skips only those. Unknown focus means not focused. On Linux over SSH (`SSH_CONNECTION` or `SSH_TTY` set, or a tmux session last attached from SSH) with no captured desktop window, tmux and Zellij pane state is not focus evidence.
7. Sound: at most one sound per second across all events.

## Guarantees

- No hook throws into or blocks the host. Failures are swallowed, and logged when `OPENCODE_NOTIFIER_DEBUG=1`.
- Focus detection fails open. On KDE, a valid `OPENCODE_NOTIFIER_WINDOW_ID` overrides the captured host window for both suppression and jump-back; numeric IDs and braced KWin UUIDs are accepted. Capture first resolves terminal/editor ancestors to their window, using the foreground window only to disambiguate multiple windows belonging to that host. Without host ancestry, focused-startup capture supports embedded launchers, rejecting a foreground app that conflicts with a known `TERM_PROGRAM`. Unknown or ambiguous targets keep notifications enabled and have no jump action. Capture does not modify the process environment, and failed activation never selects another terminal. V2 jump-back selects the event's session in the delivering terminal's UI before activating its host window. V1 activates the host window only.
- On WSL in Windows Terminal (`WT_SESSION` set), capture the foreground Windows Terminal window at startup, or the sole terminal window if unambiguous. Suppress only while the captured window and process still exist and that window is foreground, subject to existing pane checks. Never recapture at event time or use Windows focus for an SSH client. Unknown targets and failed queries deliver alerts. Queries are asynchronous and bounded to five seconds. This is window-level detection; Windows Terminal tabs are not distinguished. V1 and V2 terminal delivery share this check; V2 server commands remain independent of focus.
- A missing or invalid config file means defaults. With `OPENCODE_NOTIFIER_DEBUG=1`, an invalid file logs why it was ignored. Config path: `OPENCODE_NOTIFIER_CONFIG_PATH`, else `~/.config/opencode/opencode-notifier.json`.
- Unset new options reproduce the previous release's behavior.
- Optional `claudeMem` integration stays disabled by default (`enabled: false`, `allowSave: false`, `allowRemote: false`) and runs non-blockingly on OpenCode 1 and OpenCode 2 server delivery (`delivery !== "terminal"`) only when explicitly configured with a non-empty `project`.
- A volume of `0` skips playback on every platform.

## Linux notification actions

Actionable popups are sent and handled on one persistent session D-Bus connection. Delivery resolves when `Notify` returns the notification ID. Popup expiry is requested with `timeout`; it is not a sender or handler deadline. Handlers are removed on `NotificationClosed`, after one activation, when replaced, or when the host disposes the plugin. Replacements route clicks to the newest handler. Daemon restarts clear IDs and handlers. The connection does not keep an exiting host alive. To bound retained handlers, the oldest popup is explicitly closed before exceeding 128 handlers. Calls time out after two seconds; failed delivery falls back to a plain popup without actions.

## Windows reminder notifications

`windows.scenario: "reminder"` sends the popup through Windows PowerShell and the WinRT toast API. Windows silently drops reminder toasts for an unregistered AppUserModelID, so when the configured `windows.appID` has no display name under `HKCU\Software\Classes\AppUserModelId`, the plugin registers it with the display name `OpenCode` and, when the icon path is one Windows can read, the icon. An ID that already has a display name is left unchanged. The plugin does not remove the key when the option is turned off. The toast carries `scenario="reminder"` plus a background dismiss action, which Windows requires before it honors the reminder scenario. The toast stays on screen until the user dismisses it. Reminder toasts have no activation callback, so `focusOnClick` and `onClickCommand` do not run for them. The PowerShell call is bounded to five seconds; when PowerShell is unavailable, the call fails, or it times out, delivery falls back to the regular transient toast. With the default scenario, PowerShell is not started and nothing is registered.

## Release tracks

`vX.Y.Z-beta.N` tags publish to npm `beta`, `vX.Y.Z` tags to `latest`. Same code, different version string. A stable release follows a confirmed beta.
