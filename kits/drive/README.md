# Keo's driving game kit — the whole API on one page

Read this page only. Do not read the kit's other files: everything you can use is here.

## The complete game

```html
<script type="module">
  import { createDriveGame } from '/lib/drive/index.js';
  const game = (window.game = await createDriveGame({
    title: 'NIGHT RUN', subtitle: 'Downtown Los Angeles · real streets',
    city: '/assets/city.json',            // one city (from build__city) …
    // cities: [ … ],                     // … or a world of several (see "A world of cities")
    time: 'night',                        // 'night' | 'dusk' | 'day'
    rain: false, traffic: 26, people: 80, startMoney: 15000,   // people: walkers on the sidewalks (0 = none)
    police: { patrols: 3, maxCops: 6 },
    cars: [ … ],                          // see "Cars"; leave out for the 5 built-in cars
    races: [{ name: 'Downtown Sprint', length: 1200, rivals: 3, difficulty: 1, reward: 4000 }],
    jobs: { offers: 4, baseFare: 350, perKm: 1500, tip: 0.35 },   // passengers; false turns them off
    story: true, cityEvents: true,        // missions (or your own list) and timed challenges; false = none
    onReady(game) {}, onEvent(e, game) {},
  }));
</script>
```

The kit draws everything itself: loading screen, menus, HUD and minimap, pause, photo mode, the
OpenStreetMap credit, keyboard/gamepad/touch controls, sound, saving; shops, trees, parked cars,
crossings, traffic lights, people, crash dents; spike strips, roadblocks and a helicopter in
pursuits. Do not rebuild those.
Your page needs only an empty body, the fonts stylesheet and the script above.

Keep `window.game`: it is how the game is tested. Prove it drives with build__check and
`actions: [{do:"click",text:"Drive"},{do:"keys",keys:["KeyW"],holdSeconds:4},{do:"measure",expression:"Math.round(window.game.player.mph)"}]`
— the speed must be above zero.

## Cars

```js
{ id: 'raptor-rs', name: 'Raptor RS', style: 'super',   // super|hyper|gt|coupe|sports|muscle|luxury|suv
  price: 62000,                                        // the first car must have price: 0
  color: '#f2c200', blurb: 'Mid-engine track weapon.',
  model: '/assets/cars/raptor.glb',                    // optional: a realistic model from build__model
  spec: { power: 12800, topSpeed: 84, grip: 3.6, mass: 1400, armor: 0 } }
```

Spec units — use these numbers, not 0–1 ratings:

| field | unit | slow car | normal | fastest |
| --- | --- | --- | --- | --- |
| power | newtons at the wheels | 8000 | 10000–12000 | 16000 |
| topSpeed | metres per second (×2.24 = mph) | 60 | 72–84 | 100 |
| grip | tyre friction | 2.8 | 3.2 | 4.0 |
| mass | kg | 1100 | 1350–1600 | 2200 |
| armor | 0–0.9 share of crash damage absorbed | 0 | 0 | 0.4 |

Make brand and car names up (real ones need a licence). For a famous make pick its shape
(wedge → hyper, front-engine Italian → gt, rear-engine → coupe, grand saloon → luxury), no logos.

**AI-made models fit themselves:** any size or facing, wheels moulded in. The kit turns it
nose-forward, scales it for its `style` (or `length` in metres), puts the physics wheels on its own
axles, cuts its wheels out so they turn, and adds lights. Check the fit while playing: build__check with
`{do:"measure",expression:"JSON.stringify(window.game.player.model.fit)"}` gives
`{ facing, wheels: 'own' | 'kit …', radius, track, axles, length, width, height }`. If the car drives
backwards-looking, add `front: '-z'` to that car (or `turn: Math.PI`); if `wheels` is not `'own'`,
look at it (a screenshot) and set `wheelRadius` or `ownWheels: true`. Garage paint does not
recolour these models: describe the colour you want in the model's prompt.

## A world of cities (travelling between cities and countries)

Download each place with build__city into its own file (`path: "assets/cities/tokyo.json"`) and
list them. "Travel" (or `game.travelTo(id)`) pays, saves and loads the other city; money and cars come along.

```js
cities: [
  { id: 'la',     name: 'Los Angeles', country: 'USA',            file: '/assets/cities/los-angeles.json', cost: 0 },
  { id: 'tokyo',  name: 'Tokyo',       country: 'Japan',          file: '/assets/cities/tokyo.json',       cost: 6000, blurb: 'Neon' },
  { id: 'london', name: 'London',      country: 'United Kingdom', file: '/assets/cities/london.json',      cost: 5000 },
]
```

