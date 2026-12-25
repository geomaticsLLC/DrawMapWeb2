// routeworker.js - the Route tool's Web Worker: reads the road network (.rgraph) and finds the
// fastest route between two clicked points, the same as the Windows DrawMap's RouteService.vb.
//
// Messages (each answered with type + 'Result', or type + 'Error'):
//   load       {desc, penaltyFactor}   -> {nodes, edges, ms}
//   snap       {lat, lon}               -> {point: {lat, lon} | null}
//   route      {from, to}  ({lat, lon}) -> {info}   (see route() below)
//   driveTime  {from, minutes}           -> {info}   (see driveTime() below)
//   driveRings {from, minutes}           -> {info}   (see driveRings() below)
//   routeTest  {n}                       -> {lines}  counts and timings only, never street names
//   driveTimeTest {n}                    -> {lines}  counts and timings only

import { parseGraph, Router, FLAG_EXCLUDED } from './routing.js?v=117';
import { utmToLatLon, latLonToUtm } from './geo.js?v=117';

const MAX_SNAP_METERS = 1000;         // A click farther than this from every drivable road is refused.
let graph = null, router = null, zone = 0;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    let out;
    if (m.type === 'load') out = await load(m);
    else if (m.type === 'snap') out = snap(m);
    else if (m.type === 'route') out = { info: route(m.from, m.to) };
    else if (m.type === 'driveTime') out = { info: driveTime(m.from, m.minutes) };
    else if (m.type === 'driveRings') out = { info: driveRings(m.from, m.minutes) };
    else if (m.type === 'routeTest') out = routeTest(m);
    else if (m.type === 'driveTimeTest') out = driveTimeTest(m);
    else throw new Error('Unknown request ' + m.type);
    self.postMessage({ ...out, type: m.type + 'Result', id: m.id });
  } catch (err) {
    self.postMessage({ type: m.type + 'Error', id: m.id, message: String((err && err.message) || err) });
  }
};

/** A file on the web: the copy kept in this browser (found by its hash in files.json, as the Shape files in worker.js), or downloaded and then kept. */
async function readKept(d) {
  const key = d.hash && self.caches ? `${d.url}?kept=${d.hash}` : '';
  let store = null;
  if (key) {
    try {
      store = await caches.open('drawmap-web2-data');
      const hit = await store.match(key);
      const kept = hit && await hit.arrayBuffer();
      if (kept && kept.byteLength === d.size) return kept;
    } catch { store = null; }           // No storage (for example a private window).
  }
  const r = await fetch(d.url, { cache: store ? 'no-store' : 'no-cache' });
  if (!r.ok) throw new Error(`The road network file cannot be read (${r.status}).`);
  const buf = await r.arrayBuffer();
  if (store && buf.byteLength === d.size) {
    store.put(key, new Response(buf)).then(async () => {
      for (const old of await store.keys()) if (old.url.split('?')[0] === new URL(d.url, self.location.href).href && !old.url.endsWith('=' + d.hash)) await store.delete(old);
    }).catch(() => {});                 // No room: it is downloaded again the next time.
  }
  return buf;
}

async function load(m) {
  const t0 = performance.now();
  const d = m.desc;
  let buf;
  if (d.kind === 'file') buf = await d.file.arrayBuffer();
  else buf = await readKept(d);
  graph = parseGraph(buf);
  if (graph.utmZone <= 0) throw new Error('The road network is not in UTM coordinates.');
  zone = graph.utmZone;
  router = new Router(graph, m.penaltyFactor);
  return { nodes: graph.nodeCount, edges: graph.edgeCount, ms: performance.now() - t0 };
}

const toUtm = (p) => latLonToUtm(p.lat, p.lon, zone);
const toLatLon = (x, y) => { const [lon, lat] = utmToLatLon(x, y, zone); return { lat, lon }; };

function snapUtm(p, mainOnly) {
  const [x, y] = toUtm(p);
  return router.snap(x, y, MAX_SNAP_METERS, mainOnly);
}

function snap(m) {
  if (!router) throw new Error('The road network is not loaded.');
  const s = snapUtm(m, false);
  return { point: s ? toLatLon(s.x, s.y) : null };
}

/**
 * {found, snapFailed, movedToMainNetwork, bothOnMainNetwork, message, start, finish,
 *  startSnapMeters, finishSnapMeters, seconds, meters, ms, edges, path: [[lon, lat]...],
 *  steps: [{name, meters}]}
 */
