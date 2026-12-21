// Story missions and timed city events, built on the game's own events (dropoff, finish, escaped…).
// Story: one mission at a time, saved in the profile (profile.data.missions), each with a goal and a reward.
// City events: short challenges that pop up while free roaming (a checkpoint rush, a speed trap,
// a drift challenge). Both report through `events` like the other parts of the kit.
import { ring } from './jobs.js';

/**
 * The built-in story (a game may pass its own list as opts.story). Goals:
 *   { reach: metres }                     drive to a marker about that far away
 *   { mph: n }                            reach that speed
 *   { event: 'dropoff', count: n }        finish n passenger rides
 *   { event: 'finish', place: n }         finish a street race in the top n
 *   { event: 'escaped', heat: n }         escape a pursuit of at least that heat
 *   { event: 'drift', cash: n }           earn that much drift cash
 * plus optional `time` (seconds; the mission fails and restarts when it runs out).
 */
export const STORY = [
  { id: 'arrive', title: 'New in town', brief: 'Get to know the streets: drive to the marker.', goal: { reach: 650 }, reward: 1500 },
  { id: 'fare', title: 'First fare', brief: 'Pick up a passenger and drop them off.', goal: { event: 'dropoff', count: 1 }, reward: 2000, needs: 'jobs' },
  { id: 'speed', title: 'Open it up', brief: 'Hit 100 mph on a long straight.', goal: { mph: 100 }, reward: 2500 },
  { id: 'drift', title: 'Sideways', brief: 'Earn $600 in drift cash (hold Space in a fast corner).', goal: { event: 'drift', cash: 600 }, reward: 3000 },
  { id: 'race', title: 'Street credentials', brief: 'Finish a street race in the top 3.', goal: { event: 'finish', place: 3 }, reward: 4000 },
  { id: 'heat', title: 'Feel the heat', brief: 'Speed past a police car, then get away.', goal: { event: 'escaped', heat: 1 }, reward: 5000 },
  { id: 'spikes', title: 'Through the net', brief: 'Escape a heat 3 pursuit: spike strips and roadblocks.', goal: { event: 'escaped', heat: 3 }, reward: 12000 },
  { id: 'winner', title: 'Top of the city', brief: 'Win a street race.', goal: { event: 'finish', place: 1 }, reward: 15000 },
  { id: 'legend', title: 'Most wanted', brief: 'Escape a heat 5 pursuit, helicopter and all.', goal: { event: 'escaped', heat: 5 }, reward: 40000 },
];

/** A node about `dist` metres from a point (straight line), on a real road. */
function nodeAround(city, from, dist) {
  const nodes = [...city.graph.nodes.values()].filter((n) => n.edges.length && n.edges.some((e) => e.road.kind !== 'service'));
  let best = null;
  let bd = Infinity;
  for (let i = 0; i < 400 && nodes.length; i++) {
    const n = nodes[Math.floor(Math.random() * nodes.length)];
    const d = Math.abs(Math.hypot(n.x - from.x, n.z - from.z) - dist);
    if (d < bd) {
      bd = d;
      best = n;
    }
  }
  return best;
}

/** A goal's progress: what counts, and whether it is met. */
function counts(goal, e) {
  if (goal.event !== e.type) return 0;
  if (e.type === 'finish') return e.place <= (goal.place ?? 99) ? 1 : 0;
  if (e.type === 'escaped') return (e.heat ?? 0) >= (goal.heat ?? 1) ? 1 : 0;
  if (e.type === 'drift') return e.cash ?? 0;
  return 1;
}
function needed(goal) {
  return goal.event === 'drift' ? goal.cash : (goal.count ?? 1);
}

