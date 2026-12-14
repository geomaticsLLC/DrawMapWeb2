// routing.js - the road network (.rgraph file) and the fastest-route search, the same as the
// Windows DrawMap's RoutingCore (RoadGraph.vb and Router.vb), so both give the same routes.
//
// The .rgraph file is built by the Windows DrawMap (or BuildGraph.exe) from the roads Shape file.
// Coordinates are in the Shape file's projection (UTM meters); see RoadGraph.vb for the layout.
//
//   parseGraph(arrayBuffer)       -> graph (typed arrays)
//   new Router(graph, penalty)    -> snap(x, y, maxMeters, mainOnly), route(a, b, useEstimate)
//
// Travel time = length / speed; PENALTY_CLASSES roads (flag 2) cost `penalty` times more;
// EXCLUDED_CLASSES roads (flag 1) are not used.  A* with the straight-line distance at the
// network's top speed as the estimate, so the route found is always the fastest one.

export const ONEWAY_FORWARD = 1, ONEWAY_BACKWARD = 2;
export const FLAG_EXCLUDED = 1, FLAG_PENALTY = 2;
const MPH_TO_MPS = 0.44704;
const CELL = 200;                        // Snap grid cell size (meters).

/** Read an .rgraph file. */
export function parseGraph(buf) {
  const dv = new DataView(buf);
  const bytes = new Uint8Array(buf);
  let o = 0;
  const magic = String.fromCharCode(...bytes.subarray(0, 8));
  if (magic !== 'RGRAPH01') throw new Error('This is not a road network (.rgraph) file.');
  o = 8;
  const i32 = () => { const v = dv.getInt32(o, true); o += 4; return v; };
  const f64 = () => { const v = dv.getFloat64(o, true); o += 8; return v; };
  const utf8 = new TextDecoder('utf-8');
  const text = () => { const n = i32(); const s = utf8.decode(bytes.subarray(o, o + n)); o += n; return s; };
  const ints = (n) => { const a = new Int32Array(n); for (let i = 0; i < n; i++) { a[i] = dv.getInt32(o, true); o += 4; } return a; };
  const coords = (n, origin) => { const a = new Float64Array(n); for (let i = 0; i < n; i++) { a[i] = origin + dv.getInt32(o, true) / 100; o += 4; } return a; };
  const byteArr = (n) => { const a = bytes.slice(o, o + n); o += n; return a; };

  const version = i32();
  if (version !== 1) throw new Error(`Unsupported road network file version ${version}.`);
  const g = {};
  g.utmZone = i32();
  g.sourceRecords = i32();
  const nNodes = i32(), nEdges = i32(), nVerts = i32();
  g.originX = f64();
  g.originY = f64();
  g.prj = text();
  g.nodeX = coords(nNodes, g.originX);
  g.nodeY = coords(nNodes, g.originY);
  g.edgeFrom = ints(nEdges);
  g.edgeTo = ints(nEdges);
  g.edgeRecord = ints(nEdges);
  g.edgeName = ints(nEdges);
  g.edgeFirstVertex = ints(nEdges + 1);
  g.edgeLength = new Float32Array(nEdges);
  for (let i = 0; i < nEdges; i++) { g.edgeLength[i] = dv.getFloat32(o, true); o += 4; }
  g.edgeSpeedMph = byteArr(nEdges);
  g.edgeOneWay = byteArr(nEdges);
  g.edgeClass = byteArr(nEdges);
  g.edgeFlags = byteArr(nEdges);
  g.vertX = coords(nVerts, g.originX);
  g.vertY = coords(nVerts, g.originY);
  g.classNames = [];
  for (let i = i32(); i > 0; i--) g.classNames.push(text());
  g.streetNames = [];
  for (let i = i32(); i > 0; i--) g.streetNames.push(text());
  g.nodeCount = nNodes;
  g.edgeCount = nEdges;
  g.vertexCount = nVerts;
  return g;
}

/** True when edge e may be driven from edgeFrom to edgeTo (forward) or the other way. */
export function canTravel(g, e, forward) {
  if (g.edgeFlags[e] & FLAG_EXCLUDED) return false;
  return forward ? g.edgeOneWay[e] !== ONEWAY_BACKWARD : g.edgeOneWay[e] !== ONEWAY_FORWARD;
}

/** For each node, a number shared by all nodes joined to it by routable edges. */
export function componentOfNodes(g) {
  const parent = new Int32Array(g.nodeCount);
  for (let i = 0; i < parent.length; i++) parent[i] = i;
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
  for (let e = 0; e < g.edgeCount; e++) {
    if (g.edgeFlags[e] & FLAG_EXCLUDED) continue;
    const a = find(g.edgeFrom[e]), b = find(g.edgeTo[e]);
    if (a !== b) parent[a] = b;
  }
  for (let i = 0; i < parent.length; i++) parent[i] = find(i);
  return parent;
}

