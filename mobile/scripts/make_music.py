"""
Keo's own music and extra sound effects for the phone's quick video editor, made from scratch with
numpy (no samples, no downloads, nothing to license). Every song is 16 bars at an exact tempo and
starts on a beat, so the editor knows where each beat is without listening.

    python mobile/scripts/make_music.py <folder for the WAV files> [song ...]

Then mobile/scripts/encode.ps1 turns the songs into the M4A files in mobile/assets/music.
"""
import sys, wave, os
import numpy as np

SR = 44100
A4 = 440.0
rng = np.random.default_rng(7)
NAMES = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'Ab': 8, 'A': 9, 'A#': 10, 'Bb': 10, 'B': 11}


def hz(note):
    """'A3' or a MIDI number → frequency."""
    if isinstance(note, str):
        note = NAMES[note[:-1]] + 12 * (int(note[-1]) + 1)
    return A4 * 2 ** ((note - 69) / 12)


def midi(note):
    return NAMES[note[:-1]] + 12 * (int(note[-1]) + 1)


def t_(sec):
    return np.arange(int(sec * SR)) / SR


def env(n, a, d, s, r, hold):
    """Attack, decay, sustain level, release; `hold` seconds before the release."""
    t = np.arange(n) / SR
    e = np.where(t < a, t / max(a, 1e-4), s + (1 - s) * np.exp(-(t - a) / max(d, 1e-4)))
    return e * np.where(t > hold, np.exp(-(t - hold) / max(r, 1e-4)), 1.0)