export class Story {
  /**
   * @param ctx      { scene }
   * @param city     the city (road graph)
   * @param profile  the save (progress goes in profile.data.missions)
   * @param opts     { steps: STORY by default, jobs: false when the game has no passengers }
   */
  constructor(ctx, city, profile, opts = {}) {
    this.ctx = ctx;
    this.city = city;
    this.profile = profile;
    this.steps = (opts.steps ?? STORY).filter((s) => !(s.needs === 'jobs' && opts.jobs === false));
    this.events = [];
    this.marker = null;
    this.progress = 0;
    this.timeLeft = null;
    this.target = null;
    if (!(profile.data.missions?.step >= 0)) profile.data.missions = { step: 0 };
  }
  get step() {
    return this.profile.data.missions.step;
  }
  get current() {
    return this.steps[this.step] ?? null;
  }
  get finished() {
    return this.step >= this.steps.length;
  }

  /** Starts (or restarts) the current mission near the player. */
  begin(player) {
    this.clearMarker();
    const m = this.current;
    if (!m) return;
    this.progress = 0;
    this.timeLeft = m.time ?? m.goal.time ?? null;
    if (m.goal.reach) {
      const p = player.body.translation();
      const n = nodeAround(this.city, p, m.goal.reach);
      if (n) {
        this.target = { x: n.x, z: n.z };
        this.marker = ring('#38bdf8', 7);
        this.marker.position.set(n.x, 0, n.z);
        this.ctx.scene.add(this.marker);
      }
    }
    this.events.push({ type: 'mission', id: m.id, title: m.title, brief: m.brief, reward: m.reward, number: this.step + 1, of: this.steps.length });
  }

  clearMarker() {
    if (this.marker) this.ctx.scene.remove(this.marker);
    this.marker = null;
    this.target = null;
  }

  complete() {
    const m = this.current;
    this.clearMarker();
    this.progress = 0;
    this.timeLeft = null;
    this.profile.data.missions.step++;
    this.profile.save();
    this.events.push({ type: 'mission_done', id: m.id, title: m.title, reward: m.reward, number: this.step, of: this.steps.length, last: this.finished });
  }

  /** A game event (dropoff, finish, escaped, drift…). */
  onEvent(e) {
    const m = this.current;
    if (!m?.goal.event) return;
    this.progress += counts(m.goal, e);
    if (this.progress >= needed(m.goal)) this.complete();
  }

  update(dt, player) {
    const m = this.current;
    if (!m) return;
    if (this.marker) this.marker.rotation.y += dt;
    if (m.goal.mph && Math.abs(player.speed) * 2.237 >= m.goal.mph) this.complete();
    else if (this.target) {
      const p = player.body.translation();
      if (Math.hypot(p.x - this.target.x, p.z - this.target.z) < 9) this.complete();
    }
    if (this.timeLeft !== null && this.current === m) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) {
        this.events.push({ type: 'mission_failed', id: m.id, title: m.title });
        this.begin(player);
      }
    }
  }

  /** The line shown at the top of the screen while playing. */
  status() {
    const m = this.current;
    if (!m) return null;
    let extra = '';
    if (m.goal.event === 'drift') extra = ` · $${Math.round(this.progress)}/${m.goal.cash}`;
    else if ((m.goal.count ?? 1) > 1) extra = ` · ${this.progress}/${m.goal.count}`;
    if (this.timeLeft !== null) extra += ` · ${Math.ceil(this.timeLeft)}s`;
    return { text: `${m.title}: ${m.brief}${extra}`, late: this.timeLeft !== null && this.timeLeft < 10 };
  }

  marks() {
    return this.target ? [{ x: this.target.x, z: this.target.z, color: '#38bdf8', r: 9 }] : [];
  }

  /** Back to the first mission. */
  reset() {
    this.clearMarker();
    this.profile.data.missions = { step: 0 };
    this.profile.save();
  }
}

/** The kinds of city event, with how they are set up. */
const KINDS = ['rush', 'trap', 'drift'];

export class CityEvents {
  /**
   * opts: { every: [70, 110] seconds between events, kinds: ['rush', 'trap', 'drift'], reward: 1 (multiplier) }
   */
  constructor(ctx, city, opts = {}) {
    this.ctx = ctx;
    this.city = city;
    this.every = opts.every ?? [70, 110];
    this.kinds = opts.kinds ?? KINDS;
    this.scale = opts.reward ?? 1;
    this.wait = 25;
    this.active = null;
    this.events = [];
  }

