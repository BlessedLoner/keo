import type { Mark } from '../capabilities/screen';
import { BrowserWindow, globalShortcut, screen, type Rectangle } from 'electron';
import path from 'node:path';
import type { Logger } from '../logging/logger';
import type { Services } from '../services';

/** The Keo bar's window: long side along the screen edge, short side into the screen. */
const BAR_LONG = 560;
const BAR_DEEP = 250;
const BAR_GAP = 6;
type Dock = 'top' | 'bottom' | 'left' | 'right';
const RESULTS_W = 560;
const RESULTS_H = 700;
const VIDEO_W = 460;
const VIDEO_H = 760; // room for up to four task chips above the companion (the window is click-through)
const COMMAND_W = 680;
const COMMAND_H = 500;

export interface ShortcutStatus {
  accelerator: string;
  enabled: boolean;
  registered: boolean;
  error: string | null;
}

const webPreferences = (preload: string) => ({
  preload,
  contextIsolation: true,
  nodeIntegration: false,
  nodeIntegrationInWorker: false,
  sandbox: true,
  webSecurity: true,
  allowRunningInsecureContent: false,
  webviewTag: false,
  spellcheck: true,
  devTools: false,
});

/**
 * Owns the floating companion and the command bar. One instance of each,
 * created on demand and destroyed on shutdown (no orphans across restarts —
 * the app is single-instance).
 */
export class PresenceWindows {
  companion: BrowserWindow | null = null;
  command: BrowserWindow | null = null;
  private dragTimer: NodeJS.Timeout | null = null;
  private dragOffset = { x: 0, y: 0 };
  private shortcut: ShortcutStatus = { accelerator: '', enabled: false, registered: false, error: null };
  private voiceShortcut: ShortcutStatus = { accelerator: '', enabled: false, registered: false, error: null };
  /** Accelerators Keo registered (released before re-registering, so handlers never duplicate). */
  private registered: string[] = [];
  private quitting = false;

  constructor(
    private readonly services: Services,
    private readonly log: Logger,
    private readonly url: (hash: string) => string,
    private readonly preload: string,
    private readonly showMain: (view?: string) => void,
  ) {}

  // ---------------------------------------------------------------- the Keo bar
  /**
   * The Keo bar: a small island docked to one edge of the screen (top by default), movable along
   * it or to another edge by dragging. Its window is a click-through strip a little larger than
   * the island, so the island can expand and show its task list without the window resizing; only
   * the island itself takes the mouse.
   */
  syncCompanion(): void {
    const s = this.services.settings.get().companion;
    if (!s.enabled) {
      this.companion?.destroy();
      this.companion = null;
      return;
    }
    if (!this.companion || this.companion.isDestroyed()) this.createCompanion();
    this.companion?.setAlwaysOnTop(s.alwaysOnTop, 'screen-saver');
  }

  private barDisplay: Electron.Display | null = null;

  /** Where the bar's window goes for a dock and position along that edge. */
  private barBounds(dock: Dock, along: number, wa: Rectangle): Rectangle {
    const horizontal = dock === 'top' || dock === 'bottom';
    const width = horizontal ? BAR_LONG : BAR_DEEP;
    const height = horizontal ? BAR_DEEP : BAR_LONG;
    const a = Math.min(1, Math.max(0, along));
    if (horizontal) {
      const x = Math.round(wa.x + a * Math.max(0, wa.width - width));
      return { x, y: dock === 'top' ? wa.y + BAR_GAP : wa.y + wa.height - height - BAR_GAP, width, height };
    }
    const y = Math.round(wa.y + a * Math.max(0, wa.height - height));
    return { x: dock === 'left' ? wa.x + BAR_GAP : wa.x + wa.width - width - BAR_GAP, y, width, height };
  }

  private placeBar(win: BrowserWindow): void {
    const s = this.services.settings.get().companion;
    const display = this.barDisplay && screen.getAllDisplays().some((d) => d.id === this.barDisplay!.id) ? this.barDisplay : screen.getPrimaryDisplay();
    win.setBounds(this.barBounds(s.dock, s.along, display.workArea));
  }

