/**
 * Keo's fast hands for Live mode: its own small Windows helper used only for the keyboard and the
 * mouse, so a key press never waits behind a slow screen read. Keys go as hardware scan codes (what
 * games and every app read), can be held down and let go, and the mouse can click, hold, move and
 * scroll where it is. Nothing is ever sent into Keo's own windows, and every held key is let go when
 * Live stops (or after a minute, whatever happens).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

/** Scan code (set 1) and whether it is an "extended" key, by every name a person may use. */
const SCAN: Record<string, [number, boolean]> = (() => {
  const t: Record<string, [number, boolean]> = {};
  const letters = 'a1E b30 c2E d20 e12 f21 g22 h23 i17 j24 k25 l26 m32 n31 o18 p19 q10 r13 s1F t14 u16 v2F w11 x2D y15 z2C';
  for (const p of letters.split(' ')) t[p[0]!] = [parseInt(p.slice(1), 16), false];
  '1234567890'.split('').forEach((d, i) => (t[d] = [i + 2, false]));
  for (let f = 1; f <= 10; f++) t[`f${f}`] = [0x3a + f, false];
  t.f11 = [0x57, false];
  t.f12 = [0x58, false];
  const named: Array<[string[], number, boolean]> = [
    [['esc', 'escape'], 0x01, false],
    [['-', 'minus'], 0x0c, false],
    [['=', 'equals', 'plus'], 0x0d, false],
    [['backspace'], 0x0e, false],
    [['tab'], 0x0f, false],
    [['[', 'leftbracket'], 0x1a, false],
    [[']', 'rightbracket'], 0x1b, false],
    [['enter', 'return'], 0x1c, false],
    [['ctrl', 'control', 'lctrl'], 0x1d, false],
    [[';', 'semicolon'], 0x27, false],
    [["'", 'quote'], 0x28, false],
    [['`', 'backquote', 'tilde'], 0x29, false],
    [['shift', 'lshift'], 0x2a, false],
    [['\\', 'backslash'], 0x2b, false],
    [[',', 'comma'], 0x33, false],
    [['.', 'period', 'dot'], 0x34, false],
    [['/', 'slash'], 0x35, false],
    [['rshift'], 0x36, false],
    [['alt', 'lalt'], 0x38, false],
    [['space', 'spacebar'], 0x39, false],
    [['capslock', 'caps'], 0x3a, false],
    [['numpad8'], 0x48, false],
    [['numpad2'], 0x50, false],
    [['numpad4'], 0x4b, false],
    [['numpad6'], 0x4d, false],
    [['up', 'arrowup'], 0x48, true],
    [['down', 'arrowdown'], 0x50, true],
    [['left', 'arrowleft'], 0x4b, true],
    [['right', 'arrowright'], 0x4d, true],
    [['insert', 'ins'], 0x52, true],
    [['delete', 'del'], 0x53, true],
    [['home'], 0x47, true],
    [['end'], 0x4f, true],
    [['pageup', 'pgup'], 0x49, true],
    [['pagedown', 'pgdn'], 0x51, true],
    [['rctrl'], 0x1d, true],
    [['ralt', 'altgr'], 0x38, true],
    [['win', 'windows', 'meta'], 0x5b, true],
  ];
  for (const [names, code, ext] of named) for (const n of names) t[n] = [code, ext];
  return t;
})();

/** A key's name as people say it ("Space bar", "left arrow", "Ctrl") → its table name, or null. */
export function keyName(raw: string): string | null {
  const k = raw.toLowerCase().trim().replace(/\s+key$/, '').replace(/^(the|a)\s+/, '').replace(/\s+/g, '');
  const alias: Record<string, string> = { leftarrow: 'left', rightarrow: 'right', uparrow: 'up', downarrow: 'down', spacebar: 'space', control: 'ctrl', return: 'enter', esc: 'escape' };
  const n = alias[k] ?? k;
  return SCAN[n] ? n : null;
}

/** "ctrl+shift+s" → its keys, modifiers first; null when any part is not a key. */
export function comboKeys(combo: string): string[] | null {
  const parts = combo.split('+').map((p) => keyName(p));
  return parts.length && parts.every(Boolean) ? (parts as string[]) : null;
}

export type MouseButton = 'left' | 'right' | 'middle';

export interface LaneWindow {
  pid: number;
  process: string;
  title: string;
}

const HOLD_LIMIT_MS = 60_000;

