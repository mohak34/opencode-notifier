# opencode-notifier

OpenCode plugin that tells you when a session needs you: it plays a sound, shows a desktop popup, rings the terminal bell, or runs your own command. It fires when OpenCode asks for permission, finishes, hits an error, or asks a question. Works on macOS, Linux, and Windows.

## Quick Start

For OpenCode 1, add the package to `opencode.json`:

```json
{
  "plugin": ["@mohak34/opencode-notifier@latest"]
}
```

For OpenCode 2, use `plugins`:

```json
{
  "plugins": ["@mohak34/opencode-notifier@latest"]
}
```

Restart OpenCode. The same package works on both versions; it picks the right code on its own.

### OpenCode 2 delivery

OpenCode 2 splits the work in two:

- **The terminal** you run OpenCode in plays sounds, shows popups, rings the bell, and checks whether you are looking at it (focus detection).
- **The server** runs your custom `command`, once per event, even when no terminal is open.

If the server runs on another machine, put sound and popup settings in the config on your own computer, and `command` settings in the config on the server. Paths in `command` point at files on the server. Paths in `onClickCommand` point at files on the computer that shows the popup. Focus detection only affects the terminal's alerts, never server commands.

With several terminals open on one computer, only one of them alerts for each event, so you don't hear the same sound twice. A terminal that has the session open in a tab wins, even a background tab: if you're looking at that terminal, the alert is skipped there and no other terminal plays it. If none has it open, one terminal in the same project alerts after a short wait. Terminals on other computers each alert on their own. To coordinate, terminals write small private files to the temp folder listing the sessions they have open. If that fails, every terminal alerts.

`opencode run` and the Desktop and Web apps do not load the terminal part, so they get no sound, popup, or bell from this plugin. Server commands still run there. None of this changes OpenCode 1.

OpenCode 2 already includes a notification plugin. To avoid duplicate built-in alerts, add `"-opencode.notifications"` to the existing `plugins` list in `~/.config/opencode/cli.json`:

```json
{
  "plugins": ["*", "-opencode.notifications"]
}
```

Keep any other entries in that list. `"-opencode.notifications"` must come after entries that turn plugins on, such as `"*"` or `"opencode.*"`, because a later entry wins.

## What it does

Each kind of alert is an **event**. Each event can use four **channels**: `sound`, `notification` (the popup), `bell`, and `command`.

| Event | Fires when | On by default | Built-in sound |
| --- | --- | --- | --- |
| `permission` | OpenCode needs your approval to run a tool | sound, popup | yes |
| `complete` | your session finishes | sound, popup | yes |
| `error` | a session fails | sound, popup | yes |
| `question` | OpenCode asks you a question | sound, popup | yes |
| `subagent_complete` | a subagent (a child session the main session started) finishes | nothing | yes |
| `user_cancelled` | you press ESC to stop a session | nothing | no |
| `plan_exit` | a plan is ready for review | sound, popup | yes (same as `complete`) |
| `session_started` | you start a new main session (not a subagent) | nothing | no |
| `user_message` | you send a message in a main session | nothing | no |
| `client_connected` | OpenCode starts (best effort) | nothing | no |