def fft_filter(x, lo=0.0, hi=20000.0, slope=2.0):
    """Smooth high-pass at `lo` and low-pass at `hi`."""
    n = len(x)
    size = 1 << int(np.ceil(np.log2(n + SR // 4)))
    X = np.fft.rfft(x, size)
    f = np.fft.rfftfreq(size, 1 / SR) + 1e-9
    g = 1 / np.sqrt(1 + (f / hi) ** (2 * slope))
    if lo > 0:
        g = g / np.sqrt(1 + (lo / f) ** (2 * slope))
    return np.fft.irfft(X * g, size)[:n]


def saw(f, sec, bright=9000.0, soft=1.0):
    """A saw from its partials: never any aliasing, darker with a lower `bright`."""
    t = t_(sec)
    out = np.zeros(len(t))
    k = 1
    while k * f < min(bright * 2.5, 18000) and k < 60:
        out += np.sin(2 * np.pi * k * f * t + k) / k ** soft / (1 + (k * f / bright) ** 2)
        k += 1
    return out * 0.6


def square(f, sec, bright=5000.0):
    t = t_(sec)
    out = np.zeros(len(t))
    k = 1
    while k * f < min(bright * 2.5, 18000) and k < 60:
        out += np.sin(2 * np.pi * k * f * t) / k / (1 + (k * f / bright) ** 2)
        k += 2
    return out * 0.7


# -- instruments: (note, seconds) → mono -------------------------------------------------------------

def supersaw(note, sec, bright=5000):
    f = hz(note)
    x = sum(saw(f * 2 ** (c / 1200), sec + 0.25, bright) for c in (-11, -4, 4, 11)) / 3
    return x * env(len(x), 0.012, 0.5, 0.7, 0.09, sec)


def pluck(note, sec, bright=6000):
    f = hz(note)
    t = t_(max(sec, 0.6))
    out = np.zeros(len(t))
    for k in range(1, 16):
        if k * f > 16000:
            break
        out += np.sin(2 * np.pi * k * f * t) / k * np.exp(-t * (3.5 + 1.6 * k * f / 700)) / (1 + (k * f / bright) ** 2)
    return out * np.minimum(1, t * 500)


def bell(note, sec):
    f = hz(note)
    t = t_(max(sec, 1.6))
    m = np.sin(2 * np.pi * f * 3.5 * t) * 1.6 * np.exp(-t * 4)
    return (np.sin(2 * np.pi * f * t + m) * 0.7 + np.sin(2 * np.pi * f * 2 * t) * 0.2 * np.exp(-t * 3)) * np.exp(-t * 2.4) * np.minimum(1, t * 600)


def mallet(note, sec):
    f = hz(note)
    t = t_(0.7)
    return (np.sin(2 * np.pi * f * t) + 0.35 * np.sin(2 * np.pi * f * 3.93 * t) * np.exp(-t * 22) + 0.12 * np.sin(2 * np.pi * f * 9.2 * t) * np.exp(-t * 50)) * np.exp(-t * 7) * np.minimum(1, t * 900)


def rhodes(note, sec):
    f = hz(note)
    t = t_(sec + 0.4)
    m = np.sin(2 * np.pi * f * t) * 0.9 * np.exp(-t * 1.2) + np.sin(2 * np.pi * f * 14 * t) * 0.12 * np.exp(-t * 16)
    x = np.sin(2 * np.pi * f * t + m) + 0.25 * np.sin(4 * np.pi * f * t) * np.exp(-t * 2)
    return x * env(len(t), 0.006, 1.6, 0.25, 0.15, sec) * (1 + 0.08 * np.sin(2 * np.pi * 4.6 * t))


def piano(note, sec):
    f = hz(note)
    n = midi(note) if isinstance(note, str) else note
    t = t_(sec + 1.0)
    out = np.zeros(len(t))
    for k in range(1, 14):
        fk = f * k * np.sqrt(1 + 0.0004 * k * k)
        if fk > 12000:
            break
        decay = 0.7 + 0.55 * k + max(0, n - 60) * 0.03
        a = 1 / k ** 1.25 * (0.6 if k == 7 else 1)
        for cents in (-0.8, 0.9):
            out += 0.5 * a * np.sin(2 * np.pi * fk * 2 ** (cents / 1200) * t + k) * np.exp(-t * decay)
    knock = fft_filter(rng.standard_normal(len(t)), 200, 1400) * np.exp(-t * 70) * 0.25
    return (out + knock) * np.minimum(1, t * 350) * np.where(t > sec, np.exp(-(t - sec) * 5), 1)


def strings(note, sec):
    f = hz(note)
    x = np.zeros(int((sec + 1.2) * SR))
    t = np.arange(len(x)) / SR
    for c, v in ((-9, 5.1), (-3, 4.6), (4, 5.6), (10, 4.9)):
        ph = 2 * np.pi * f * 2 ** (c / 1200) * t + 0.05 * f / 200 * np.sin(2 * np.pi * v * t + c)
        for k in range(1, 14):
            if k * f > 7000:
                break
            x += np.sin(k * ph + c) / k ** 1.3 / (1 + (k * f / 2200) ** 2)
    return x * 0.35 * env(len(x), 0.5, 1.5, 0.85, 0.5, sec)


def brass(note, sec):
    f = hz(note)
    t = t_(sec + 0.3)
    out = np.zeros(len(t))
    swell = 1 - np.exp(-t * 24)
    for k in range(1, 22):
        if k * f > 9000:
            break
        out += np.sin(2 * np.pi * k * f * t + 0.02 * np.sin(2 * np.pi * 5 * t)) / k ** 0.8 * swell ** (1 + k * 0.25) / (1 + (k * f / 3200) ** 2)
    return out * 0.5 * env(len(t), 0.02, 0.35, 0.6, 0.06, sec)


def sub(note, sec, drive=1.4):
    f = hz(note)
    t = t_(sec + 0.05)
    x = np.sin(2 * np.pi * f * t) + 0.18 * np.sin(4 * np.pi * f * t)
    return np.tanh(x * drive) * env(len(t), 0.006, 0.8, 0.75, 0.03, sec) * 0.8


def synbass(note, sec):
    x = saw(hz(note), sec + 0.06, 900) + 0.7 * np.sin(2 * np.pi * hz(note) * t_(sec + 0.06))
    return x * env(len(x), 0.004, 0.16, 0.45, 0.025, sec)


def b808(note, sec, slide=None):
    f = hz(note)
    t = t_(sec + 0.08)
    fr = f * (1 + 1.6 * np.exp(-t * 45))
    if slide:
        k = np.clip((t - sec * 0.6) / max(sec * 0.25, 1e-3), 0, 1)
        fr = fr * (hz(slide) / f) ** k
    ph = 2 * np.pi * np.cumsum(fr) / SR
    return np.tanh(np.sin(ph) * 2.2) * np.exp(-t * 0.9) * env(len(t), 0.003, 9, 1, 0.04, sec) * 0.85


def logdrum(note, sec):
    """The amapiano bass: a woody hit whose pitch drops into a deep note."""
    f = hz(note)
    t = t_(max(sec, 0.45))
    fr = f * (1 + 0.9 * np.exp(-t * 30))
    ph = 2 * np.pi * np.cumsum(fr) / SR
    x = np.sin(ph + 1.8 * np.exp(-t * 14) * np.sin(ph * 2)) + 0.3 * np.sin(ph * 3) * np.exp(-t * 25)
    return np.tanh(x * 1.6) * np.exp(-t * 5.2) * np.minimum(1, t * 900) * 0.9


# -- drums --------------------------------------------------------------------------------------------

def kick(punch=1.0, deep=48, length=0.42):
    t = t_(length)
    ph = 2 * np.pi * np.cumsum(deep + 130 * punch * np.exp(-t * 38)) / SR
    return np.tanh(np.sin(ph) * 1.7) * np.exp(-t * 7.5) + rng.standard_normal(len(t)) * np.exp(-t * 400) * 0.25


def snare(tone=190, length=0.28, bright=8500):
    t = t_(length)
    n = fft_filter(rng.standard_normal(len(t)), 900, bright)
    return np.sin(2 * np.pi * tone * t * (1 + 0.4 * np.exp(-t * 60))) * np.exp(-t * 22) * 0.6 + n * np.exp(-t * 15) * 0.75


def clap():
    t = t_(0.35)
    n = fft_filter(rng.standard_normal(len(t)), 900, 6500)
    e = np.exp(-t * 16) * 0.6
    for d in (0, 0.011, 0.022):
        e = np.maximum(e * (t >= 0.022), np.where(t >= d, np.exp(-(t - d) * 180), 0))
    e = np.where(t > 0.022, np.maximum(e, 0.75 * np.exp(-(t - 0.022) * 17)), e)
    return n * e * 1.3


def hat(length=0.05, bright=1.0):
    t = t_(max(length * 3, 0.05))
    return fft_filter(rng.standard_normal(len(t)), 7000, 15000 * bright, 3) * np.exp(-t / length * 2.2) * 0.8


def shaker():
    t = t_(0.09)
    return fft_filter(rng.standard_normal(len(t)), 5000, 11000) * np.minimum(1, t * 60) * np.exp(-t * 38) * 0.9


def rim():
    t = t_(0.08)
    return (np.sin(2 * np.pi * 1720 * t) + 0.6 * np.sin(2 * np.pi * 860 * t)) * np.exp(-t * 90) * 0.7


def conga(f=210):
    t = t_(0.28)
    return np.sin(2 * np.pi * np.cumsum(f * (1 + 0.25 * np.exp(-t * 60))) / SR) * np.exp(-t * 15) * 0.8


def stomp():
    t = t_(0.5)
    ph = 2 * np.pi * np.cumsum(55 + 70 * np.exp(-t * 26)) / SR
    return np.sin(ph) * np.exp(-t * 9) + fft_filter(rng.standard_normal(len(t)), 60, 900) * np.exp(-t * 26) * 1.4


def crash(length=2.2):
    t = t_(length)
    return fft_filter(rng.standard_normal(len(t)), 3500, 13000) * np.exp(-t * 2.4) * 0.5


def rise(sec):
    t = t_(sec)
    n = rng.standard_normal(len(t))
    dark, light = fft_filter(n, 300, 1500), fft_filter(n, 2500, 12000)
    k = t / sec
    return (dark * (1 - k) + light * k) * k ** 2 * 0.6


# -- the mixer ----------------------------------------------------------------------------------------

class Song:
    def __init__(self, bpm, bars=16, swing=0.0):
        self.beat = 60 / bpm
        self.bars = bars
        self.swing = swing
        self.n = int(round(bars * 4 * self.beat * SR))
        self.buses = {}

    def at(self, bar, step):
        """A sixteenth of a bar (0–15, fractions allowed) → seconds; off sixteenths are late with swing."""
        s = self.swing * self.beat / 4 if int(step) % 2 == 1 else 0
        return (bar * 4 + step / 4) * self.beat + s

    def put(self, bus, x, sec, gain=1.0, pan=0.0):
        """Mixes a sound in at a time. What rings past the end comes back at the start, so the song loops."""
        b = self.buses.setdefault(bus, np.zeros((2, self.n)))
        i = int(round(sec * SR)) % self.n
        l, r = np.cos((pan + 1) * np.pi / 4) * gain, np.sin((pan + 1) * np.pi / 4) * gain
        x = x[: self.n]
        k = min(len(x), self.n - i)
        for ch, g in ((0, l), (1, r)):
            b[ch, i:i + k] += x[:k] * g
            b[ch, :len(x) - k] += x[k:] * g

    def drum(self, bus, make, pattern, bars, gain=1.0, pan=0.0, human=0.06):
        """`pattern`: 16 characters, x a hit, o a soft one, X an accent."""
        kinds = [make() for _ in range(4)]
        for bar in bars:
            for s, c in enumerate(pattern):
                if c in 'xoX':
                    g = {'x': 1, 'o': 0.5, 'X': 1.25}[c] * (1 + rng.uniform(-human, human))
                    self.put(bus, kinds[rng.integers(4)], self.at(bar, s), gain * g, pan)

    def duck(self, depth=0.6, hits=(0, 4, 8, 12), bars=None, length=0.22):
        """The pumping of dance music: a gain that dips on each hit."""
        g = np.ones(self.n)
        t = np.arange(int(length * 1.6 * SR)) / SR
        dip = 1 - depth * np.exp(-t / (length * 0.45))
        for bar in bars if bars is not None else range(self.bars):
            for s in hits:
                i = int(round(self.at(bar, s) * SR))
                idx = (np.arange(len(dip)) + i) % self.n
                g[idx] = np.minimum(g[idx], dip)
        return g

    def space(self, bus, amount=0.25, sec=1.6, damp=5000, before=0.018):
        """A stereo room: the bus played into decaying noise. Around the loop's end too."""
        b = self.buses[bus]
        t = np.arange(int(sec * SR)) / SR
        out = np.zeros_like(b)
        for ch in range(2):
            ir = fft_filter(rng.standard_normal(len(t)), 250, damp, 1) * np.exp(-t * 6.9 / sec)
            ir /= np.sqrt(np.sum(ir ** 2))
            full = np.zeros(self.n)
            full[: min(len(ir), self.n)] = ir[: self.n]
            wet = np.fft.irfft(np.fft.rfft(b[ch]) * np.fft.rfft(full), self.n)
            out[ch] = np.roll(wet, int(before * SR))
        b += out * amount

    def echo(self, bus, beats=0.75, back=0.35, times=3):
        b = self.buses[bus]
        src = b.copy()
        for k in range(1, times + 1):
            d = np.roll(src, int(round(beats * k * self.beat * SR)), axis=1) * back ** k
            b += d if k % 2 == 0 else d[::-1]

    def mix(self, gains, ducked=(), duck=None):
        out = np.zeros((2, self.n))
        for name, b in self.buses.items():
            g = gains.get(name, 1.0)
            rms = np.sqrt(np.mean(b ** 2)) + 1e-9
            out += b / rms * 0.1 * g * (duck if duck is not None and name in ducked else 1)
        return master(out)


def master(x):
    """Sub-rumble out, a little glue, then as loud as a finished song without clipping."""
    size = x.shape[1]
    f = np.fft.rfftfreq(size, 1 / SR)
    g = 1 / np.sqrt(1 + (32 / (f + 1e-9)) ** 4)
    g *= 1 + 0.25 * (f > 6000)
    x = np.stack([np.fft.irfft(np.fft.rfft(c) * g, size) for c in x])
    # Slow levelling, then a soft ceiling.
    k = int(0.12 * SR)
    p = np.cumsum(np.pad(np.mean(x ** 2, axis=0), (k, k), mode='wrap'))
    p = (p[k:] - p[:-k])[k // 2: k // 2 + size] / k
    level = np.sqrt(p) + 1e-6
    target = np.sqrt(np.mean(p))
    x = x * (target / level) ** 0.25
    x = x / np.sqrt(np.mean(x ** 2)) * 0.19
    x = np.tanh(x * 1.15) / np.tanh(1.15)
    return x / np.max(np.abs(x)) * 0.89


def chords(song, bus, make, prog, bars, rhythm, gain=0.3, spread=0.4, **kw):
    """`prog`: one chord (list of notes) a bar; `rhythm`: [(step, length in steps)]."""
    cache = {}
    for i, bar in enumerate(bars):
        notes = prog[i % len(prog)]
        for step, length in rhythm:
            for j, note in enumerate(notes):
                key = (note, length)
                if key not in cache:
                    cache[key] = make(note, length * song.beat / 4, **kw)
                song.put(bus, cache[key], song.at(bar, step), gain, spread * (j / max(1, len(notes) - 1) * 2 - 1))


def line(song, bus, make, notes, bars_at, gain=0.5, pan=0.0, **kw):
    """`notes`: [(bar, step, note, length in steps)] repeated from each bar in `bars_at`."""
    cache = {}
    for b in bars_at:
        for bar, step, note, length in notes:
            key = (note, length)
            if key not in cache:
                cache[key] = make(note, length * song.beat / 4, **kw)
            song.put(bus, cache[key], song.at(b + bar, step), gain, pan)


ALL = range(16)
FULL = [*range(4, 16)]


def sunrise():
    """Bright pop-house: four on the floor, wide chords, a plucked hook."""
    s = Song(120)
    prog = [['A3', 'C4', 'E4', 'B4'], ['F3', 'A3', 'C4', 'G4'], ['C4', 'E4', 'G4', 'B4'], ['G3', 'B3', 'D4', 'A4']]
    chords(s, 'pad', supersaw, prog, ALL, [(0, 3), (3, 3), (6, 4), (11, 4)], bright=3800)
    s.space('pad', 0.35)
    roots = ['A1', 'F1', 'C2', 'G1']
    line(s, 'bass', synbass, [(b, st, roots[b], 1.6) for b in range(4) for st in (2, 6, 10, 14)] + [(b, st, roots[b], 1) for b in range(4) for st in (3, 11)], range(0, 16, 4))
    hook = [(0, 0, 'E5', 2), (0, 3, 'C5', 2), (0, 6, 'E5', 2), (0, 9, 'G5', 2), (0, 12, 'E5', 3), (1, 0, 'C5', 2), (1, 3, 'A4', 2), (1, 6, 'C5', 2), (1, 10, 'D5', 2), (1, 13, 'C5', 2),
            (2, 0, 'G5', 2), (2, 3, 'E5', 2), (2, 6, 'G5', 2), (2, 9, 'B5', 2), (2, 12, 'G5', 3), (3, 0, 'D5', 2), (3, 3, 'B4', 2), (3, 6, 'D5', 2), (3, 10, 'E5', 2), (3, 13, 'D5', 2)]
    line(s, 'hook', pluck, hook, range(0, 16, 4))
    s.echo('hook', 0.75, 0.38)
    s.space('hook', 0.3)
    s.drum('kick', lambda: kick(1.1, 50), 'x...x...x...x...', ALL)
    s.drum('clap', clap, '....x.......x...', FULL)
    s.drum('hats', lambda: hat(0.09), '..x...x...x...x.', ALL, pan=0.2)
    s.drum('hats', lambda: hat(0.03), 'o.oo..oo..oo..oo', FULL, 0.6, -0.25)
    for b in (4, 12):
        s.put('fx', crash(), s.at(b, 0))
    for b in (3, 11):
        s.put('fx', rise(4 * s.beat), s.at(b, 0), 0.8)
    return s.mix({'kick': 1.35, 'pad': 0.85, 'bass': 0.95, 'hook': 0.75, 'clap': 0.55, 'hats': 0.34, 'fx': 0.25}, ('pad', 'bass', 'hook'), s.duck(0.65))


def lagos():
    """Afrobeats: a syncopated groove, warm mallets, a rolling bass."""
    s = Song(104, swing=0.10)
    prog = [['F#3', 'A3', 'C#4', 'E4'], ['D3', 'F#3', 'A3', 'C#4'], ['A3', 'C#4', 'E4', 'G#4'], ['E3', 'G#3', 'B3', 'D4']]
    chords(s, 'keys', rhodes, prog, ALL, [(0, 3), (6, 2), (10, 4)])
    s.space('keys', 0.3)
    tune = [(0, 0, 'C#5', 2), (0, 3, 'E5', 2), (0, 6, 'F#5', 3), (0, 10, 'E5', 2), (0, 13, 'C#5', 2), (1, 0, 'A4', 2), (1, 3, 'C#5', 2), (1, 6, 'D5', 4), (1, 12, 'C#5', 2), (1, 14, 'B4', 2),
            (2, 0, 'C#5', 2), (2, 3, 'E5', 2), (2, 6, 'G#5', 3), (2, 10, 'F#5', 2), (2, 13, 'E5', 2), (3, 0, 'D5', 2), (3, 3, 'B4', 2), (3, 6, 'G#4', 4), (3, 12, 'B4', 2), (3, 14, 'C#5', 2)]
    line(s, 'tune', mallet, tune, range(0, 16, 4), pan=-0.15)
    s.echo('tune', 0.75, 0.3, 2)
    s.space('tune', 0.28)
    roots = ['F#1', 'D2', 'A1', 'E2']
    line(s, 'bass', sub, [(b, st, roots[b], ln) for b in range(4) for st, ln in ((0, 2.5), (3, 2), (6, 3), (11, 2), (14, 1.5))], range(0, 16, 4))
    s.drum('kick', lambda: kick(0.9, 52, 0.36), 'x..x...x..x.....', ALL)
    s.drum('snare', lambda: snare(230, 0.2), '......x.....x...', FULL, 0.8)
    s.drum('snare', rim, '...x..x...x.x...', ALL, 0.8, 0.25)
    s.drum('shake', shaker, 'xoxoxoxoxoxoxoxo', ALL, pan=-0.3)
    s.drum('conga', lambda: conga(220), '..x....x..x....o', FULL, 0.8, 0.35)
    s.drum('conga', lambda: conga(165), '.....x.......x..', FULL, 0.8, 0.1)
    return s.mix({'kick': 1.2, 'bass': 1.15, 'keys': 0.7, 'tune': 0.8, 'snare': 0.5, 'shake': 0.3, 'conga': 0.42})


def morning():
    """Lo-fi: dusty drums, soft electric piano, a slow head-nod."""
    s = Song(80, swing=0.22)
    prog = [['D3', 'F3', 'A3', 'C4', 'E4'], ['G3', 'B3', 'D4', 'F4', 'A4'], ['C3', 'E3', 'G3', 'B3', 'D4'], ['A2', 'C#3', 'G3', 'C4', 'E4']]
    chords(s, 'keys', rhodes, prog, ALL, [(0, 7), (10, 5)], spread=0.3)
    s.buses['keys'] = np.stack([fft_filter(c, 90, 2600) for c in s.buses['keys']])
    s.space('keys', 0.3, 1.4, 3000)
    tune = [(0, 4, 'A4', 3), (0, 8, 'C5', 2), (0, 11, 'A4', 3), (1, 4, 'B4', 3), (1, 10, 'D5', 4), (2, 4, 'E5', 3), (2, 8, 'D5', 2), (2, 11, 'B4', 3), (3, 4, 'C5', 3), (3, 10, 'G4', 5)]
    line(s, 'tune', bell, tune, range(4, 16, 4), pan=0.2)
    s.buses['tune'] = np.stack([fft_filter(c, 200, 3200) for c in s.buses['tune']])
    s.space('tune', 0.5, 1.8, 3000)
    roots = ['D2', 'G1', 'C2', 'A1']
    line(s, 'bass', sub, [(b, st, roots[b], ln) for b in range(4) for st, ln in ((0, 6), (7, 2), (10, 5))], range(0, 16, 4), drive=1.0)
    s.drum('kick', lambda: fft_filter(kick(0.7, 50), 0, 2500), 'x......x..x.....', ALL)
    s.drum('snare', lambda: fft_filter(snare(180, 0.26), 0, 5200), '....x.......x...', ALL)
    s.drum('hats', lambda: fft_filter(hat(0.05), 0, 8500), 'x.o.x.o.x.o.x.oo', ALL, pan=0.15)
    crackle = np.zeros(s.n)
    where = rng.integers(0, s.n, 520)
    crackle[where] = rng.uniform(-1, 1, 520)
    s.put('dust', fft_filter(crackle, 700, 6000) * 6 + fft_filter(rng.standard_normal(s.n), 300, 4500) * 0.04, 0)
    return s.mix({'kick': 1.1, 'snare': 0.55, 'hats': 0.22, 'keys': 1.0, 'tune': 0.45, 'bass': 0.95, 'dust': 0.09}, ('keys',), s.duck(0.25, (0, 7, 10)))


def neon():
    """Synthwave: a running bass, a big snare, a soaring lead."""
    s = Song(112)
    prog = [['A3', 'C4', 'E4'], ['F3', 'A3', 'C4'], ['G3', 'B3', 'D4'], ['E3', 'G3', 'B3']]
    chords(s, 'pad', supersaw, prog, ALL, [(0, 15)], bright=2200)
    s.space('pad', 0.5, 2.2)
    roots = ['A1', 'F1', 'G1', 'E1']
    ups = {'A1': 'A2', 'F1': 'F2', 'G1': 'G2', 'E1': 'E2'}
    line(s, 'bass', synbass, [(b, st, roots[b] if st % 4 != 2 else ups[roots[b]], 0.9) for b in range(4) for st in range(16)], range(0, 16, 4))
    lead = [(0, 0, 'E5', 5), (0, 6, 'D5', 1.5), (0, 8, 'C5', 3.5), (0, 12, 'D5', 3.5), (1, 0, 'C5', 7), (1, 8, 'A4', 7), (2, 0, 'D5', 5), (2, 6, 'E5', 1.5), (2, 8, 'G5', 7), (3, 0, 'B4', 5), (3, 6, 'C5', 1.5), (3, 8, 'B4', 7)]
    line(s, 'lead', lambda n, sec: square(hz(n), sec + 0.2, 3200) * env(int((sec + 0.2) * SR), 0.02, 0.4, 0.7, 0.1, sec), lead, (4, 8, 12))
    s.echo('lead', 0.75, 0.4)
    s.space('lead', 0.45, 2.0)
    arp = [(b, st, prog[b][(st // 2) % 3].replace('3', '5').replace('4', '5'), 1) for b in range(4) for st in range(0, 16, 2)]
    line(s, 'arp', pluck, arp, range(0, 16, 4), pan=0.35)
    s.echo('arp', 0.5, 0.35, 2)
    s.drum('kick', lambda: kick(1.2, 50), 'x.......x.......', ALL)
    s.drum('snare', lambda: snare(175, 0.5, 7000), '....x.......x...', ALL)
    s.space('snare', 0.6, 0.7)
    s.drum('hats', lambda: hat(0.04), 'x.x.x.x.x.x.x.xx', FULL, pan=-0.2)
    for b in (4, 12):
        s.put('fx', crash(), s.at(b, 0))
    return s.mix({'kick': 1.25, 'snare': 0.7, 'bass': 0.95, 'pad': 0.6, 'lead': 0.6, 'arp': 0.4, 'hats': 0.25, 'fx': 0.22}, ('pad', 'bass'), s.duck(0.5, (0, 4, 8, 12)))


def street():
    """Trap: deep 808s, rolling hats, a cold bell melody (felt at 70, counted at 140)."""
    s = Song(140)
    tune = [(0, 0, 'C5', 3), (0, 4, 'Eb5', 3), (0, 8, 'G5', 3), (0, 12, 'Eb5', 3), (1, 0, 'D5', 3), (1, 6, 'C5', 3), (1, 10, 'G4', 5), (2, 0, 'Ab4', 3), (2, 4, 'C5', 3), (2, 8, 'Eb5', 3), (2, 12, 'D5', 3), (3, 0, 'B4', 6), (3, 8, 'D5', 3), (3, 12, 'G4', 3)]
    line(s, 'bell', bell, tune, range(0, 16, 4), pan=-0.1)
    s.echo('bell', 0.75, 0.3, 2)
    s.space('bell', 0.5, 2.0, 4000)
    chords(s, 'pad', strings, [['C3', 'Eb3', 'G3'], ['C3', 'Eb3', 'G3'], ['Ab2', 'C3', 'Eb3'], ['G2', 'B2', 'D3']], ALL, [(0, 14)])
    bass = [(0, 0, 'C2', 6), (0, 10, 'C2', 5), (1, 6, 'Eb2', 4), (2, 0, 'Ab1', 6), (2, 10, 'Ab1', 5), (3, 0, 'G1', 6), (3, 8, 'G1', 3), (3, 12, 'B1', 3)]
    line(s, 'bass', b808, bass, (4, 8, 12))
    s.drum('kick', lambda: kick(1.3, 46), 'x.........x.....', FULL)
    s.drum('kick', lambda: kick(1.3, 46), 'x...............', range(4))
    s.drum('snare', clap, '........x.......', ALL)
    s.drum('snare', lambda: snare(210, 0.22), '........x.......', FULL, 0.7)
    long, short, roll = hat(0.03), hat(0.02), hat(0.018)
    for bar in ALL:
        for st in range(0, 16, 2):
            s.put('hats', long, s.at(bar, st), 0.9 if st % 4 == 0 else 0.6, 0.1)
        if bar % 2 == 1:
            for k in range(6):
                s.put('hats', short, s.at(bar, 12 + k * 2 / 3), 0.35 + 0.1 * k, -0.2)
        if bar % 4 == 3:
            for k in range(8):
                s.put('hats', roll, s.at(bar, 4 + k / 2), 0.3 + 0.06 * k, 0.3)
    s.put('fx', rise(8 * s.beat), s.at(2, 0), 0.7)
    s.put('fx', crash(), s.at(4, 0))
    return s.mix({'bell': 0.75, 'pad': 0.4, 'bass': 1.35, 'kick': 1.1, 'snare': 0.65, 'hats': 0.3, 'fx': 0.2}, ('bass', 'pad'), s.duck(0.55, (0, 10), FULL, 0.12))


def golden():
    kept = {}

    def note(n, sec):
        if (n, sec) not in kept:
            kept[(n, sec)] = piano(n, sec)
        return kept[(n, sec)]

    """Cinematic and warm: piano first, then strings, then a slow heartbeat under it."""
    s = Song(76)
    prog = [['C3', 'G3', 'E4', 'G4'], ['G2', 'D3', 'B3', 'G4'], ['A2', 'E3', 'C4', 'E4'], ['F2', 'C3', 'A3', 'C4']]
    for bar in ALL:
        c = prog[bar % 4]
        for st, j in ((0, 0), (2, 1), (4, 2), (6, 3), (8, 2), (10, 1), (12, 3), (14, 2)):
            s.put('piano', note(c[j], 5 * s.beat / 4 if j else 14 * s.beat / 4), s.at(bar, st), 0.8 if st else 1.1, -0.25 + 0.17 * j)
    tune = [(0, 0, 'E5', 6), (0, 8, 'G5', 6), (1, 0, 'D5', 8), (1, 10, 'B4', 5), (2, 0, 'C5', 6), (2, 8, 'E5', 6), (3, 0, 'A4', 8), (3, 10, 'C5', 5)]
    line(s, 'tune', piano, tune, (4, 8, 12), pan=0.15)
    s.space('piano', 0.45, 2.6, 4500)
    s.space('tune', 0.5, 2.6, 4500)
    chords(s, 'strings', strings, [['C3', 'G3', 'C4', 'E4'], ['B2', 'G3', 'D4', 'G4'], ['A2', 'E3', 'C4', 'E4'], ['A2', 'F3', 'C4', 'F4']], FULL, [(0, 15)])
    line(s, 'high', strings, [(0, 0, 'G5', 15), (1, 0, 'B5', 15), (2, 0, 'C6', 15), (3, 0, 'A5', 15)], (8, 12), 0.6)
    s.space('strings', 0.5, 2.4)
    s.space('high', 0.6, 2.4)
    line(s, 'low', sub, [(0, 0, 'C2', 15), (1, 0, 'G1', 15), (2, 0, 'A1', 15), (3, 0, 'F1', 15)], (4, 8, 12), drive=0.9)
    s.drum('boom', lambda: fft_filter(stomp(), 0, 400), 'x...............', range(8, 16))
    s.drum('boom', lambda: fft_filter(stomp(), 0, 400), '............o...', range(8, 16))
    return s.mix({'piano': 1.0, 'tune': 0.8, 'strings': 0.7, 'high': 0.32, 'low': 0.5, 'boom': 0.6})


def stage():
    """Stadium hype: stomps, claps and brass hits."""
    s = Song(128)
    hits = [['E3', 'G3', 'B3', 'E4'], ['E3', 'G3', 'B3', 'E4'], ['C3', 'E3', 'G3', 'C4'], ['D3', 'F#3', 'A3', 'D4']]
    chords(s, 'brass', brass, hits, ALL, [(0, 2), (3, 1.5), (6, 3), (12, 1.5), (14, 1.5)], spread=0.5)
    s.space('brass', 0.35, 1.2)
    tune = [(0, 0, 'E5', 2), (0, 3, 'G5', 2), (0, 6, 'B5', 5), (1, 0, 'A5', 2), (1, 3, 'G5', 2), (1, 6, 'E5', 5), (2, 0, 'G5', 2), (2, 3, 'E5', 2), (2, 6, 'C5', 5), (3, 0, 'D5', 2), (3, 3, 'F#5', 2), (3, 6, 'A5', 5)]
    line(s, 'lead', supersaw, tune, (8, 12), bright=5200)
    s.space('lead', 0.35, 1.4)
    roots = ['E1', 'E1', 'C2', 'D2']
    line(s, 'bass', synbass, [(b, st, roots[b], 1.6) for b in range(4) for st in (0, 3, 6, 8, 10, 12, 14)], range(0, 16, 4))
    s.drum('stomp', stomp, 'x...x...x...x...', ALL)
    s.drum('stomp', lambda: kick(1.2, 50), 'x..x..x.x...x.x.', range(8, 16), 0.8)
    s.drum('clap', clap, '....X.......X...', ALL)
    s.drum('clap', lambda: snare(200, 0.2), '....x..x.x..x.xx', (7, 15), 0.7)
    s.space('clap', 0.35, 0.9)
    s.drum('hats', lambda: hat(0.04), 'x.x.x.x.x.x.x.x.', FULL, pan=0.2)
    for b in (0, 8):
        s.put('fx', crash(), s.at(b, 0))
    s.put('fx', rise(4 * s.beat), s.at(7, 0))
    s.put('fx', rise(4 * s.beat), s.at(15, 0))
    return s.mix({'brass': 0.95, 'lead': 0.55, 'bass': 0.9, 'stomp': 1.3, 'clap': 0.7, 'hats': 0.22, 'fx': 0.25}, ('bass', 'brass', 'lead'), s.duck(0.4))


def logs():
    """Amapiano: log drum, shakers and jazzy keys."""
    s = Song(113, swing=0.08)
    prog = [['A3', 'C4', 'E4', 'G4', 'B4'], ['A3', 'C4', 'E4', 'G4', 'B4'], ['F3', 'A3', 'C4', 'E4', 'G4'], ['E3', 'G3', 'B3', 'D4', 'F#4']]
    chords(s, 'keys', rhodes, prog, ALL, [(0, 2), (3, 2), (8, 1.5), (11, 4)])
    s.space('keys', 0.4, 1.8)
    log = [(0, 0, 'A1', 2), (0, 3, 'A1', 2), (0, 7, 'C2', 2), (0, 10, 'A1', 2), (0, 13, 'G1', 2), (0, 15, 'A1', 1), (1, 3, 'A1', 2), (1, 6, 'E2', 2), (1, 10, 'D2', 2), (1, 12, 'C2', 2), (1, 14, 'A1', 2),
           (2, 0, 'F1', 2), (2, 3, 'F1', 2), (2, 7, 'A1', 2), (2, 10, 'C2', 2), (2, 13, 'F1', 2), (3, 0, 'E1', 2), (3, 3, 'E1', 2), (3, 6, 'G1', 2), (3, 9, 'B1', 2), (3, 11, 'D2', 2), (3, 14, 'E2', 2)]
    line(s, 'log', logdrum, log, (4, 8, 12))
    line(s, 'log', logdrum, [n for n in log if n[1] in (0, 3, 10)], (0,), 0.4)
    tune = [(0, 4, 'E5', 2), (0, 7, 'G5', 2), (0, 10, 'A5', 4), (1, 4, 'G5', 2), (1, 7, 'E5', 2), (1, 10, 'D5', 4), (2, 4, 'C5', 2), (2, 7, 'E5', 2), (2, 10, 'G5', 4), (3, 4, 'F#5', 2), (3, 7, 'D5', 2), (3, 10, 'B4', 4)]
    line(s, 'tune', mallet, tune, (8, 12), pan=0.25)
    s.echo('tune', 0.75, 0.35, 2)
    s.space('tune', 0.35)
    s.drum('kick', lambda: kick(0.8, 50, 0.34), 'x...x...x...x...', ALL)
    s.drum('shake', shaker, 'x.xox.xox.xox.xo', ALL, pan=-0.25)
    s.drum('shake', lambda: hat(0.05), '..x...x...x...x.', FULL, 0.7, 0.3)
    s.drum('rim', rim, '...x..x....x..x.', FULL, pan=0.2)
    s.drum('rim', clap, '....x.......x...', range(8, 16), 0.5)
    return s.mix({'keys': 0.75, 'log': 1.35, 'tune': 0.55, 'kick': 0.95, 'shake': 0.34, 'rim': 0.35}, ('keys',), s.duck(0.35))


SONGS = {'sunrise': sunrise, 'lagos': lagos, 'morning': morning, 'neon': neon, 'street': street, 'golden': golden, 'stage': stage, 'logs': logs}


# -- extra sound effects (the others are the PC's: src/main/studio/sfx.ts) ------------------------------

def sfx():
    out = {}
    # A camera's shutter: two clicks with a tiny mechanism between them.
    t = t_(0.22)
    n = rng.standard_normal(len(t))
    out['shutter'] = fft_filter(n, 1800, 9000) * (np.exp(-t * 130) + np.where(t > 0.085, np.exp(-(t - 0.085) * 110), 0) * 0.8 + np.where((t > 0.02) & (t < 0.085), 0.06, 0))
    # A digital stutter.
    t = t_(0.42)
    steps = (t * 34).astype(int)
    f = rng.uniform(180, 2600, steps.max() + 1)[steps]
    on = (rng.random(steps.max() + 1) > 0.28)[steps]
    out['glitch'] = np.sign(np.sin(2 * np.pi * np.cumsum(f) / SR)) * on * 0.4 * (1 - t / 0.42) ** 0.4 + rng.standard_normal(len(t)) * 0.12 * on
    # A sparkle: quick high bells going up.
    x = np.zeros(int(1.3 * SR))
    for i, note in enumerate(('E6', 'G6', 'B6', 'D7', 'E7')):
        b = bell(note, 0.8)[: len(x) - int(i * 0.055 * SR)]
        x[int(i * 0.055 * SR): int(i * 0.055 * SR) + len(b)] += b * (0.7 + 0.08 * i)
    out['sparkle'] = x
    # Keys being typed.
    x = np.zeros(int(1.2 * SR))
    for at in np.cumsum(rng.uniform(0.065, 0.13, 11)):
        t = t_(0.045)
        c = (fft_filter(rng.standard_normal(len(t)), 900, 6000) * np.exp(-t * 160) + np.sin(2 * np.pi * rng.uniform(300, 420) * t) * np.exp(-t * 120) * 0.4) * rng.uniform(0.7, 1)
        i = int(at * SR)
        if i + len(c) < len(x):
            x[i: i + len(c)] += c
    out['typing'] = x
    # A heartbeat.
    x = np.zeros(int(0.8 * SR))
    for at, g in ((0.0, 1.0), (0.24, 0.75)):
        t = t_(0.3)
        c = np.sin(2 * np.pi * np.cumsum(44 + 34 * np.exp(-t * 30)) / SR) * np.exp(-t * 14) * g
        x[int(at * SR): int(at * SR) + len(c)] += c
    out['heartbeat'] = x
    return {k: v / np.max(np.abs(v)) * 0.7 for k, v in out.items()}


def write(path, x):
    x = np.atleast_2d(x)
    pcm = np.clip(np.round(x.T * 32767), -32768, 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(x.shape[0])
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())


if __name__ == '__main__':
    folder = sys.argv[1]
    os.makedirs(folder, exist_ok=True)
    for name in sys.argv[2:] or [*SONGS, 'sfx']:
        if name == 'sfx':
            for k, x in sfx().items():
                write(os.path.join(folder, f'sfx-{k}.wav'), x)
                print('sfx', k, f'{len(x) / SR:.2f} s')
            continue
        x = SONGS[name]()
        write(os.path.join(folder, f'{name}.wav'), x)
        spec = np.abs(np.fft.rfft(x.mean(axis=0))) ** 2
        f = np.fft.rfftfreq(x.shape[1], 1 / SR)
        band = lambda a, b: 10 * np.log10(spec[(f >= a) & (f < b)].sum() / spec.sum())
        print(flush=True, end='')
        print(f"{name:8} {x.shape[1] / SR:6.2f} s  rms {20 * np.log10(np.sqrt(np.mean(x ** 2))):5.1f} dB  low {band(30, 150):5.1f}  mid {band(150, 2000):5.1f}  high {band(2000, 6000):5.1f}  air {band(6000, 16000):5.1f}  ends {np.abs(x[:, -1] - x[:, 0]).max():.3f}")
