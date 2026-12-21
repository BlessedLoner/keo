/**
 * Real cities for games: the streets, buildings, parks and water of a real place, from
 * OpenStreetMap (© OpenStreetMap contributors, ODbL — the game must show that credit). Keo
 * downloads them while building and saves a compact city.json in the build, in metres around
 * the centre (x east, z south), so the finished game works offline.
 */

export const OSM_ATTRIBUTION = '© OpenStreetMap contributors';
export const OSM_LICENSE_URL = 'https://www.openstreetmap.org/copyright';

/** No e-mail or personal data: just what the app is (OpenStreetMap asks apps to name themselves). */
const USER_AGENT = 'Keo-desktop-builder/1.0 (+https://cloud.heykeo.com)';
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
/** Public OpenStreetMap servers (free); when one is busy the next is asked. */
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
/** Waits before each try: the free servers turn away apps that ask again too soon. */
const WAITS = [0, 3000, 3000, 3000, 20000, 30000, 45000, 60000];
/** The largest area: 3 km around the centre (a city 6 km across). Above ONE_ASK it comes in tiles. */
export const MAX_RADIUS = 3000;
const ONE_ASK = 1500;
const TILE = 1500;

export type RoadKind = 'motorway' | 'trunk' | 'primary' | 'secondary' | 'tertiary' | 'residential' | 'service';
export interface CityRoad {
  kind: RoadKind;
  name: string;
  /** Carriageway width in metres. */
  width: number;
  lanes: number;
  oneway: boolean;
  bridge: boolean;
  pts: Array<[number, number]>;
}
export interface CityBuilding {
  /** Height in metres (to the top of the roof). */
  h: number;
  kind: string;
  pts: Array<[number, number]>;
  /** Courtyards: inner rings with no building in them. */
  holes?: Array<Array<[number, number]>>;
  /** Where the walls start, in metres (a part standing on another part, like a tower on its base). */
  min?: number;
  /** Wall and roof colours from the map (#rrggbb). */
  color?: string;
  roofColor?: string;
  /** Wall material: brick | stone | glass | concrete | plaster | wood | metal. */
  material?: string;
  /** Roof shape: flat | gabled | hipped | pyramidal | cone | dome | onion | skillion | mansard. */
  roof?: string;
  /** Roof height in metres (part of h). */
  roofH?: number;
  /** A piece of a bigger building (map "building:part"): drawn, but the outline is what cars hit. */
  part?: true;
  /** An outline whose parts are drawn instead (kept for collisions). */
  hidden?: true;
  name?: string;
}
/** A famous or named building, for a realistic model in its place (biggest first). */
export interface CityLandmark {
  name: string;
  kind: string;
  /** Centre, height and widest size in metres. */
  x: number;
  z: number;
  h: number;
  size: number;
}
export interface CityData {
  name: string;
  center: { lat: number; lon: number };
  radius: number;
  attribution: string;
  license: string;
  roads: CityRoad[];
  buildings: CityBuilding[];
  parks: Array<Array<[number, number]>>;
  water: Array<Array<[number, number]>>;
  /** Islands in the water (land drawn over it, like the Île de la Cité in the Seine). */
  islands?: Array<Array<[number, number]>>;
  /** Two-letter country code (the look of buildings the map says little about). */
  country?: string;
  landmarks?: CityLandmark[];
  /** Where a car can start: on a big road near the centre, facing along it. */
  spawn: { x: number; z: number; heading: number };
}

type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const ROAD_KIND: Record<string, RoadKind> = {
  motorway: 'motorway',
  motorway_link: 'motorway',
  trunk: 'trunk',
  trunk_link: 'trunk',
  primary: 'primary',
  primary_link: 'primary',
  secondary: 'secondary',
  secondary_link: 'secondary',
  tertiary: 'tertiary',
  tertiary_link: 'tertiary',
  unclassified: 'residential',
  residential: 'residential',
  living_street: 'residential',
  service: 'service',
};
const DEFAULT_LANES: Record<RoadKind, number> = { motorway: 4, trunk: 4, primary: 4, secondary: 2, tertiary: 2, residential: 2, service: 1 };

/** Finds a place by name (a city, district, street or landmark). */
type Hit = { lat: string; lon: string; display_name?: string; category?: string; class?: string; type?: string; addresstype?: string; address?: { country_code?: string } };

