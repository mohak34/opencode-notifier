import { afterAll, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// A fake tmux on an otherwise empty PATH: the pane is attached and active, and
// show-environment prints FIXTURE_TMUX_SSH. No desktop focus tool is reachable.
const directory = mkdtempSync(join(tmpdir(), "notifier-ssh-"))
afterAll(() => rmSync(directory, { recursive: true, force: true }))
writeFileSync(join(directory, "tmux"), `#!/bin/sh
if [ "$1" = show-environment ]; then echo "$FIXTURE_TMUX_SSH"; else echo "1 1 1"; fi
`)
chmodSync(join(directory, "tmux"), 0o755)

async function focusedInTmux(env: Record<string, string | undefined>): Promise<string> {
  const child = Bun.spawn([process.execPath, "--eval", `
    const focus = await import(${JSON.stringify(join(import.meta.dir, "focus.ts"))})
    console.log(focus.isTerminalFocused())
  `], {
    env: {
      ...process.env, PATH: directory, TMUX: "/tmp/fixture,1,0", TMUX_PANE: "%1",
      SSH_CONNECTION: undefined, SSH_TTY: undefined, WT_SESSION: undefined,
      DISPLAY: undefined, WAYLAND_DISPLAY: undefined, KDE_SESSION_VERSION: undefined,
      HYPRLAND_INSTANCE_SIGNATURE: undefined, SWAYSOCK: undefined, NIRI_SOCKET: undefined,
      WEZTERM_PANE: undefined, ZELLIJ_SESSION_NAME: undefined, ZELLIJ_PANE_ID: undefined,
      OPENCODE_NOTIFIER_WINDOW_ID: undefined, ...env,
    },
    stdout: "pipe", stderr: "pipe",
  })
  const output = await new Response(child.stdout).text()
  expect(await child.exited, await new Response(child.stderr).text()).toBe(0)
  return output.trim()
}

test.skipIf(process.platform !== "linux")("a locally attached tmux pane counts as focus", async () => {
  expect(await focusedInTmux({ FIXTURE_TMUX_SSH: "-SSH_CONNECTION" })).toBe("true")
})

test.skipIf(process.platform !== "linux")("tmux attached over SSH is not focus, even without SSH variables in the process", async () => {
  expect(await focusedInTmux({ FIXTURE_TMUX_SSH: "SSH_CONNECTION=10.0.0.2 50000 10.0.0.1 22" })).toBe("false")
})

test.skipIf(process.platform !== "linux")("SSH variables in the environment are not focus", async () => {
  expect(await focusedInTmux({ FIXTURE_TMUX_SSH: "-SSH_CONNECTION", SSH_CONNECTION: "10.0.0.2 50000 10.0.0.1 22" })).toBe("false")
  expect(await focusedInTmux({ FIXTURE_TMUX_SSH: "-SSH_CONNECTION", SSH_TTY: "/dev/pts/3" })).toBe("false")
})