Events without a built-in sound, except `user_cancelled`, have `sound` switched on already, so giving them a file under [Sounds](#sounds) is all it takes to hear them. `user_cancelled` also needs its sound turned on under [Events](#events).

`command` is on for every event, but it only runs once you set up [Custom commands](#custom-commands). The bell is off for every event.

A few rules keep alerts from piling up:

- **Permission grace.** A permission alert waits 300 ms. If the request was approved automatically in that time, nothing fires. Each request alerts at most once.
- **One sound per second.** Two events at the same moment (say permission and complete) play one sound, not two.
- **Same popup once.** The same popup text within one second shows once.
- **Focus.** By default no sound, popup, or bell fires while you are looking at the OpenCode terminal (on OpenCode 1, no command either). See [Focus detection](#focus-detection).

`plan_exit` fires when the plan-exit tool runs on OpenCode 1, or when a session using the Plan agent finishes a run on OpenCode 2. `client_connected` fires when the terminal starts (for sounds and popups) or when the server starts (for commands); it does not fire on every reconnect.

## Turn alerts off for a while

Type `/notify` in OpenCode to turn every alert off: sounds, popups, bells and commands. Run it again to turn them back on. It is also in the command palette as **Toggle notifications**. A toast says which way it went.

The switch covers every OpenCode window and server that uses the same config folder, and it stays off after a restart until you run `/notify` again. Turning alerts off creates an empty file, `opencode-notifier-muted`, next to your config file; deleting it also turns alerts back on. Your config file is never rewritten.

On OpenCode 1, `/notify` comes from the plugin's terminal part, which OpenCode 1 loads only from `tui.json`. Add the package there too, next to your `opencode.json` (usually `~/.config/opencode/tui.json`):

```json
{
  "plugin": ["@mohak34/opencode-notifier@latest"]
}
```

OpenCode 2 needs nothing extra. A server on another machine has its own config folder, so the switch does not reach it.

## Setup by platform

**macOS**: Nothing to do, works out of the box. Shows the Script Editor icon.

**Linux**: Should work if you already have a notification system setup. If not install libnotify:

```bash
sudo apt install libnotify-bin  # Ubuntu/Debian
sudo dnf install libnotify       # Fedora  
sudo pacman -S libnotify         # Arch
```

For sounds, you need one of: `paplay`, `aplay`, `mpv`, or `ffplay`

**Windows**: Works out of the box. But heads up:

- Only `.wav` files work (not mp3)
- Use full paths like `C:/Users/You/sounds/alert.wav` not `~/`

**WSL**: Set `customIconPath` to a file on the Windows filesystem to avoid icon-path translation issues. You can copy an icon from this repository's `logos` folder. Use a drive path (`C:\\...` or `/mnt/c/...`) with `windows.scenario: "reminder"`; other paths show the reminder without an icon.

The plugin also restores the execute bit on node-notifier's bundled snoreToast executable when it loads, so a fresh install or update does not need a manual `chmod +x`.

In `opencode-notifier.json` config:

```json
{
  "showIcon": true,
  "customIconPath": "C:\\Users\\YourName\\Documents\\opencode-logo-dark.png"
}
```

- If notifications are still not showing up, check out: [missing WSL notification](https://github.com/mikaelbr/node-notifier?tab=readme-ov-file#windows-and-wsl2)

## Config file

Create `~/.config/opencode/opencode-notifier.json`. You only need the settings you want to change; everything you leave out uses its default. To keep the file somewhere else, set `OPENCODE_NOTIFIER_CONFIG_PATH` to its full path.

If the file is not valid JSON (a missing comma, a trailing comma, a comment), the plugin ignores all of it and uses the defaults. If your settings seem to do nothing, check the file with a JSON validator, or start OpenCode 1 with `OPENCODE_NOTIFIER_DEBUG=1` to see the error (OpenCode 2's full-screen terminal hides it, see [Troubleshooting](#troubleshooting)).

This example shows every setting with its default value. Per-event channel switches are left out on purpose: leave them unset so each event follows the global `sound`, `notification`, and `bell`, apart from the exceptions listed under [Events](#events).

```json
{
  "sound": true,
  "notification": true,
  "bell": false,
  "timeout": 5,
  "notificationTitle": null,
  "showProjectName": true,
  "showFullPath": false,
  "showSessionTitle": false,
  "showIcon": true,
  "customIconPath": null,
  "suppressWhenFocused": true,
  "focusOnClick": true,
  "enableOnDesktop": false,
  "notificationSystem": "osascript",
  "suppressGhosttySound": false,
  "linux": {
    "grouping": false
  },
  "windows": {
    "appID": "opencode",
    "scenario": "default"
  },
  "minDuration": 0,
  "deferCompleteUntilChildrenIdle": false,
  "deferredCompleteTimeout": 900000,
  "command": {
    "enabled": false,
    "path": "",
    "minDuration": 0
  },
  "onClickCommand": {
    "enabled": false,
    "path": ""
  },
  "messages": {
    "permission": "Session needs permission: {sessionTitle}",
    "complete": "Session has finished: {sessionTitle}",
    "subagent_complete": "Subagent task completed: {sessionTitle}",
    "error": "Session encountered an error: {sessionTitle}",
    "question": "Session has a question: {sessionTitle}",
    "user_cancelled": "Session was cancelled by user: {sessionTitle}",
    "plan_exit": "Plan ready for review: {sessionTitle}",
    "session_started": "Session started: {sessionTitle}",
    "user_message": "User sent a message: {sessionTitle}",
    "client_connected": "OpenCode connected"
  },
  "sounds": {
    "permission": null,
    "complete": null,
    "subagent_complete": null,
    "error": null,
    "question": null,
    "user_cancelled": null,
    "plan_exit": null,
    "session_started": null,
    "user_message": null,
    "client_connected": null
  },
  "volumes": {
    "permission": 1,
    "complete": 1,
    "subagent_complete": 1,
    "error": 1,
    "question": 1,
    "user_cancelled": 1,
    "plan_exit": 1,
    "session_started": 1,
    "user_message": 1,
    "client_connected": 1
  }
}
```

## All options

### Global options

```json
{
  "sound": true,
  "notification": true,
  "bell": false,
  "timeout": 5,
  "notificationTitle": null,
  "showProjectName": true,
  "showFullPath": false,
  "showSessionTitle": false,
  "showIcon": true,
  "customIconPath": null,
  "suppressWhenFocused": true,
  "focusOnClick": true,
  "enableOnDesktop": false,
  "notificationSystem": "osascript",
  "suppressGhosttySound": false,
  "deferCompleteUntilChildrenIdle": false
}
```

- `sound` - Turn sounds on or off for every event that doesn't set its own `sound` (default: true). `subagent_complete` and `user_cancelled` ignore this and stay off unless you turn them on under [Events](#events)
- `notification` - Same as `sound`, for popups (default: true). `session_started`, `user_message`, and `client_connected` also keep popups off unless you turn them on under [Events](#events)
- `bell` - Same as `sound`, for the terminal bell (default: false). What a bell does (a beep, a flash, nothing) depends on your terminal
- `timeout` - How many seconds a popup should stay up (default: 5). Linux only, and some notification daemons ignore it. On macOS `node-notifier` it is how long a click is waited for, not how long the popup shows. AppleScript and Ghostty ignore it
- `notificationTitle` - Your own popup title (default: `null`, which gives `OpenCode (my-project)`, or `OpenCode` when `showProjectName` is false). It replaces the whole title and can use the same placeholders as [Messages](#messages), for example `"{projectName}: {sessionTitle}"`. `{sessionTitle}` stays empty unless `showSessionTitle` is true. If the title comes out empty, the default is used
- `showProjectName` - Put the project folder name in the popup title (default: true)
- `showFullPath` - Use the full folder path instead of just the folder name, in the title and in `{projectName}` (default: false). `OpenCode (/home/user/projects/myapp)` instead of `OpenCode (myapp)`
- `showSessionTitle` - Fill in `{sessionTitle}` in messages and the popup title with the session's title (default: false, so it stays empty). Custom command arguments get the title whenever it is known
- `showIcon` - Show the OpenCode icon in popups on Windows, Linux, and macOS `node-notifier` (default: true). The default macOS popup always shows the Script Editor icon
- `customIconPath` - Path to your own popup icon (default: null). Useful on WSL, which needs a Windows path
- `suppressWhenFocused` - Skip alerts while you are looking at the OpenCode terminal (default: true). Use a list such as `["notification"]` to skip only some channels. See [Focus detection](#focus-detection)
- `focusOnClick` - Offer a button on the popup that brings the OpenCode terminal back to the front, on KDE and GNOME (default: true). See [Jump back to terminal](#linux-jump-back-to-terminal-from-notification)
- `enableOnDesktop` - OpenCode 1 only: also alert when using the Desktop or Web app (default: false). Has no effect on OpenCode 2
- `notificationSystem` - How popups are shown. On macOS pick `"osascript"` (default) or `"node-notifier"`. On any platform pick `"ghostty"` to use the Ghostty terminal's own popups. See [macOS](#macos-pick-your-notification-style) and [Ghostty](#ghostty-notifications)
- `suppressGhosttySound` - macOS only: with `notificationSystem: "ghostty"`, skip the plugin's sound for events that also show a popup, because macOS already plays one with each Ghostty popup (default: false)
- `minDuration` - Skip `complete`, `subagent_complete` and `plan_exit` alerts that come less than this many seconds after the last user message in that session (for a subagent, its task prompt) (default: 0, never skip). See [Minimum duration threshold](#minimum-duration-threshold)
- `deferCompleteUntilChildrenIdle` - Hold the `complete` alert while the session's subagents are still running, so you get one alert after the final answer instead of one each time it waits (default: false). See [Completion with child sessions](#completion-with-child-sessions)
- `deferredCompleteTimeout` - Longest wait for subagents, in milliseconds, before a held `complete` alert is dropped (default: 900000, 15 minutes)
- `command` - Run your own program on each event (default: off). See [Custom commands](#custom-commands)
- `onClickCommand` - Run your own program when you click a popup (default: off). See [Run a command when clicking a notification](#run-a-command-when-clicking-a-notification)
- `linux.grouping` - Linux only: each new popup replaces the last one instead of stacking up (default: false). See [Notification grouping](#linux-notification-grouping)
- `windows.appID` - Windows and WSL only: the app name Windows shows the popup under (default: `"opencode"`)
- `windows.scenario` - Windows and WSL only: `"default"` shows a normal popup that disappears; `"reminder"` keeps it on screen until you close it (default: `"default"`). Clicking a reminder does nothing: no `focusOnClick`, no `onClickCommand`. If a reminder can't be shown within five seconds, you get a normal popup instead. Windows only shows reminders from a registered app, so the plugin registers `windows.appID` under `HKCU\Software\Classes\AppUserModelId` the first time, if it isn't there yet. An existing entry that already has a `DisplayName` is left alone; otherwise the plugin adds a `DisplayName`, and an `IconUri` when it has an icon. Untested on WSL

### Events

Control each event separately:

```json
{
  "events": {
    "permission": { "sound": true, "notification": true, "command": true, "bell": false },
    "complete": { "sound": true, "notification": true, "command": true, "bell": false },
    "subagent_complete": { "sound": false, "notification": false, "command": true, "bell": false },
    "error": { "sound": true, "notification": true, "command": true, "bell": false },
    "question": { "sound": true, "notification": true, "command": true, "bell": false },
    "user_cancelled": { "sound": false, "notification": false, "command": true, "bell": false },
    "plan_exit": { "sound": true, "notification": true, "command": true, "bell": false },
    "session_started": { "sound": true, "notification": false, "command": true, "bell": false },
    "user_message": { "sound": true, "notification": false, "command": true, "bell": false },
    "client_connected": { "sound": true, "notification": false, "command": true, "bell": false }
  }
}
```

What each event means is in the table under [What it does](#what-it-does). Any channel you leave out of an event uses the matching global setting (`sound`, `notification`, `bell`), with some exceptions. `subagent_complete` and `user_cancelled` keep sound, popup, and bell off whatever the global settings say. `session_started`, `user_message`, and `client_connected` keep the popup off. Turn them on here.

The example above spells out the defaults. Don't copy it whole: every channel you list for an event keeps its own value, so later changes to the global `sound`, `notification`, or `bell` no longer reach it.

`command` decides whether your [custom command](#custom-commands) runs for that event. Set it to `false` to skip the command for one event and keep it for the rest.

To check what the `bell` does in your terminal, run `printf '\a'`.

`true` or `false` instead of an object sets `sound`, `notification`, and `command` together, and leaves `bell` alone:

```json
{
  "events": {
    "complete": false
  }
}
```

If you turned the bell on globally, spell out every channel to silence an event completely: `"complete": { "sound": false, "notification": false, "command": false, "bell": false }`.

### Messages

Customize the notification text:

```json
{
  "messages": {
    "permission": "Session needs permission: {sessionTitle}",
    "complete": "Session has finished: {sessionTitle}",
    "subagent_complete": "Subagent task completed: {sessionTitle}",
    "error": "Session encountered an error: {sessionTitle}",
    "question": "Session has a question: {sessionTitle}",
    "user_cancelled": "Session was cancelled by user: {sessionTitle}",
    "plan_exit": "Plan ready for review: {sessionTitle}",
    "session_started": "Session started: {sessionTitle}",
    "user_message": "User sent a message: {sessionTitle}",
    "client_connected": "OpenCode connected"
  }
}
```

Words in braces are placeholders, filled in when the alert fires:

- `{sessionTitle}` - The session's title, e.g. "Fix login bug". Empty in messages and popups unless `showSessionTitle` is true. In command arguments it is filled in whenever the title is known
- `{agentName}` - The subagent's name, e.g. `explore`. Empty for normal sessions
- `{projectName}` - The project folder name
- `{timestamp}` - The current time as `HH:MM:SS`, e.g. "14:30:05"
- `{turn}` - A running count of alerts. It survives restarts, stored in `opencode-notifier-state.json` next to your config file. On OpenCode 2 the terminal and the server each keep their own count

If a placeholder comes out empty, a dangling `:`, `-`, or `|` at the end of the message is removed, so `"Session has finished: {sessionTitle}"` becomes `Session has finished`.

All of these also work in [custom command](#custom-commands) arguments.

### Sounds

Use your own sound files:

```json
{
  "sounds": {
    "permission": "/path/to/alert.wav",
    "complete": "/path/to/done.wav",
    "subagent_complete": "/path/to/subagent-done.wav",
    "error": "/path/to/error.wav",
    "question": "/path/to/question.wav",
    "user_cancelled": "/path/to/cancelled.wav",
    "plan_exit": "/path/to/plan-ready.wav",
    "session_started": "/path/to/session-started.wav",
    "user_message": "/path/to/user-message.wav",
    "client_connected": "/path/to/client-connected.wav"
  }
}
```

- macOS: `.wav` and `.mp3` work
- Linux: depends on the player. `.mp3` needs `mpv` or `ffplay`; `aplay` only plays `.wav`
- Windows: only `.wav` works
- `plan_exit` uses your `complete` sound unless you give it its own
- If the file doesn't exist, the built-in sound plays instead. Only `permission`, `complete`, `error`, `question`, `subagent_complete`, and `plan_exit` (which reuses the `complete` sound) have a built-in sound; the other events stay silent
- Keep your sound files outside OpenCode's cache (`~/.cache/opencode`). That folder changes with each plugin update, so a path into it breaks

### Volumes

Set per-event volume from `0` to `1`:

```json
{
  "volumes": {
    "permission": 0.6,
    "complete": 0.3,
    "subagent_complete": 0.15,
    "error": 1,
    "question": 0.7,
    "user_cancelled": 0.5,
    "plan_exit": 0.6,
    "session_started": 0.35,
    "user_message": 0.2,
    "client_connected": 0.45
  }
}
```

- `0` is mute and `1` is full volume. Values below `0` count as `0`, above `1` as `1`
- `0` mutes on every platform. Any other value is ignored on Windows and by Linux `aplay`, which always play at full volume

### Custom commands

`command` runs a program of your choice on each event. On OpenCode 2 it runs on the server, even with no terminal open. Placeholders work in `args`:

```json
{
  "command": {
    "enabled": true,
    "path": "/path/to/your/script",
    "args": ["{event}", "{message}"],
    "minDuration": 10
  }
}
```

- `enabled` - Turn the command on (default: false)
- `path` - The program or script to run
- `args` - Arguments to pass. Can use `{event}`, `{message}`, `{sessionID}`, and every placeholder from [Messages](#messages)
- `minDuration` - Skip the command when fewer than this many seconds have passed since the last user message in that session (default: 0). Unlike the top-level `minDuration`, this covers every session event (permission, error, question, ...), not only completions. `session_started` and `user_message` always run

`{event}` is the event name, such as `complete`. `{message}` is the finished message text. `{sessionID}` is the session's ID (e.g. `ses_0048b8aa...`), so a script can tell two sessions in the same project apart; it is empty for `client_connected`.

Each argument reaches your program as-is, with no shell in between. Never put a placeholder inside a shell one-liner such as `sh -c "notify {message}"`: a session title with quotes or `$(...)` in it would run as code. Write a small script instead and pass placeholders as their own arguments, as in the example below. The command runs as your user, so only point it at scripts you trust.

#### Run a command when clicking a notification

`onClickCommand` runs a program when you click a popup. It is separate from `command` and off by default. It takes `enabled`, `path`, and `args` with the same placeholders, filled in from the session that raised the popup, even if you switched sessions before clicking.

```json
{
  "focusOnClick": false,
  "onClickCommand": {
    "enabled": true,
    "path": "/path/to/focus-opencode",
    "args": ["{sessionID}", "{projectName}"]
  }
}
```

Where clicks work:

- **Linux:** press the button on the popup: **Run command**, or **Jump to terminal** when `focusOnClick` is on and jump-back works on your desktop (that one does both). Clicking the popup body doesn't reliably work. Your notification daemon must support buttons. The button keeps working until the popup closes.
- **Windows:** normal popups work. `reminder` popups don't.
- **macOS:** only with `notificationSystem: "node-notifier"`. The default AppleScript popups don't.
- **Ghostty** popups don't support clicks.

`focusOnClick` (on by default) adds a **Jump to terminal** button on KDE and GNOME. On OpenCode 2 it also switches the terminal to the session that raised the popup. With both on, a click runs your program and brings the terminal forward. Set `focusOnClick` to `false` if you only want your program.

On OpenCode 2, put `onClickCommand` in the config on your own computer, not the server. `events.<event>.command` does not affect it; it works for any popup.

#### Example: Log events to a file

```json
{
  "command": {
    "enabled": true,
    "path": "/bin/bash",
    "args": [
      "-c",
      "printf '[%s] %s\\n' \"$1\" \"$2\" >> /tmp/opencode.log",
      "opencode-notifier",
      "{event}",
      "{message}"
    ]
  }
}
```

## macOS: Pick your notification style

**osascript** (default): Reliable but shows Script Editor icon

```json
{ 
  "notificationSystem": "osascript" 
}
```

**node-notifier**: Shows OpenCode icon but might miss notifications sometimes

```json
{ 
  "notificationSystem": "node-notifier" 
}
```

**NOTE:** If you go with node-notifier and start missing notifications, just switch back or remove the option from the config. Users have reported issues with using node-notifier for receiving only sounds and no notification popups.

## Ghostty notifications

If you're using [Ghostty](https://ghostty.org/) terminal, you can use its native notification system via [OSC 9](https://ghostty.org/docs/vt/osc/9) escape sequences:

```json
{
  "notificationSystem": "ghostty"
}
```

This sends notifications directly through the terminal instead of using system notification tools. Works on any platform where Ghostty is running.

**macOS:** Ghostty delivers notifications through macOS Notification Center, which plays its own default sound. This can result in duplicate audio with the plugin's sound effects. Set `suppressGhosttySound` to `true` to skip the plugin's sound:

```json
{
  "notificationSystem": "ghostty",
  "suppressGhosttySound": true
}
```

When a Ghostty popup is enabled on macOS, this setting suppresses both bundled and custom plugin sounds. It does not apply to sound-only events without a popup.

If you're using Ghostty inside tmux, enable passthrough in your tmux config so OSC 9 notifications can pass through:

```tmux
set -g allow-passthrough on
```

Then reload tmux config:

```bash
tmux source-file ~/.tmux.conf
```

## Focus detection

By default (`suppressWhenFocused: true`) the plugin stays quiet while the OpenCode terminal is the window in front, because you can already see it. Sounds, popups, bells and, on OpenCode 1, commands are skipped. Inside tmux, WezTerm, or Zellij it also checks that the OpenCode pane is the active one. On OpenCode 2, server commands always run.

When the plugin can't tell which window is in front, it alerts. A missed alert is worse than an extra one. Over SSH on Linux, an active tmux or Zellij pane doesn't count as "in front", since the plugin can't see your local screen.

To always get alerts:

```json
{
  "suppressWhenFocused": false
}
```

To skip only some channels while focused, list them. This keeps sounds but hides popups:

```json
{
  "suppressWhenFocused": ["notification"]
}
```

Valid entries are `"sound"`, `"notification"`, `"bell"`, and `"command"`. Others are ignored. An empty list is the same as `false`. `"command"` only matters on OpenCode 1.

### Platform support

| Platform                                 | Method                                   | Requirements          | Status                         |
| ---------------------------------------- | ---------------------------------------- | --------------------- | ------------------------------ |
| macOS                                    | `lsappinfo`, then AppleScript (`System Events`) | None           | Untested                       |
| Linux X11                                | `xdotool`                              | `xdotool` installed | Untested                       |
| Linux Wayland (Hyprland)                 | `hyprctl activewindow`; legacy or Lua (0.55+) `dispatch` for click-to-focus | None | Tested (0.56.2, Lua config) |
| Linux Wayland (Niri)                     | `niri msg --json focused-window`       | None                  | Tested                         |
| Linux Wayland (Sway)                     | `swaymsg -t get_tree`                  | None                  | Untested                       |
| Linux Wayland (KDE)                      | `kdotool`                              | `kdotool` installed | Focus tested; persistent popup actions untested on live Plasma |
| Linux Wayland (GNOME)                    | Optional Shell bridge, then AT-SPI (`gdbus`) | `gdbus` installed   | AT-SPI tested (Ubuntu 26.04.1 LTS + GNOME Shell 50.1 + Ghostty 1.3.0); Shell bridge and persistent popup actions need desktop validation |
| Linux Wayland (river, dwl, Cosmic, etc.) | No window backend; pane fallback when available | -                 | Notifies when focus cannot be determined |
| Windows                                  | Foreground window vs. OpenCode's console owner, via PowerShell | None | Untested |
| WSL / Windows Terminal                   | Foreground Windows window vs. captured terminal window | `powershell.exe`, `WT_SESSION` | Untested |

On Linux and WSL, with several terminal windows open, the plugin remembers the one that was in front when OpenCode started, so start OpenCode with its own window focused. Windows checks OpenCode's own console window on each alert (see below). macOS only checks which app is in front, so any window of your terminal app counts. Set `OPENCODE_NOTIFIER_DEBUG=1` to print why most alerts were skipped or sent.

**GNOME Wayland**: GNOME doesn't let normal programs ask which window is in front. The plugin first asks the optional [GNOME extension](#linux-jump-back-to-terminal-from-notification), then falls back to the accessibility service (AT-SPI) through `gdbus`. The fallback was tested on Ubuntu 26.04.1 with GNOME Shell 50.1 and Ghostty 1.3.0. The extension path still needs testing on a real desktop.

**Windows**: The plugin only stays quiet when it is sure the OpenCode window is in front. Windows Terminal and the classic console window are matched exactly. For apps like VS Code, WezTerm, and Alacritty, it uses the app's window, but only when that app has exactly one window open; VS Code with two windows always alerts. Tabs aren't told apart: OpenCode in a background Windows Terminal tab still counts as in front.

**WSL in Windows Terminal**: When `WT_SESSION` is set, the plugin asks Windows (through PowerShell) which window is in front. It remembers the Windows Terminal window that was in front at startup, or the only one if just one is open. If it can't pick one, the window closes, a query fails, or you're on SSH, it alerts. Each check gives up after five seconds. Like on Windows, tabs aren't told apart.

**Other Wayland desktops** (river, dwl, Cosmic, ...): Wayland has no standard way to ask which window is in front, so each desktop needs its own code. Where there is none, the tmux, WezTerm, or Zellij pane check is used if you're in one; otherwise the plugin alerts.

**tmux**: Inside tmux, the plugin also checks that the OpenCode pane, window, and session are the active ones, so switching panes lets alerts through. GNU Screen has no pane check; only the window check applies.

**WezTerm**: With `WEZTERM_PANE` set, switching to another WezTerm pane or tab lets alerts through. Not on native Windows, which only checks the window.

**Zellij**: With `ZELLIJ_SESSION_NAME` and `ZELLIJ_PANE_ID` set, switching to another Zellij pane or tab lets alerts through. With several people attached, the pane counts as in front if anyone is looking at it. If the `zellij` check fails or the session is detached, the plugin alerts.

If you test a platform marked "Untested", please open an issue and say whether it worked.

## Minimum duration threshold

Skip the "done" alert for quick answers. With this, a `complete`, `subagent_complete` or `plan_exit` that comes less than 10 seconds after the last user message in that session fires no sound, popup, bell, or command:

```json
{
  "minDuration": 10
}
```

The default is `0`: always alert. If the plugin can't look up when you last sent a message, it alerts. `command.minDuration` is a separate setting that only affects the custom command; see [Custom commands](#custom-commands).

## Completion with child sessions

When a session hands work to subagents, it often pauses while they run. By default that pause fires a `complete` alert, even though the work isn't done. To wait for the subagents instead:

```json
{
  "deferCompleteUntilChildrenIdle": true
}
```

The default is `false`.

With this on, when the main session pauses while subagents are running, its `complete` alert waits until every subagent has finished, failed, been stopped, or been deleted.

After the last subagent stops, the plugin waits 2 more seconds, because OpenCode usually wakes the main session to read the results. It may start more subagents, or write its final answer. If it wakes up in those 2 seconds, the held alert is cancelled and the next pause decides again. So you get one alert, after the final answer. If it takes longer than 2 seconds to wake up, you get an early alert and a second one at the end.

The plugin may miss subagents started by third-party delegation plugins that don't create normal OpenCode child sessions, and ones already running before OpenCode loaded the plugin.

`deferredCompleteTimeout` caps the whole wait, including those 2 seconds, in milliseconds (default `900000`, 15 minutes). When the cap is hit, the held alert is dropped, even if it was in those last 2 seconds. Keep the cap well above 2 seconds.

On OpenCode 2 with the server on another machine, the server and your computer each read their own config. Set these options in both if you want commands and sounds to wait.

## Linux: Notification Grouping

By default, each notification appears as a separate entry. During active sessions this can create noise when multiple events fire quickly (e.g. permission + complete + question).

Enable grouping to replace notifications in-place instead of stacking:

```json
{
  "linux": {
    "grouping": true
  }
}
```

Each new popup then replaces the last one, so you only see the latest event. Popups without buttons need `notify-send` 0.8 or newer (Ubuntu 22.04+, Debian 12+, Fedora 36+, Arch); older versions keep stacking.

Works with all major notification daemons (GNOME, dunst, mako, swaync, etc.) on both X11 and Wayland.

## Linux: Jump back to terminal from notification

On KDE Plasma and GNOME Wayland, popups get a **Jump to terminal** button that brings the OpenCode window back to the front. Use the button; clicking the popup body doesn't reliably work.

**KDE** needs `kdotool`. The plugin finds the window OpenCode runs in by walking up from OpenCode to its terminal or editor. So OpenCode in a VS Code terminal jumps back to VS Code, even if another window was in front when it started. If that app has several windows, the one in front at startup must be one of them; otherwise the plugin can't tell which, alerts normally, and shows no button.

Sandboxed launchers such as Flatpak can hide which app started OpenCode. Then keep the right window in front when OpenCode starts, or set `OPENCODE_NOTIFIER_WINDOW_ID` (see [Troubleshooting](#troubleshooting)). If the window closes, the button does nothing; it never jumps to a different window.

**GNOME** needs the bundled **OpenCode Notifier Jump Back** extension for the button. Popups, sounds, and focus detection work without it. A GNOME Shell extension is a small add-on to the desktop. This one remembers the window OpenCode started in and brings that window and its workspace forward when you press the button.

Install it on the computer that shows the popups (your own desktop, if OpenCode's server runs elsewhere). Installing the plugin does not install the extension.

From this repository or the installed npm package directory, copy the extension files:

```sh
mkdir -p ~/.local/share/gnome-shell/extensions/opencode-notifier@mohak34.github.io
cp gnome-shell-extension/extension.js gnome-shell-extension/metadata.json ~/.local/share/gnome-shell/extensions/opencode-notifier@mohak34.github.io/
```

Log out and back in so GNOME discovers the extension, then enable it:

```sh
gnome-extensions enable opencode-notifier@mohak34.github.io
```

Restart OpenCode while the terminal window you want to return to is focused. Leave `focusOnClick` enabled, its default setting, then use the notification's **Jump to terminal** button.

The extension supports GNOME Shell 45 through 50. The button only shows up if the extension recorded the window when OpenCode started. Switching windows still needs testing on a real GNOME desktop.

**How the buttons work.** Popups with buttons are sent straight to the notification service over D-Bus (the Linux desktop's message bus), so they don't need `notify-send`, `gdbus`, or `dbus-monitor`. A button keeps working until the popup closes, even if you hover over it to keep it open. With `linux.grouping`, only the newest popup's button works. Closing OpenCode turns the buttons off. The plugin keeps at most 128 popups with live buttons and closes the oldest one beyond that. If sending fails or takes over two seconds, you get a plain popup without buttons. Set `OPENCODE_NOTIFIER_DEBUG=1` to see why.

## Updating

### OpenCode 2

Check and update the configured package:

```sh
opencode plugin check @mohak34/opencode-notifier@latest
opencode plugin update @mohak34/opencode-notifier@latest
```

Use the exact configured target, such as `@beta`, when appropriate, then restart OpenCode. Exact versions stay pinned; change the version in your configuration to upgrade them. See [OpenCode 2 plugin management](https://opencode.ai/v2/docs/plugins).

OpenCode 2 uses a separate cache layout under `~/.cache/opencode/npm/`. The OpenCode 1 cleanup paths below do not refresh OpenCode 2 packages.

### OpenCode 1

If you switch between `latest`, `beta`, or a pinned version and OpenCode still uses the old plugin, close OpenCode and remove the cached package. These paths assume the default cache root; adjust them if you set `XDG_CACHE_HOME`.

Linux/macOS:

```bash
rm -rf ~/.cache/opencode/packages/@mohak34/opencode-notifier*
rm -rf ~/.cache/opencode/node_modules/@mohak34/opencode-notifier
rm -f ~/.cache/opencode/bun.lock
```

Windows PowerShell:

```powershell
Remove-Item -Recurse -Force "$env:USERPROFILE\.cache\opencode\packages\@mohak34\opencode-notifier*" -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force "$env:USERPROFILE\.cache\opencode\node_modules\@mohak34\opencode-notifier" -ErrorAction SilentlyContinue
Remove-Item -Force "$env:USERPROFILE\.cache\opencode\bun.lock" -ErrorAction SilentlyContinue
```

Then reopen OpenCode. It will download the plugin again. Older OpenCode 1 releases used the shared `node_modules` cache; current OpenCode 1 releases use `packages`.

### Pinning and checking versions

To avoid cache confusion while testing, pin the exact version in `opencode.json` instead of using a moving tag. On OpenCode 1:

```json
{
  "plugin": ["@mohak34/opencode-notifier@x.y.z"]
}
```

On OpenCode 2:

```json
{
  "plugins": ["@mohak34/opencode-notifier@x.y.z"]
}
```

Check the version published under a tag:

```bash
npm view @mohak34/opencode-notifier@latest version
npm view @mohak34/opencode-notifier@beta version
```

On current OpenCode 1, check the cached version:

```bash
cat ~/.cache/opencode/packages/@mohak34/opencode-notifier@latest/node_modules/@mohak34/opencode-notifier/package.json | grep version
```

If you use `@beta` or a pinned version, replace `latest` in the path with `beta` or the exact version. Adjust the cache root if you set `XDG_CACHE_HOME`. On OpenCode 2, use `opencode plugin check` as shown above.

## Troubleshooting

**macOS: Not seeing notifications?**
Go to System Settings > Notifications > Script Editor, make sure it's set to Banners or Alerts.

**macOS: node-notifier not showing notifications?**
Switch back to osascript. Some users report node-notifier works for sounds but not visual notifications on certain macOS versions.

**Linux: No notifications?**
Install libnotify-bin:

```bash
sudo apt install libnotify-bin  # Debian/Ubuntu
sudo dnf install libnotify       # Fedora
sudo pacman -S libnotify         # Arch
```

Test with: `notify-send "Test" "Hello"`

**Linux: No sounds?**
Install one of: `paplay`, `aplay`, `mpv`, or `ffplay`

**KDE Plasma: jumps to wrong terminal window or doesn't jump?**

Jump back feature tested on:

- KWin with default floating windows
- KWin + Krohnkite
- Ghostty and Konsole
- Warp
- OpenCode in tmux inside VS Code terminal

Most terminal emulators should work fine, but there can be exceptions.

Known limitations:

- Kitty is currently unsupported for this jump-back path (unstable focus targeting)
- Yakuake sessions are not supported for activity-specific jump-back behavior

You can still override manually (if needed) by pinning an explicit window ID:

```bash
export OPENCODE_NOTIFIER_WINDOW_ID="$(kdotool getactivewindow)"
opencode
```

Manual pinning uses that exact window for both focus suppression and notification action clicks. For Flatpak or other embedded launchers, capture the host window ID before crossing the sandbox boundary and pass `OPENCODE_NOTIFIER_WINDOW_ID` into the OpenCode client environment. Process ancestry and `TERM_PROGRAM` are not needed when the window ID is available.

Jump-back activates the host window. On OpenCode 2 it also selects the event's OpenCode session in that terminal client; it cannot switch between separate embedded terminals managed by the host app. OpenCode 1 needs `onClickCommand` with `{sessionID}` if the integration provides a session-selection command. Closing or restarting an embedded terminal is managed by its host integration; the notifier does not start or supervise interactive OpenCode clients.

**X11 deterministic jump-back**

- `xdotool` support is possible for the same startup pin behavior
- not implemented yet

**Windows: Custom sounds not working?**

- Must be .wav format (not .mp3)
- Use full Windows paths: `C:/Users/YourName/sounds/alert.wav` (not `~/`)
- Make sure the file actually plays in Windows Media Player
- WSL uses Linux sound players, so use a Linux-accessible path such as `/mnt/c/Users/YourName/sounds/alert.wav`
- Do not point at files inside `~/.cache/opencode`; copy them somewhere stable

**Windows: Sound plays but no popup?**

- Turn off Do Not Disturb (Focus Assist). While it is on, Windows sends toasts straight to the notification center without showing a banner
- Third-party popup blockers, such as Huorong, can swallow toasts the same way
- The plugin cannot detect either case: the toast tool reports success even when no banner appeared

**Windows WSL notifications not working?**
The plugin sends WSL notifications through WindowsToaster. Check the Windows notification settings and icon path first. If toast delivery still fails, a PowerShell popup is an optional fallback.

On OpenCode 2, this event command runs on the server. It requires a local Windows or WSL server with access to `powershell.exe` and the wrapper file. A remote Linux server cannot use this command to display a popup on your Windows computer; use the OpenCode 2 terminal component for local alerts.

Save this wrapper as `C:\Users\YourName\bin\opencode-notifier-popup.ps1`:

```powershell
param(
  [string]$Message,
  [string]$Event
)

$wshell = New-Object -ComObject Wscript.Shell
$wshell.Popup($Message, 5, ("OpenCode - {0}" -f $Event), 0+64)
```

```json
{
  "notification": false,
  "sound": true,
  "command": {
    "enabled": true,
    "path": "powershell.exe",
    "args": [
      "-NoProfile",
      "-File",
      "C:\\Users\\YourName\\bin\\opencode-notifier-popup.ps1",
      "{message}",
      "{event}"
    ]
  }
}
```

**Windows: OpenCode crashes when notifications appear?**
If native notification delivery crashes OpenCode, disable native notifications and try the PowerShell wrapper above. On OpenCode 2, the same server-location requirements apply:

```json
{
  "notification": false,
  "sound": true,
  "command": {
    "enabled": true,
    "path": "powershell.exe",
    "args": [
      "-NoProfile",
      "-File",
      "C:\\Users\\YourName\\bin\\opencode-notifier-popup.ps1",
      "{message}",
      "{event}"
    ]
  }
}
```

**Plugin not loading?**

- Check your `opencode.json` or `opencode.jsonc` syntax and use `plugin` for OpenCode 1 or `plugins` for OpenCode 2
- Clear the cache (see Updating section)
- Restart OpenCode

**Plugin installed but no notifications/sounds?**

- Check that your config file is valid JSON. One stray comma makes the plugin ignore the whole file.
- Check `suppressWhenFocused`: by default nothing fires while the OpenCode terminal is in front. Set it to `false` to always alert.
- Only `permission`, `complete`, `error`, `question`, `subagent_complete`, and `plan_exit` (which reuses the `complete` sound) have a built-in sound. Other events need a file under [Sounds](#sounds).
- On OpenCode 1, check `enableOnDesktop`: it defaults to `false`. On OpenCode 2, Desktop/Web and headless clients use server commands; local sounds and popups require the terminal component described above.
- Follow the version-specific checks under [Updating](#updating). OpenCode 1 and OpenCode 2 use different cache layouts.

**Seeing why an alert was skipped**

Start OpenCode with debug logging on:

```bash
OPENCODE_NOTIFIER_DEBUG=1 opencode
```

The plugin then prints most of its decisions (focus checks, skipped alerts, some failed popups) to stderr. Not every skip is logged. On OpenCode 2 the full-screen terminal hides these lines, and they don't go into OpenCode's log file. There, test by hand instead: put another window in front, trigger an event, and see whether the alert arrives.

**OpenCode 2: Duplicate alerts across terminals?**
Terminals agree on who alerts through a folder in the temp directory (usually `/tmp/opencode-notifier-<uid>` on Linux). For safety, the plugin refuses to use that folder if it is a symlink, belongs to another user, or others can write to it. Then every terminal alerts on its own. Check the folder's owner and permissions, or delete it and restart OpenCode. A symlinked `/tmp` itself is fine.

## Optional Claude-Mem bridge

You can optionally mirror server-side session events (`complete`, `error`, `plan_exit` by default) to a local [Claude-Mem](https://github.com/thedotmack/claude-mem) worker (`http://127.0.0.1:37777`). This is **off by default** (`claudeMem.enabled: false`, `claudeMem.allowSave: false`, `claudeMem.allowRemote: false`) and makes zero outbound requests unless enabled with a non-empty `project`:

```json
{
  "claudeMem": {
    "enabled": true,
    "allowSave": true,
    "project": "my-project",
    "workerUrl": "http://127.0.0.1:37777",
    "events": ["complete", "error", "plan_exit"]
  }
}
```

- `enabled` - Enable the Claude-Mem bridge (default: `false`)
- `allowSave` - Allow posting scrubbed event observations to `POST /api/memory/save` (default: `false`)
- `project` - Required project bucket for fail-closed isolation (`CLAUDE_MEM_PROJECT` env var also supported)
- `workerUrl` - Worker base URL (default: `http://127.0.0.1:37777`; loopback-only unless `allowRemote: true` with `https://`)
- `allowRemote` - Allow non-loopback `https://` worker URLs (default: `false`)
- `token` - Optional bearer/`X-Claude-Mem-Token` (`CLAUDE_MEM_TOKEN` env var preferred)
- `events` - Server events to record (default: `["complete", "error", "plan_exit"]`). On OpenCode 2 this runs once on the server so multiple terminal windows do not duplicate writes.

Pinned Claude-Mem MCP presets are also exposed by `getClaudeMemMcpPresets()` (`npx -y claude-mem@17.18.1 mcp` for local stdio and `https://cmem.ai/api/mcp` for OAuth 2.1 PKCE hosted Streamable-HTTP).

## TypeScript imports

Loading this plugin through OpenCode configuration does not require installing SDKs separately. If a TypeScript project imports the package directly, its declarations reference both OpenCode SDK generations. Install the optional type peers in that project:

```bash
bun add -d '@opencode-ai/plugin@^1.18.25' '@opencode/plugin@^2.0.18' '@opencode/client@^2.0.18'
```

These peers are optional to keep runtime-only installs lightweight. They are not automatically installed, so a OpenCode 1-only TypeScript project importing the dual entrypoint also needs the OpenCode 2 type peers. Adding peer metadata alone does not resolve missing type packages.

## Changelog

See [CHANGELOG.md](CHANGELOG.md)

## License

MIT