/** "Downtown Los Angeles" is an area, not the first school or shop with "California" in its name. */
const isArea = (h: Hit) =>
  (h.category ?? h.class) === 'place' || (h.category ?? h.class) === 'boundary' || /^(city|town|village|suburb|neighbourhood|quarter|city_district|borough|district|hamlet)$/.test(h.addresstype ?? '');

/** The same place said a few ways ("Downtown Los Angeles, California" → "Downtown, Los Angeles"). */
export function placeVariants(place: string): string[] {
  const p = place.replace(/\s+/g, ' ').trim();
  const parts = p.split(',').map((x) => x.trim()).filter(Boolean);
  const first = parts[0] ?? p;
  const out = [p];
  const area = /^(downtown|midtown|uptown|old town|central|centre|center)\s+(.+)$/i.exec(first);
  if (area) out.push(`${area[1]}, ${area[2]}`);
  if (parts.length > 1) out.push(first);
  return [...new Set(out)];
}

/** Finds a place by name (a city, district, street or landmark), preferring areas over single buildings. */
export async function geocode(place: string, fetchFn: Fetch, signal?: AbortSignal): Promise<{ lat: number; lon: number; name: string; country?: string }> {
  let firstHit: Hit | null = null;
  const variants = placeVariants(place);
  for (const [i, q] of variants.entries()) {
    // The map search allows about one request a second.
    if (i > 0 && fetchFn === (globalThis.fetch as unknown)) await new Promise((res) => setTimeout(res, 1100));
    const r = await fetchFn(`${NOMINATIM}?format=jsonv2&addressdetails=1&limit=8&q=${encodeURIComponent(q)}`, { headers: { 'user-agent': USER_AGENT, accept: 'application/json' }, ...(signal ? { signal } : {}) });
    if (!r.ok) throw new Error(`The map search did not answer (${r.status}). Try again in a minute.`);
    const hits = (await r.json()) as Hit[];
    firstHit ??= hits[0] ?? null;
    const area = hits.find(isArea);
    if (area) return { lat: Number(area.lat), lon: Number(area.lon), name: (area.display_name ?? q).split(',').slice(0, 3).join(',').trim(), ...countryOf(area) };
  }
  if (!firstHit) throw new Error(`No place called “${place}” was found on the map. Try a fuller name, like “Downtown Los Angeles, California”.`);
  return { lat: Number(firstHit.lat), lon: Number(firstHit.lon), name: (firstHit.display_name ?? place).split(',').slice(0, 3).join(',').trim(), ...countryOf(firstHit) };
}
const countryOf = (h: Hit) => (/^[a-z]{2}$/.test(h.address?.country_code ?? '') ? { country: h.address!.country_code! } : {});

export function overpassQuery(lat: number, lon: number, radius: number, box?: { s: number; w: number; n: number; e: number }): string {
  const around = box ? `(${box.s.toFixed(6)},${box.w.toFixed(6)},${box.n.toFixed(6)},${box.e.toFixed(6)})` : `(around:${Math.round(radius)},${lat.toFixed(6)},${lon.toFixed(6)})`;
  return `[out:json][timeout:120];(way["highway"~"^(${Object.keys(ROAD_KIND).join('|')})$"]${around};way["building"]${around};relation["building"]["type"="multipolygon"]${around};way["building:part"]${around};way["man_made"~"^(tower|lighthouse)$"]["height"]${around};way["leisure"~"^(park|garden|pitch)$"]${around};way["landuse"~"^(grass|recreation_ground)$"]${around};way["natural"="water"]${around};relation["natural"="water"]${around};way["waterway"="riverbank"]${around};relation["waterway"="riverbank"]${around};);out geom;`;
}

type LatLon = { lat: number; lon: number };
interface OsmWay {
  type: string;
  id: number;
  tags?: Record<string, string>;
  geometry?: LatLon[];
  /** A relation's ways (a building with courtyards, or in several pieces). */
  members?: Array<{ type: string; role?: string; geometry?: Array<LatLon | null> }>;
}