function route(fromPt, toPt) {
  if (!router) throw new Error('The road network is not loaded.');
  const info = {
    found: false, snapFailed: false, movedToMainNetwork: false, bothOnMainNetwork: false, message: '',
    start: null, finish: null, startSnapMeters: 0, finishSnapMeters: 0, seconds: 0, meters: 0, ms: 0, edges: 0,
    path: [], steps: [],
  };
  let a = snapUtm(fromPt, false), b = snapUtm(toPt, false);
  if (!a || !b) {
    info.message = `The ${a ? 'end' : 'start'} point is more than ${formatDistance(MAX_SNAP_METERS)} from any drivable road.`;
    info.snapFailed = true;
    return info;
  }
  let r = router.route(a, b);
  if (!r.found && (!router.isOnMainNetwork(a.edge) || !router.isOnMainNetwork(b.edge))) {
    // A point landed on a small road piece that does not join the main network: use the
    // nearest road of the main network for it instead.
    const a2 = router.isOnMainNetwork(a.edge) ? a : snapUtm(fromPt, true);
    const b2 = router.isOnMainNetwork(b.edge) ? b : snapUtm(toPt, true);
    if (a2 && b2) {
      const r2 = router.route(a2, b2);
      if (r2.found) { r = r2; a = a2; b = b2; info.movedToMainNetwork = true; }
    }
  }
  info.start = toLatLon(a.x, a.y);
  info.finish = toLatLon(b.x, b.y);
  info.startSnapMeters = a.distance;
  info.finishSnapMeters = b.distance;
  info.bothOnMainNetwork = router.isOnMainNetwork(a.edge) && router.isOnMainNetwork(b.edge);
  info.ms = r.ms;
  if (!r.found) {
    info.message = info.bothOnMainNetwork
      ? r.message + ' (One-way roads may prevent it.)'
      : `The ${router.isOnMainNetwork(a.edge) ? 'end' : 'start'} point is on a road that is not joined to the main road network (an island, for example), and no joined road is within ${formatDistance(MAX_SNAP_METERS)}.`;
    return info;
  }
  info.found = true;
  info.seconds = r.seconds;
  info.meters = r.meters;
  info.edges = r.edges.length;
  for (let i = 0; i < r.pathX.length; i++) {
    const p = toLatLon(r.pathX[i], r.pathY[i]);
    info.path.push([p.lon, p.lat]);
  }
  // One step per street: consecutive edges with the same name are joined.
  const steps = info.steps;
  for (let i = 0; i < r.edges.length; i++) {
    const name = graph.streetNames[graph.edgeName[r.edges[i]]] || '(unnamed road)';
    if (steps.length > 0 && steps[steps.length - 1].name === name) steps[steps.length - 1].meters += r.edgeMeters[i];
    else steps.push({ name, meters: r.edgeMeters[i] });
  }
  // Drop tiny steps (under 15 m) in the middle of the route: a corner clipped at a junction.
  for (let i = steps.length - 2; i >= 1; i--) {
    if (i > steps.length - 2) continue;                    // Steps were joined after this one.
    if (steps[i].meters < 15) {
      steps[i - 1].meters += steps[i].meters;
      steps.splice(i, 1);
      if (steps[i - 1].name === steps[i].name) {
        steps[i - 1].meters += steps[i].meters;
        steps.splice(i, 1);
      }
    }
  }
  return info;
}

// ======================================================================================
// Drive-Time Area: the roads that can be reached from a clicked point (moved to the nearest
// drivable road) within each number of minutes, with the same network, speeds, one-way rules and
// penalties as route().  The same as DriveTime in the Windows DrawMap's RouteService.vb.
//   info = {found, message, start {lat, lon}, snapMeters, onMainNetwork, ms,
//           bands: [{minutes, meters, coords: Float64Array lon,lat,..., starts: Int32Array}]}
//   (shortest time first; path i is points starts[i] .. starts[i+1]-1 of coords)
let lastReach = null;                  // For driveTimeTest: {snap, rays}.

function driveTime(fromPt, minutes) {
  if (!router) throw new Error('The road network is not loaded.');
  const t0 = performance.now();
  const info = { found: false, message: '', start: null, snapMeters: 0, onMainNetwork: false, ms: 0, bands: [] };
  const s = snapUtm(fromPt, false);
  const sorted = [...new Set(minutes)].sort((x, y) => x - y);
  if (!s || sorted.length === 0) {
    info.message = `That point is more than ${formatDistance(MAX_SNAP_METERS)} from any drivable road.`;
    return info;
  }
  info.start = toLatLon(s.x, s.y);
  info.snapMeters = s.distance;
  info.onMainNetwork = router.isOnMainNetwork(s.edge);
  const rays = router.reach(s, sorted.at(-1) * 60);
  lastReach = { snap: s, rays };
  for (const m of sorted) {
    const coords = [], starts = [];
    let meters = 0;
    for (const pc of reachedPieces(rays, m * 60)) {
      meters += pc.hi - pc.lo;
      const part = router.edgePart(pc.edge, pc.lo, pc.hi);
      if (part.pathX.length < 2) continue;
      starts.push(coords.length / 2);
      for (let i = 0; i < part.pathX.length; i++) {
        const p = toLatLon(part.pathX[i], part.pathY[i]);
        coords.push(p.lon, p.lat);
      }
    }
    starts.push(coords.length / 2);
    info.bands.push({ minutes: m, meters, coords: Float64Array.from(coords), starts: Int32Array.from(starts) });
  }
  info.found = true;
  info.ms = performance.now() - t0;
  return info;
}