const CSHARP = String.raw`
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class KeoLane {
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)] struct UNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public UNION u; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  public static int KeoPid = 0;
  static System.Collections.Generic.Dictionary<uint, string> Names = new System.Collections.Generic.Dictionary<uint, string>();
  static uint FgPid() { uint pid; GetWindowThreadProcessId(GetForegroundWindow(), out pid); return pid; }
  static bool Blocked() { return KeoPid != 0 && FgPid() == (uint)KeoPid; }
  static INPUT KeyIn(ushort scan, bool ext, bool down) {
    INPUT i = new INPUT(); i.type = 1; i.u.ki.wScan = scan; i.u.ki.dwFlags = 0x8u | (ext ? 0x1u : 0u) | (down ? 0u : 0x2u); return i;
  }
  static INPUT UniIn(char c, bool down) {
    INPUT i = new INPUT(); i.type = 1; i.u.ki.wScan = c; i.u.ki.dwFlags = 0x4u | (down ? 0u : 0x2u); return i;
  }
  static void Send(INPUT[] a) { SendInput((uint)a.Length, a, Marshal.SizeOf(typeof(INPUT))); }
  static INPUT MouseIn(uint flags, int dx, int dy, uint data) {
    INPUT i = new INPUT(); i.type = 0; i.u.mi.dwFlags = flags; i.u.mi.dx = dx; i.u.mi.dy = dy; i.u.mi.mouseData = data; return i;
  }
  public static string Run(string line) {
    string[] p = line.Split(new char[] { ' ' }, 4);
    switch (p[0]) {
      case "k": {
        if (Blocked()) return "x keo";
        Send(new INPUT[] { KeyIn(ushort.Parse(p[1]), p[2] == "1", p[3] == "1") }); return null;
      }
      case "m": {
        if (Blocked()) return "x keo";
        bool down = p[2] == "1"; uint f = p[1] == "r" ? (down ? 0x8u : 0x10u) : p[1] == "m" ? (down ? 0x20u : 0x40u) : (down ? 0x2u : 0x4u);
        Send(new INPUT[] { MouseIn(f, 0, 0, 0) }); return null;
      }
      case "v": {
        if (Blocked()) return "x keo";
        Send(new INPUT[] { MouseIn(0x1u, int.Parse(p[1]), int.Parse(p[2]), 0) }); return null;
      }
      case "w": {
        if (Blocked()) return "x keo";
        Send(new INPUT[] { MouseIn(0x800u, 0, 0, unchecked((uint)(int.Parse(p[1]) * 120))) }); return null;
      }
      case "t": {
        if (Blocked()) return "t " + p[1] + " -1";
        string text = Encoding.UTF8.GetString(Convert.FromBase64String(p[3]));
        bool shiftEnter = p[2] == "1";
        var list = new System.Collections.Generic.List<INPUT>();
        foreach (char c in text) {
          if (c == '\r') continue;
          if (c == '\n') {
            if (shiftEnter) list.Add(KeyIn(0x2a, false, true));
            list.Add(KeyIn(0x1c, false, true)); list.Add(KeyIn(0x1c, false, false));
            if (shiftEnter) list.Add(KeyIn(0x2a, false, false));
          } else { list.Add(UniIn(c, true)); list.Add(UniIn(c, false)); }
        }
        // In small batches, so a busy app keeps up and nothing is dropped.
        for (int s = 0; s < list.Count; s += 40) { Send(list.GetRange(s, Math.Min(40, list.Count - s)).ToArray()); System.Threading.Thread.Sleep(4); }
        return "t " + p[1] + " " + text.Length;
      }
      case "p": return "f " + p[1] + " pong";
      case "f": {
        IntPtr h = GetForegroundWindow(); uint pid; GetWindowThreadProcessId(h, out pid);
        var sb = new StringBuilder(300); GetWindowText(h, sb, 300);
        string name;
        if (!Names.TryGetValue(pid, out name)) { name = ""; try { name = Process.GetProcessById((int)pid).ProcessName; } catch { } Names[pid] = name; }
        return "f " + p[1] + " " + pid + "\t" + name + "\t" + sb.ToString().Replace("\t", " ").Replace("\n", " ");
      }
    }
    return null;
  }
}
`;

// Compiled once into a DLL next to the script (named by the code's hash), so later starts take a moment.
const SCRIPT = (dll: string) => `$ErrorActionPreference = 'Stop'
$dll = '${dll.replace(/'/g, "''")}'
if (Test-Path $dll) { Add-Type -Path $dll } else {
  Add-Type -OutputAssembly $dll -TypeDefinition @'
${CSHARP}
'@
  Add-Type -Path $dll
}
[KeoLane]::KeoPid = [int]$env:KEO_PID
[Console]::Out.WriteLine('ready')
[Console]::Out.Flush()
while ($null -ne ($line = [Console]::In.ReadLine())) {
  try { $r = [KeoLane]::Run($line) } catch { $r = 'e ' + $_.Exception.Message.Replace([char]10, ' ') }
  if ($r) { [Console]::Out.WriteLine($r); [Console]::Out.Flush() }
}
`;