A city is a real place up to 6 km across; a world is a set of them (`game.place`, `game.cities`).
A car in a river splashes and goes back on the road.
Buildings look like the real ones: the map's colours, materials, roof shapes and parts (towers,
domes, spires), and the country's style where the map says little (`look: 'paris'` | 'london' |
'usa' | 'japan' | 'italy' | 'spain' | 'germany' | 'dutch' overrides). A famous building can be
a realistic model: `landmarks: [{ name: 'Palace of Westminster', model: '/assets/landmarks/palace.glb' }]`
(names from build__city's `landmarks`; in `cities: [...]` put `landmarks`/`look` on that city).

## Passengers (taxi and delivery jobs)

On in "Drive" unless `jobs: false`. People wait at the kerb (green rings, green dots on the
minimap) and wave; stopping beside one picks them up, a yellow marker shows where they want to
go, and the fare (by road distance) plus a tip for a quick ride is paid on arrival.
`game.setJobs(true|false)`; `game.jobs.done` counts finished rides. Events: `pickup`, `dropoff`
(`{ name, fare, tip, late, total }`), `job_failed`. For a delivery game, change the words in your
own onEvent messages and pass `jobs: { names: ['Pizza order', 'Parcel'] }`.

## Story, city events, police tactics, photo mode

**Story** (menu button): missions one at a time with rewards, saved. Your own list:
`story: [{ id, title, brief, goal, reward, time? }]`, goal one of `{ reach: metres }` · `{ mph }` ·
`{ event: 'dropoff', count }` · `{ event: 'finish', place }` · `{ event: 'escaped', heat }` ·
`{ event: 'drift', cash }`. `game.story` — `.current`, `.step`, `.begin(game.player)`, `.reset()`.

**City events:** in free roam every 70–110 s a checkpoint rush, speed trap or drift challenge.
`cityEvents: { every: [70, 110], kinds: ['rush', 'trap', 'drift'] }`; `game.cityEvents.start(game.player, 'rush')`.

**Tactics:** spike strips burst the tyres for 20 s (repair: gadget 4); roadblocks are police cars
across the road with a gap; the helicopter's searchlight stops the police losing the car.

**Photo mode:** F or the pause menu; "Save picture" downloads a PNG.

## The game object

- `game.player` — the car: `.speed` (m/s), `.mph`, `.health` 0–1, `.nitro` 0–1, `.position`, `.heading`, `.recover({ x, z, heading })`
- `game.profile` — `.money`, `.add(n)`, `.spend(n)`, `.data.stats` ({ races, wins, escapes, busted, rides, trips }), `.data` is saved with `.save()`
- `game.addMoney(n, 'why')`, `game.message('BIG TEXT', 'small text', ms)`, `game.toast('text')`
- `game.startRace({ name, length, rivals, difficulty, reward })`, `game.openGarage()`, `game.setTime('day')`
- `game.police` — `.addHeat(1, 'why')`, `.heat`, `.pursuit`, `.reset()`
- `game.city` — `.graph` (roads), `.roadAt(x, z)` nearest road point, `.spawn`, `.bounds`,
  `.signalAt(node, edge)` the traffic light for cars arriving there ('green' | 'amber' | 'red' | null),
  `.setWet(true)` wet, mirror-like roads
- `game.people` — walkers on the sidewalks (`.walkers`, `.count`); they jump clear of cars, nobody is run over
- `game.player.model` — `.setPaint(color)`, `.dent(point, 0–1)`, `.repair()`, `.setDamage(health)` (crashes dent it by themselves)
- `game.world` — `.scene`, `.camera` (three.js: add your own objects to the scene), `.quality` ('high' | 'medium' | 'low';
  with no `quality` option it steps down by itself when the frame rate stays low)
- `game.state` — 'menu' | 'play' | 'photo'

## Events (onEvent)

`crash` { force, cop, traffic } · `heat` { heat } · `busted` · `escaped` { bounty } · `checkpoint`
· `finish` { place, reward } · `wrecked` · `pickup` · `dropoff` · `job_failed` · `travel` { from, to }
· `drift` · `mission` / `mission_done` / `mission_failed` · `city_event` / `event_done` /
`event_failed` · `spikes` · `roadblock` · `helicopter` · `photo`

Other missions ("travel to Tokyo"): advance them in onEvent, saved in your own `game.profile.data` key.

## Controls (already built in)

W/S or ↑/↓ drive · A/D steer · Space drift · Shift nitro · C camera · R back on the road ·
1 shield · 2 EMP · 3 nitro refill · 4 repair · F photo mode · P pause · gamepad and touch buttons.

## Pieces for a different kind of driving game

`createWorld, buildCity, createCarModel, loadCarModel, Vehicle, normalSpec, ChaseCamera, Controls,
Traffic, Police, PoliceTactics, Race, Jobs, Story, CityEvents, STORY, createPerson, People, Hud, GameAudio, Effects, Profile` — all from
`/lib/drive/index.js`. Prefer `createDriveGame` and build on the game object.