/**
 * driveRings: Area by time rings.  For each ring end m (10 or 15 minutes) the parts of the roads
 * reached within m minutes but not within m - 5: the band has fromMinutes = m - 5.  Otherwise as
 * driveTime().  The same as DriveRings in DrawMapPC2's RouteService.vb.
 */
const RING_MINUTES = 5;
function driveRings(fromPt, minutes) {
  if (!router) throw new Error('The road network is not loaded.');
  const t0 = performance.now();
  const info = { found: false, message: '', start: null, snapMeters: 0, onMainNetwork: false, ms: 0, bands: [] };
  const s = snapUtm(fromPt, false);
  const sorted = [...new Set(minutes)].sort((x, y) => x - y);
  if (!s || sorted.length === 0) {
    info.message = `That point is more than ${formatDistance(MAX_SNAP_METERS)} from any drivable road.`;
    return info;
  }
  info.start = toLatLon(s.x, s.y);
  info.snapMeters = s.distance;
  info.onMainNetwork = router.isOnMainNetwork(s.edge);
  const rays = router.reach(s, sorted.at(-1) * 60);
  for (const m of sorted) {
    const fromMinutes = Math.max(0, m - RING_MINUTES);
    const inner = new Map();                                  // Edge -> [[lo, hi]] reached by fromMinutes.
    for (const pc of reachedPieces(rays, fromMinutes * 60)) {
      let list = inner.get(pc.edge);
      if (!list) inner.set(pc.edge, list = []);
      list.push([pc.lo, pc.hi]);
    }
    const coords = [], starts = [];
    let meters = 0;
    for (const pc of reachedPieces(rays, m * 60)) {
      // This part less the parts reached by fromMinutes.
      const gaps = [];
      const list = inner.get(pc.edge);
      if (list) {
        let at = pc.lo;
        for (const [lo, hi] of list.slice().sort((a, b) => a[0] - b[0])) {
          if (hi <= at || lo >= pc.hi) continue;
          if (lo > at + 0.5) gaps.push([at, lo]);
          at = Math.max(at, hi);
        }
        if (pc.hi > at + 0.5) gaps.push([at, pc.hi]);
      } else {
        gaps.push([pc.lo, pc.hi]);
      }
      for (const [lo, hi] of gaps) {
        meters += hi - lo;
        const part = router.edgePart(pc.edge, lo, hi);
        if (part.pathX.length < 2) continue;
        starts.push(coords.length / 2);
        for (let i = 0; i < part.pathX.length; i++) {
          const p = toLatLon(part.pathX[i], part.pathY[i]);
          coords.push(p.lon, p.lat);
        }
      }
    }
    starts.push(coords.length / 2);
    info.bands.push({ minutes: m, fromMinutes, meters, coords: Float64Array.from(coords), starts: Int32Array.from(starts) });
  }
  info.found = true;
  info.ms = performance.now() - t0;
  return info;
}

/** The parts of each edge reached within the seconds given (overlapping parts joined): [{edge, lo, hi}] in meters along the edge. */
function reachedPieces(rays, seconds) {
  const byEdge = new Map();
  for (let i = 0; i < rays.count; i++) {
    if (rays.startSeconds[i] >= seconds) continue;
    const e = rays.edge[i], len = router.geomLen[e], off = rays.startOffset[i], fwd = rays.forward[i] === 1;
    const avail = fwd ? len - off : off;
    let d = rays.secondsPerMeter[i] > 0 ? (seconds - rays.startSeconds[i]) / rays.secondsPerMeter[i] : avail;
    d = Math.min(d, avail);
    if (d <= 0) continue;
    let list = byEdge.get(e);
    if (!list) byEdge.set(e, list = []);
    list.push(fwd ? [off, off + d] : [off - d, off]);
  }
  const out = [];
  for (const [e, parts] of byEdge) {
    parts.sort((p, q) => p[0] - q[0]);
    let [lo, hi] = parts[0];
    for (let i = 1; i < parts.length; i++) {
      if (parts[i][0] <= hi + 0.01) hi = Math.max(hi, parts[i][1]);
      else { out.push({ edge: e, lo, hi }); [lo, hi] = parts[i]; }
    }
    out.push({ edge: e, lo, hi });
  }
  return out;
}

