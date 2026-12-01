import { execFile } from "child_process"
import type { WindowsFocusDecision } from "./focus-windows"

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
  try {
    const facts = JSON.parse(line)
    const positiveInteger = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value > 0
    if (!facts || !Number.isSafeInteger(facts.foreground) || facts.foreground < 0 || !Array.isArray(facts.windows)) return null
    if (!facts.windows.every((window: WslTerminalWindow | null) => window && positiveInteger(window.handle) && positiveInteger(window.pid))) return null
    return { foreground: facts.foreground, windows: facts.windows }
  } catch {
    return null
  }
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