export interface InputLaneOptions {
  /** Where the helper's script is written. */
  runtimeDir: string;
  log: { info(e: string, d?: Record<string, unknown>): void; warn(e: string, d?: Record<string, unknown>): void };
  /** Keo's own process (its windows never get keys). */
  keoPid?: number;
}

export class InputLane {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private nextId = 1;
  private waiting = new Map<number, (v: string) => void>();
  /** Keys and buttons held down now → when they are let go at the latest. */
  private held = new Map<string, ReturnType<typeof setTimeout>>();
  /** The last time Keo's own window was in front when a key was due (it got nothing). */
  blockedAt = 0;

  constructor(private readonly o: InputLaneOptions) {}

  supported(): boolean {
    return process.platform === 'win32';
  }

  /** Starts the helper (about a second; Live starts it as it turns on). */
  start(): Promise<void> {
    if (this.ready) return this.ready;
    const p = new Promise<void>((resolve, reject) => {
      if (!this.supported()) return reject(new Error('Live keys work on Windows only.'));
      fs.mkdirSync(this.o.runtimeDir, { recursive: true });
      const file = path.join(this.o.runtimeDir, 'keo-lane.ps1');
      const hash = createHash('sha1').update(CSHARP).digest('hex').slice(0, 10);
      fs.writeFileSync(file, `\ufeff${SCRIPT(path.join(this.o.runtimeDir, `keo-lane-${hash}.dll`))}`, 'utf8');
      const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const t0 = Date.now();
      const proc = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: 'pipe', env: { ...process.env, KEO_PID: String(this.o.keoPid ?? process.pid) } });
      this.proc = proc;
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', (raw) => {
        const line = raw.replace(/^\ufeff/, '');
        if (line === 'ready') {
          this.o.log.info('live.lane_ready', { ms: Date.now() - t0 });
          return resolve();
        }
        if (line === 'x keo') {
          this.blockedAt = Date.now();
          return;
        }
        if (line.startsWith('e ')) return this.o.log.warn('live.lane_error', { error: line.slice(2, 200) });
        const m = /^([ft]) (\d+) ([\s\S]*)$/.exec(line);
        if (m) {
          const w = this.waiting.get(Number(m[2]));
          this.waiting.delete(Number(m[2]));
          w?.(m[3]!);
        }
      });
      proc.on('exit', (code) => {
        this.o.log.warn('live.lane_exit', { code });
        this.proc = null;
        this.ready = null;
        for (const w of this.waiting.values()) w('');
        this.waiting.clear();
        for (const t of this.held.values()) clearTimeout(t);
        this.held.clear();
        reject(new Error('Keo’s keyboard helper stopped.'));
      });
      proc.on('error', (e) => this.o.log.warn('live.lane_spawn_failed', { error: e.message }));
    });
    this.ready = p;
    p.catch(() => {
      if (this.ready === p) this.ready = null;
    });
    return p;
  }

  private send(line: string): void {
    this.proc?.stdin.write(`${line}\n`);
  }

  /** A round trip through the helper (how quick it answers). */
  async ping(): Promise<boolean> {
    await this.start();
    return (await this.ask('p', '', 2000)) === 'pong';
  }

  private ask(kind: 'f' | 't' | 'p', rest: string, timeoutMs: number): Promise<string> {
    const id = this.nextId++;
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve('');
      }, timeoutMs);
      this.waiting.set(id, (v) => {
        clearTimeout(timer);
        resolve(v);
      });
      this.send(`${kind} ${id}${rest}`);
    });
  }

  /** The window in front (its process and title). */
  async front(): Promise<LaneWindow | null> {
    await this.start();
    const r = await this.ask('f', '', 2000);
    const [pid, proc, title] = r.split('\t');
    return pid ? { pid: Number(pid), process: proc ?? '', title: title ?? '' } : null;
  }

  private keyLine(key: string, down: boolean): string {
    const [scan, ext] = SCAN[key]!;
    return `k ${scan} ${ext ? 1 : 0} ${down ? 1 : 0}`;
  }

  /** Presses and holds a key (let go by up(), releaseAll(), or after a minute at the latest). */
  async down(key: string): Promise<void> {
    const k = keyName(key);
    if (!k) throw new Error(`“${key}” is not a key.`);
    await this.start();
    this.send(this.keyLine(k, true));
    this.hold(`key:${k}`, () => this.send(this.keyLine(k, false)));
  }

  async up(key: string): Promise<void> {
    const k = keyName(key);
    if (!k) throw new Error(`“${key}” is not a key.`);
    await this.start();
    this.send(this.keyLine(k, false));
    this.letGo(`key:${k}`);
  }

  /** A key or a combination ("ctrl+s"), tapped, or held for holdMs. */
  async press(combo: string, holdMs = 0): Promise<void> {
    const keys = comboKeys(combo);
    if (!keys) throw new Error(`“${combo}” is not a key.`);
    await this.start();
    for (const k of keys) this.send(this.keyLine(k, true));
    const release = () => {
      for (const k of [...keys].reverse()) this.send(this.keyLine(k, false));
    };
    if (holdMs > 0) {
      const id = `press:${keys.join('+')}`;
      this.hold(id, release, Math.min(holdMs, HOLD_LIMIT_MS));
      await new Promise((r) => setTimeout(r, Math.min(holdMs, HOLD_LIMIT_MS)));
    } else {
      // A real key press lasts a few milliseconds: games read state each frame and can miss a zero-length tap.
      await new Promise((r) => setTimeout(r, 30));
      release();
    }
  }

  /** A mouse button where the pointer is: a click, held for holdMs, or kept down (hold: true) until mouseUp. */
  async mouse(button: MouseButton, o: { holdMs?: number; hold?: boolean } = {}): Promise<void> {
    await this.start();
    const b = button[0]!;
    this.send(`m ${b} 1`);
    const id = `mouse:${b}`;
    if (o.hold) return this.hold(id, () => this.send(`m ${b} 0`));
    const ms = Math.min(Math.max(o.holdMs ?? 0, 30), HOLD_LIMIT_MS);
    this.hold(id, () => this.send(`m ${b} 0`), ms);
    await new Promise((r) => setTimeout(r, ms));
  }

  async mouseUp(button: MouseButton): Promise<void> {
    await this.start();
    this.send(`m ${button[0]} 0`);
    this.letGo(`mouse:${button[0]}`);
  }

  /** Moves the pointer by dx, dy (pixels; games read this as looking or aiming). */
  async move(dx: number, dy: number): Promise<void> {
    await this.start();
    this.send(`v ${Math.round(dx)} ${Math.round(dy)}`);
  }

  /** The mouse wheel where the pointer is (positive: up). */
  async wheel(clicks: number): Promise<void> {
    await this.start();
    this.send(`w ${Math.round(clicks)}`);
  }

  /**
   * Types text at the keyboard focus, as fast as the app takes it. New lines are Enter, or Shift+Enter
   * (newLineSafe) where Enter would send (chats, mail). Resolves with the characters typed, -1 when
   * Keo's own window was in front (nothing typed).
   */
  async type(text: string, o: { newLineSafe?: boolean } = {}): Promise<number> {
    await this.start();
    const r = await this.ask('t', ` ${o.newLineSafe ? 1 : 0} ${Buffer.from(text, 'utf8').toString('base64')}`, 10_000 + text.length * 20);
    return Number(r) || 0;
  }

  /** Lets go of everything Keo holds (Live stopped, "stop", or the user took over). */
  releaseAll(): void {
    for (const [id, t] of [...this.held]) {
      clearTimeout(t);
      this.held.delete(id);
      const [kind, k] = id.split(':') as [string, string];
      if (kind === 'key' && SCAN[k]) {
        this.send(this.keyLine(k, false));
      } else if (kind === 'press') {
        for (const key of k.split('+').reverse()) if (SCAN[key]) this.send(this.keyLine(key, false));
      } else if (kind === 'mouse') {
        this.send(`m ${k} 0`);
      }
    }
  }

  /** What Keo holds down now (for the Live brain: "W is held"). */
  holding(): string[] {
    return [...this.held.keys()].map((id) => id.replace(/^(key|press|mouse):/, (m) => (m === 'mouse:' ? 'mouse ' : '')));
  }

  private hold(id: string, release: () => void, ms = HOLD_LIMIT_MS): void {
    const old = this.held.get(id);
    if (old) clearTimeout(old);
    this.held.set(
      id,
      setTimeout(() => {
        this.held.delete(id);
        release();
      }, ms),
    );
  }

  private letGo(id: string): void {
    const t = this.held.get(id);
    if (t) clearTimeout(t);
    this.held.delete(id);
  }

  stop(): void {
    this.releaseAll();
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
    this.ready = null;
  }
}