/**
 * driveTimeTest (test mode): Drive-Time Areas of 5, 10 and 15 minutes from random points, checked
 * against route(): a point inside the 10-minute area must be reached in 10 minutes or less, a
 * point 1 m past the end of a reached piece of road must not be.  Counts and timings only.
 */
function driveTimeTest(m) {
  if (!router) throw new Error('The road network is not loaded.');
  const g = graph, n = m.n || 40, limit = 600;
  let seed = 10122026;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const routable = [];
  for (let e = 0; e < g.edgeCount; e++) if (!(g.edgeFlags[e] & FLAG_EXCLUDED)) routable.push(e);
  const snapAt = (e, offset) => {
    const part = router.edgePart(e, offset, offset);
    return { edge: e, offset, x: part.pathX[0], y: part.pathY[0], distance: 0 };
  };
  let areas = 0, snapFailed = 0, notGrowing = 0, noRoads = 0, inChecked = 0, inBad = 0, outChecked = 0, outBad = 0;
  const ms = [], miles15 = [];
  for (let i = 0; i < n; i++) {
    const e0 = routable[Math.floor(rnd() * routable.length)];
    const v = g.edgeFirstVertex[e0] + Math.floor(rnd() * (g.edgeFirstVertex[e0 + 1] - g.edgeFirstVertex[e0]));
    const ang = rnd() * 2 * Math.PI, dist = rnd() * 50;
    const p = toLatLon(g.vertX[v] + dist * Math.cos(ang), g.vertY[v] + dist * Math.sin(ang));
    const info = driveTime(p, [5, 10, 15]);
    if (!info.found) { snapFailed++; continue; }
    areas++;
    ms.push(info.ms);
    miles15.push(info.bands[2].meters / 1609.344);
    if (info.bands[0].meters > info.bands[1].meters + 0.01 || info.bands[1].meters > info.bands[2].meters + 0.01) notGrowing++;
    if (info.bands[2].starts.length < 2) noRoads++;
    const { snap, rays } = lastReach;
    const pieces = reachedPieces(rays, limit);
    for (let k = 0; k < Math.min(6, pieces.length); k++) {
      const pc = pieces[Math.floor(rnd() * pieces.length)];
      const len = router.geomLen[pc.edge];
      const r = router.route(snap, snapAt(pc.edge, pc.lo + rnd() * (pc.hi - pc.lo)));
      inChecked++;
      if (!r.found || r.seconds > limit + 0.01) inBad++;
      for (const o of [pc.hi + 1, pc.lo - 1]) {
        if (o <= 0.5 || o >= len - 0.5) continue;
        const r2 = router.route(snap, snapAt(pc.edge, o));
        outChecked++;
        if (r2.found && r2.seconds < limit - 0.01) outBad++;
      }
    }
  }
  const avg = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  ms.sort((x, y) => x - y);
  const ok = areas > 0 && notGrowing === 0 && inBad === 0 && outBad === 0 && inChecked > 0 && outChecked > 0;
  const lines = [
    `Succeeded=${ok}`, `Areas=${areas}`, `SnapFailed=${snapFailed}`, `BandsNotGrowing=${notGrowing}`, `AreasWithNoRoads=${noRoads}`,
    `InsideChecked=${inChecked} InsideTooFar=${inBad}`, `OutsideChecked=${outChecked} OutsideReachable=${outBad}`,
  ];
  if (areas > 0) {
    lines.push(`DriveTimeMsAverage=${avg(ms).toFixed(1)} DriveTimeMsMedian=${ms[ms.length >> 1].toFixed(1)} DriveTimeMsMax=${ms.at(-1).toFixed(1)}`);
    lines.push(`Miles15Average=${avg(miles15).toFixed(1)} Miles15Max=${Math.max(...miles15).toFixed(1)}`);
  }
  return { lines, ok };
}

/** Miles, or feet under a tenth of a mile. */
export function formatDistance(meters) {
  const miles = meters / 1609.344;
  if (miles < 0.1) return `${Math.round(meters / 0.3048).toLocaleString()} ft`;
  return `${miles.toFixed(1)} mi`;
}

