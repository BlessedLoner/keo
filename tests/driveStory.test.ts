import { describe, expect, it } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Drive kit, part 3: story missions, timed city events and the police tactics (spike strips,
 * roadblocks, helicopter). Runs on a small pretend city (one long straight road with a side street)
 * with no screen: the pieces only need a scene to add things to.
 */
const story: any = await import('../kits/drive/story.js' as string);
const heat: any = await import('../kits/drive/heat.js' as string);

type N = { id: number; x: number; z: number; edges: E[] };
type E = { a: N; b: N; len: number; road: { kind: string; width: number }; id: number };
/** A straight road north along x = 0 (a node every 50 m up to 1500 m) and a side street east at z = 500. */
function fakeCity() {
  const nodes = new Map<number, N>();
  const node = (x: number, z: number) => {
    const n = { id: nodes.size, x, z, edges: [] as E[] };
    nodes.set(n.id, n);
    return n;
  };
  let id = 0;
  const join = (a: N, b: N, width = 12) => {
    const e = { a, b, len: Math.hypot(a.x - b.x, a.z - b.z), road: { kind: 'primary', width }, id: id++ };
    a.edges.push(e);
    b.edges.push(e);
  };
  const main: N[] = [];
  for (let z = 0; z <= 1500; z += 50) main.push(node(0, z));
  for (let i = 1; i < main.length; i++) join(main[i - 1]!, main[i]!);
  let prev = main[10]!;
  for (let x = 50; x <= 600; x += 50) {
    const n = node(x, 500);
    join(prev, n, 8);
    prev = n;
  }
  const graph = {
    nodes,
    nearest: (x: number, z: number) => [...nodes.values()].reduce((b, n) => (Math.hypot(n.x - x, n.z - z) < Math.hypot(b.x - x, b.z - z) ? n : b)),
    other: (e: E, n: N) => (e.a === n ? e.b : e.a),
  };
  return { graph };
}
const scene = () => {
  const items = new Set<unknown>();
  return { items, add: (...o: unknown[]) => o.forEach((x) => items.add(x)), remove: (...o: unknown[]) => o.forEach((x) => items.delete(x)) };
};
const profile = (data: Record<string, unknown> = {}) => ({ data, saves: 0, save() { this.saves++; } });
/** A pretend player car at (x, z) heading north (+z) at `speed` m/s. */
const car = (x = 0, z = 0, speed = 0) => {
  const p = { x, y: 0.5, z };
  return { p, speed, heading: 0, shield: 0, flat: 0, body: { translation: () => p, linvel: () => ({ x: 0, y: 0, z: speed }) } };
};

