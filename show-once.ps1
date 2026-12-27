param([int]$GamePid, [long]$Handle)
$ErrorActionPreference = 'Stop'
$window = [IntPtr]::new($Handle)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FirstShow {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr z, int x, int y, int w, int height, uint flags);
}
"@
$actual = 0
[void][FirstShow]::GetWindowThreadProcessId($window, [ref]$actual)
if ($actual -ne $GamePid -or (Get-Process -Id $actual).Path -ne $env:PILOT_EXE) { throw "Game PID mismatch" }
if (![FirstShow]::IsWindowVisible($window)) { throw "Expected inactive startup window" }
$before = [FirstShow]::GetForegroundWindow()
if ($before -eq $window) { return }
# Initial placement only. HWND_BOTTOM with NOSIZE, NOMOVE, NOACTIVATE and NOOWNERZORDER.
if (![FirstShow]::SetWindowPos($window, [IntPtr]1, 0, 0, 0, 0, 0x213)) { throw "Could not position game" }
"Initial foreground unchanged = $($before -eq [FirstShow]::GetForegroundWindow())"