// ======================================================================================
// routeTest (test mode): routes between random points (seeded, so every run is the same),
// through the same code the Route tool uses.  Also checks A* against plain Dijkstra and the
// Lat/Lon <-> UTM round trip.  Reports counts and timings only (never street names).
function routeTest(m) {
  if (!router) throw new Error('The road network is not loaded.');
  const g = graph, n = m.n || 200;
  let seed = 8122026;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };

  let maxRoundTrip = 0;
  for (let v = 0; v < g.vertexCount; v += 1000) {
    const p = toLatLon(g.vertX[v], g.vertY[v]);
    const [x, y] = toUtm(p);
    maxRoundTrip = Math.max(maxRoundTrip, Math.hypot(x - g.vertX[v], y - g.vertY[v]));
  }

  const routable = [];
  for (let e = 0; e < g.edgeCount; e++) if (!(g.edgeFlags[e] & FLAG_EXCLUDED)) routable.push(e);
  const randomPoint = () => {
    const e = routable[Math.floor(rnd() * routable.length)];
    const v = g.edgeFirstVertex[e] + Math.floor(rnd() * (g.edgeFirstVertex[e + 1] - g.edgeFirstVertex[e]));
    const ang = rnd() * 2 * Math.PI, d = rnd() * 50;
    return toLatLon(g.vertX[v] + d * Math.cos(ang), g.vertY[v] + d * Math.sin(ang));
  };
  const metersBetween = (p, q) => { const a = toUtm(p), b = toUtm(q); return Math.hypot(a[0] - b[0], a[1] - b[1]); };

  let found = 0, notFound = 0, notFoundMain = 0, moved = 0, snapFailed = 0, badEnds = 0, noSteps = 0, mismatch = 0, checked = 0;
  const ms = [], miles = [], steps = [];
  for (let i = 0; i < n; i++) {
    const pa = randomPoint(), pb = randomPoint();
    const t0 = performance.now();
    const info = route(pa, pb);
    const elapsed = performance.now() - t0;
    if (info.snapFailed) { snapFailed++; continue; }
    if (!info.found) { notFound++; if (info.bothOnMainNetwork) notFoundMain++; continue; }
    found++;
    if (info.movedToMainNetwork) moved++;
    ms.push(elapsed);
    miles.push(info.meters / 1609.344);
    steps.push(info.steps.length);
    if (info.steps.length === 0) noSteps++;
    const first = { lon: info.path[0][0], lat: info.path[0][1] }, last = { lon: info.path.at(-1)[0], lat: info.path.at(-1)[1] };
    if (metersBetween(first, info.start) > 0.01 || metersBetween(last, info.finish) > 0.01) badEnds++;
    // A* must find a route as fast as plain Dijkstra (every 10th route; Dijkstra is slow).
    if (i % 10 === 0) {
      const sa = snapUtm(info.start, false), sb = snapUtm(info.finish, false);
      const r1 = router.route(sa, sb, true), r2 = router.route(sa, sb, false);
      checked++;
      if (r1.found !== r2.found || Math.abs(r1.seconds - r2.seconds) > 1e-6 * Math.max(1, r2.seconds)) mismatch++;
    }
  }
  const avg = (a) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  ms.sort((x, y) => x - y);
  const ok = found > 0 && snapFailed === 0 && badEnds === 0 && noSteps === 0 && mismatch === 0 && maxRoundTrip < 0.01
    && notFoundMain <= Math.max(1, Math.floor(n / 100));
  const lines = [
    `Succeeded=${ok}`,
    `Nodes=${g.nodeCount} Edges=${g.edgeCount}`,
    `UtmRoundTripMaxMeters=${maxRoundTrip.toFixed(4)}`,
    `Routes=${n}`, `Found=${found}`, `MovedToMainNetwork=${moved}`,
    `NotConnected=${notFound}`, `NotConnectedBothOnMainNetwork=${notFoundMain}`,
    `NotConnectedOffMainNetwork=${notFound - notFoundMain}`,
    `SnapFailed=${snapFailed}`, `BadRouteEnds=${badEnds}`, `RoutesWithNoSteps=${noSteps}`,
    `AStarChecked=${checked} AStarMismatches=${mismatch}`,
  ];
  if (found > 0) {
    lines.push(`RouteMsAverage=${avg(ms).toFixed(1)} RouteMsMedian=${ms[ms.length >> 1].toFixed(1)} RouteMsMax=${ms.at(-1).toFixed(1)}`);
    lines.push(`MilesAverage=${avg(miles).toFixed(1)} MilesMax=${Math.max(...miles).toFixed(1)}`);
    lines.push(`StepsAverage=${avg(steps).toFixed(1)} StepsMax=${Math.max(...steps)}`);
  }
  return { lines, ok };
}