describe('story missions', () => {
  it('plays the missions in order: a marker to reach, then a speed, saving each step and paying the reward', () => {
    const prof = profile();
    const s = new story.Story({ scene: scene() }, fakeCity(), prof, {
      steps: [
        { id: 'go', title: 'Go', brief: 'Drive to the marker', goal: { reach: 600 }, reward: 1000 },
        { id: 'fast', title: 'Fast', brief: 'Hit 100 mph', goal: { mph: 100 }, reward: 2000 },
      ],
    });
    const p = car();
    s.begin(p);
    expect(s.events.pop()).toMatchObject({ type: 'mission', id: 'go', number: 1, of: 2 });
    const far = Math.hypot(s.target.x, s.target.z);
    expect(far).toBeGreaterThan(450);
    expect(far).toBeLessThan(750);
    expect(s.marks()).toHaveLength(1);
    s.update(0.1, p);
    expect(s.step).toBe(0);
    p.p.x = s.target.x;
    p.p.z = s.target.z;
    s.update(0.1, p);
    expect(s.events.pop()).toMatchObject({ type: 'mission_done', id: 'go', reward: 1000, last: false });
    expect(prof.data).toMatchObject({ missions: { step: 1 } });
    expect(prof.saves).toBe(1);
    expect(s.marks()).toHaveLength(0);
    s.begin(p);
    p.speed = 40; // 89 mph
    s.update(0.1, p);
    expect(s.step).toBe(1);
    p.speed = 45; // 100.7 mph
    s.update(0.1, p);
    expect(s.events.pop()).toMatchObject({ type: 'mission_done', id: 'fast', last: true });
    expect(s.finished).toBe(true);
    expect(s.status()).toBeNull();
  });

  it('counts only the game events that meet the goal (race place, pursuit heat, rides, drift cash)', () => {
    const s = new story.Story({ scene: scene() }, fakeCity(), profile(), {
      steps: [
        { id: 'race', title: 'Race', brief: '', goal: { event: 'finish', place: 3 }, reward: 1 },
        { id: 'run', title: 'Run', brief: '', goal: { event: 'escaped', heat: 3 }, reward: 1 },
        { id: 'rides', title: 'Rides', brief: '', goal: { event: 'dropoff', count: 2 }, reward: 1 },
        { id: 'drift', title: 'Drift', brief: '', goal: { event: 'drift', cash: 500 }, reward: 1 },
      ],
    });
    s.onEvent({ type: 'finish', place: 5 });
    s.onEvent({ type: 'escaped', heat: 4 });
    expect(s.step).toBe(0);
    s.onEvent({ type: 'finish', place: 2 });
    expect(s.step).toBe(1);
    s.onEvent({ type: 'escaped', heat: 1 });
    expect(s.step).toBe(1);
    s.onEvent({ type: 'escaped', heat: 3 });
    s.begin(car());
    s.onEvent({ type: 'dropoff' });
    expect(s.status().text).toContain('1/2');
    s.onEvent({ type: 'dropoff' });
    s.begin(car());
    s.onEvent({ type: 'drift', cash: 320 });
    expect(s.status().text).toContain('$320/500');
    s.onEvent({ type: 'drift', cash: 200 });
    expect(s.finished).toBe(true);
  });

  it('restarts a timed mission that runs out, leaves out fares when the game has none, and survives an old save', () => {
    const prof = profile({ story: 'my own story notes' });
    const s = new story.Story({ scene: scene() }, fakeCity(), prof, { jobs: false });
    expect(s.steps.some((m: { needs?: string }) => m.needs === 'jobs')).toBe(false);
    expect(s.steps.length).toBe(story.STORY.length - 1);
    expect(prof.data.story).toBe('my own story notes');
    expect(s.current.id).toBe('arrive');

    const t = new story.Story({ scene: scene() }, fakeCity(), profile(), { steps: [{ id: 'q', title: 'Quick', brief: '', goal: { mph: 150 }, time: 5, reward: 1 }] });
    t.begin(car());
    t.events.length = 0;
    t.update(3, car());
    expect(t.status()).toMatchObject({ late: true });
    t.update(3, car());
    expect(t.events.map((e: { type: string }) => e.type)).toEqual(['mission_failed', 'mission']);
    expect(Math.round(t.timeLeft)).toBe(5);
  });
});

describe('city events', () => {
  it('waits for free roam, then a checkpoint rush pays for reaching the marker in time', () => {
    const ce = new story.CityEvents({ scene: scene() }, fakeCity(), { every: [70, 110] });
    const p = car();
    ce.update(30, p, false);
    expect(ce.active).toBeNull();
    ce.update(30, p, true);
    expect(ce.active).not.toBeNull();
    ce.start(p, 'rush');
    const ev = ce.active;
    expect(ev.left).toBeGreaterThan(30);
    expect(ce.marks()).toHaveLength(1);
    p.p.x = ev.at.x;
    p.p.z = ev.at.z;
    ce.update(1, p, true);
    const done = ce.events.pop();
    expect(done).toMatchObject({ type: 'event_done', kind: 'rush' });
    expect(done.reward).toBeGreaterThan(1200);
    expect(ce.active).toBeNull();
    expect(ce.wait).toBeGreaterThanOrEqual(70);
  });

  it('a speed trap pays by speed and fails below 50 mph; a drift challenge counts drift cash; time runs out', () => {
    const ce = new story.CityEvents({ scene: scene() }, fakeCity());
    const p = car();
    let ev = ce.start(p, 'trap');
    Object.assign(p.p, { x: ev.at.x, z: ev.at.z });
    p.speed = 15;
    ce.update(0.1, p, true);
    expect(ce.events.pop()).toMatchObject({ type: 'event_failed', kind: 'trap' });
    ev = ce.start(p, 'trap');
    Object.assign(p.p, { x: ev.at.x, z: ev.at.z });
    p.speed = 36; // 80.5 mph
    ce.update(0.1, p, true);
    expect(ce.events.pop()).toMatchObject({ type: 'event_done', reward: Math.round(36 * 2.237 * 40) });

    ce.start(p, 'drift');
    ce.onEvent({ type: 'drift', cash: 300 });
    expect(ce.status().text).toContain('$300/500');
    ce.onEvent({ type: 'drift', cash: 250 });
    expect(ce.events.pop()).toMatchObject({ type: 'event_done', kind: 'drift' });

    ce.start(p, 'drift');
    ce.update(31, p, true);
    expect(ce.events.pop()).toMatchObject({ type: 'event_failed', why: 'out of time' });
  });
});

