// A complete driving game in one call: createDriveGame({ city: '/assets/city.json' }).
// Free roam in a real city, police pursuits, street races, a garage with cars, upgrades, paint and
// gadgets, money and saving. Everything is reachable through the returned api for custom missions.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { createWorld } from './world.js';
import { buildCity } from './city.js';
import { createCarModel, loadCarModel } from './car.js';
import { Vehicle } from './vehicle.js';
import { ChaseCamera, Controls } from './controls.js';
import { Police, Race, Traffic } from './ai.js';
import { Hud } from './hud.js';
import { GameAudio } from './audio.js';
import { Effects } from './effects.js';
import { CARS, GADGETS, PAINTS, Profile, UPGRADES } from './garage.js';
import { Jobs } from './jobs.js';
import { People } from './people.js';
import { PoliceTactics } from './heat.js';
import { CityEvents, Story } from './story.js';

const MENU_CSS = `
.kd-menu{position:fixed;inset:0;z-index:10;display:flex;align-items:center;justify-content:center;background:radial-gradient(ellipse at 30% 20%,rgba(10,20,40,.55),rgba(0,0,0,.82));font-family:"Plus Jakarta Sans","Inter",system-ui,sans-serif;color:#fff}
.kd-menu[hidden]{display:none}
.kd-panel{width:min(980px,94vw);max-height:90vh;overflow:auto;padding:34px 38px;border-radius:22px;background:rgba(12,14,22,.78);border:1px solid rgba(255,255,255,.1);box-shadow:0 30px 80px rgba(0,0,0,.6);backdrop-filter:blur(14px)}
.kd-title{font:400 76px/0.9 "Bebas Neue","Orbitron",sans-serif;letter-spacing:6px;margin:0;background:linear-gradient(90deg,#fff,#7af0ff);-webkit-background-clip:text;color:transparent}
.kd-sub{opacity:.7;margin:10px 0 26px;font-size:15px}
.kd-btns{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}
.kd-btn{pointer-events:auto;cursor:pointer;border:1px solid rgba(255,255,255,.14);background:rgba(255,255,255,.06);color:#fff;padding:16px 18px;border-radius:14px;text-align:left;font:600 16px "Plus Jakarta Sans",sans-serif;transition:transform .12s,background .12s,border-color .12s}
.kd-btn:hover{transform:translateY(-2px);background:rgba(122,240,255,.12);border-color:rgba(122,240,255,.5)}
.kd-btn small{display:block;font-weight:400;opacity:.65;margin-top:4px;font-size:13px}
.kd-btn.primary{background:linear-gradient(135deg,#00b4ff,#7a5cff);border:0}
.kd-btn[disabled]{opacity:.4;pointer-events:none}
.kd-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:8px 0}
.kd-h{font:600 13px "Inter",sans-serif;letter-spacing:3px;opacity:.6;margin:22px 0 10px;text-transform:uppercase}
.kd-swatch{width:34px;height:34px;border-radius:50%;border:2px solid rgba(255,255,255,.25);cursor:pointer}
.kd-swatch.on{border-color:#fff;box-shadow:0 0 0 3px rgba(122,240,255,.6)}
.kd-chip{padding:8px 12px;border-radius:999px;border:1px solid rgba(255,255,255,.18);cursor:pointer;font-size:13px;background:transparent;color:#fff}
.kd-chip.on{background:#fff;color:#000}
.kd-lv{display:inline-flex;gap:3px;margin-left:8px}.kd-lv i{width:14px;height:6px;border-radius:2px;background:rgba(255,255,255,.2)}.kd-lv i.on{background:#7af0ff}
.kd-money-big{font:700 26px "Orbitron",sans-serif;float:right}
.kd-close{float:right;margin-left:12px}
.kd-job{position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:6;padding:10px 18px;border-radius:999px;background:rgba(10,12,18,.82);border:1px solid rgba(255,210,61,.6);color:#ffd23d;font:600 15px "Plus Jakarta Sans","Inter",sans-serif;letter-spacing:.5px;pointer-events:none}
.kd-job.late{border-color:#ff5d5d;color:#ff8a8a}
.kd-job[hidden]{display:none}
.kd-photo{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);z-index:8;display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:center;max-width:92vw;padding:12px 16px;border-radius:18px;background:rgba(10,12,18,.78);border:1px solid rgba(255,255,255,.14);color:#fff;font:500 13px "Inter",sans-serif;backdrop-filter:blur(8px)}
.kd-photo b{font:700 13px "Orbitron",sans-serif;letter-spacing:2px;margin-right:6px}
.kd-photo[hidden]{display:none}
`;

/**
 * opts: {
 *   city: url of the city JSON (Keo's build__city) — required (or cities),
 *   cities: [{ id, name, country, file: '/assets/cities/x.json', cost: 0, blurb }] — a world of
 *     several real cities; the player travels between them (the game reloads into the new city),
 *   jobs: { offers, baseFare, perKm, tip, names } or false — passengers to pick up and drive,
 *   title, subtitle, gameId (save slot), startMoney,
 *   time: 'night' | 'dusk' | 'day', rain: false, quality,
 *   cars: catalogue (defaults to garage.js CARS; a car may have model: '/assets/cars/x.glb'),
 *   traffic: 26, people: 80 (walkers on the sidewalks; 0 for none), police: { patrols: 3, maxCops: 6 },
 *   tactics: { spikes, roadblocks, helicopter } (each true unless set false),
 *   story: true | false | [missions] (see story.js STORY), cityEvents: true | false | { every, kinds, reward },
 *   races: [{ name, length, rivals, difficulty, reward }],
 *   look: 'paris' | 'london' | 'usa' | 'japan' | 'italy' | 'spain' | 'germany' | 'dutch' | 'plain' (buildings the
 *     map says little about; default: the city's country), landmarks: [{ name, model: '/assets/x.glb' }]
 *     (a famous building replaced by a realistic model; per city in cities: [{ …, landmarks, look }]),
 *   onReady(api), onEvent(event, api)
 * }
 */