/** Colour names people put on the map, as colours that look right on a wall or roof. */
const COLOURS: Record<string, string> = {
  white: '#efece4', black: '#2b2b2b', grey: '#8f8f8c', gray: '#8f8f8c', lightgrey: '#c6c5c0', lightgray: '#c6c5c0', darkgrey: '#585856', darkgray: '#585856',
  silver: '#b9bbbd', red: '#9a3f31', darkred: '#6f2c24', maroon: '#6b2b25', brown: '#7b573a', darkbrown: '#4f3524', tan: '#c9ab7d', beige: '#d9cba8',
  cream: '#ecdfc0', ivory: '#efe8d4', yellow: '#d8bf67', lightyellow: '#ece0a0', orange: '#cc7c3c', pink: '#d9a6a0', salmon: '#d9907a', green: '#6a8a5a',
  darkgreen: '#3e5a3a', lightgreen: '#9bbb88', blue: '#5b7699', lightblue: '#9db5cc', darkblue: '#2f4466', navy: '#2c3a5a', teal: '#3f7a78', olive: '#7a7a48',
  terracotta: '#b5603d', sandstone: '#cdb48a', gold: '#c9a54a', copper: '#6fa18c', bronze: '#8c6a3f', slate: '#4a5058', anthracite: '#3a3c3f', purple: '#6a4c7a',
};
/** A map colour ("red", "#c33", "#cc3333") as #rrggbb, or undefined. */
export function mapColour(v: string | undefined): string | undefined {
  if (!v) return undefined;
  const c = v.trim().toLowerCase().replace(/[\s_-]/g, '');
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  if (/^#[0-9a-f]{3}$/.test(c)) return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`;
  return COLOURS[c];
}
function mapMaterial(v: string | undefined): string | undefined {
  if (!v) return undefined;
  if (/brick|clinker/.test(v)) return 'brick';
  if (/stone|granite|marble|limestone|sandstone|masonry|travertine/.test(v)) return 'stone';
  if (/glass|mirror/.test(v)) return 'glass';
  if (/concrete|cement|panel/.test(v)) return 'concrete';
  if (/plaster|render|stucco|adobe/.test(v)) return 'plaster';
  if (/wood|timber/.test(v)) return 'wood';
  if (/metal|steel|alumin|copper|tin/.test(v)) return 'metal';
  return undefined;
}
const ROOFS: Record<string, string> = {
  flat: 'flat', gabled: 'gabled', saltbox: 'gabled', gambrel: 'gabled', round: 'gabled', 'half-hipped': 'hipped', hipped: 'hipped', side_hipped: 'hipped',
  pyramidal: 'pyramidal', conical: 'cone', cone: 'cone', dome: 'dome', onion: 'onion', skillion: 'skillion', lean_to: 'skillion', mansard: 'mansard',
};

/** Joins a relation's ways into closed rings (a ring may be split across several ways). */
export function joinRings(ways: LatLon[][]): LatLon[][] {
  const same = (a: LatLon, b: LatLon) => Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9;
  const segs = ways.filter((w) => w.length >= 2).map((w) => [...w]);
  const rings: LatLon[][] = [];
  while (segs.length) {
    let ring = segs.shift()!;
    for (let guard = 0; !same(ring[0]!, ring[ring.length - 1]!) && guard < 1000; guard++) {
      const end = ring[ring.length - 1]!;
      const i = segs.findIndex((s) => same(s[0]!, end) || same(s[s.length - 1]!, end));
      if (i < 0) break;
      const seg = segs.splice(i, 1)[0]!;
      ring = ring.concat(same(seg[0]!, end) ? seg.slice(1) : seg.slice(0, -1).reverse());
    }
    if (ring.length >= 4 && same(ring[0]!, ring[ring.length - 1]!)) rings.push(ring);
  }
  return rings;
}
function insideRing(ring: Array<[number, number]>, x: number, z: number): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i]!;
    const [xj, zj] = ring[j]!;
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi || 1e-9) + xi) hit = !hit;
  }
  return hit;
}

const r1 = (n: number) => Math.round(n * 10) / 10;