describe('police tactics', () => {
  const setup = (h: number) => {
    const police = { pursuit: h > 0, heat: h, lostFor: 3 };
    const ctx = { scene: scene(), physics: { world: { createRigidBody: () => ({}), createCollider: () => ({ handle: 1 }), removeRigidBody() {} }, RAPIER: {} } };
    const t = new heat.PoliceTactics(ctx, fakeCity(), police);
    return { t, police, ctx };
  };

  it('finds the road ahead along the way the car is heading, and turns where the road turns', () => {
    const { t } = setup(2);
    const p = car(0, 100);
    const a = t.ahead(p, 150);
    expect(Math.abs(a.x)).toBeLessThan(0.01);
    expect(a.z).toBeGreaterThan(220);
    expect(a.z).toBeLessThan(320);
    expect(Math.abs(a.heading)).toBeLessThan(0.01);
    p.heading = Math.PI; // driving south: the road ends 100 m away, far too close for 200
    expect(t.ahead(p, 200)).toBeNull();
  });

  it('puts spike strips ahead from heat 2 only; driving over one bursts the tyres once, not through the shield', () => {
    const cold = setup(1);
    cold.t.update(10, car(0, 100), 0);
    expect(cold.t.strips).toHaveLength(0);

    const { t } = setup(2);
    const p = car(0, 100);
    t.update(7, p, 0);
    expect(t.strips).toHaveLength(1);
    const s = t.strips[0];
    expect(s.z - 100).toBeGreaterThan(80);
    expect(t.events.shift()).toMatchObject({ type: 'spike_strip' });
    p.shield = 5;
    expect(t.burst(p)).toBe(false);
    expect(p.flat).toBe(0);
    p.shield = 0;
    p.p.x = s.x + 2;
    p.p.z = s.z + 0.5;
    t.update(0.1, p, 0);
    expect(p.flat).toBeCloseTo(20, 0);
    expect(t.events.shift()).toMatchObject({ type: 'spikes' });
    t.update(0.1, p, 0);
    expect(t.events.filter((e: { type: string }) => e.type === 'spikes')).toHaveLength(0);
    t.update(5, p, 0);
    expect(p.flat).toBeLessThan(15.1);
    t.clear();
    expect(t.strips).toHaveLength(0);
  });

  it('sends a helicopter at heat 4 that keeps the police from losing the car while its searchlight can see it', () => {
    const { t, police } = setup(4);
    t.opts.spikes = false;
    t.opts.roadblocks = false;
    const p = car(0, 300);
    t.update(0.1, p, 0);
    expect(t.heli).not.toBeNull();
    expect(t.events.pop()).toMatchObject({ type: 'helicopter' });
    t.heli.group.position.set(10, 46, 290);
    police.lostFor = 3;
    t.update(0.1, p, 0);
    expect(t.heli.seen).toBe(true);
    expect(police.lostFor).toBe(0);
    expect(t.marks().some((m: { color: string }) => m.color === '#6aa8ff')).toBe(true);
    t.heli.group.position.set(400, 46, 300);
    police.lostFor = 3;
    t.update(0.1, p, 0);
    expect(t.heli.seen).toBe(false);
    expect(police.lostFor).toBe(3);
    police.pursuit = false;
    police.heat = 0;
    for (let i = 0; i < 200 && t.heli; i++) t.update(0.1, p, 0);
    expect(t.heli).toBeNull();
  });
});