export async function createDriveGame(opts = {}) {
  await RAPIER.init();
  const canvas = opts.canvas ?? Object.assign(document.body.appendChild(document.createElement('canvas')), { style: 'position:fixed;inset:0;width:100vw;height:100vh;display:block' });
  if (!document.getElementById('kd-menu-css')) {
    const s = document.createElement('style');
    s.id = 'kd-menu-css';
    s.textContent = MENU_CSS;
    document.head.appendChild(s);
  }
  const loading = menuLayer();
  const profile = new Profile(opts.gameId ?? `drive:${(opts.title ?? 'game').toLowerCase().replace(/\W+/g, '-')}`, opts.startMoney ?? 15000);
  const catalog = opts.cars ?? CARS;
  profile.fit(catalog);
  // A world of several cities: the one the player is in now (saved), or the first.
  const cities = Array.isArray(opts.cities) && opts.cities.length ? opts.cities : null;
  const place = cities ? (cities.find((c) => c.id === profile.data.city) ?? cities[0]) : null;
  loading.innerHTML = `<div class="kd-panel"><h1 class="kd-title">${esc(opts.title ?? 'Night Run')}</h1><p class="kd-sub">${place ? `Arriving in ${esc(place.name)}…` : 'Loading the city…'}</p></div>`;
  loading.hidden = false;

  const source = place ? place.file : opts.city;
  const data = typeof source === 'string' ? await (await fetch(source)).json() : source;
  const world = createWorld(canvas, { time: opts.time ?? 'night', quality: opts.quality });
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = 1 / 60;
  const events = new RAPIER.EventQueue(true);
  const ctx = { scene: world.scene, physics: { world: physics, RAPIER } };
  // Famous buildings with a realistic model (from build__model) take the model's place on the map.
  const landmarks = (place ? place.landmarks : opts.landmarks) ?? [];
  const city = buildCity(world, data, { physics: ctx.physics, look: place?.look ?? opts.look, landmarks: landmarks.filter((l) => l.model).map((l) => l.name) });
  for (const l of landmarks) if (l.model) city.placeLandmark(l).catch((e) => console.warn(`Landmark "${l.name}" could not be placed:`, e));
  const hud = new Hud(city);
  const jobLine = Object.assign(document.body.appendChild(document.createElement('div')), { className: 'kd-job', hidden: true });
  const audio = new GameAudio();
  const fx = new Effects(world.scene);
  const cam = new ChaseCamera(world.camera);
  const controls = new Controls();
  if (opts.rain) fx.setRain(true, world.camera);
  city.setWet(!!opts.rain);

  async function makeModel(car) {
    const paint = profile.paintOf(car.id, catalog);
    if (car.model) {
      try {
        return await loadCarModel(car.model, { style: car.style, length: car.length, turn: car.turn, front: car.front, ownWheels: car.ownWheels });
      } catch (e) {
        console.warn('Car model did not load, using the built-in one:', e);
      }
    }
    return createCarModel({ style: car.style, color: paint.color, finish: paint.finish });
  }

  let player = null;
  async function spawnPlayer(at) {
    const car = profile.car(undefined, catalog);
    const where = at ?? (player ? { x: player.body.translation().x, z: player.body.translation().z, heading: player.heading } : city.spawn);
    if (player) player.remove();
    const model = await makeModel(car);
    player = new Vehicle(ctx, model, profile.spec(car.id, catalog), where);
    player.kind = 'player';
    // Real headlight beams on the road ahead.
    const beam = new THREE.SpotLight('#eef3ff', 140, 90, 0.42, 0.55, 1.4);
    beam.position.set(0, 0.75, model.size.length / 2);
    beam.target.position.set(0, 0, model.size.length / 2 + 25);
    model.group.add(beam, beam.target);
    player.beam = beam;
    world.onTime((t) => (beam.visible = t.name !== 'day'));
    api.player = player;
    cam.first = true;
  }

  const traffic = new Traffic(ctx, city, { count: opts.traffic ?? 26 });
  const police = new Police(ctx, city, opts.police ?? {});
  const people = new People(world.scene, city, { count: opts.people ?? (world.quality === 'low' ? 30 : 80) });
  world.onQuality?.((q) => q === 'low' && opts.people === undefined && (people.count = Math.min(people.count, 30), people.walkers.splice(30)));
  const jobs = new Jobs(ctx, city, opts.jobs || {});
  const tactics = new PoliceTactics(ctx, city, police, opts.tactics ?? {});
  const story = opts.story === false ? null : new Story(ctx, city, profile, { steps: Array.isArray(opts.story) ? opts.story : undefined, jobs: opts.jobs });
  const cityEvents = opts.cityEvents === false ? null : new CityEvents(ctx, city, typeof opts.cityEvents === 'object' ? opts.cityEvents : {});
  let race = null;
  let state = 'menu';
  let empUntil = 0;
  let driftCash = 0;
  let time = 0;

  const api = {
    world,
    city,
    physics: ctx.physics,
    profile,
    hud,
    audio,
    fx,
    police,
    traffic,
    people,
    tactics,
    story,
    cityEvents,
    jobs,
    /** The cities of this game's world and the one the player is in (null for a one-city game). */
    cities,
    place,
    /** Travels to another city of the world (pays its cost, saves, and loads it). False when it cannot. */
    travelTo(id) {
      const to = cities?.find((c) => c.id === id);
      if (!to || to.id === place?.id) return false;
      if (police.pursuit) return (hud.toast('Lose the police before you travel.'), false);
      if (!profile.spend(to.cost ?? 0)) return (hud.toast('Not enough cash for the trip yet.'), false);
      profile.data.city = to.id;
      profile.data.stats.trips = (profile.data.stats.trips ?? 0) + 1;
      profile.save();
      api.emit({ type: 'travel', from: place?.id ?? null, to: to.id });
      location.reload();
      return true;
    },
    player: null,
    get state() {
      return state;
    },
    /** Starts a street race (opts: { length, rivals, difficulty, reward, name }). */
    startRace(o = {}) {
      race?.end();
      race = new Race(ctx, city, { start: { x: player.body.translation().x, z: player.body.translation().z }, ...o });
      player.recover(race.startAt);
      hud.big(o.name ?? 'STREET RACE', `${race.gates.length} checkpoints · $${race.reward.toLocaleString('en-US')}`);
      race.countdown = 3;
      jobs.setEnabled(false);
      state = 'play';
      menus.hidden = true;
    },
    /** Turns passenger jobs on (people wait at the kerb; stop beside one) or off. */
    setJobs(on) {
      jobs.setEnabled(on && opts.jobs !== false);
    },
    openGarage: () => showGarage(),
    addMoney(n, why) {
      profile.add(n);
      hud.set({ money: profile.money });
      if (why) hud.toast(`${n >= 0 ? '+' : ''}$${Math.round(n).toLocaleString('en-US')} · ${why}`);
    },
    setTime: (t) => world.setTime(t),
    message: (t, sub, ms) => hud.big(t, sub, ms),
    toast: (t) => hud.toast(t),
    emit: (e) => {
      story?.onEvent(e);
      cityEvents?.onEvent(e);
      opts.onEvent?.(e, api);
    },
    /** Photo mode on or off (key F while driving). */
    photoMode: (on = true) => photoMode(on),
  };

  await spawnPlayer(city.spawn);
  const menus = menuLayer();

  // Menus ---------------------------------------------------------------------------------------
  function showMain() {
    state = 'menu';
    menus.hidden = false;
    menus.innerHTML = `<div class="kd-panel">
      <span class="kd-money-big">$${profile.money.toLocaleString('en-US')}</span>
      <h1 class="kd-title">${esc(opts.title ?? 'Night Run')}</h1>
      <p class="kd-sub">${esc(opts.subtitle ?? `${place?.name ?? data.name ?? 'The city'} · real streets`)}</p>
      <div class="kd-btns">
        <button class="kd-btn primary" data-a="drive">Drive<small>Free roam. ${opts.jobs === false ? '' : 'Pick up passengers, '}outrun the police, drift for cash.</small></button>
        ${story ? `<button class="kd-btn" data-a="story">Story<small>${story.finished ? 'Finished: every mission done.' : `Mission ${story.step + 1} of ${story.steps.length}: ${esc(story.current.title)}`}</small></button>` : ''}
        <button class="kd-btn" data-a="races">Street races<small>Checkpoint races through real streets.</small></button>
        ${cities && cities.length > 1 ? `<button class="kd-btn" data-a="travel">Travel<small>${cities.length} cities to drive in. You are in ${esc(place.name)}.</small></button>` : ''}
        <button class="kd-btn" data-a="garage">Garage<small>Cars, upgrades, paint and gadgets.</small></button>
        <button class="kd-btn" data-a="settings">Settings<small>Time of day, weather, quality, sound.</small></button>
      </div>
      <p class="kd-sub" style="margin-top:22px;font-size:13px">W/S or ↑/↓ drive · A/D steer · Space drift · Shift nitro · C camera · R back on the road · 1 shield · 2 EMP · 3 nitro refill · 4 repair · F photo · P pause</p>
    </div>`;
    on(menus, 'drive', () => (api.setJobs(true), play(), story && !story.finished && story.begin(player)));
    on(menus, 'story', showStory);
    on(menus, 'races', showRaces);
    on(menus, 'travel', showTravel);
    on(menus, 'garage', showGarage);
    on(menus, 'settings', showSettings);
  }
  function showStory() {
    menus.innerHTML = `<div class="kd-panel"><button class="kd-btn kd-close" data-a="back">Back</button><h1 class="kd-title" style="font-size:54px">Story</h1>
      <div class="kd-btns" style="margin-top:20px">${story.steps
        .map((m, i) => `<button class="kd-btn ${i === story.step ? 'primary' : ''}" ${i === story.step ? 'data-a="play"' : 'disabled'}>${i < story.step ? '✓ ' : ''}${i + 1}. ${esc(m.title)}<small>${esc(m.brief)} · $${m.reward.toLocaleString('en-US')}</small></button>`)
        .join('')}</div>
      ${story.step > 0 ? '<button class="kd-chip" data-a="restart" style="margin-top:16px">Start the story again</button>' : ''}</div>`;
    on(menus, 'back', showMain);
    on(menus, 'play', () => (api.setJobs(true), play(), story.begin(player)));
    on(menus, 'restart', () => (story.reset(), showStory()));
  }
  function showRaces() {
    const list = opts.races ?? [
      { name: 'Downtown Sprint', length: 1200, rivals: 3, difficulty: 1, reward: 4000 },
      { name: 'Midnight Run', length: 2200, rivals: 4, difficulty: 2, reward: 9000 },
      { name: 'City Legend', length: 3200, rivals: 5, difficulty: 3, reward: 20000 },
    ];
    menus.innerHTML = `<div class="kd-panel"><button class="kd-btn kd-close" data-a="back">Back</button><h1 class="kd-title" style="font-size:54px">Street races</h1>
      <div class="kd-btns" style="margin-top:20px">${list.map((r, i) => `<button class="kd-btn" data-a="race${i}">${esc(r.name)}<small>${(r.length / 1000).toFixed(1)} km · ${r.rivals} rivals · win $${r.reward.toLocaleString('en-US')}</small></button>`).join('')}</div></div>`;
    on(menus, 'back', showMain);
    list.forEach((r, i) => on(menus, `race${i}`, () => api.startRace(r)));
  }
  function showTravel() {
    menus.innerHTML = `<div class="kd-panel"><button class="kd-btn kd-close" data-a="back">Back</button><span class="kd-money-big">$${profile.money.toLocaleString('en-US')}</span><h1 class="kd-title" style="font-size:54px">Travel</h1>
      <div class="kd-btns" style="margin-top:20px">${cities
        .map((c) => {
          const here = c.id === place.id;
          return `<button class="kd-btn ${here ? 'primary' : ''}" data-a="go-${esc(c.id)}" ${here ? 'disabled' : ''}>${esc(c.name)}<small>${esc([c.country, c.blurb].filter(Boolean).join(' · '))}${c.country || c.blurb ? '<br>' : ''}${here ? 'You are here' : c.cost ? `Trip $${c.cost.toLocaleString('en-US')}` : 'Free trip'}</small></button>`;
        })
        .join('')}</div></div>`;
    on(menus, 'back', showMain);
    for (const c of cities) on(menus, `go-${c.id}`, () => api.travelTo(c.id));
  }
  function showSettings() {
    const t = world.time.name;
    menus.innerHTML = `<div class="kd-panel"><button class="kd-btn kd-close" data-a="back">Back</button><h1 class="kd-title" style="font-size:54px">Settings</h1>
      <div class="kd-h">Time of day</div><div class="kd-row">${['night', 'dusk', 'day'].map((x) => `<button class="kd-chip ${x === t ? 'on' : ''}" data-a="t-${x}">${x}</button>`).join('')}</div>
      <div class="kd-h">Weather</div><div class="kd-row"><button class="kd-chip ${fx.rain ? 'on' : ''}" data-a="rain">Rain</button></div>
      <div class="kd-h">Sound</div><div class="kd-row"><button class="kd-chip ${audio.muted ? '' : 'on'}" data-a="sound">Sound on</button></div></div>`;
    on(menus, 'back', showMain);
    for (const x of ['night', 'dusk', 'day']) on(menus, `t-${x}`, () => (world.setTime(x), showSettings()));
    on(menus, 'rain', () => (fx.setRain(!fx.rain, world.camera), city.setWet(!!fx.rain), showSettings()));
    on(menus, 'sound', () => (audio.mute(!audio.muted), showSettings()));
  }
  function showGarage(tab = 'cars') {
    state = 'menu';
    menus.hidden = false;
    const cur = profile.car(undefined, catalog);
    const lv = (n) => `<span class="kd-lv">${[1, 2, 3, 4].map((i) => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</span>`;
    const paint = profile.paintOf();
    let body = '';
    if (tab === 'cars')
      body = `<div class="kd-btns">${catalog
        .map((c) => {
          const owned = profile.data.owned.includes(c.id);
          return `<button class="kd-btn ${c.id === cur.id ? 'primary' : ''}" data-a="car-${c.id}">${esc(c.name)}<small>${esc(c.blurb ?? '')}<br>${owned ? (c.id === cur.id ? 'Driving it' : 'Owned · drive it') : `$${c.price.toLocaleString('en-US')}`}</small></button>`;
        })
        .join('')}</div>`;
    if (tab === 'upgrades')
      body = `<div class="kd-btns">${Object.entries(UPGRADES)
        .map(([k, u]) => {
          const l = profile.level(cur.id, k);
          return `<button class="kd-btn" data-a="up-${k}" ${l >= 4 ? 'disabled' : ''}>${u.label}${lv(l)}<small>${u.blurb} · ${l >= 4 ? 'maxed' : `$${(u.base * (l + 1)).toLocaleString('en-US')}`}</small></button>`;
        })
        .join('')}</div>`;
    if (tab === 'paint')
      body = `<div class="kd-h">Colour</div><div class="kd-row">${PAINTS.colors.map((c) => `<span class="kd-swatch ${c === paint.color ? 'on' : ''}" style="background:${c}" data-a="col-${c.slice(1)}"></span>`).join('')}</div>
        <div class="kd-h">Finish</div><div class="kd-row">${Object.entries(PAINTS.finishes).map(([f, p]) => `<button class="kd-chip ${f === paint.finish ? 'on' : ''}" data-a="fin-${f}">${f} · $${(PAINTS.price + p).toLocaleString('en-US')}</button>`).join('')}</div>`;
    if (tab === 'gadgets')
      body = `<div class="kd-btns">${Object.entries(GADGETS)
        .map(([k, g]) => `<button class="kd-btn" data-a="gad-${k}">${g.label} ×${profile.data.gadgets[k] ?? 0}<small>${g.blurb} · key ${g.key} · $${g.price.toLocaleString('en-US')}</small></button>`)
        .join('')}</div>`;
    menus.innerHTML = `<div class="kd-panel"><button class="kd-btn kd-close" data-a="back">Back</button><span class="kd-money-big">$${profile.money.toLocaleString('en-US')}</span>
      <h1 class="kd-title" style="font-size:54px">Garage</h1><p class="kd-sub">${esc(cur.name)}</p>
      <div class="kd-row">${['cars', 'upgrades', 'paint', 'gadgets'].map((t) => `<button class="kd-chip ${t === tab ? 'on' : ''}" data-a="tab-${t}">${t}</button>`).join('')}</div>
      <div style="margin-top:18px">${body}</div></div>`;
    on(menus, 'back', showMain);
    for (const t of ['cars', 'upgrades', 'paint', 'gadgets']) on(menus, `tab-${t}`, () => showGarage(t));
    for (const c of catalog)
      on(menus, `car-${c.id}`, async () => {
        if (!profile.buyCar(c)) return hud.toast('Not enough cash yet.');
        profile.data.current = c.id;
        profile.save();
        audio.blip(660);
        await spawnPlayer();
        showGarage('cars');
      });
    for (const k of Object.keys(UPGRADES))
      on(menus, `up-${k}`, () => {
        if (!profile.buyUpgrade(cur.id, k)) return hud.toast('Not enough cash yet.');
        player.applySpec(profile.spec(cur.id, catalog));
        audio.blip(990);
        showGarage('upgrades');
      });
    let pick = paint.color;
    for (const c of PAINTS.colors) on(menus, `col-${c.slice(1)}`, () => ((pick = c), player.model.setPaint(c, paint.finish)));
    for (const f of Object.keys(PAINTS.finishes))
      on(menus, `fin-${f}`, () => {
        if (!profile.buyPaint(cur.id, pick, f)) return hud.toast('Not enough cash yet.');
        player.model.setPaint(pick, f);
        audio.blip(880);
        showGarage('paint');
      });
    for (const k of Object.keys(GADGETS))
      on(menus, `gad-${k}`, () => {
        if (!profile.buyGadget(k)) return hud.toast('Not enough cash yet.');
        audio.blip(770);
        showGarage('gadgets');
      });
  }
  function play() {
    state = 'play';
    menus.hidden = true;
    hud.show(true);
  }
  function pause() {
    if (state !== 'play') return;
    state = 'menu';
    menus.hidden = false;
    menus.innerHTML = `<div class="kd-panel"><h1 class="kd-title" style="font-size:60px">Paused</h1><div class="kd-btns" style="margin-top:18px">
      <button class="kd-btn primary" data-a="resume">Resume</button><button class="kd-btn" data-a="garage" ${police.pursuit ? 'disabled' : ''}>Garage<small>${police.pursuit ? 'Lose the police first' : ''}</small></button><button class="kd-btn" data-a="photo">Photo mode<small>Stop time and take a picture.</small></button><button class="kd-btn" data-a="menu">Main menu</button></div></div>`;
    on(menus, 'resume', play);
    on(menus, 'photo', () => (play(), photoMode(true)));
    on(menus, 'garage', showGarage);
    on(menus, 'menu', () => (race?.end(), (race = null), hud.race(null), jobs.setEnabled(false), tactics.clear(), cityEvents?.stop(), story?.clearMarker(), showMain()));
  }

  // Keys ----------------------------------------------------------------------------------------
  controls.onKey((code) => {
    if (state === 'photo') {
      if (code === 'Escape' || code === 'KeyF' || code === 'KeyP') photoMode(false);
      if (code === 'KeyH' && photo.panel) photo.panel.hidden = !photo.panel.hidden;
      return;
    }
    if (code === 'KeyF' && state === 'play') return photoMode(true);
    if (code === 'Escape' || code === 'KeyP') return state === 'play' ? pause() : state === 'menu' && menus.innerHTML.includes('Paused') ? play() : null;
    if (state !== 'play') return;
    if (code === 'KeyC') cam.cycle();
    if (code === 'KeyR') {
      const r = city.roadAt(player.body.translation().x, player.body.translation().z);
      if (r) player.recover(r);
    }
    if (code === 'KeyM') audio.mute(!audio.muted);
    if (code === 'Digit1' && profile.useGadget('shield')) {
      player.shield = 6;
      hud.toast('Shield up');
    }
    if (code === 'Digit2' && profile.useGadget('emp')) {
      empUntil = time + 6;
      fx.spark(player.position.add(new THREE.Vector3(0, 1, 0)), 80);
      hud.toast('EMP: police cars nearby are down');
    }
    if (code === 'Digit3' && profile.useGadget('refill')) {
      player.nitro = 1;
      hud.toast('Nitro full');
    }
    if (code === 'Digit4' && profile.useGadget('repair')) {
      player.health = 1;
      player.flat = 0;
      player.model.repair?.();
      hud.toast('Car repaired');
    }
  });

  // The nearest road that is not over water (a bridge would only put the car back in the river).
  let wetFor = 0;
  function dryRoad(x, z) {
    for (const d of [0, 25, 50, 90, 140]) {
      for (let k = 0; k < (d ? 8 : 1); k++) {
        const a = (k / 8) * Math.PI * 2;
        const r = city.roadAt(x + Math.cos(a) * d, z + Math.sin(a) * d);
        if (r && !city.inWater(r.x + 3, r.z) && !city.inWater(r.x - 3, r.z) && !r.edge.road.bridge) return r;
      }
    }
    return city.roadAt(x, z);
  }

  // Loop ----------------------------------------------------------------------------------------
  const clock = new THREE.Clock();
  let acc = 0;
  function frame() {
    // The next frame first: one bad frame (an error) must never freeze the whole game.
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, clock.getDelta());
    time += dt;
    if (state === 'play') {
      if (race?.countdown > 0) {
        race.countdown -= dt;
        hud.big(String(Math.ceil(race.countdown)), '', 600);
        player.input = { throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false };
        if (race.countdown <= 0) hud.big('GO!', '', 900);
      } else player.input = controls.read();
      acc += dt;
      while (acc >= 1 / 60) {
        acc -= 1 / 60;
        player.update(1 / 60, time);
        traffic.update(1 / 60, player, tactics.blocks.length ? [...police.cops, ...tactics.obstacles()] : police.cops);
        if (time > empUntil) police.update(1 / 60, player, time);
        else
          for (const c of police.cops) {
            // EMP: police cars stand still until it wears off.
            c.input = { throttle: 0, brake: 1, steer: 0, handbrake: false, nitro: false };
            c.update(1 / 60, time);
          }
        tactics.update(1 / 60, player, time);
        if (race && !(race.countdown > 0)) race.update(1 / 60, player, time);
        else if (!race) jobs.update(1 / 60, player, time);
        physics.step(events);
        events.drainContactForceEvents((e) => crash(e));
      }
      // Drift cash: a long, fast slide pays.
      if (player.slip > 0.3 && Math.abs(player.speed) > 12) driftCash += player.slip * Math.abs(player.speed) * dt * 6;
      else if (driftCash > 0) {
        if (driftCash > 60) {
          api.addMoney(Math.round(driftCash), 'drift');
          api.emit({ type: 'drift', cash: Math.round(driftCash) });
        }
        driftCash = 0;
      }
      // Into the river: a splash, then back on the nearest road on dry land.
      wetFor = city.inWater(player.position.x, player.position.z) ? wetFor + dt : 0;
      if (wetFor > 0.35) {
        wetFor = 0;
        fx.splash(player.position);
        audio.blip?.(180);
        const r = dryRoad(player.position.x, player.position.z);
        if (r) player.recover(r);
        player.health = Math.max(0.05, player.health - 0.1);
        hud.toast('Splash! Back on the road');
        api.emit({ type: 'splash' });
      }
      for (const c of police.cops) if (city.inWater(c.position.x, c.position.z)) {
        const r = dryRoad(c.position.x, c.position.z);
        if (r) c.recover(r);
      }
      fx.skid(player);
      fx.nitro(player, player.boosting);
      fx.spray(player, city.wet);
      fx.smoke(player);
      // Burst tyres: much less grip and speed until repaired or 20 s have passed; the rims spark.
      if (player.flat > 0 && !player.flatOn) {
        player.flatOn = true;
        const s = profile.spec(profile.car(undefined, catalog).id, catalog);
        player.applySpec({ grip: Math.max(1.5, s.grip * 0.45), topSpeed: Math.max(31, s.topSpeed * 0.55) });
      } else if (player.flatOn && !(player.flat > 0)) {
        player.flatOn = false;
        player.applySpec(profile.spec(profile.car(undefined, catalog).id, catalog));
        hud.toast('Tyres fixed');
      }
      if (player.flatOn && Math.abs(player.speed) > 8 && Math.random() < 0.3) fx.spark(player.model.wheels[2 + Math.floor(Math.random() * 2)].getWorldPosition(new THREE.Vector3()).setY(0.1), 4);
      story?.update(dt, player);
      cityEvents?.update(dt, player, !race && !police.pursuit);
      handleEvents();
      if (player.health <= 0) wrecked();
    }
    city.update(time);
    if (state === 'photo') photoCamera(dt);
    // Speed blur from about 60 mph, stronger with nitro.
    world.setSpeedBlur?.(state === 'play' ? Math.max(0, (Math.abs(player.speed) - 27) / 40) * (player.boosting ? 1.4 : 0.8) : 0);
    if (people.count) {
      const movers = [{ position: player.position, velocity: player.body.linvel() }, ...police.cops.map((c) => ({ position: c.position, velocity: c.body.linvel() })), ...traffic.cars.map((c) => ({ position: c.model.group.position, velocity: { x: Math.sin(c.heading ?? 0) * (c.v ?? 0), z: Math.cos(c.heading ?? 0) * (c.v ?? 0) } }))];
      people.update(dt, movers, player.position);
    }
    if (state !== 'photo') cam.update(dt, player);
    world.follow(player.position);
    fx.update(dt);
    const near = police.pursuit ? Math.min(...police.cops.map((c) => c.position.distanceTo(player.position)), Infinity) : Infinity;
    audio.update({ speed: player.speed, throttle: player.input.throttle, topSpeed: player.spec.topSpeed, slip: player.slip, siren: near, boost: player.boosting });
    hud.set({ speed: Math.abs(player.speed), topSpeed: player.spec.topSpeed, nitro: player.nitro, health: player.health, heat: Math.floor(police.heat), pursuit: police.pursuit, money: profile.money, boost: player.boosting });
    hud.map(player, [...jobs.marks(), ...(story?.marks() ?? []), ...(cityEvents?.marks() ?? []), ...tactics.marks(), ...police.cops.map((c) => ({ ...xz(c), color: police.pursuit ? '#ff3030' : '#3a6cff' })), ...(race ? race.rivals.map((r) => ({ ...xz(r), color: '#ffffff', r: 5 })) : []), ...(race && race.gates[race.next] ? [{ x: race.gates[race.next].x, z: race.gates[race.next].z, color: '#ffb000', r: 10 }] : [])]);
    if (race) hud.race(race.standings(player), race.next, race.gates.length);
    const ride = state === 'play' ? (jobs.status() ?? cityEvents?.status() ?? story?.status() ?? null) : null;
    jobLine.hidden = !ride;
    if (ride) {
      jobLine.textContent = ride.text;
      jobLine.classList.toggle('late', ride.late);
    }
    world.render();
  }

  // Photo mode ----------------------------------------------------------------------------------
  // Time stops; the camera turns round the car (drag, wheel, arrow keys); the picture saves as a PNG.
  const photo = { yaw: 0, pitch: 0.22, dist: 7.5, panel: null, drag: null };
  function photoMode(on) {
    if (on && state === 'play') {
      state = 'photo';
      hud.show(false);
      jobLine.hidden = true;
      photo.yaw = player.heading + Math.PI * 0.8;
      photo.pitch = 0.22;
      photo.dist = 7.5;
      photo.panel = document.body.appendChild(document.createElement('div'));
      photo.panel.className = 'kd-photo';
      drawPhotoPanel();
      api.emit({ type: 'photo_mode', on: true });
    } else if (!on && state === 'photo') {
      photo.panel?.remove();
      photo.panel = null;
      state = 'play';
      hud.show(true);
      cam.first = true;
      api.emit({ type: 'photo_mode', on: false });
    }
  }
  function drawPhotoPanel() {
    const t = world.time.name;
    photo.panel.innerHTML = `<b>PHOTO</b><span style="opacity:.7">drag to turn · wheel to zoom · H hides this</span>
      ${['night', 'dusk', 'day'].map((x) => `<button class="kd-chip ${x === t ? 'on' : ''}" data-a="pt-${x}">${x}</button>`).join('')}
      <button class="kd-chip ${fx.rain ? 'on' : ''}" data-a="prain">rain</button>
      <button class="kd-chip on" data-a="psave">Save picture</button>
      <button class="kd-chip" data-a="pback">Back to the road</button>`;
    for (const x of ['night', 'dusk', 'day']) on(photo.panel, `pt-${x}`, () => (world.setTime(x), drawPhotoPanel()));
    on(photo.panel, 'prain', () => (fx.setRain(!fx.rain, world.camera), city.setWet(!!fx.rain), drawPhotoPanel()));
    on(photo.panel, 'psave', savePhoto);
    on(photo.panel, 'pback', () => photoMode(false));
  }
  function savePhoto() {
    world.render();
    canvas.toBlob((b) => {
      if (!b) return hud.toast('Could not save the picture.');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(b);
      a.download = `${(opts.title ?? 'drive').toLowerCase().replace(/\W+/g, '-')}-photo-${Date.now()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      api.emit({ type: 'photo', bytes: b.size });
    }, 'image/png');
  }
  function photoCamera(dt) {
    const k = controls.keys;
    if (k.has('ArrowLeft') || k.has('KeyA')) photo.yaw += dt * 1.2;
    if (k.has('ArrowRight') || k.has('KeyD')) photo.yaw -= dt * 1.2;
    if (k.has('ArrowUp') || k.has('KeyW')) photo.pitch = Math.min(1.35, photo.pitch + dt * 0.8);
    if (k.has('ArrowDown') || k.has('KeyS')) photo.pitch = Math.max(0.02, photo.pitch - dt * 0.8);
    const c = player.position.add(new THREE.Vector3(0, 0.8, 0));
    const cp = Math.cos(photo.pitch);
    world.camera.position.set(c.x + Math.sin(photo.yaw) * cp * photo.dist, c.y + Math.sin(photo.pitch) * photo.dist, c.z + Math.cos(photo.yaw) * cp * photo.dist);
    world.camera.fov += (50 - world.camera.fov) * Math.min(1, dt * 4);
    world.camera.updateProjectionMatrix();
    world.camera.lookAt(c);
  }
  canvas.addEventListener('pointerdown', (e) => {
    if (state === 'photo') photo.drag = { x: e.clientX, y: e.clientY };
  });
  addEventListener('pointerup', () => (photo.drag = null));
  addEventListener('pointermove', (e) => {
    if (state !== 'photo' || !photo.drag) return;
    photo.yaw -= (e.clientX - photo.drag.x) * 0.006;
    photo.pitch = Math.max(0.02, Math.min(1.35, photo.pitch + (e.clientY - photo.drag.y) * 0.004));
    photo.drag = { x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener(
    'wheel',
    (e) => {
      if (state !== 'photo') return;
      e.preventDefault();
      photo.dist = Math.max(3, Math.min(30, photo.dist * (1 + e.deltaY * 0.001)));
    },
    { passive: false },
  );

  function crash(e) {
    const h1 = e.collider1();
    const h2 = e.collider2();
    const force = e.totalForceMagnitude();
    const mine = h1 === player.collider.handle || h2 === player.collider.handle;
    if (!mine) return;
    const other = h1 === player.collider.handle ? h2 : h1;
    const dmg = player.hit(force);
    if (dmg > 0.01) {
      // A dent where it hit: the nearest point of whatever I hit, in the car's own space.
      const me = player.position;
      const hitBy = physics.getCollider(other);
      const near = hitBy?.projectPoint?.({ x: me.x, y: me.y + 0.6, z: me.z }, true)?.point;
      const v = player.body.linvel();
      const at = near ? new THREE.Vector3(near.x, me.y + 0.6, near.z) : me.clone().add(new THREE.Vector3(v.x, 0, v.z).setLength(player.model.size.length / 2)).setY(me.y + 0.6);
      const local = player.model.group.worldToLocal(at);
      local.x = THREE.MathUtils.clamp(local.x, -player.model.size.width / 2, player.model.size.width / 2);
      local.z = THREE.MathUtils.clamp(local.z, -player.model.size.length / 2, player.model.size.length / 2);
      local.y = THREE.MathUtils.clamp(local.y, 0.4, 0.9);
      player.model.dent?.(local, Math.min(1, dmg * 4));
      player.model.setDamage?.(player.health);
      audio.crash(Math.min(1, dmg * 4));
      cam.shake(Math.min(1, dmg * 6));
      fx.spark(player.position.add(new THREE.Vector3(0, 0.6, 0)), 30);
    }
    const cop = police.isCop(other) || tactics.isBlock(other);
    if (cop) police.addHeat(1, 'hit a police car');
    const car = traffic.carOf(other);
    if (car) {
      traffic.knock(car);
      if (police.cops.some((c) => c.position.distanceTo(player.position) < 80)) police.addHeat(0.5, 'crash');
    }
    api.emit({ type: 'crash', force, cop: !!cop, traffic: !!car });
  }

  function handleEvents() {
    for (const e of tactics.events.splice(0)) {
      if (e.type === 'roadblock') hud.toast('Roadblock ahead! Find the gap or take another street.', 3200);
      if (e.type === 'spike_strip') hud.toast('Spike strip ahead!', 2600);
      if (e.type === 'spikes') {
        hud.big('TYRES BURST', 'Repair (4) or limp on: 20 seconds', 3000);
        audio.crash(0.4);
      }
      if (e.type === 'helicopter') hud.toast('Police helicopter overhead: outrun its searchlight', 3500);
      api.emit(e);
    }
    for (const e of story?.events.splice(0) ?? []) {
      if (e.type === 'mission') hud.big(`MISSION ${e.number}/${e.of}`, `${esc(e.title)}: ${esc(e.brief)} · $${e.reward.toLocaleString('en-US')}`, 4200);
      if (e.type === 'mission_done') {
        hud.big(e.last ? 'STORY COMPLETE' : 'MISSION COMPLETE', `${esc(e.title)} · +$${e.reward.toLocaleString('en-US')}`, 3500);
        api.addMoney(e.reward);
        audio.blip(1320, 260);
        if (!e.last)
          setTimeout(() => {
            if (state === 'play' && story && !story.marker && !story.finished) story.begin(player);
          }, 4000);
      }
      if (e.type === 'mission_failed') hud.toast(`${e.title}: out of time, try again`);
      api.emit(e);
    }
    for (const e of cityEvents?.events.splice(0) ?? []) {
      if (e.type === 'city_event') {
        hud.toast(`${e.title}: ${e.brief}`, 4200);
        audio.blip(880, 160);
      }
      if (e.type === 'event_done') {
        hud.big(e.title.toUpperCase(), `+$${e.reward.toLocaleString('en-US')} · ${esc(e.why)}`, 3200);
        api.addMoney(e.reward);
        audio.blip(1320, 220);
      }
      if (e.type === 'event_failed') hud.toast(`${e.title}: ${e.why}`);
      api.emit(e);
    }
    for (const e of police.events.splice(0)) {
      if (e.type === 'heat') hud.toast(e.heat >= 3 ? `Heat level ${e.heat}: more units are coming` : `Police pursuit · heat ${e.heat}`);
      if (e.type === 'escaped') {
        hud.big('ESCAPED', `Bounty $${e.bounty.toLocaleString('en-US')}`);
        api.addMoney(e.bounty);
        profile.data.stats.escapes++;
        profile.save();
        audio.blip(1200, 300);
      }
      if (e.type === 'busted') {
        const fine = Math.round(profile.money * 0.15);
        hud.big('BUSTED', `Fine $${fine.toLocaleString('en-US')}`);
        profile.add(-fine);
        profile.data.stats.busted++;
        profile.save();
        tactics.clear();
        player.flat = 0;
        race?.end();
        race = null;
        hud.race(null);
        player.recover(city.spawn);
      }
      api.emit(e);
    }
    if (race)
      for (const e of race.events.splice(0)) {
        if (e.type === 'checkpoint') audio.blip(1100, 90);
        if (e.type === 'finish') {
          hud.big(e.place === 1 ? 'YOU WIN' : `${ordinal(e.place)} PLACE`, `+$${e.reward.toLocaleString('en-US')}`, 3500);
          api.addMoney(e.reward);
          profile.data.stats.races++;
          if (e.place === 1) profile.data.stats.wins++;
          profile.save();
          setTimeout(() => {
            race?.end();
            race = null;
            hud.race(null);
          }, 3500);
        }
        api.emit(e);
      }
    for (const e of jobs.events.splice(0)) {
      if (e.type === 'pickup') {
        hud.big(`${e.name.toUpperCase()} GOT IN`, `Drive to the yellow marker · $${e.fare.toLocaleString('en-US')} · ${(e.metres / 1000).toFixed(1)} km`, 3200);
        audio.blip(990, 140);
      }
      if (e.type === 'dropoff') {
        hud.big(e.late ? 'LATE' : 'DROPPED OFF', e.tip ? `Fare $${e.fare.toLocaleString('en-US')} + tip $${e.tip.toLocaleString('en-US')}` : `Fare $${e.fare.toLocaleString('en-US')}`, 3000);
        api.addMoney(e.total);
        profile.data.stats.rides = (profile.data.stats.rides ?? 0) + 1;
        profile.save();
        audio.blip(1320, 220);
      }
      if (e.type === 'job_failed') hud.toast(`${e.name} got out: far too late.`);
      api.emit(e);
    }
    for (const e of player.events.splice(0)) api.emit(e);
  }

  function wrecked() {
    const cost = 1500;
    hud.big('WRECKED', `Repairs $${cost.toLocaleString('en-US')}`);
    profile.add(-cost);
    player.health = 1;
    player.flat = 0;
    player.model.repair?.();
    const r = city.roadAt(player.body.translation().x, player.body.translation().z);
    player.recover(r ?? city.spawn);
    api.emit({ type: 'wrecked' });
  }

  loading.remove();
  showMain();
  requestAnimationFrame(frame);
  opts.onReady?.(api);
  return api;
}

function menuLayer() {
  const m = document.createElement('div');
  m.className = 'kd-menu';
  m.hidden = true;
  document.body.appendChild(m);
  return m;
}
function on(root, action, fn) {
  root.querySelectorAll(`[data-a="${action}"]`).forEach((b) => b.addEventListener('click', fn));
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}
function xz(v) {
  const p = v.body.translation();
  return { x: p.x, z: p.z };
}
function ordinal(n) {
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10 > 3 || Math.floor(n / 10) === 1 ? 0 : n % 10]}`;
}