/** Metres from a tag like "45", "45 m", "150'". */
function metres(v: string | undefined): number | null {
  if (!v) return null;
  const n = parseFloat(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  return /'|ft|feet/i.test(v) ? n * 0.3048 : n;
}

/** A stable pseudo-random number from an id (the same city always looks the same). */
function hash01(id: number): number {
  let x = id | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
}

function buildingHeight(w: OsmWay, area: number, distance: number, radius: number): number {
  const t = w.tags ?? {};
  const h = metres(t.height) ?? (t['building:levels'] ? Number(t['building:levels']) * 3.3 + (Number(t['roof:levels'] ?? 0) * 2) : null);
  if (h && Number.isFinite(h)) return Math.min(560, Math.max(2, h));
  const kind = t.building ?? t['building:part'] ?? 'yes';
  const rnd = hash01(w.id);
  if (/^(house|detached|semidetached_house|bungalow|garage|garages|shed|hut|cabin|roof|carport)$/.test(kind)) return 4 + rnd * 4;
  if (/^(commercial|office|hotel|retail|apartments|public|civic|government|hospital|university)$/.test(kind) || area > 1500) {
    // Big footprints near the centre are the tall downtown blocks.
    const central = 1 - Math.min(1, distance / Math.max(1, radius));
    return 12 + rnd * 25 + central * central * 90 * (area > 800 ? 1 : 0.4);
  }
  return 7 + rnd * 9;
}

function polygonArea(pts: Array<[number, number]>): number {
  let a = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j]![0] + pts[i]![0]) * (pts[j]![1] - pts[i]![1]);
  return Math.abs(a / 2);
}

/** Drops points that add nothing (closer than `tol` metres to the line through their neighbours). */
function simplify(pts: Array<[number, number]>, tol = 0.6, keep: (i: number) => boolean = () => false): Array<[number, number]> {
  if (pts.length < 3) return pts;
  const out: Array<[number, number]> = [pts[0]!];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1]!;
    const b = pts[i]!;
    if (keep(i)) {
      out.push(b);
      continue;
    }
    const c = pts[i + 1]!;
    const dx = c[0] - a[0];
    const dz = c[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    const dist = Math.abs(dx * (a[1] - b[1]) - (a[0] - b[0]) * dz) / len;
    if (dist > tol) out.push(b);
  }
  out.push(pts[pts.length - 1]!);
  return out;
}

