import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

// Use the active window's physical monitor and distinguish a normal maximized
// window from borderless full screen, including when the taskbar auto-hides.
const fullScreenProbe = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;

public static class LiliFullScreen {
  [StructLayout(LayoutKind.Sequential)]
  public struct Rect { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)]
  public struct MonitorInfo { public int size; public Rect bounds, work; public int flags; }
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr window);
  [DllImport("user32.dll", EntryPoint="GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int maxLength);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

  public static bool Detect() {
    IntPtr window = GetForegroundWindow();
    if (window == IntPtr.Zero) return false;
    StringBuilder name = new StringBuilder(128);
    GetClassName(window, name, name.Capacity);
    if (name.ToString() == "Progman" || name.ToString() == "WorkerW" || name.ToString() == "Shell_TrayWnd") return false;
    const int caption = 0x00C00000;
    if (IsZoomed(window) && (GetWindowLong(window, -16) & caption) == caption) return false;
    try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    Rect rect;
    if (!GetWindowRect(window, out rect)) return false;
    var monitor = new MonitorInfo { size = Marshal.SizeOf(typeof(MonitorInfo)) };
    if (!GetMonitorInfo(MonitorFromWindow(window, 2), ref monitor)) return false;
    return rect.left <= monitor.bounds.left + 2 && rect.top <= monitor.bounds.top + 2 &&
           rect.right >= monitor.bounds.right - 2 && rect.bottom >= monitor.bounds.bottom - 2;
  }
}
'@
$last = ''
while ($true) {
  $current = if ([LiliFullScreen]::Detect()) { 'full' } else { 'normal' }
  if ($current -ne $last) { [Console]::WriteLine($current); $last = $current }
  Start-Sleep -Milliseconds 400
}
`;

export function watchWindowsFullscreen(report) {
  if (process.platform !== 'win32') return () => {};
  const encoded = Buffer.from(fullScreenProbe, 'utf16le').toString('base64');
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const child = spawn(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
  });
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    const value = line.trim();
    if (value === 'full' || value === 'normal') report(value === 'full');
  });
  child.on('error', () => report(false));
  child.on('exit', () => report(false));
  return () => { lines.close(); child.kill(); };
}