  private createCompanion(): void {
    const s = this.services.settings.get().companion;
    const win = new BrowserWindow({
      width: BAR_LONG,
      height: BAR_DEEP,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false, // never steal focus from the app Keo is working in
      show: false,
      hasShadow: false,
      alwaysOnTop: s.alwaysOnTop,
      title: 'Keo bar',
      backgroundColor: '#00000000',
      webPreferences: webPreferences(this.preload),
    });
    win.setAlwaysOnTop(s.alwaysOnTop, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    this.placeBar(win);
    win.once('ready-to-show', () => win.showInactive());
    win.on('closed', () => {
      if (this.companion === win) this.companion = null;
    });
    void win.loadURL(this.url('#companion'));
    this.companion = win;
  }

  setCompanionInteractive(interactive: boolean): void {
    this.companion?.setIgnoreMouseEvents(!interactive, { forward: true });
  }

  /**
   * Manual drag (non-focusable windows cannot use native drag regions): the bar follows the mouse,
   * then glides to the nearest screen edge and stays at that point along it.
   */
  companionDrag(phase: 'start' | 'end'): void {
    const win = this.companion;
    if (!win) return;
    if (phase === 'start') {
      const c = screen.getCursorScreenPoint();
      const [x, y] = win.getPosition() as [number, number];
      this.dragOffset = { x: c.x - x, y: c.y - y };
      if (this.dragTimer) clearInterval(this.dragTimer);
      this.dragTimer = setInterval(() => {
        if (win.isDestroyed()) return;
        const p = screen.getCursorScreenPoint();
        win.setPosition(p.x - this.dragOffset.x, p.y - this.dragOffset.y);
      }, 16);
      return;
    }
    if (this.dragTimer) clearInterval(this.dragTimer);
    this.dragTimer = null;
    const p = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(p);
    const wa = display.workArea;
    // The nearest edge to where the mouse let go.
    const dist: Array<[Dock, number]> = [
      ['top', p.y - wa.y],
      ['bottom', wa.y + wa.height - p.y],
      ['left', p.x - wa.x],
      ['right', wa.x + wa.width - p.x],
    ];
    const dock = dist.sort((a, b) => a[1] - b[1])[0]![0];
    const horizontal = dock === 'top' || dock === 'bottom';
    const long = horizontal ? wa.width : wa.height;
    const pos = horizontal ? p.x - wa.x : p.y - wa.y;
    const along = Math.min(1, Math.max(0, (pos - BAR_LONG / 2) / Math.max(1, long - BAR_LONG)));
    this.barDisplay = display;
    this.gliding = true;
    this.glide(win, this.barBounds(dock, along, wa));
    this.services.settings.update({ companion: { dock, along: Math.round(along * 1000) / 1000 } });
  }

  /** Moves the bar to its place in a few short steps (Windows has no animated setBounds). */
  private glide(win: BrowserWindow, to: Rectangle): void {
    const from = win.getBounds();
    // A change of edge also changes the window's shape: resize at once, then glide into place.
    if (from.width !== to.width || from.height !== to.height) win.setBounds({ x: from.x, y: from.y, width: to.width, height: to.height });
    const start = win.getBounds();
    const steps = 9;
    let i = 0;
    const t = setInterval(() => {
      if (win.isDestroyed()) return clearInterval(t);
      i++;
      const k = 1 - Math.pow(1 - i / steps, 3);
      win.setPosition(Math.round(start.x + (to.x - start.x) * k), Math.round(start.y + (to.y - start.y) * k));
      if (i >= steps) {
        clearInterval(t);
        win.setBounds(to);
        this.gliding = false;
      }
    }, 16);
  }

  private gliding = false;

  onDisplaysChanged(): void {
    const win = this.companion;
    if (!win || win.isDestroyed() || this.gliding) return;
    this.placeBar(win);
  }

  // ---------------------------------------------------------------- command bar
  private createCommand(): BrowserWindow {
    const win = new BrowserWindow({
      width: COMMAND_W,
      height: COMMAND_H,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      alwaysOnTop: true,
      title: 'Keo command bar',
      backgroundColor: '#00000000',
      webPreferences: webPreferences(this.preload),
    });
    win.setAlwaysOnTop(true, 'floating');
    win.on('blur', () => {
      // Keep it open while Keo is working or waiting on the user; otherwise hide on blur.
      const p = this.services.presence.get();
      if (!this.quitting && p.state === 'idle' && !win.isDestroyed()) win.hide();
    });
    win.on('closed', () => {
      if (this.command === win) this.command = null;
    });
    void win.loadURL(this.url('#command'));
    this.command = win;
    return win;
  }

  showCommandBar(): void {
    // Remember what the user was looking at before the bar takes focus ("explain this error").
    void this.services
      .noteActiveWindow()
      .catch(() => undefined)
      .finally(() => this.revealCommandBar());
  }

  private revealCommandBar(): void {
    const win = this.command && !this.command.isDestroyed() ? this.command : this.createCommand();
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    win.setBounds({ x: Math.round(d.x + (d.width - COMMAND_W) / 2), y: Math.round(d.y + d.height * 0.18), width: COMMAND_W, height: COMMAND_H });
    const show = () => {
      win.show();
      win.focus();
      win.webContents.send('presence:command', { type: 'focus_input' });
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', show);
    else show();
  }

  hideCommandBar(): void {
    if (this.command && !this.command.isDestroyed()) this.command.hide();
  }

  toggleCommandBar(): void {
    if (this.command && !this.command.isDestroyed() && this.command.isVisible() && this.command.isFocused()) this.hideCommandBar();
    else this.showCommandBar();
  }

  // ---------------------------------------------------------------- shortcut
  /**
   * (Re-)registers both global shortcuts from settings — voice (Ctrl+K) and the
   * mini-chat (Ctrl+Shift+K) — and records each outcome. Everything Keo
   * registered before is released first, so handlers are never duplicated.
   */
  syncShortcut(): ShortcutStatus {
    const s = this.services.settings.get().shortcuts;
    for (const a of this.registered.splice(0)) globalShortcut.unregister(a);
    const reg = (accelerator: string, enabled: boolean, fn: () => void, what: string, taken: string | null): ShortcutStatus => {
      const st: ShortcutStatus = { accelerator, enabled, registered: false, error: null };
      if (!enabled) return st;
      if (taken && taken.toLowerCase() === accelerator.toLowerCase()) {
        st.error = `${accelerator} is already used by another Keo shortcut. Choose a different one.`;
        return st;
      }
      try {
        const ok = globalShortcut.register(accelerator, fn);
        st.registered = ok && globalShortcut.isRegistered(accelerator);
        if (st.registered) this.registered.push(accelerator);
        else st.error = `${accelerator} is already used by another application. Choose a different shortcut in Settings → Voice & shortcuts.`;
      } catch (e) {
        st.error = `Invalid shortcut: ${(e as Error).message}`;
      }
      this.log.info('shortcut.register', { what, accelerator, registered: st.registered });
      return st;
    };
    this.voiceShortcut = reg(s.voice, s.voiceEnabled, () => this.services.toggleVoiceMode(), 'voice', null);
    this.shortcut = reg(s.commandBar, s.commandBarEnabled, () => this.toggleCommandBar(), 'command', s.voiceEnabled ? s.voice : null);
    const taken = [s.voiceEnabled ? s.voice : null, s.commandBarEnabled ? s.commandBar : null].find((a) => a && a.toLowerCase() === s.pencil.toLowerCase()) ?? null;
    this.pencilShortcut = reg(s.pencil, s.pencilEnabled, () => void (this.pencil ? this.services.pencilCancel() : this.services.startPencil()), 'pencil', taken);
    // Live mode: Keo works while the user talks.
    reg('CommandOrControl+Shift+L', true, () => this.services.toggleLive(), 'live', [s.voiceEnabled ? s.voice : null, s.commandBarEnabled ? s.commandBar : null, s.pencilEnabled ? s.pencil : null].find((a) => a && a.toLowerCase().replace('commandorcontrol', 'control') === 'control+shift+l') ?? null);
    return this.shortcut;
  }

  private pencilShortcut: ShortcutStatus = { accelerator: '', enabled: false, registered: false, error: null };

  pencilShortcutStatus(): ShortcutStatus {
    return { ...this.pencilShortcut };
  }

  voiceShortcutStatus(): ShortcutStatus {
    return { ...this.voiceShortcut };
  }

  shortcutStatus(): ShortcutStatus {
    return { ...this.shortcut };
  }

  roleOf(id: number): 'companion' | 'command' | 'results' | 'pencil' | 'keomode' | 'marks' | 'video' | 'control' | null {
    if (this.controlWin && !this.controlWin.isDestroyed() && this.controlWin.webContents.id === id) return 'control';
    if (this.video && !this.video.isDestroyed() && this.video.webContents.id === id) return 'video';
    if (this.marksWin && !this.marksWin.isDestroyed() && this.marksWin.webContents.id === id) return 'marks';
    if (this.keoMode && !this.keoMode.isDestroyed() && this.keoMode.webContents.id === id) return 'keomode';
    if (this.pencil && !this.pencil.isDestroyed() && this.pencil.webContents.id === id) return 'pencil';
    if (this.companion && !this.companion.isDestroyed() && this.companion.webContents.id === id) return 'companion';
    if (this.command && !this.command.isDestroyed() && this.command.webContents.id === id) return 'command';
    if (this.results && !this.results.isDestroyed() && this.results.webContents.id === id) return 'results';
    return null;
  }

  // ---------------------------------------------------------------- Full control banner
  controlWin: BrowserWindow | null = null;
  private stopKeyOn = false;

  /** The glowing frame around the screen while Keo works: one thin, click-through window per edge. */
  private glowWins: BrowserWindow[] = [];

  /**
   * While Keo uses the computer: a soft glow around the edges of the screen and a small
   * “Keo is working here — Stop” tab hanging from the top. Everything stays on top, never takes
   * focus and is left out of screen pictures (content protection) so Keo never sees or clicks it.
   * The edges let every click through, so nothing under them is ever blocked.
   */
  /** The glow should be showing (it shows as soon as its windows exist). */
  private glowShown = false;
  /** The screens the glow was built for (rebuilt when they change). */
  private glowLayout = '';

  /**
   * Builds the glow ahead of time, hidden, so it appears the instant Keo starts working (building
   * windows on demand took seconds). One frame on every screen; the tab on the main screen.
   */
  prepareControlGlow(): void {
    const displays = screen.getAllDisplays();
    const layout = JSON.stringify([screen.getPrimaryDisplay().id, displays.map((d) => d.bounds)]);
    if (layout === this.glowLayout && this.controlWin && !this.controlWin.isDestroyed()) return;
    this.destroyGlow();
    this.glowLayout = layout;
    const overlay = (x: number, y: number, width: number, height: number, hash: string, clickThrough: boolean): BrowserWindow => {
      const win = new BrowserWindow({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
        frame: false,
        transparent: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        alwaysOnTop: true,
        backgroundColor: '#00000000',
        webPreferences: webPreferences(this.preload),
      });
      win.setAlwaysOnTop(true, 'screen-saver');
      win.setContentProtection(true);
      if (clickThrough) win.setIgnoreMouseEvents(true);
      void win.loadURL(this.url(hash));
      win.webContents.once('did-finish-load', () => {
        if (!win.isDestroyed() && this.glowShown) win.showInactive();
      });
      return win;
    };
    const t = 14; // how far the glow reaches in from each edge
    this.glowWins = displays.flatMap(({ bounds: b }) => [
      overlay(b.x, b.y, b.width, t, '#glow-top', true),
      overlay(b.x, b.y + b.height - t, b.width, t, '#glow-bottom', true),
      overlay(b.x, b.y + t, t, b.height - 2 * t, '#glow-left', true),
      overlay(b.x + b.width - t, b.y + t, t, b.height - 2 * t, '#glow-right', true),
    ]);
    const p = screen.getPrimaryDisplay().bounds;
    const width = 340;
    const win = overlay(p.x + (p.width - width) / 2, p.y, width, 46, '#control', false);
    win.on('closed', () => {
      if (this.controlWin === win) this.controlWin = null;
    });
    this.controlWin = win;
  }

  private destroyGlow(): void {
    const w = this.controlWin;
    this.controlWin = null;
    if (w && !w.isDestroyed()) w.destroy();
    for (const g of this.glowWins) if (!g.isDestroyed()) g.destroy();
    this.glowWins = [];
    this.glowLayout = '';
  }

  /** Shows the glow at once (it is built ahead of time). */
  showControlBanner(): void {
    this.glowShown = true;
    this.prepareControlGlow();
    for (const w of [...this.glowWins, this.controlWin]) if (w && !w.isDestroyed() && !w.isVisible() && !w.webContents.isLoading()) w.showInactive();
  }

  /** Hides the glow (kept, hidden, for next time). */
  hideControlBanner(): void {
    this.glowShown = false;
    for (const w of [...this.glowWins, this.controlWin]) if (w && !w.isDestroyed() && w.isVisible()) w.hide();
  }

  /** The banner in physical screen pixels (what Keo's clicks use). */
  controlBannerBounds(): { x: number; y: number; width: number; height: number } | null {
    const w = this.controlWin;
    if (!w || w.isDestroyed() || !w.isVisible()) return null;
    return screen.dipToScreenRect(null, w.getBounds());
  }

  controlBannerAside(aside: boolean): void {
    const w = this.controlWin;
    if (!w || w.isDestroyed()) return;
    if (aside) w.hide();
    else w.showInactive();
  }

  /** Esc stops Keo while it is in control (released while Keo presses Esc itself). */
  controlStopKey(on: boolean): void {
    if (on === this.stopKeyOn) return;
    this.stopKeyOn = on;
    try {
      if (on) {
        if (!globalShortcut.register('Escape', () => void this.services.stopAll())) this.log.warn('fullcontrol.esc_unavailable');
      } else if (globalShortcut.isRegistered('Escape')) globalShortcut.unregister('Escape');
    } catch (e) {
      this.log.warn('fullcontrol.esc_error', { error: String(e) });
    }
  }

  // ---------------------------------------------------------------- Keo's marks on the screen
  marksWin: BrowserWindow | null = null;
  private marksNow: { marks: Mark[]; seconds: number } | null = null;
  private marksTimer: NodeJS.Timeout | null = null;

  /**
   * Shows Keo's marks over the screen: a click-through, never-focused window sized to the marked
   * area only (a window covering a whole video would make the browser pause painting it). The marks
   * use 0–1000 coordinates of `bounds` (the display Keo saw) and are sent in the window's own pixels.
   */
  showMarks(bounds: { x: number; y: number; width: number; height: number } | null, marks: Mark[], seconds: number): void {
    this.hideMarks();
    const d = bounds ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).bounds;
    const px = (v: number) => (v / 1000) * d.width;
    const py = (v: number) => (v / 1000) * d.height;
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const take = (x: number, y: number) => {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    };
    for (const m of marks) {
      const w = px(m.w ?? (m.shape === 'circle' ? 80 : 0));
      const h = py(m.h ?? (m.shape === 'circle' ? (m.w ?? 80) : 0));
      if (m.shape === 'circle' || m.shape === 'label') {
        take(px(m.x) - w / 2, py(m.y) - h / 2);
        take(px(m.x) + w / 2, py(m.y) + h / 2);
      } else {
        take(px(m.x), py(m.y));
        take(px(m.x) + w, py(m.y) + h);
      }
      if (m.shape === 'arrow') take(px(m.fromX ?? m.x - 80), py(m.fromY ?? m.y - 80));
      if (m.label) take(px(m.x) + 260, py(m.y) + 40);
    }
    const pad = 70;
    const bx = Math.max(0, Math.floor(x0 - pad));
    const by = Math.max(0, Math.floor(y0 - pad));
    const bw = Math.min(d.width, Math.ceil(x1 + pad)) - bx;
    const bh = Math.min(d.height, Math.ceil(y1 + pad)) - by;
    if (bw < 10 || bh < 10) return;
    // In the window's own pixels.
    const local = marks.map((m) => ({
      ...m,
      x: px(m.x) - bx,
      y: py(m.y) - by,
      ...(m.w !== undefined ? { w: px(m.w) } : {}),
      ...(m.h !== undefined ? { h: py(m.h) } : {}),
      ...(m.fromX !== undefined ? { fromX: px(m.fromX) - bx } : {}),
      ...(m.fromY !== undefined ? { fromY: py(m.fromY) - by } : {}),
    }));
    this.marksNow = { marks: local, seconds };
    const win = new BrowserWindow({
      x: d.x + bx,
      y: d.y + by,
      width: bw,
      height: bh,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      backgroundColor: '#00000000',
      webPreferences: webPreferences(this.preload),
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
    win.on('closed', () => {
      if (this.marksWin === win) this.marksWin = null;
    });
    void win.loadURL(this.url('#marks'));
    win.webContents.once('did-finish-load', () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    this.marksWin = win;
    this.marksTimer = setTimeout(() => this.hideMarks(), seconds * 1000 + 700);
  }

  currentMarks(): { marks: Mark[]; seconds: number } | null {
    return this.marksNow;
  }

  hideMarks(): void {
    if (this.marksTimer) clearTimeout(this.marksTimer);
    this.marksTimer = null;
    const w = this.marksWin;
    this.marksWin = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  // ---------------------------------------------------------------- Keo mode
  keoMode: BrowserWindow | null = null;

  /** The full-screen, animated Keo on the display under the mouse (Esc or the close button leaves). */
  showKeoMode(): void {
    if (this.keoMode && !this.keoMode.isDestroyed()) {
      this.keoMode.show();
      this.keoMode.focus();
      return;
    }
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const win = new BrowserWindow({
      ...d.bounds,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: false,
      show: false,
      title: 'Keo mode',
      backgroundColor: '#000000',
      webPreferences: webPreferences(this.preload),
    });
    win.setBounds(d.bounds);
    win.on('closed', () => {
      if (this.keoMode === win) this.keoMode = null;
    });
    void win.loadURL(this.url('#keomode'));
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    this.keoMode = win;
  }

  hideKeoMode(): void {
    const w = this.keoMode;
    this.keoMode = null;
    if (w && !w.isDestroyed()) w.destroy();
  }

  // ---------------------------------------------------------------- Keo's pencil
  pencil: BrowserWindow | null = null;

  /**
   * Where the Keo bar sits, inside the pencil layer (DIPs from its top-left), and its edge: the pencil
   * opens as the bar itself, grown into its tools, in the same place. Null when the bar is off or on
   * another display (the pencil then uses the top of the screen).
   */
  pencilBar(bounds: { x: number; y: number; width: number; height: number }): { dock: Dock; x: number; y: number; width: number; height: number } | null {
    const win = this.companion;
    if (!win || win.isDestroyed()) return null;
    const b = win.getBounds();
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    if (cx < bounds.x || cy < bounds.y || cx > bounds.x + bounds.width || cy > bounds.y + bounds.height) return null;
    return { dock: this.services.settings.get().companion.dock, x: b.x - bounds.x, y: b.y - bounds.y, width: b.width, height: b.height };
  }

  /** The Keo bar was hidden for the pencil (it comes back when the pencil closes). */
  private barHiddenForPencil = false;

  /** The drawing layer over one display (it takes focus, so Esc and typing work). */
  showPencil(bounds: { x: number; y: number; width: number; height: number }): void {
    this.hidePencil();
    // The pencil grows out of the Keo bar: the bar itself steps aside until the pencil closes.
    if (this.companion && !this.companion.isDestroyed() && this.companion.isVisible()) {
      this.companion.hide();
      this.barHiddenForPencil = true;
    }
    const win = new BrowserWindow({
      ...bounds,
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      title: 'Keo pencil',
      backgroundColor: '#00000000',
      webPreferences: webPreferences(this.preload),
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setBounds(bounds);
    win.on('closed', () => {
      if (this.pencil === win) this.pencil = null;
      this.restoreBar();
    });
    void win.loadURL(this.url('#pencil'));
    win.webContents.once('did-finish-load', () => {
      if (win.isDestroyed()) return;
      win.show();
      win.focus();
    });
    this.pencil = win;
  }

  hidePencil(): void {
    const w = this.pencil;
    this.pencil = null;
    if (w && !w.isDestroyed()) w.destroy();
    this.restoreBar();
  }

  private restoreBar(): void {
    if (!this.barHiddenForPencil) return;
    this.barHiddenForPencil = false;
    if (this.companion && !this.companion.isDestroyed()) this.companion.showInactive();
  }

  // ---------------------------------------------------------------- research results
  results: BrowserWindow | null = null;

  /** The animated results window (latest research result), at the right of the screen, without stealing focus. */
  showResults(): void {
    let win = this.results && !this.results.isDestroyed() ? this.results : null;
    if (!win) {
      win = new BrowserWindow({
        width: RESULTS_W,
        height: RESULTS_H,
        frame: false,
        transparent: true,
        resizable: true,
        minWidth: 420,
        minHeight: 420,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: false,
        show: false,
        alwaysOnTop: true,
        title: 'Keo research results',
        backgroundColor: '#00000000',
        webPreferences: webPreferences(this.preload),
      });
      win.setAlwaysOnTop(true, 'floating');
      win.on('closed', () => {
        if (this.results === win) this.results = null;
      });
      void win.loadURL(this.url('#results'));
      this.results = win;
    }
    const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const w = Math.min(RESULTS_W, d.width - 40);
    const h = Math.min(RESULTS_H, d.height - 40);
    win.setBounds({ x: Math.round(d.x + d.width - w - 24), y: Math.round(d.y + (d.height - h) / 2), width: w, height: h });
    const show = () => {
      win!.showInactive();
      win!.webContents.send('presence:command', { type: 'results_open' });
      // A window shown without focus may keep its first frame until something repaints it.
      setTimeout(() => {
        if (!win!.isDestroyed()) win!.webContents.invalidate();
      }, 700);
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', show);
    else show();
  }

  hideResults(): void {
    this.resultsAside = 0;
    if (this.results && !this.results.isDestroyed()) this.results.hide();
  }

  private resultsAside = 0;

  /**
   * While Keo controls the desktop the results window steps aside (it floats on top and would
   * cover the app or take the click); it comes back, without taking focus, when the work is done —
   * unless the user closed it meanwhile.
   */
  stepAsideResults(): (() => void) | undefined {
    const win = this.results;
    if (!win || win.isDestroyed() || (!win.isVisible() && this.resultsAside === 0)) return undefined;
    this.resultsAside++;
    if (win.isVisible()) win.hide();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (this.resultsAside === 0) return; // closed by the user meanwhile
      this.resultsAside--;
      if (this.resultsAside > 0) return;
      setTimeout(() => {
        if (this.resultsAside === 0 && !win.isDestroyed() && !win.isVisible() && this.results === win) {
          win.showInactive();
          win.webContents.invalidate();
        }
      }, 400);
    };
  }

  // ---------------------------------------------------------------- video preview
  video: BrowserWindow | null = null;

  /** The video preview window, at the left of the screen, without stealing focus (the user may be talking to Keo). */
  showVideo(): void {
    let win = this.video && !this.video.isDestroyed() ? this.video : null;
    if (win?.isVisible()) return;
    if (!win) {
      win = new BrowserWindow({
        width: VIDEO_W,
        height: VIDEO_H,
        frame: false,
        transparent: true,
        resizable: true,
        minWidth: 360,
        minHeight: 480,
        maximizable: false,
        fullscreenable: false,
        skipTaskbar: false,
        show: false,
        alwaysOnTop: true,
        title: 'Keo video preview',
        backgroundColor: '#00000000',
        webPreferences: webPreferences(this.preload),
      });
      win.setAlwaysOnTop(true, 'floating');
      win.on('closed', () => {
        if (this.video === win) this.video = null;
      });
      void win.loadURL(this.url('#video'));
      this.video = win;
      const d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      const w = Math.min(VIDEO_W, d.width - 40);
      const h = Math.min(VIDEO_H, d.height - 40);
      win.setBounds({ x: Math.round(d.x + 24), y: Math.round(d.y + (d.height - h) / 2), width: w, height: h });
    }
    const show = () => {
      win!.showInactive();
      win!.webContents.send('presence:command', { type: 'video_open' });
      setTimeout(() => {
        if (!win!.isDestroyed()) win!.webContents.invalidate();
      }, 700);
    };
    if (win.webContents.isLoading()) win.webContents.once('did-finish-load', show);
    else show();
  }

  hideVideo(): void {
    if (this.video && !this.video.isDestroyed()) this.video.hide();
  }

  broadcast(channel: string, payload: unknown): void {
    for (const w of [this.companion, this.command, this.results, this.pencil, this.keoMode, this.video]) if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }

  openMain(view?: string): void {
    this.showMain(view);
  }

  shutdown(): void {
    this.quitting = true;
    if (this.dragTimer) clearInterval(this.dragTimer);
    globalShortcut.unregisterAll();
    this.companion?.destroy();
    this.command?.destroy();
    this.results?.destroy();
    this.video?.destroy();
    this.video = null;
    this.pencil?.destroy();
    this.pencil = null;
    this.keoMode?.destroy();
    this.keoMode = null;
    this.hideMarks();
    this.companion = null;
    this.command = null;
    this.results = null;
  }
}

export const presenceWindowPaths = { preload: (dir: string) => path.join(dir, '../preload/index.js') };