/** OpenStreetMap ways → Keo's compact city (metres around the centre). */
export function toCity(ways: OsmWay[], center: { lat: number; lon: number }, radius: number, name: string, country?: string): CityData {
  const kx = 111_320 * Math.cos((center.lat * Math.PI) / 180);
  const kz = 110_540;
  const project = (g: { lat: number; lon: number }): [number, number] => [r1((g.lon - center.lon) * kx), r1((center.lat - g.lat) * kz)];
  const roads: CityRoad[] = [];
  const buildings: CityBuilding[] = [];
  const parks: Array<Array<[number, number]>> = [];
  const water: Array<Array<[number, number]>> = [];
  const islands: Array<Array<[number, number]>> = [];
  // Where streets meet (a point used by more than one street) must stay: traffic and police find their way through them.
  const key = (g: { lat: number; lon: number }) => `${g.lat.toFixed(7)},${g.lon.toFixed(7)}`;
  const uses = new Map<string, number>();
  for (const w of ways) if (w.tags?.highway && w.geometry) for (const g of w.geometry) uses.set(key(g), (uses.get(key(g)) ?? 0) + 1);
  /** One building (or part) from the map, with its look. */
  const addBuilding = (w: OsmWay, ring: Array<[number, number]>, holes: Array<Array<[number, number]>>) => {
    const t = w.tags ?? {};
    const part = !t.building && !!t['building:part'];
    const kind = t.building ?? t['building:part'] ?? (t.man_made ? 'tower' : 'yes');
    // Roofs, canopies and building bridges stand over the street: not walls a car can hit.
    if (!part && (/^(roof|canopy|carport|bridge|construction|ruins)$/.test(kind) || Number(t.layer ?? 0) > 0 || t.location === 'underground')) return;
    if (part && (t.location === 'underground' || /^(no|underground)$/.test(t['building:part']!))) return;
    const area = polygonArea(ring);
    if (area < (part ? 2 : 12)) return;
    const cx = ring.reduce((n, p) => n + p[0], 0) / ring.length;
    const cz = ring.reduce((n, p) => n + p[1], 0) / ring.length;
    const distance = Math.hypot(cx, cz);
    if (distance > radius * 1.05) return;
    const h = r1(buildingHeight(w, area, distance, radius));
    const min = metres(t.min_height) ?? (t['building:min_level'] ? Number(t['building:min_level']) * 3.3 : 0);
    const b: CityBuilding = { h, kind, pts: ring };
    if (holes.length) b.holes = holes;
    if (min > 0 && Number.isFinite(min) && min < h - 0.5) b.min = r1(min);
    const color = mapColour(t['building:colour'] ?? t['building:color'] ?? t.colour);
    const roofColor = mapColour(t['roof:colour'] ?? t['roof:color']);
    const material = mapMaterial(t['building:material'] ?? t['building:facade:material'] ?? t['facade:material']);
    const roof = ROOFS[t['roof:shape'] ?? ''];
    const roofH = metres(t['roof:height']) ?? (t['roof:levels'] ? Number(t['roof:levels']) * 3 : null);
    if (color) b.color = color;
    if (roofColor) b.roofColor = roofColor;
    if (material) b.material = material;
    if (roof) b.roof = roof;
    if (roofH && Number.isFinite(roofH) && roofH < h) b.roofH = r1(roofH);
    if (part) b.part = true;
    const name = t.name ?? t['name:en'];
    if (name) b.name = name.slice(0, 80);
    buildings.push(b);
    // Famous places: named, and on Wikidata or tagged as worth seeing.
    if (name && !part && (t.wikidata || t.tourism || t.historic || t.amenity === 'place_of_worship' || t.man_made || /^(cathedral|church|mosque|temple|synagogue|castle|palace|museum|stadium|train_station|government|civic|tower)$/.test(kind))) {
      const xs = ring.map((p) => p[0]);
      const zs = ring.map((p) => p[1]);
      const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs));
      named.push({ lm: { name: b.name!, kind, x: r1(cx), z: r1(cz), h, size: r1(size) }, score: (t.wikidata ? 3 : 1) * h * Math.sqrt(area) });
    }
  };
  const named: Array<{ lm: CityLandmark; score: number }> = [];
  for (const w of ways) {
    // A building with courtyards (or in pieces): its outer rings, each with the courtyards inside it.
    // Rivers and lakes mapped as relations (the Thames, the Seine): their outer rings.
    if (w.type === 'relation' && w.members && (w.tags?.natural === 'water' || w.tags?.waterway === 'riverbank')) {
      const ring = (role: string) => joinRings(w.members!.filter((m) => m.type === 'way' && (m.role || 'outer') === role && m.geometry).map((m) => m.geometry!.filter((g): g is LatLon => !!g)));
      for (const g of ring('outer')) water.push(simplify(g.map(project), 1.5).slice(0, -1));
      for (const g of ring('inner')) islands.push(simplify(g.map(project), 1).slice(0, -1));
      continue;
    }
    if (w.type === 'relation' && w.members && (w.tags?.building || w.tags?.['building:part'])) {
      const ringsOf = (role: string) =>
        joinRings(w.members!.filter((m) => m.type === 'way' && (m.role || 'outer') === role && m.geometry).map((m) => m.geometry!.filter((g): g is LatLon => !!g))).map((g) => simplify(g.map(project)).slice(0, -1));
      const inner = ringsOf('inner');
      for (const outer of ringsOf('outer'))
        if (outer.length >= 3)
          addBuilding(
            w,
            outer,
            inner.filter((h) => h.length >= 3 && insideRing(outer, h[0]![0], h[0]![1])),
          );
      continue;
    }
    if (w.type !== 'way' || !w.geometry || w.geometry.length < 2) continue;
    const t = w.tags ?? {};
    const geo = w.geometry;
    const pts = simplify(geo.map(project), 0.6, t.highway ? (i) => (uses.get(key(geo[i]!)) ?? 0) > 1 : undefined);
    if (t.highway && ROAD_KIND[t.highway]) {
      if (t.area === 'yes' || t.access === 'private' || /^(parking_aisle|driveway)$/.test(t.service ?? '')) continue;
      const kind = ROAD_KIND[t.highway]!;
      const lanes = Math.max(1, Math.min(8, Number.parseInt(t.lanes ?? '', 10) || DEFAULT_LANES[kind]));
      const width = metres(t.width) ?? lanes * 3.4 + (kind === 'service' ? 0.5 : 1);
      roads.push({ kind, name: t.name ?? t.ref ?? '', width: r1(Math.min(40, width)), lanes, oneway: t.oneway === 'yes' || t.junction === 'roundabout' || kind === 'motorway', bridge: t.bridge === 'yes', pts });
    } else if ((t.building || t['building:part'] || t.man_made) && pts.length >= 4) {
      addBuilding(w, pts.slice(0, -1), []);
    } else if ((t.leisure || t.landuse) && pts.length >= 4) parks.push(pts.slice(0, -1));
    else if ((t.natural === 'water' || t.waterway === 'riverbank') && pts.length >= 4) water.push(pts.slice(0, -1));
  }
  // A building mapped in parts (a base, a tower, a spire…) is drawn from its parts; its outline
  // stays for collisions. Parts are found by where they stand (a 60 m grid).
  const grid = new Map<string, CityBuilding[]>();
  const cell = (x: number, z: number) => `${Math.floor(x / 60)},${Math.floor(z / 60)}`;
  const centre = (b: CityBuilding): [number, number] => [b.pts.reduce((n, p) => n + p[0], 0) / b.pts.length, b.pts.reduce((n, p) => n + p[1], 0) / b.pts.length];
  for (const b of buildings) {
    if (!b.part) continue;
    const [x, z] = centre(b);
    const k = cell(x, z);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)!.push(b);
  }
  if (grid.size)
    for (const b of buildings) {
      if (b.part) continue;
      const xs = b.pts.map((p) => p[0]);
      const zs = b.pts.map((p) => p[1]);
      let covered = 0;
      for (let gx = Math.floor(Math.min(...xs) / 60); gx <= Math.floor(Math.max(...xs) / 60); gx++)
        for (let gz = Math.floor(Math.min(...zs) / 60); gz <= Math.floor(Math.max(...zs) / 60); gz++)
          for (const p of grid.get(`${gx},${gz}`) ?? []) {
            const [x, z] = centre(p);
            if (!p.min && insideRing(b.pts, x, z)) covered += polygonArea(p.pts);
          }
      if (covered >= polygonArea(b.pts) * 0.4) b.hidden = true;
    }
  // Parts take what the map says about the whole building when they say nothing themselves
  // (a cathedral's towers are cathedral, in its stone and colour).
  if (grid.size)
    for (const b of buildings) {
      if (b.part) continue;
      const xs = b.pts.map((p) => p[0]);
      const zs = b.pts.map((p) => p[1]);
      for (let gx = Math.floor(Math.min(...xs) / 60); gx <= Math.floor(Math.max(...xs) / 60); gx++)
        for (let gz = Math.floor(Math.min(...zs) / 60); gz <= Math.floor(Math.max(...zs) / 60); gz++)
          for (const p of grid.get(`${gx},${gz}`) ?? []) {
            const [x, z] = centre(p);
            if (!insideRing(b.pts, x, z)) continue;
            if (p.kind === 'yes' || p.kind === 'part') p.kind = b.kind;
            p.material ??= b.material;
            p.color ??= b.color;
            p.roofColor ??= b.roofColor;
            for (const k of ['material', 'color', 'roofColor'] as const) if (p[k] === undefined) delete p[k];
          }
    }
  // The best-known places, biggest first, one entry per name.
  const landmarks: CityLandmark[] = [];
  for (const { lm } of named.sort((a, b) => b.score - a.score)) if (landmarks.length < 15 && !landmarks.some((l) => l.name === lm.name)) landmarks.push(lm);

  // A bigger area keeps more (up to 4 times a 3 km city); if a limit is reached, the outskirts go first.
  const grow = Math.min(4, Math.max(1, (radius / ONE_ASK) ** 2));
  const nearFirst = (list: CityBuilding[]) => (list.length <= 12000 * grow ? list : [...list].sort((a, b) => Math.hypot(a.pts[0]![0], a.pts[0]![1]) - Math.hypot(b.pts[0]![0], b.pts[0]![1])));
  // Big roads first (they are drawn on top), and a start on the biggest road near the centre.
  const rank: RoadKind[] = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'residential', 'service'];
  roads.sort((a, b) => rank.indexOf(a.kind) - rank.indexOf(b.kind));
  let spawn = { x: 0, z: 0, heading: 0 };
  let best = Infinity;
  for (const r of roads.filter((x) => x.kind !== 'service' && x.kind !== 'motorway' && !x.bridge)) {
    for (let i = 0; i < r.pts.length - 1; i++) {
      const [ax, az] = r.pts[i]!;
      const [bx, bz] = r.pts[i + 1]!;
      const mx = (ax + bx) / 2;
      const mz = (az + bz) / 2;
      const score = Math.hypot(mx, mz) + rank.indexOf(r.kind) * 60 - Math.min(40, Math.hypot(bx - ax, bz - az));
      if (score < best) {
        best = score;
        spawn = { x: r1(mx), z: r1(mz), heading: Math.round(Math.atan2(bx - ax, bz - az) * 1000) / 1000 };
      }
    }
  }
  return {
    name,
    center: { lat: Math.round(center.lat * 1e6) / 1e6, lon: Math.round(center.lon * 1e6) / 1e6 },
    radius,
    attribution: OSM_ATTRIBUTION,
    license: OSM_LICENSE_URL,
    roads: roads.slice(0, Math.round(4000 * grow)),
    buildings: nearFirst(buildings).slice(0, Math.round(12000 * grow)),
    parks: parks.slice(0, Math.round(600 * grow)),
    water: water.slice(0, 200),
    ...(islands.length ? { islands: islands.slice(0, 200) } : {}),
    ...(country ? { country } : {}),
    landmarks,
    spawn,
  };
}