/** Binary min-heap of (node, priority). */
class Heap {
  constructor() { this.n = new Int32Array(1024); this.p = new Float64Array(1024); this.size = 0; }
  push(node, pri) {
    if (this.size === this.n.length) {
      const n2 = new Int32Array(this.size * 2); n2.set(this.n); this.n = n2;
      const p2 = new Float64Array(this.size * 2); p2.set(this.p); this.p = p2;
    }
    let i = this.size++;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.p[parent] <= pri) break;
      this.n[i] = this.n[parent]; this.p[i] = this.p[parent]; i = parent;
    }
    this.n[i] = node; this.p[i] = pri;
  }
  /** Removes the smallest; its node and priority are left in topNode / topPri. */
  pop() {
    if (this.size === 0) return false;
    this.topNode = this.n[0]; this.topPri = this.p[0];
    const lastN = this.n[--this.size], lastP = this.p[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.p[c + 1] < this.p[c]) c++;
      if (this.p[c] >= lastP) break;
      this.n[i] = this.n[c]; this.p[i] = this.p[c]; i = c;
    }
    this.n[i] = lastN; this.p[i] = lastP;
    return true;
  }
}

const cellKey = (cx, cy) => cx * 1048576 + cy;

export class Router {
  constructor(g, penaltyFactor) {
    this.g = g;
    const nE = g.edgeCount, nN = g.nodeCount;
    this.cost = new Float64Array(nE);
    this.geomLen = new Float64Array(nE);
    const outDeg = new Int32Array(nN + 1);
    let maxSpeed = 0;
    const penalty = Math.max(1, penaltyFactor || 1);
    for (let e = 0; e < nE; e++) {
      let len = 0;
      for (let v = g.edgeFirstVertex[e] + 1; v < g.edgeFirstVertex[e + 1]; v++) {
        len += Math.sqrt((g.vertX[v] - g.vertX[v - 1]) ** 2 + (g.vertY[v] - g.vertY[v - 1]) ** 2);
      }
      this.geomLen[e] = len;
      const speed = Math.max(1, g.edgeSpeedMph[e]) * MPH_TO_MPS;
      this.cost[e] = len / speed * ((g.edgeFlags[e] & FLAG_PENALTY) ? penalty : 1);
      if (g.edgeFlags[e] & FLAG_EXCLUDED) continue;
      if (speed > maxSpeed) maxSpeed = speed;
      if (canTravel(g, e, true)) outDeg[g.edgeFrom[e]]++;
      if (canTravel(g, e, false)) outDeg[g.edgeTo[e]]++;
    }
    this.maxSpeed = maxSpeed > 0 ? maxSpeed : 1;

    // Outgoing edges of each node.
    this.adjStart = new Int32Array(nN + 1);
    for (let n = 0; n < nN; n++) this.adjStart[n + 1] = this.adjStart[n] + outDeg[n];
    this.adjEdge = new Int32Array(this.adjStart[nN]);
    this.adjFwd = new Uint8Array(this.adjStart[nN]);
    const fill = new Int32Array(nN);
    for (let e = 0; e < nE; e++) {
      if (g.edgeFlags[e] & FLAG_EXCLUDED) continue;
      if (canTravel(g, e, true)) { const n = g.edgeFrom[e], k = this.adjStart[n] + fill[n]++; this.adjEdge[k] = e; this.adjFwd[k] = 1; }
      if (canTravel(g, e, false)) { const n = g.edgeTo[e], k = this.adjStart[n] + fill[n]++; this.adjEdge[k] = e; this.adjFwd[k] = 0; }
    }

    // Grid of routable edges for snapping.
    const cells = new Map();
    for (let e = 0; e < nE; e++) {
      if (g.edgeFlags[e] & FLAG_EXCLUDED) continue;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let v = g.edgeFirstVertex[e]; v < g.edgeFirstVertex[e + 1]; v++) {
        if (g.vertX[v] < minX) minX = g.vertX[v];
        if (g.vertX[v] > maxX) maxX = g.vertX[v];
        if (g.vertY[v] < minY) minY = g.vertY[v];
        if (g.vertY[v] > maxY) maxY = g.vertY[v];
      }
      for (let cx = Math.floor(minX / CELL); cx <= Math.floor(maxX / CELL); cx++) {
        for (let cy = Math.floor(minY / CELL); cy <= Math.floor(maxY / CELL); cy++) {
          const k = cellKey(cx, cy);
          let list = cells.get(k);
          if (!list) cells.set(k, list = []);
          list.push(e);
        }
      }
    }
    this.grid = new Map();
    for (const [k, list] of cells) this.grid.set(k, Int32Array.from(list));

