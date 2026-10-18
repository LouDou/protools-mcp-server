import { spawn, ChildProcess } from 'child_process';

/**
 * Answering Pro Tools' own dialogs from outside PTSL (Windows only).
 *
 * `Import` with a MIDI file does not fail: it opens "MIDI Import Options" and
 * the PTSL call blocks until somebody answers it. Pro Tools draws that dialog
 * itself (class `DigiDialogClass`, no child controls), so there is no button
 * to click; the only answer is a Return posted to the dialog window. A posted
 * message reaches the window even when Pro Tools is not in the foreground or
 * the workstation is locked, and nothing the operator does can intercept it.
 *
 * Return accepts whatever the dialog is showing, and Pro Tools remembers the
 * choices last made there, so callers must check what actually arrived.
 */

const HELPER_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class PtDialogs {
  delegate bool EnumProc(IntPtr hwnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc callback, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, uint msg, IntPtr wParam, IntPtr lParam);

  static string ClassOf(IntPtr hwnd) { var s = new StringBuilder(256); GetClassName(hwnd, s, 256); return s.ToString(); }
  static string TitleOf(IntPtr hwnd) { var s = new StringBuilder(512); GetWindowText(hwnd, s, 512); return s.ToString(); }
  static uint PidOf(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return pid; }

  static List<IntPtr> Visible() {
    var found = new List<IntPtr>();
    EnumWindows((hwnd, l) => { if (IsWindowVisible(hwnd)) found.Add(hwnd); return true; }, IntPtr.Zero);
    return found;
  }

  public static uint ProToolsPid() {
    foreach (var hwnd in Visible()) if (ClassOf(hwnd) == "DigiAppWndClass") return PidOf(hwnd);
    return 0;
  }

  public static List<KeyValuePair<IntPtr, string>> Dialogs(uint pid) {
    var found = new List<KeyValuePair<IntPtr, string>>();
    foreach (var hwnd in Visible())
      if (ClassOf(hwnd) == "DigiDialogClass" && (pid == 0 || PidOf(hwnd) == pid))
        found.Add(new KeyValuePair<IntPtr, string>(hwnd, TitleOf(hwnd)));
    return found;
  }

  public static void PressReturn(IntPtr hwnd) {
    PostMessage(hwnd, 0x0100, (IntPtr)0x0D, IntPtr.Zero);
    System.Threading.Thread.Sleep(50);
    PostMessage(hwnd, 0x0101, (IntPtr)0x0D, IntPtr.Zero);
  }
}
`;

/** PowerShell loop: answer dialogs whose title matches, report any other, until killed or the deadline. */
function helperScript(titlePattern: string, seconds: number): string {
  const pattern = titlePattern.replace(/'/g, "''");
  return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${HELPER_SOURCE}
'@
function Say($line) { [Console]::Out.WriteLine($line); [Console]::Out.Flush() }
Say "READY"
$deadline = (Get-Date).AddSeconds(${seconds})
$seen = @{}
while ((Get-Date) -lt $deadline) {
  $ptPid = [PtDialogs]::ProToolsPid()
  foreach ($d in [PtDialogs]::Dialogs($ptPid)) {
    $key = [string]$d.Key
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    if ($d.Value -like '${pattern}') {
      [PtDialogs]::PressReturn($d.Key)
      Say ("ANSWERED\`t" + $d.Value)
      $closeBy = (Get-Date).AddSeconds(20)
      while ([PtDialogs]::IsWindow($d.Key) -and (Get-Date) -lt $closeBy) { Start-Sleep -Milliseconds 200 }
      if ([PtDialogs]::IsWindow($d.Key)) { Say ("STUCK\`t" + $d.Value) }
    } else {
      Say ("OPEN\`t" + $d.Value)
    }
  }
  Start-Sleep -Milliseconds 300
}
`;
}

/** PowerShell's stderr without its CLIXML framing and progress records, which are noise rather than errors. */
function stderrText(err: string): string {
  return err
    .split(/\r?\n/)
    .filter((line) => !line.startsWith('#< CLIXML') && !/^<Objs\b[\s\S]*S="progress"/.test(line))
    .join('\n')
    .trim();
}

export interface DialogAnswerer {
  /** Stop watching and return what was seen: dialogs answered, others left open, and any that would not close. */
  stop(): Promise<{ answered: string[]; leftOpen: string[]; stuck: string[]; error?: string }>;
}

/**
 * Watch for Pro Tools dialogs whose title matches `titlePattern` (a PowerShell
 * -like pattern, e.g. "*MIDI Import*") and press Return at each one. Other Pro
 * Tools dialogs are reported but never answered. Resolves once the watcher is
 * running, so the caller can then send the command that opens the dialog.
 */
export async function answerProToolsDialogs(titlePattern: string, seconds: number): Promise<DialogAnswerer> {
  if (process.platform !== 'win32') {
    throw new Error('Answering Pro Tools dialogs is only implemented on Windows.');
  }

  const script = helperScript(titlePattern, seconds);
  const child: ChildProcess = spawn(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let out = '';
  let err = '';
  let exited = false;
  const exit = new Promise<void>((resolve) => child.on('close', () => { exited = true; resolve(); }));
  child.stderr!.on('data', (chunk) => { err += chunk.toString(); });

  await new Promise<void>((resolve, reject) => {
    child.stdout!.on('data', (chunk) => {
      out += chunk.toString();
      if (out.includes('READY')) resolve();
    });
    child.on('error', reject);
    exit.then(() => reject(new Error(`The dialog watcher did not start: ${err.trim() || 'no output'}`)));
  });

  return {
    async stop() {
      if (!exited) {
        child.kill();
        await exit;
      }
      const rows = out.split(/\r?\n/).map((line) => line.split('\t'));
      const titles = (tag: string) => rows.filter((r) => r[0] === tag).map((r) => r.slice(1).join('\t'));
      return {
        answered: titles('ANSWERED'),
        leftOpen: titles('OPEN'),
        stuck: titles('STUCK'),
        ...(stderrText(err) ? { error: stderrText(err) } : {}),
      };
    },
  };
}
