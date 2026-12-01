import { execFile } from "child_process"
import { isHandle, type WindowsFocusDecision } from "./focus-windows"

export interface WslTerminalWindow {
  handle: number
  pid: number
}

export interface WslFocusFacts {
  foreground: number
  windows: WslTerminalWindow[]
}

export function parseWslFocusFacts(output: string | null): WslFocusFacts | null {
  const line = output?.split(/\r?\n/).map(value => value.trim()).find(value => value.startsWith("{"))
  if (!line) return null
  let value: unknown
  try {
    value = JSON.parse(line)
  } catch {
    return null
  }
  if (typeof value !== "object" || value === null) return null
  const { foreground, windows } = value as Record<string, unknown>
  if (!isHandle(foreground) || !Array.isArray(windows)) return null
  const parsed: WslTerminalWindow[] = []
  for (const entry of windows) {
    if (typeof entry !== "object" || entry === null) return null
    const { handle, pid } = entry as Record<string, unknown>
    if (!isHandle(handle) || !isHandle(pid) || handle === 0 || pid === 0) return null
    parsed.push({ handle, pid })
  }
  return { foreground, windows: parsed }
}

export function chooseWslTerminalWindow(facts: WslFocusFacts): WslTerminalWindow | null {
  // A sole terminal is unambiguous even during background startup. Otherwise
  // the user must start OpenCode with its Windows Terminal window focused.
  return facts.windows.find(window => window.handle === facts.foreground)
    ?? (facts.windows.length === 1 ? facts.windows[0]! : null)
}

export function decideWslFocus(facts: WslFocusFacts | null, origin: WslTerminalWindow | null): WindowsFocusDecision {
  if (!origin) return { focused: false, reason: "originating Windows Terminal window is unknown" }
  if (!facts) return { focused: false, reason: "WSL focus probe failed" }
  if (!facts.windows.some(window => window.handle === origin.handle && window.pid === origin.pid)) {
    return { focused: false, reason: "originating Windows Terminal window is no longer available" }
  }
  return { focused: facts.foreground === origin.handle, reason: `Windows Terminal window ${origin.handle}` }
}

// WSL's process.pid is a Linux PID, not something AttachConsole can use.
// Enumerate real Windows Terminal windows without attaching a console or
// changing focus. C# 5 syntax also works with Windows PowerShell 5.1.
const WSL_FOCUS_SCRIPT = String.raw`$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace OpenCodeNotifier {
  public class WslWindow { public long handle; public int pid; }
  public class WslFacts { public long foreground; public WslWindow[] windows; }
  public static class WslFocusProbe {
    delegate bool Callback(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr parameter);

    public static WslFacts Probe() {
      var windows = new List<WslWindow>();
      bool success = EnumWindows(delegate(IntPtr window, IntPtr parameter) {
        if (!IsWindowVisible(window) || GetWindow(window, 4) != IntPtr.Zero) return true;
        if ((GetWindowLong(window, -20) & 0x80) != 0) return true;
        uint pid;
        GetWindowThreadProcessId(window, out pid);
        try {
          using (var process = Process.GetProcessById((int)pid)) {
            if (String.Equals(process.ProcessName, "WindowsTerminal", StringComparison.OrdinalIgnoreCase))
              windows.Add(new WslWindow { handle = window.ToInt64(), pid = (int)pid });
          }
        } catch (ArgumentException) { }
        return true;
      }, IntPtr.Zero);
      if (!success) throw new InvalidOperationException("EnumWindows failed");
      return new WslFacts { foreground = GetForegroundWindow().ToInt64(), windows = windows.ToArray() };
    }
  }
}
'@
[OpenCodeNotifier.WslFocusProbe]::Probe() | ConvertTo-Json -Compress -Depth 4`

let pendingProbe: Promise<WslFocusFacts | null> | undefined

export function probeWslFocus(): Promise<WslFocusFacts | null> {
  // Concurrent events share a query, but never reuse an old focus decision.
  pendingProbe ??= new Promise<WslFocusFacts | null>(resolve => {
    const encoded = Buffer.from(WSL_FOCUS_SCRIPT, "utf16le").toString("base64")
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      timeout: 5000, encoding: "utf-8", windowsHide: true,
    }, (error, stdout) => resolve(error ? null : parseWslFocusFacts(stdout)))
  }).catch(() => null).finally(() => { pendingProbe = undefined })
  return pendingProbe
}

let origin: WslTerminalWindow | null = null
let startupCapture: Promise<void> | undefined

export async function captureWslTerminalWindow(): Promise<void> {
  startupCapture ??= (async () => {
    const facts = await probeWslFocus()
    origin = facts ? chooseWslTerminalWindow(facts) : null
  })()
  await startupCapture
}

export async function getWslFocus(): Promise<WindowsFocusDecision> {
  // Do not capture lazily: the foreground terminal at event time may belong
  // to another session. A closed or unknown startup window stays unknown.
  return decideWslFocus(origin ? await probeWslFocus() : null, origin)
}