  /** Starts an event now (a kind, or a random one). */
  start(player, kind) {
    this.stop();
    kind ??= this.kinds[Math.floor(Math.random() * this.kinds.length)];
    const p = player.body.translation();
    const ev = { kind, time: 0, left: 0, got: 0 };
    if (kind === 'rush' || kind === 'trap') {
      const n = nodeAround(this.city, p, kind === 'rush' ? 520 : 380);
      if (!n) return null;
      ev.at = { x: n.x, z: n.z };
      ev.dist = Math.hypot(n.x - p.x, n.z - p.z);
      ev.left = kind === 'rush' ? Math.round(ev.dist / 15 + 12) : 60;
      ev.marker = ring(kind === 'rush' ? '#a855f7' : '#f43f5e', 6);
      ev.marker.position.set(n.x, 0, n.z);
      this.ctx.scene.add(ev.marker);
      ev.title = kind === 'rush' ? 'Checkpoint rush' : 'Speed trap';
      ev.brief = kind === 'rush' ? 'Reach the purple marker before the clock runs out.' : 'Blast through the red marker as fast as you can.';
    } else {
      ev.left = 30;
      ev.goal = 500;
      ev.title = 'Drift challenge';
      ev.brief = `Earn $${ev.goal} in drift cash.`;
    }
    this.active = ev;
    this.events.push({ type: 'city_event', kind, title: ev.title, brief: ev.brief, seconds: ev.left });
    return ev;
  }

  stop() {
    if (this.active?.marker) this.ctx.scene.remove(this.active.marker);
    this.active = null;
  }

  finish(won, reward, why) {
    const ev = this.active;
    this.stop();
    this.wait = this.every[0] + Math.random() * (this.every[1] - this.every[0]);
    this.events.push(won ? { type: 'event_done', kind: ev.kind, title: ev.title, reward: Math.round(reward * this.scale), why } : { type: 'event_failed', kind: ev.kind, title: ev.title, why });
  }

  /** A game event: drift cash counts for the drift challenge. */
  onEvent(e) {
    const ev = this.active;
    if (ev?.kind === 'drift' && e.type === 'drift') {
      ev.got += e.cash ?? 0;
      if (ev.got >= ev.goal) this.finish(true, 1500 + Math.round(ev.left) * 60, `$${Math.round(ev.got)} of drift`);
    }
  }

  /** @param free  true while free roaming (no race, no pursuit): only then do new events appear. */
  update(dt, player, free) {
    if (!this.active) {
      if (!free) return;
      this.wait -= dt;
      if (this.wait <= 0) {
        if (!this.start(player)) this.wait = 10;
      }
      return;
    }
    const ev = this.active;
    ev.left -= dt;
    if (ev.marker) ev.marker.rotation.y += dt;
    if (ev.at) {
      const p = player.body.translation();
      if (Math.hypot(p.x - ev.at.x, p.z - ev.at.z) < 8) {
        const mph = Math.abs(player.speed) * 2.237;
        if (ev.kind === 'rush') return this.finish(true, 1200 + Math.round(ev.left) * 80, `${Math.ceil(ev.left)}s to spare`);
        if (mph >= 50) return this.finish(true, Math.round(mph * 40), `${Math.round(mph)} mph`);
        return this.finish(false, 0, `only ${Math.round(mph)} mph (50 needed)`);
      }
    }
    if (ev.left <= 0) this.finish(false, 0, 'out of time');
  }

  status() {
    const ev = this.active;
    if (!ev) return null;
    const extra = ev.kind === 'drift' ? ` · $${Math.round(ev.got)}/${ev.goal}` : '';
    return { text: `${ev.title}: ${ev.brief}${extra} · ${Math.max(0, Math.ceil(ev.left))}s`, late: ev.left < 10 };
  }

  marks() {
    const ev = this.active;
    return ev?.at ? [{ x: ev.at.x, z: ev.at.z, color: ev.kind === 'rush' ? '#a855f7' : '#f43f5e', r: 9 }] : [];
  }
}