/** Downloads a real place as a city for a game. */
export async function fetchCity(o: { place: string; radius: number }, fetchFn: Fetch, signal?: AbortSignal): Promise<CityData> {
  const radius = Math.max(250, Math.min(MAX_RADIUS, Math.round(o.radius)));
  const at = await geocode(o.place, fetchFn, signal);
  const real = fetchFn === (globalThis.fetch as unknown);
  const ask = async (query: string): Promise<OsmWay[]> => {
    const body = `data=${encodeURIComponent(query)}`;
    let lastError = '';
    // The free map servers are busy at times: each is tried, then each once more after longer pauses.
    for (const [i, url] of [...OVERPASS, ...OVERPASS].entries()) {
      if (i && real) await new Promise((res) => setTimeout(res, WAITS[i] ?? 30000));
      try {
        const r = await fetchFn(url, { method: 'POST', headers: { 'user-agent': USER_AGENT, 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body, ...(signal ? { signal } : {}) });
        if (!r.ok) {
          lastError = `the map server answered ${r.status}`;
          continue;
        }
        return ((await r.json()) as { elements?: OsmWay[] }).elements ?? [];
      } catch (e) {
        if (signal?.aborted) throw e;
        lastError = e instanceof Error ? e.message : String(e);
      }
    }
    throw new Error(`The map data could not be downloaded (${lastError}). Try again in a minute, or a smaller area.`);
  };
  let elements: OsmWay[];
  if (radius <= ONE_ASK) elements = await ask(overpassQuery(at.lat, at.lon, radius));
  else {
    // A big city comes in tiles, one after another (kind to the free servers); a way on two tiles is kept once.
    const kx = 111_320 * Math.cos((at.lat * Math.PI) / 180);
    const kz = 110_540;
    const n = Math.ceil((2 * radius) / TILE);
    const size = (2 * radius) / n;
    const seen = new Set<string>();
    elements = [];
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++) {
        const x0 = -radius + i * size;
        const z0 = -radius + j * size;
        // Tiles wholly outside the circle are skipped.
        const nx = Math.max(x0, Math.min(0, x0 + size));
        const nz = Math.max(z0, Math.min(0, z0 + size));
        if (Math.hypot(nx, nz) > radius) continue;
        if (elements.length && real) await new Promise((res) => setTimeout(res, 1500));
        const box = { w: at.lon + x0 / kx, e: at.lon + (x0 + size) / kx, n: at.lat - z0 / kz, s: at.lat - (z0 + size) / kz };
        for (const el of await ask(overpassQuery(at.lat, at.lon, radius, box))) {
          const id = `${el.type}${el.id}`;
          if (seen.has(id)) continue;
          seen.add(id);
          elements.push(el);
        }
      }
  }
  const city = toCity(elements, at, radius, at.name, at.country);
  if (!city.roads.length) throw new Error(`No streets were found around “${o.place}”. Choose a place in a town or city.`);
  return city;
}