    // The largest connected piece (one-way rules ignored).
    const comp = componentOfNodes(g);
    const size = new Map();
    for (let e = 0; e < nE; e++) {
      if (g.edgeFlags[e] & FLAG_EXCLUDED) continue;
      const c = comp[g.edgeFrom[e]];
      size.set(c, (size.get(c) || 0) + 1);
    }
    let mainComp = -1, best = -1;
    for (const [c, s] of size) if (s > best) { best = s; mainComp = c; }
    this.onMain = new Uint8Array(nE);
    for (let e = 0; e < nE; e++) this.onMain[e] = !(g.edgeFlags[e] & FLAG_EXCLUDED) && comp[g.edgeFrom[e]] === mainComp ? 1 : 0;

    this.gScore = new Float64Array(nN);
    this.prevEdge = new Int32Array(nN);
    this.prevFwd = new Uint8Array(nN);
    this.fromStart = new Uint8Array(nN);
    this.stamp = new Int32Array(nN);
    this.curStamp = 0;
  }

  isOnMainNetwork(e) { return this.onMain[e] === 1; }

  /** The nearest point on a routable road to (x, y): {edge, x, y, offset, distance}, or null. */
  snap(x, y, maxDistance, mainOnly = false) {
    let best = null;
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    const maxRing = Math.ceil(maxDistance / CELL) + 1;
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let a = cx - ring; a <= cx + ring; a++) {
        for (let b = cy - ring; b <= cy + ring; b++) {
          if (Math.abs(a - cx) !== ring && Math.abs(b - cy) !== ring) continue;
          const edges = this.grid.get(cellKey(a, b));
          if (!edges) continue;
          for (const e of edges) {
            if (mainOnly && !this.onMain[e]) continue;
            best = this.nearestOnEdge(e, x, y, best);
          }
        }
      }
      if (best && best.distance <= ring * CELL) break;      // Cells beyond are farther away.
    }
    return best && best.distance <= maxDistance ? best : null;
  }

  nearestOnEdge(e, x, y, best) {
    const g = this.g;
    let offset = 0;
    for (let v = g.edgeFirstVertex[e]; v < g.edgeFirstVertex[e + 1] - 1; v++) {
      const x0 = g.vertX[v], y0 = g.vertY[v];
      const dx = g.vertX[v + 1] - x0, dy = g.vertY[v + 1] - y0;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / len2)) : 0;
      const px = x0 + t * dx, py = y0 + t * dy;
      const d = Math.sqrt((px - x) ** 2 + (py - y) ** 2);
      if (!best || d < best.distance) best = { edge: e, x: px, y: py, offset: offset + t * Math.sqrt(len2), distance: d };
      offset += Math.sqrt(len2);
    }
    return best;
  }

  /**
   * The fastest route from snapped point a to snapped point b:
   * {found, message, seconds, meters, edges, forward, edgeMeters, pathX, pathY, nodesSettled, ms}.
   * useEstimate = false runs plain Dijkstra (used to check A*).
   */
  route(a, b, useEstimate = true) {
    const t0 = performance.now();
    const g = this.g, cost = this.cost, geomLen = this.geomLen;
    const gScore = this.gScore, prevEdge = this.prevEdge, prevFwd = this.prevFwd, fromStart = this.fromStart, stamp = this.stamp;
    const r = { found: false, message: '', seconds: 0, meters: 0, edges: [], forward: [], edgeMeters: [], pathX: [], pathY: [], nodesSettled: 0, ms: 0 };
    const cur = ++this.curStamp;
    const ea = a.edge, eb = b.edge;
    const fracA = geomLen[ea] > 0 ? Math.min(1, a.offset / geomLen[ea]) : 0;
    const fracB = geomLen[eb] > 0 ? Math.min(1, b.offset / geomLen[eb]) : 0;
    const bFwd = canTravel(g, eb, true), bBwd = canTravel(g, eb, false);
    const tx = b.x, ty = b.y, maxSpeed = this.maxSpeed;

    let best = Infinity, bestNode = -1, bestEnterFwd = false, direct = false;
    if (ea === eb) {
      if (b.offset >= a.offset && canTravel(g, ea, true)) { best = cost[ea] * (fracB - fracA); direct = true; }
      if (b.offset <= a.offset && canTravel(g, ea, false) && cost[ea] * (fracA - fracB) < best) { best = cost[ea] * (fracA - fracB); direct = true; }
    }

    const heap = new Heap();
    const estimate = (n) => (useEstimate ? Math.sqrt((g.nodeX[n] - tx) ** 2 + (g.nodeY[n] - ty) ** 2) / maxSpeed : 0);
    const relax = (n, score, e, fwd, isStart) => {
      if (stamp[n] === cur && gScore[n] <= score) return;
      stamp[n] = cur;
      gScore[n] = score;
      prevEdge[n] = e;
      prevFwd[n] = fwd ? 1 : 0;
      fromStart[n] = isStart ? 1 : 0;
      heap.push(n, score + estimate(n));
    };
    if (canTravel(g, ea, true)) relax(g.edgeTo[ea], cost[ea] * (1 - fracA), ea, true, true);
    if (canTravel(g, ea, false)) relax(g.edgeFrom[ea], cost[ea] * fracA, ea, false, true);

    const adjStart = this.adjStart, adjEdge = this.adjEdge, adjFwd = this.adjFwd;
    while (heap.pop()) {
      const u = heap.topNode, f = heap.topPri;
      if (f >= best) break;
      if (f > gScore[u] + estimate(u) + 1e-9) continue;          // Stale queue entry.
      r.nodesSettled++;
      if (u === g.edgeFrom[eb] && bFwd) {
        const cand = gScore[u] + cost[eb] * fracB;
        if (cand < best) { best = cand; bestNode = u; bestEnterFwd = true; direct = false; }
      }
      if (u === g.edgeTo[eb] && bBwd) {
        const cand = gScore[u] + cost[eb] * (1 - fracB);
        if (cand < best) { best = cand; bestNode = u; bestEnterFwd = false; direct = false; }
      }
      const gu = gScore[u];
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const e = adjEdge[k], fwd = adjFwd[k] === 1;
        relax(fwd ? g.edgeTo[e] : g.edgeFrom[e], gu + cost[e], e, fwd, false);
      }
    }

    if (best === Infinity) {
      r.message = 'No route: the two points are not connected by drivable roads.';
      r.ms = performance.now() - t0;
      return r;
    }
    r.found = true;
    r.seconds = best;
    if (direct) {
      r.edges.push(ea);
      r.forward.push(b.offset >= a.offset);
      r.meters = this.appendPartial(ea, a.offset, b.offset, r);
    } else {
      const chain = [], chainFwd = [];
      let n = bestNode;
      for (;;) {
        chain.push(prevEdge[n]);
        chainFwd.push(prevFwd[n] === 1);
        if (fromStart[n]) break;
        n = prevFwd[n] ? g.edgeFrom[prevEdge[n]] : g.edgeTo[prevEdge[n]];
      }
      chain.reverse();
      chainFwd.reverse();
      for (let i = 0; i < chain.length; i++) {
        const e = chain[i], fwd = chainFwd[i];
        r.edges.push(e);
        r.forward.push(fwd);
        if (i === 0) r.meters += this.appendPartial(e, a.offset, fwd ? geomLen[e] : 0, r);
        else r.meters += this.appendPartial(e, fwd ? 0 : geomLen[e], fwd ? geomLen[e] : 0, r);
      }
      r.edges.push(eb);
      r.forward.push(bestEnterFwd);
      r.meters += this.appendPartial(eb, bestEnterFwd ? 0 : geomLen[eb], b.offset, r);
    }
    r.ms = performance.now() - t0;
    return r;
  }

  /**
   * Drive-Time Area: every way of driving onto an edge that starts within maxSeconds of snapped
   * point a (Dijkstra by travel time, the same costs and one-way rules as route()), as
   * {edge, startOffset, forward, startSeconds, secondsPerMeter} (typed arrays, one entry each).
   * How far along the edge a time limit reaches is (limit - startSeconds) / secondsPerMeter, up
   * to the edge's end.  The same as Reach in the Windows DrawMap's Router.vb.
   */
  reach(a, maxSeconds) {
    const g = this.g, cost = this.cost, geomLen = this.geomLen, gScore = this.gScore, stamp = this.stamp;
    const cur = ++this.curStamp;
    let cap = 1024, n = 0;
    let edge = new Int32Array(cap), startOffset = new Float64Array(cap), forward = new Uint8Array(cap);
    let startSeconds = new Float64Array(cap), secondsPerMeter = new Float64Array(cap);
    const add = (e, off, fwd, secs) => {
      if (n === cap) {
        cap *= 2;
        const grow = (arr, T) => { const b = new T(cap); b.set(arr); return b; };
        edge = grow(edge, Int32Array); startOffset = grow(startOffset, Float64Array); forward = grow(forward, Uint8Array);
        startSeconds = grow(startSeconds, Float64Array); secondsPerMeter = grow(secondsPerMeter, Float64Array);
      }
      edge[n] = e; startOffset[n] = off; forward[n] = fwd ? 1 : 0; startSeconds[n] = secs;
      secondsPerMeter[n] = geomLen[e] > 0 ? cost[e] / geomLen[e] : 0;
      n++;
    };
    const heap = new Heap();
    const relax = (node, score) => {
      if (score > maxSeconds) return;
      if (stamp[node] === cur && gScore[node] <= score) return;
      stamp[node] = cur;
      gScore[node] = score;
      heap.push(node, score);
    };
    const ea = a.edge;
    const offA = Math.max(0, Math.min(geomLen[ea], a.offset));
    const fracA = geomLen[ea] > 0 ? offA / geomLen[ea] : 0;
    if (canTravel(g, ea, true)) { add(ea, offA, true, 0); relax(g.edgeTo[ea], cost[ea] * (1 - fracA)); }
    if (canTravel(g, ea, false)) { add(ea, offA, false, 0); relax(g.edgeFrom[ea], cost[ea] * fracA); }
    const adjStart = this.adjStart, adjEdge = this.adjEdge, adjFwd = this.adjFwd;
    while (heap.pop()) {
      const u = heap.topNode, f = heap.topPri;
      if (f > gScore[u] + 1e-9) continue;                           // Stale queue entry.
      for (let k = adjStart[u]; k < adjStart[u + 1]; k++) {
        const e = adjEdge[k], fwd = adjFwd[k] === 1;
        add(e, fwd ? 0 : geomLen[e], fwd, f);
        relax(fwd ? g.edgeTo[e] : g.edgeFrom[e], f + cost[e]);
      }
    }
    return { count: n, edge, startOffset, forward, startSeconds, secondsPerMeter };
  }

  /** The line of edge e from one offset (meters) to another: {pathX, pathY}. */
  edgePart(e, fromOffset, toOffset) {
    const r = { pathX: [], pathY: [], edgeMeters: [] };
    this.appendPartial(e, fromOffset, toOffset, r);
    return r;
  }

  /** Add the part of edge e between two offsets (either direction) to the route line. */
  appendPartial(e, fromOffset, toOffset, r) {
    const g = this.g;
    const first = g.edgeFirstVertex[e], last = g.edgeFirstVertex[e + 1] - 1;
    const cum = new Float64Array(last - first + 1);
    for (let v = first + 1; v <= last; v++) {
      cum[v - first] = cum[v - first - 1] + Math.sqrt((g.vertX[v] - g.vertX[v - 1]) ** 2 + (g.vertY[v] - g.vertY[v - 1]) ** 2);
    }
    addPoint(r, this.pointAt(e, cum, fromOffset));
    if (toOffset >= fromOffset) {
      for (let v = first; v <= last; v++) if (cum[v - first] > fromOffset && cum[v - first] < toOffset) addPoint(r, [g.vertX[v], g.vertY[v]]);
    } else {
      for (let v = last; v >= first; v--) if (cum[v - first] < fromOffset && cum[v - first] > toOffset) addPoint(r, [g.vertX[v], g.vertY[v]]);
    }
    addPoint(r, this.pointAt(e, cum, toOffset));
    r.edgeMeters.push(Math.abs(toOffset - fromOffset));
    return Math.abs(toOffset - fromOffset);
  }

  pointAt(e, cum, offset) {
    const g = this.g, first = g.edgeFirstVertex[e];
    for (let i = 1; i < cum.length; i++) {
      if (offset <= cum[i] || i === cum.length - 1) {
        const segLen = cum[i] - cum[i - 1];
        const t = segLen > 0 ? Math.max(0, Math.min(1, (offset - cum[i - 1]) / segLen)) : 0;
        const v = first + i - 1;
        return [g.vertX[v] + t * (g.vertX[v + 1] - g.vertX[v]), g.vertY[v] + t * (g.vertY[v + 1] - g.vertY[v])];
      }
    }
    return [g.vertX[first], g.vertY[first]];
  }
}

function addPoint(r, p) {
  const n = r.pathX.length;
  if (n > 0 && Math.abs(r.pathX[n - 1] - p[0]) < 0.001 && Math.abs(r.pathY[n - 1] - p[1]) < 0.001) return;
  r.pathX.push(p[0]);
  r.pathY.push(p[1]);
}
