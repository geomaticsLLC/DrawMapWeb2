// worker.js - runs in a Web Worker so the page never waits for it.
//   load     read every layer's Shape file (points, lines, polygons) and keep its features
//            inside the search box (or all of them) as Lat/Lon
//   render   draw the map for a view into an image (LAYER1 on top)
//   nearest  the feature drawn nearest a screen position (ID button)
//   record   one DBF record (ID button)
//   profile  where a drawn line crosses the contours (Distance, the Profile button)
//   pointHeight  the height at a spot, from the contours around it (Show > Elevation)
// Coordinates follow the desktop DrawMap: X = Lon, Y = Lat; Shape files in UTM are converted
// with the zone from the .PRJ file (zone 19 if none); a pair is UTM when Y > 90 and |X| > 180.

import { featureAreaSqMeters, featureAreaText, SQ_METERS_PER_ACRE } from './areatools.js?v=122';
import { numberOf, normalizeValue, applyFormat } from './config.js?v=122';
import { utmZoneFromPrj, utmToLatLon, latLonToUtm, isUtm, isWebMercatorPrj, webMercatorToLatLon, latLonToWebMercator, transverseMercatorFromPrj, tmToLatLon, latLonToTm } from './geo.js?v=122';

const WHOLE_WORLD = { minX: -180, minY: -90, maxX: 180, maxY: 90 };
const CHUNK = 8 * 1024 * 1024;          // Bytes read from a Shape file at a time.
const SUB = 4;                          // Point symbols are placed to 1/4 pixel.

let layers = [];                        // Loaded layers, LAYER1 first.
let searchBox = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type !== 'load' && waiting.has(m.layerIndex)) await waiting.get(m.layerIndex);      // Its layer is still being read.
    if (m.type === 'countBox') for (const q of m.layers) if (waiting.has(q.k)) await waiting.get(q.k);
    if (m.type === 'load') await load(m);
    else if (m.type === 'whatsHere') await whatsHere(m);
    else if (m.type === 'near') await near(m);
    else if (m.type === 'nearCsv') await nearCsv(m);
    else if (m.type === 'render') render(m);
    else if (m.type === 'nearest') nearest(m);
    else if (m.type === 'record') await record(m);
    else if (m.type === 'mapTip') await mapTip(m);
    else if (m.type === 'countBox') await countBox(m);
    else if (m.type === 'profile') profile(m);
    else if (m.type === 'pointHeight') pointHeight(m);
    else if (m.type === 'lookupBuild') await lookupBuild(m);
    else if (m.type === 'lookupFind') lookupFind(m);
    else if (m.type === 'lookupFeatures') lookupFeatures(m);
    else if (m.type === 'addressBuild') await addressBuild(m);
    else if (m.type === 'addressFind') addressFind(m);
    else if (m.type === 'addressPoint') addressPoint(m);
    else if (m.type === 'addressTest') addressTest(m);
    else if (m.type === 'labelBuild') await labelBuild(m);
    else if (m.type === 'labelTest') labelTest(m);
    else if (m.type === 'labelHash') labelHash(m);
    else if (m.type === 'renderTest') renderTest(m);
    else if (m.type === 'idTest') await idTest(m);
  } catch (err) {
    self.postMessage({ type: m.type + 'Error', id: m.id, message: String((err && err.message) || err) });
  }
};

// ======================================================================================
// Reading files
function openSource(desc) {
  if (desc.kind === 'file') {
    return { size: desc.file.size, read: (s, e) => desc.file.slice(s, e).arrayBuffer() };
  }
  return {
    size: desc.size,
    read: async (s, e) => {
      if (e <= s) return new ArrayBuffer(0);
      const whole = wholeFiles.get(desc.url);
      if (whole) return (await whole).slice(s, e);
      // no-cache: the browser may keep a copy but checks it is current (files can be replaced).
      const r = await fetch(desc.url, { cache: 'no-cache', headers: { Range: `bytes=${s}-${e - 1}` } });
      if (!r.ok) throw new Error('Cannot read ' + desc.url + ' (' + r.status + ')');
      if (r.status === 206) return r.arrayBuffer();
      // The server sent the whole file (it ignored the range): keep it, so it is fetched once.
      const p = r.arrayBuffer();
      wholeFiles.set(desc.url, p);
      return (await p).slice(s, e);
    },
  };
}
const wholeFiles = new Map();   // url -> Promise<ArrayBuffer>, for servers that ignore ranges

async function readAllText(desc) {
  if (!desc) return '';
  const src = openSource(desc);
  return new TextDecoder('windows-1252').decode(await src.read(0, src.size));
}

/** Reads a file front to back in chunks; a record may span two chunks. */
class SequentialReader {
  constructor(src, start) {
    this.src = src;
    this.base = start;                  // File position of buf[0].
    this.buf = new Uint8Array(0);
    this.view = new DataView(this.buf.buffer);
    this.off = 0;                       // Current position in buf.
  }
  get position() { return this.base + this.off; }
  /** Make n bytes available at off; false at the end of the file. */
  async ensure(n) {
    const avail = this.buf.length - this.off;
    if (avail >= n) return true;
    const fileEnd = this.base + this.buf.length;
    if (fileEnd >= this.src.size) return false;
    const readEnd = Math.min(this.src.size, fileEnd + Math.max(CHUNK, n - avail));
    const fresh = new Uint8Array(await this.src.read(fileEnd, readEnd));
    const merged = new Uint8Array(avail + fresh.length);
    merged.set(this.buf.subarray(this.off), 0);
    merged.set(fresh, avail);
    this.base += this.off;
    this.buf = merged;
    this.view = new DataView(merged.buffer);
    this.off = 0;
    return merged.length >= n;
  }
}

/** Reads a whole Shape file front to back while it is being downloaded (or read from the copy kept in this browser). */
class StreamReader {
  constructor(body, size) {
    this.body = body.getReader();
    this.size = size;                   // As given in files.json.
    this.base = 0;                      // File position of buf[0].
    this.buf = new Uint8Array(1 << 20);
    this.view = new DataView(this.buf.buffer);
    this.len = 0;                       // Bytes in buf.
    this.off = 0;                       // Current position in buf.
    this.rested = performance.now();
  }
  get position() { return this.base + this.off; }
  /** Make n bytes available at off; false at the end of the file. */
  async ensure(n) {
    if (this.len - this.off >= n) return true;
    this.buf.copyWithin(0, this.off, this.len);
    this.base += this.off;
    this.len -= this.off;
    this.off = 0;
    while (this.len < n) {
      const { done, value } = await this.body.read();
      if (done) return false;
      if (this.len + value.length > this.buf.length) {
        const bigger = new Uint8Array(Math.max(2 * this.buf.length, this.len + value.length));
        bigger.set(this.buf.subarray(0, this.len));
        this.buf = bigger;
        this.view = new DataView(bigger.buffer);
      }
      this.buf.set(value, this.len);
      this.len += value.length;
    }
    if (performance.now() - this.rested > 40) {      // Let the worker draw the map or answer a tap now and then.
      await new Promise((r) => setTimeout(r, 0));
      this.rested = performance.now();
    }
    return true;
  }
  /** True once the whole file has been read. */
  get whole() { return this.base + this.len === this.size; }
  close() { this.body.cancel().catch(() => {}); }
}

// The Shape files read from the web are kept in this browser (Cache Storage), so a later visit reads them from the computer
// and not from the network.  files.json (always asked for again) gives each one's hash (see tools/make-manifest.ps1); a copy is
// stored under the file's address and hash, so a changed file is downloaded again.  Without room or storage, or without a
// hash, the file is read from the network each time.
const STORE = 'drawmap-web2-data';

/** Open a file on the web to read all of it: {reader, fromKept, finish()}.  A whole file comes compressed (about half the size); pieces do not. */
async function openWhole(desc) {
  const key = desc.hash && self.caches ? `${desc.url}?kept=${desc.hash}` : '';
  let store = null, kept = null, body = null;
  if (key) {
    try {
      store = await caches.open(STORE);
      const hit = await store.match(key);
      if (hit) body = hit.body;
    } catch { store = null; }           // No storage (for example a private window).
  }
  if (!body) {
    const r = await fetch(desc.url, { cache: store ? 'no-store' : 'no-cache' });
    if (!r.ok) throw new Error('Cannot read ' + desc.url + ' (' + r.status + ')');
    body = r.body;
    if (store) {
      const [a, b] = body.tee();
      body = a;
      kept = store.put(key, new Response(b)).then(() => true, () => false);     // Stored only when it has come in whole.
    }
  }
  const reader = new StreamReader(body, desc.size);
  const finish = async () => {          // Nothing waits for this: remove a copy of the wrong size, or older copies of the same file.
    reader.close();
    if (!store) return;
    try {
      if (kept && !(await kept)) return;
      if (!reader.whole) await store.delete(key);
      else if (kept) for (const old of await store.keys()) if (old.url.split('?')[0] === new URL(desc.url, self.location.href).href && !old.url.endsWith('=' + desc.hash)) await store.delete(old);
    } catch { /* Tidying up is optional. */ }
  };
  return { reader, fromKept: !!store && !kept, finish };
}

class GrowF64 {
  constructor(n) { this.a = new Float64Array(Math.max(16, n)); this.n = 0; }
  push(v) { if (this.n === this.a.length) this.grow(); this.a[this.n++] = v; }
  grow() { const b = new Float64Array(this.a.length * 2); b.set(this.a); this.a = b; }
  done() { return this.a.slice(0, this.n); }
}
class GrowI32 {
  constructor(n) { this.a = new Int32Array(Math.max(16, n)); this.n = 0; }
  push(v) { if (this.n === this.a.length) this.grow(); this.a[this.n++] = v; }
  grow() { const b = new Int32Array(this.a.length * 2); b.set(this.a); this.a = b; }
  done() { return this.a.slice(0, this.n); }
}

const SHAPE_NAMES = {
  0: 'NULL', 1: 'POINT', 3: 'POLYLINE', 5: 'POLYGON', 8: 'MULTIPOINT', 11: 'POINTZ', 13: 'POLYLINEZ',
  15: 'POLYGONZ', 18: 'MULTIPOINTZ', 21: 'POINTM', 23: 'POLYLINEM', 25: 'POLYGONM', 28: 'MULTIPOINTM', 31: 'MULTIPATCH',
};
const FRAME_GROWTH = 0.10;   // The map frame is the extent plus 10% of its width and height.
const POINT_TYPES = [1, 11, 21];
const LINE_TYPES = [3, 13, 23, 5, 15, 25];

// ======================================================================================
// load
// Files on the web: the layers with a big Shape file (over LATER_BYTES: the Maine roads, contours, flood zones and conserved lands) come after the others.
// 'loaded' is sent as soon as the small ones are read, with the big ones empty and marked pending, so the map shows early;
// 'layerLoaded' follows for each big one ('layerFailed' if it cannot be read).  The map frame is then that of the small
// layers: the big ones must lie inside it, as in the Maine data, where the towns cover the whole state.
const LATER_BYTES = 8e6;
const LATER_TRIES = 3;
let loadId = 0;                         // Raised by each load, so an older one still reading stops.
const waiting = new Map();              // Layer index -> promise of a layer that is still to come.

const layerInfo = (L, pending) => ({
  isLine: L.isLine, shapeType: L.shapeType, recordsRead: L.recordsRead, symbolType: L.symbolType,
  featureCount: L.isLine ? L.featRec.length : L.rec.length,
  vertexCount: L.isLine ? L.coords.length / 2 : L.rec.length,
  utmZone: L.utmZone, hasDbf: !!L.dbf,
  colorSource: L.colorSource || '', classCounts: pending ? [1] : L.classCounts || null,     // [1]: the legend shows the row for the others.
  hasValues: !!(L.isLine && !L.isPolygon && L.featValue), pending: !!pending,
});

async function load(m) {
  const myLoad = ++loadId;
  waiting.clear();
  mapTipTexts.clear();                  // MapTip texts of the folder opened before.
  countValueCache.clear();              // Counts within a box values of the folder opened before.
  const t0 = performance.now();
  const box = m.searchBox || WHOLE_WORLD;
  const whole = !m.searchBox;
  layers = [];
  searchBox = null;
  const n = m.layers.length, all = m.layers.map((_, k) => k), sizes = m.layers.map((lc) => lc.files.shp.size || 0);
  const web = m.layers.every((lc) => lc.files.shp.kind === 'http');
  let later = web && whole ? all.filter((k) => sizes[k] > LATER_BYTES) : [];
  if (later.length === n) later = [];
  /** Progress over the Shape files of the layers in ks, by their size (local files: each layer counts the same). */
  const progressOf = (ks) => {
    const part = new Map(ks.map((k) => [k, 0])), weight = (k) => (web ? sizes[k] : 1), total = ks.reduce((s, k) => s + weight(k), 0) || 1;
    return (k) => (p) => {
      if (myLoad !== loadId) throw new Error('Another folder was opened.');
      part.set(k, p);
      self.postMessage({ type: 'progress', percent: Math.floor(ks.reduce((s, q) => s + part.get(q) * weight(q), 0) / total) });
    };
  };
  const read = async (k, progress, headOnly) => {
    try {
      return await loadLayer(m.layers[k], box, whole, progress, headOnly);
    } catch (err) {
      throw new Error(`${m.layers[k].displayName}:\n${(err && err.message) || err}`);
    }
  };
  const first = progressOf(all.filter((k) => !later.includes(k)));
  let got;
  try {
    if (web) got = await Promise.all(all.map((k) => read(k, first(k), later.includes(k))));       // All at the same time.
    else { got = []; for (const k of all) got.push(await read(k, first(k))); }
  } catch (err) {
    if (myLoad !== loadId) return;
    throw err;
  }
  if (myLoad !== loadId) return;
  layers = got;

  let extent = m.searchBox;
  if (whole) {
    extent = layersExtent();
    if (!extent) throw new Error('No layer has any feature with valid coordinates.');
  }
  // The map frame: the extent made 10% wider and taller (5% on each side).  It is drawn as the
  // dashed outline, Full Extent fits it to the window, and the map furniture stays inside it.
  const ex = (extent.maxX - extent.minX) * FRAME_GROWTH / 2, ey = (extent.maxY - extent.minY) * FRAME_GROWTH / 2;
  const frame = { minX: extent.minX - ex, minY: extent.minY - ey, maxX: extent.maxX + ex, maxY: extent.maxY + ey };
  searchBox = frame;
  self.postMessage({
    type: 'loaded',
    searchBox: extent,
    frameBox: frame,
    elapsedMs: performance.now() - t0,
    layers: layers.map((L, k) => layerInfo(L, later.includes(k))),
  });

  // The big layers, one after the other.  A request for one of them waits until it is there (see onmessage).
  const settle = new Map();
  for (const k of later) {
    const p = new Promise((resolve, reject) => settle.set(k, { resolve, reject }));
    p.catch(() => {});
    waiting.set(k, p);
  }
  const next = progressOf(later);
  for (const k of later) {
    for (let tries = 1; ; tries++) {
      try {
        const layer = await read(k, next(k));
        if (myLoad !== loadId) return;
        layers[k] = layer;
        waiting.delete(k);
        settle.get(k).resolve();
        self.postMessage({ type: 'layerLoaded', layerIndex: k, layer: layerInfo(layer) });
        break;
      } catch (err) {
        if (myLoad !== loadId) return;
        if (tries < LATER_TRIES) { await new Promise((r) => setTimeout(r, 2000 * tries)); continue; }     // The connection may come back.
        settle.get(k).reject(err);
        self.postMessage({ type: 'layerFailed', layerIndex: k, message: err.message });
        break;
      }
    }
  }
}

/** Read one layer.  headOnly: only what the header says, with no features yet (a big layer that comes later). */
async function loadLayer(lc, box, whole, progress, headOnly) {
  const prj = await readAllText(lc.files.prj);      // First: nothing may be waited for while a Shape file is coming in.
  if (lc.files.shp.kind !== 'http') return readLayer(lc, prj, box, whole, progress, new SequentialReader(openSource(lc.files.shp), 0));
  if (headOnly) return readLayer(lc, prj, box, whole, progress, new SequentialReader({ ...openSource(lc.files.shp), size: 100 }, 0), true);
  for (;;) {
    const { reader, fromKept, finish } = await openWhole(lc.files.shp);
    let layer = null, error = null;
    try { layer = await readLayer(lc, prj, box, whole, progress, reader); } catch (err) { error = err; }
    if (fromKept && !reader.whole) { await finish(); continue; }       // The kept copy is damaged: it is removed, and the file downloaded.
    finish();
    if (error) throw error;
    return layer;
  }
}

async function readLayer(lc, prj, box, whole, progress, reader, headOnly) {
  if (!(await reader.ensure(100))) throw new Error('Unable to open the Shape file:\nThe file is too short to be a Shape file.');
  const head = reader.view;
  if (head.getInt32(0, false) !== 9994) throw new Error('Unable to open the Shape file:\nThis is not a Shape file (wrong file code).');
  const shapeType = head.getInt32(32, true);
  const shapeName = SHAPE_NAMES[shapeType] || String(shapeType);
  const fileXmax = head.getFloat64(52, true), fileYmax = head.getFloat64(60, true);

  const L = {
    name: lc.name, displayName: lc.displayName, isLine: false, shapeType: shapeName,
    utmZone: utmZoneFromPrj(prj),
    webMercator: isWebMercatorPrj(prj),   // WGS_1984_Web_Mercator_Auxiliary_Sphere: always meters.
    tm: transverseMercatorFromPrj(prj),   // State Plane (Transverse Mercator, not UTM): always the .PRJ unit.
    recordsRead: 0, symbolType: lc.symbolType, dbf: lc.files.dbf, cpg: lc.files.cpg, labelsFile: lc.files.labels || null, dbfHeader: null,
  };
  if (POINT_TYPES.includes(shapeType)) L.isLine = false;
  else if (LINE_TYPES.includes(shapeType)) L.isLine = true;
  else throw new Error(`Shape type ${shapeName} is not supported (point, line and polygon files only).`);
  L.isPolygon = [5, 15, 25].includes(shapeType);
  if (lc.indexEvery > 0 && (!L.isLine || L.isPolygon)) throw new Error(`${lc.name}_INDEX_FIELD can only be used for a line layer (this is a ${shapeName} layer).`);
  if (lc.highlight && lc.highlight.length && !L.isLine) throw new Error(`${lc.name}_HIGHLIGHT can only be used for a line or polygon layer (this is a ${shapeName} layer).`);
  if (lc.fill && !L.isPolygon) throw new Error(`${lc.name}_FILL_COLOR can only be used for a polygon layer (this is a ${shapeName} layer).`);

  // Symbol type: default by shape type; LINE only for line/polygon layers and vice versa.
  if (!lc.symbolTypeGiven) {
    L.symbolType = L.isLine ? 'LINE' : 'DOT';
  } else if (L.isLine && lc.symbolType !== 'LINE') {
    throw new Error(`${lc.name}_SYMBOL_TYPE must be LINE for a ${shapeName} layer (found ${lc.symbolType}).`);
  } else if (!L.isLine && lc.symbolType === 'LINE') {
    throw new Error(`${lc.name}_SYMBOL_TYPE LINE cannot be used for a POINT layer; use DOT, SQUARE, TRIANGLE, DIAMOND, CROSS or STAR.`);
  }

  if (headOnly) {
    const none = new Float64Array(0);
    return Object.assign(L, L.isLine ? { coords: none, partStart: new Int32Array(1), featPart: new Int32Array(1), featRec: new Int32Array(0), featBox: none }
      : { xy: none, rec: new Int32Array(0) });
  }
  reader.off += 100;
  const total = lc.files.shp.kind === 'file' ? lc.files.shp.file.size : lc.files.shp.size;
  let nextReport = 0;
  const report = () => {
    const p = Math.floor(100 * reader.position / total);
    if (p >= nextReport) { progress(p); nextReport = p + 2; }
  };

  if (!L.isLine) {
    const est = Math.ceil((total - 100) / 28);
    const xy = new GrowF64(Math.min(est, 4e6) * 2), rec = new GrowI32(Math.min(est, 4e6));
    let r = 0;
    while (await reader.ensure(8)) {
      const v = reader.view, o = reader.off;
      const len = v.getInt32(o + 4, false) * 2;
      if (len < 0 || !(await reader.ensure(8 + len))) break;
      const vv = reader.view, c = reader.off + 8;
      r++;
      if (len >= 20 && POINT_TYPES.includes(vv.getInt32(c, true))) {
        let x = vv.getFloat64(c + 4, true), y = vv.getFloat64(c + 12, true);
        if (L.tm) [x, y] = tmToLatLon(x, y, L.tm);
        else if (L.webMercator) [x, y] = webMercatorToLatLon(x, y);
        else if (isUtm(x, y)) [x, y] = utmToLatLon(x, y, L.utmZone);
        if (x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY) {
          xy.push(x); xy.push(y); rec.push(r);
        }
      }
      reader.off += 8 + len;
      report();
    }
    L.recordsRead = r;
    L.xy = xy.done();
    L.rec = rec.done();
  } else {
    const fileIsUtm = fileYmax > 90 && Math.abs(fileXmax) > 180;
    const nb = whole ? { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity }
      : L.tm ? projectedBoxAround(box, (lat, lon) => latLonToTm(lat, lon, L.tm))
      : L.webMercator ? webMercatorBoxAround(box) : (fileIsUtm ? utmBoxAround(box, L.utmZone) : box);
    const est = Math.ceil((total - 100) / 16);
    const coords = new GrowF64(Math.min(est * 2, 2e7));
    const partStart = new GrowI32(1024), featPart = new GrowI32(1024), featRec = new GrowI32(1024);
    const featBox = new GrowF64(4096);
    let r = 0;
    while (await reader.ensure(8)) {
      const len = reader.view.getInt32(reader.off + 4, false) * 2;
      if (len < 0 || !(await reader.ensure(8 + len))) break;
      const v = reader.view, c = reader.off + 8;
      r++;
      reader.off += 8 + len;
      report();
      if (len < 44 || !LINE_TYPES.includes(v.getInt32(c, true))) continue;
      const xmin = v.getFloat64(c + 4, true), ymin = v.getFloat64(c + 12, true);
      const xmax = v.getFloat64(c + 20, true), ymax = v.getFloat64(c + 28, true);
      const numParts = v.getInt32(c + 36, true), numPoints = v.getInt32(c + 40, true);
      if (numPoints <= 0 || numParts < 0) continue;
      if (44 + 4 * numParts + 16 * numPoints > len) continue;           // Damaged record.
      if (xmin > nb.maxX || xmax < nb.minX || ymin > nb.maxY || ymax < nb.minY) continue;

      const coordMark = coords.n, partMark = partStart.n;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      const nParts = numParts <= 0 ? 1 : numParts;
      const pts = c + 44 + 4 * numParts;
      for (let p = 0; p < nParts; p++) {
        const s = numParts <= 0 ? 0 : v.getInt32(c + 44 + 4 * p, true);
        const e = p < nParts - 1 ? v.getInt32(c + 44 + 4 * (p + 1), true) : numPoints;   // Exclusive.
        if (s < 0 || e > numPoints || e - s < 1) continue;
        partStart.push(coords.n / 2);
        for (let i = s; i < e; i++) {
          let x = v.getFloat64(pts + 16 * i, true), y = v.getFloat64(pts + 16 * i + 8, true);
          if (L.tm) [x, y] = tmToLatLon(x, y, L.tm);
          else if (L.webMercator) [x, y] = webMercatorToLatLon(x, y);
          else if (isUtm(x, y)) [x, y] = utmToLatLon(x, y, L.utmZone);
          coords.push(x); coords.push(y);
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
      if (partStart.n === partMark || minX > box.maxX || maxX < box.minX || minY > box.maxY || maxY < box.minY) {
        coords.n = coordMark;           // No usable part, or outside the box: drop the feature.
        partStart.n = partMark;
        continue;
      }
      featPart.push(partMark);
      featRec.push(r);
      featBox.push(minX); featBox.push(minY); featBox.push(maxX); featBox.push(maxY);
    }
    partStart.push(coords.n / 2);       // End of the last part.
    featPart.push(partStart.n - 1);     // End of the last feature.
    L.recordsRead = r;
    L.coords = coords.done();
    L.partStart = partStart.done();
    L.featPart = featPart.done();
    L.featRec = featRec.done();
    L.featBox = featBox.done();
  }
  if (lc.colorField) await colorFeatures(L, lc);
  progress(100);
  return L;
}

/**
 * Colors by a DBF field (LAYERn_COLOR_FIELD with COLOR_RANGES or COLOR_VALUES): the same rules as
 * ColorRanges.vb in the Windows DrawMap.  Sets L.cls (each feature's range or value: 0 = none, 1 = the
 * first), L.drawOrder (the features by class) and L.classStart (class c is at drawOrder[classStart[c]]
 * up to classStart[c + 1] - 1).  The values come from the small file <shape name>.colors the Windows
 * DrawMap writes (laid out like the names file), or from the .DBF.
 */
async function colorFeatures(L, lc) {
  const texts = lc.calcAcres ? acresTexts(L, lc) : await colorTexts(L, lc), n = texts.length;
  const list = lc.colorRanges, known = new Map();
  const classOf = (t, number) => {
    if (lc.indexEvery > 0) {                // INDEX_EVERY: 1 for a whole multiple (an index contour), else 0.
      if (Number.isNaN(number)) return 0;
      const q = number / lc.indexEvery;
      return Math.abs(q - Math.round(q)) <= 1e-6 ? 1 : 0;
    }
    const key = lc.colorByValue ? normalizeValue(t) : '';
    return list.findIndex((g) => (lc.colorByValue ? g.value === key || g.number === number : number >= g.lo && number < g.hi)) + 1;
  };
  const cls = new Uint8Array(n), start = new Array(list.length + 2).fill(0);
  const hlList = lc.highlight || [], hl = hlList.length ? new Uint8Array(n) : null, hlKnown = new Map();
  const hlStart = new Array(hlList.length + 2).fill(0);
  let anyNumber = false;
  // INDEX_FIELD: each line's value (its elevation, for the elevation profile); NaN for none.
  const vals = lc.indexEvery > 0 ? new Float64Array(n) : null, valKnown = new Map();
  for (let i = 0; i < n; i++) {
    const t = texts[i] || '';
    if (vals) {
      let x = valKnown.get(t);
      if (x === undefined) { x = numberOf(t); valKnown.set(t, x); }
      vals[i] = x;
    }
    let c = known.get(t);
    if (c === undefined) {
      const number = numberOf(t);
      if (!Number.isNaN(number)) anyNumber = true;
      c = classOf(t, number);
      known.set(t, c);
    }
    cls[i] = c;
    start[c + 1]++;
    if (hl) {                              // LAYERn_HIGHLIGHT: its range (0 = none).
      let h = hlKnown.get(t);
      if (h === undefined) {
        const number = numberOf(t);
        h = hlList.findIndex((g) => number >= g.lo && number < g.hi) + 1;
        hlKnown.set(t, h);
      }
      hl[i] = h;
      hlStart[h + 1]++;
    }
  }
  if (n > 0 && !anyNumber && !lc.colorByValue) throw new Error(`The field "${lc.colorField}" has no numbers to ${lc.indexEvery > 0 ? 'find index contours by' : 'color by'} (${lc.name}${lc.colorFieldKey || '_COLOR_FIELD'}).`);
  L.classCounts = start.slice(1);
  for (let k = 1; k < start.length; k++) start[k] += start[k - 1];
  const next = start.slice(), order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[next[cls[i]]++] = i;
  L.featValue = vals;
  L.cls = cls;
  L.drawOrder = order;
  L.classStart = start;
  L.rangeColors = list.map((g) => g.color);
  L.hlColors = hlList.map((g) => g.color);
  L.hlOrder = null;
  L.hlStart = null;
  if (hl) {          // The highlighted features, range by range: range h is hlOrder[hlStart[h]] up to hlOrder[hlStart[h + 1] - 1].
    for (let k = 1; k < hlStart.length; k++) hlStart[k] += hlStart[k - 1];
    const at = hlStart.slice(), hlOrder = new Int32Array(n);
    for (let i = 0; i < n; i++) hlOrder[at[hl[i]]++] = i;
    L.hlOrder = hlOrder;
    L.hlStart = hlStart;
  }
}

/** The calculated acres of every polygon as text (LAYERn_COLOR_FIELD=CALC_ACRES; the same rule as ID). */
function acresTexts(L, lc) {
  if (!/^POLYGON/.test(L.shapeType)) throw new Error(`${lc.name}_COLOR_FIELD=CALC_ACRES can only be used for a polygon layer (this is a ${L.shapeType} layer).`);
  L.colorSource = 'shapes';
  return Array.from(L.featRec, (_, f) => {
    const parts = [];
    for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) parts.push(L.coords.subarray(2 * L.partStart[p], 2 * L.partStart[p + 1]));
    return (featureAreaSqMeters(parts) / SQ_METERS_PER_ACRE).toFixed(6);
  });
}

/** The COLOR_FIELD (or INDEX_FIELD) value of every feature, from the .colors file or the .DBF. */
async function colorTexts(L, lc) {
  if (!L.dbf) throw new Error(`The .DBF file was not found beside the Shape file (${lc.name}${lc.colorFieldKey || '_COLOR_FIELD'}).`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  const field = hd.fields.find((x) => x.name.toUpperCase() === lc.colorField.toUpperCase());
  if (!field) throw new Error(`The .DBF file has no field "${lc.colorField}" (${lc.name}${lc.colorFieldKey || '_COLOR_FIELD'}).`);
  const recs = L.isLine ? L.featRec : L.rec, n = recs.length;
  const featOf = new Int32Array(hd.numRecords + 1).fill(-1);
  for (let i = 0; i < n; i++) if (recs[i] <= hd.numRecords) featOf[recs[i]] = i;
  const small = lc.files.colors ? await readLabelsFile(lc.files.colors, hd.numRecords, L.dbf.size, [lc.colorField], featOf, n, 'DMCOLOR2') : null;
  let texts = small ? small.texts : null;
  L.colorSource = small ? 'colors file' : 'dbf';
  if (!texts) {
    texts = new Array(n).fill(null);
    const reader = new SequentialReader(src, hd.headerLength);
    for (let r = 1; r <= hd.numRecords; r++) {
      if (!(await reader.ensure(hd.recordLength))) break;
      const buf = reader.buf, o = reader.off;
      reader.off += hd.recordLength;
      if (featOf[r] < 0 || buf[o] === 0x2a) continue;      // Not loaded, or marked deleted.
      texts[featOf[r]] = hd.decoder.decode(buf.subarray(o + field.offset, o + field.offset + field.length)).replace(/\0/g, '').trim();
    }
  }
  return texts;
}

/** The Web Mercator box that encloses a Lat/Lon box (its edges stay straight), plus 1 m. */
function webMercatorBoxAround(box) {
  const [x1, y1] = latLonToWebMercator(box.minY, box.minX);
  const [x2, y2] = latLonToWebMercator(box.maxY, box.maxX);
  return { minX: x1 - 1, minY: y1 - 1, maxX: x2 + 1, maxY: y2 + 1 };
}

/** A UTM box that encloses a Lat/Lon box (its edges are curved in UTM), plus 1 m. */
function utmBoxAround(box, zone) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const fx = box.minX + (box.maxX - box.minX) * i / steps;
    const fy = box.minY + (box.maxY - box.minY) * i / steps;
    for (const [lat, lon] of [[box.minY, fx], [box.maxY, fx], [fy, box.minX], [fy, box.maxX]]) {
      const [x, y] = latLonToUtm(lat, lon, zone);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return { minX: minX - 1, minY: minY - 1, maxX: maxX + 1, maxY: maxY + 1 };
}

/** The box, in a projection's own coordinates (State Plane), that encloses a Lat/Lon box (its
 *  edges are curved there), plus 1% of its size (at least 10 units). */
function projectedBoxAround(box, project) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const fx = box.minX + (box.maxX - box.minX) * i / steps;
    const fy = box.minY + (box.maxY - box.minY) * i / steps;
    for (const [lat, lon] of [[box.minY, fx], [box.maxY, fx], [fy, box.minX], [fy, box.maxX]]) {
      const [x, y] = project(lat, lon);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  const m = Math.max(10, 0.01 * Math.max(maxX - minX, maxY - minY));
  return { minX: minX - m, minY: minY - m, maxX: maxX + m, maxY: maxY + m };
}

/** The Lat/Lon box around every feature (whole-file mode); at least 0.001 degree each way. */
function layersExtent() {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const L of layers) {
    if (L.isLine) {
      const b = L.featBox;
      for (let i = 0; i < b.length; i += 4) {
        if (b[i] < minX) minX = b[i];
        if (b[i + 1] < minY) minY = b[i + 1];
        if (b[i + 2] > maxX) maxX = b[i + 2];
        if (b[i + 3] > maxY) maxY = b[i + 3];
      }
    } else {
      const xy = L.xy;
      for (let i = 0; i < xy.length; i += 2) {
        if (xy[i] < minX) minX = xy[i];
        if (xy[i] > maxX) maxX = xy[i];
        if (xy[i + 1] < minY) minY = xy[i + 1];
        if (xy[i + 1] > maxY) maxY = xy[i + 1];
      }
    }
  }
  if (minX > maxX) return null;
  const MIN_SPAN = 0.001;
  if (maxX - minX < MIN_SPAN) { const c = (minX + maxX) / 2; minX = c - MIN_SPAN / 2; maxX = c + MIN_SPAN / 2; }
  if (maxY - minY < MIN_SPAN) { const c = (minY + maxY) / 2; minY = c - MIN_SPAN / 2; maxY = c + MIN_SPAN / 2; }
  return { minX, minY, maxX, maxY };
}

// ======================================================================================
// render
// A view: x = ox + lon * kx,  y = oy - lat * ky  (device pixels), image width x height.
// m.symbols[k] = {sizePx, color: [r,g,b]} for each layer; m.background = [r,g,b].
function render(m) {
  const t0 = performance.now();
  const canvas = drawMap(m.view, m.symbols, m.background);
  const bitmap = canvas.transferToImageBitmap();
  self.postMessage({ type: 'rendered', id: m.id, bitmap, ms: performance.now() - t0 }, [bitmap]);
}

let pickOrder = [];      // The layers as last drawn, top one first: findNearest gives a tie to the layer on top.

/** Layer indexes in drawing order, bottom first: by symbols[k].rank, else the highest number first. */
function drawOrder(symbols) {
  const ks = layers.map((_, k) => k).filter((k) => k < symbols.length);
  const rank = (k) => (symbols[k].rank >= 0 ? symbols[k].rank : layers.length - 1 - k);
  return ks.sort((a, b) => rank(a) - rank(b));
}

function drawMap(v, symbols, background) {
  const canvas = new OffscreenCanvas(v.width, v.height);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = `rgb(${background[0]},${background[1]},${background[2]})`;
  ctx.fillRect(0, 0, v.width, v.height);

  // Map frame outline (gray, dashed), clipped to just outside the image.
  if (searchBox) {
    const pad = 10;
    const x1 = Math.max(v.ox + searchBox.minX * v.kx, -pad), y1 = Math.max(v.oy - searchBox.maxY * v.ky, -pad);
    const x2 = Math.min(v.ox + searchBox.maxX * v.kx, v.width + pad), y2 = Math.min(v.oy - searchBox.minY * v.ky, v.height + pad);
    if (x2 > x1 && y2 > y1) {
      ctx.strokeStyle = 'rgb(128,128,128)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 1]);
      ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
      ctx.setLineDash([]);
    }
  }

  // LAYER_ORDER_BOTTOM_TO_TOP: the layer of rank 0 first (default: the highest-numbered layer first,
  // so LAYER1 ends up on top).
  const order = drawOrder(symbols);
  pickOrder = order.slice().reverse();
  const labelsShown = (L, s) => !s.hidden && s.label && L.labels && feetPerInch(v, s.label.dpi) <= s.label.scale;
  // LABEL_POSITION ON_LINE, ON_INDEX: those labels are placed first, so the layer's lines can be left out under them.
  const onLine = new Map();
  for (const k of order) {
    const L = layers[k], s = symbols[k];
    if (labelsShown(L, s) && s.label.onLine) onLine.set(k, placeLabelsFor(L, v, s));
  }
  for (const k of order) {
    const L = layers[k], s = symbols[k];
    if (s.hidden) continue;                                   // Turned off in the legend.
    if (L.isPolygon && !s.noFill && (s.fill || L.cls)) fillPolygons(ctx, L, v, s.fill, s.fillOpacity);   // Under the outlines.
    if (L.isLine && L.hlOrder && s.hlPx) {            // LAYERn_HIGHLIGHT: see-through bands under the lines in its ranges.
      ctx.save();
      ctx.globalAlpha = s.hlOpacity;
      for (let h = 1; h + 1 < L.hlStart.length; h++) {
        if (L.hlStart[h + 1] > L.hlStart[h]) drawLines(ctx, L, v, s.hlPx, L.hlColors[h - 1], L.hlStart[h], L.hlStart[h + 1], L.hlOrder);
      }
      ctx.restore();
    }
    const gaps = onLine.get(k);
    if (L.isLine && gaps && gaps.length) clipLabelGaps(ctx, gaps, v, s.label.dpi);
    if (L.isLine && L.cls && !L.isPolygon && !s.noFill) {                  // COLOR_FIELD: one range or value after the other.
      for (let c = 0; c + 1 < L.classStart.length; c++) {
        if (L.classStart[c + 1] > L.classStart[c]) drawLines(ctx, L, v, (c > 0 && s.classPx && s.classPx[c - 1]) || s.sizePx, c === 0 ? s.color : L.rangeColors[c - 1], L.classStart[c], L.classStart[c + 1]);
      }
    } else if (L.isLine) drawLines(ctx, L, v, s.sizePx, s.color);
    else stampPoints(ctx, L, v, s.sizePx, s.color, L.symbolType);
    if (L.isLine && gaps && gaps.length) ctx.restore();
  }
  // Labels on top of every layer (LAYERn_LABEL_FIELDS), at their LABEL_SCALE or closer.
  for (const k of order) {
    const L = layers[k], s = symbols[k];
    if (!labelsShown(L, s)) continue;
    drawLabels(ctx, L, v, s.label.dpi, onLine.get(k), s);
  }
  return canvas;
}

// ======================================================================================
// Labels along the lines (LAYERn_LABEL_FIELDS): the same rules as MainForm.Labels.vb in the
// Windows DrawMap.  The text is the fields joined with spaces, read once (labelBuild) from the
// small names file <shape name>.labels that the Windows DrawMap writes, or from the .DBF file.  A "run" is a stretch of a line whose pieces all point within LABEL_TURN_DEG of
// its first piece and lie inside the image; a run long enough for its text is a candidate,
// centered just above the run's chord, turned to its direction and kept upright.  Longest runs first; a
// candidate is left out when its box overlaps a placed label, or the same text is placed less
// than LABEL_REPEAT_IN (or twice the text's width) away.  Black with a white halo.
const LABEL_POINTS = 8;
const LABEL_TURN_DEG = 20;
const LABEL_REPEAT_IN = 3;
const METERS_PER_DEGREE = 111320;

/** Ground feet shown by one inch of screen (dpi device pixels per inch). */
function feetPerInch(v, dpi) {
  return v.ky > 0 ? (METERS_PER_DEGREE / v.ky / 0.3048) * dpi : Infinity;
}

async function labelBuild(m) {
  const t0 = performance.now();
  const L = layers[m.layerIndex];
  L.labels = null;
  if (!L.isLine) throw new Error(`${L.name}_LABEL_FIELDS: ${L.displayName} is not a line layer.`);
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  const fields = m.fields.map((name) => {
    const f = hd.fields.find((x) => x.name.toUpperCase() === name.toUpperCase());
    if (!f) throw new Error(`${L.displayName}: the .DBF file has no field "${name}" (${L.name}_LABEL_FIELDS).`);
    return f;
  });
  const featOf = new Int32Array(hd.numRecords + 1).fill(-1);
  for (let i = 0; i < L.featRec.length; i++) if (L.featRec[i] <= hd.numRecords) featOf[L.featRec[i]] = i;
  // The small names file (<shape name>.labels), if there is one for this .DBF and these fields.
  if (L.labelsFile && !m.ignoreFile) {
    const labels = await readLabelsFile(L.labelsFile, hd.numRecords, L.dbf.size, m.fields, featOf, L.featRec.length);
    if (labels) {
      L.labels = labels.texts;
      self.postMessage({ type: 'labelBuilt', id: m.id, features: labels.texts.length, withText: labels.withText,
        source: 'labels file', bytes: L.labelsFile.size, ms: performance.now() - t0 });
      return;
    }
  }
  const text = (buf, o, f) => hd.decoder.decode(buf.subarray(o + f.offset, o + f.offset + f.length)).replace(/\0/g, '').trim();
  const labels = new Array(L.featRec.length).fill(null), same = new Map();
  const reader = new SequentialReader(src, hd.headerLength);
  let withText = 0;
  for (let r = 1; r <= hd.numRecords; r++) {
    if (!(await reader.ensure(hd.recordLength))) break;
    const buf = reader.buf, o = reader.off;
    reader.off += hd.recordLength;
    const fi = featOf[r];
    if (fi < 0 || buf[o] === 0x2a) continue;               // Not loaded, or marked deleted.
    let t = fields.map((f) => text(buf, o, f)).filter((x) => x.length > 0).join(' ');
    if (!t) continue;
    const s = same.get(t);
    if (s) t = s; else same.set(t, t);
    labels[fi] = t;
    withText++;
  }
  L.labels = labels;
  self.postMessage({ type: 'labelBuilt', id: m.id, features: labels.length, withText, source: 'dbf', bytes: L.dbf.size, ms: performance.now() - t0 });
}

/**
 * Read a names file written by the Windows DrawMap (MainForm.Labels.vb, SaveLabelsFile): every
 * DBF record's label text, about 1 MB instead of the whole .DBF.  Returns {texts (one per
 * feature), withText}, or null when the file does not match the .DBF (record count, size) or the
 * fields, so the caller reads the .DBF instead.
 */
async function readLabelsFile(desc, numRecords, dbfSize, fields, featOf, numFeatures, magic = 'DMLABEL1') {
  try {
    const src = openSource(desc);
    const buf = await src.read(0, src.size);
    const dv = new DataView(buf), u8 = new Uint8Array(buf), utf8 = new TextDecoder('utf-8');
    if (buf.byteLength < 32 || String.fromCharCode(...u8.subarray(0, 8)) !== magic) return null;
    if (dv.getInt32(8, true) !== numRecords || dv.getFloat64(12, true) !== dbfSize) return null;
    const fl = dv.getInt32(20, true);
    let p = 24 + fl;
    if (utf8.decode(u8.subarray(24, p)) !== fields.join(',').toUpperCase()) return null;
    const numTexts = dv.getInt32(p, true), width = dv.getInt32(p + 4, true);
    p += 8;
    const list = new Array(numTexts + 1);
    list[0] = null;
    for (let k = 1; k <= numTexts; k++) {
      const n = dv.getUint16(p, true);
      list[k] = utf8.decode(u8.subarray(p + 2, p + 2 + n));
      p += 2 + n;
    }
    if (p + numRecords * width > buf.byteLength) return null;
    const texts = new Array(numFeatures).fill(null);
    let withText = 0;
    for (let r = 1; r <= numRecords; r++, p += width) {
      const fi = featOf[r];
      if (fi < 0) continue;
      const k = width === 2 ? dv.getUint16(p, true) : dv.getInt32(p, true);
      if (k > 0 && k <= numTexts) { texts[fi] = list[k]; withText++; }
    }
    return { texts, withText };
  } catch {
    return null;                                            // Unreadable: use the .DBF.
  }
}

function labelFont(dpi) {
  return `${(LABEL_POINTS * dpi) / 72}px Arial, Helvetica, sans-serif`;
}

/** The labels to draw for layer L in view v: [{text, x, y, angle (degrees), width, height}]. */
function placeLabels(L, v, dpi, measure, opts = {}) {
  const W = v.width, H = v.height, { ox, oy, kx, ky } = v;
  const pad = (4 * dpi) / 96, edge = 2, cosTurn = Math.cos((LABEL_TURN_DEG * Math.PI) / 180);
  const c = L.coords, ps = L.partStart, fp = L.featPart, fb = L.featBox, labels = L.labels;
  const sizes = new Map(), cands = [];
  for (let f = 0; f < L.featRec.length; f++) {
    const t = labels[f];
    if (!t) continue;
    if (opts.indexOnly && (!L.cls || L.cls[f] !== 1)) continue;   // ON_INDEX: index contours only.
    const b = 4 * f;
    if (ox + fb[b + 2] * kx < 0 || ox + fb[b] * kx > W || oy - fb[b + 1] * ky < 0 || oy - fb[b + 3] * ky > H) continue;
    let sz = sizes.get(t);
    if (!sz) { sz = measure(t); sizes.set(t, sz); }
    const need = sz.w + 2 * pad;
    for (let p = fp[f]; p < fp[f + 1]; p++) {
      const s = ps[p], n = ps[p + 1] - s;
      if (n < 2) continue;
      const xs = new Float64Array(n), ys = new Float64Array(n);
      for (let q = 0; q < n; q++) { xs[q] = ox + c[2 * (s + q)] * kx; ys[q] = oy - c[2 * (s + q) + 1] * ky; }
      const inside = (q) => xs[q] >= edge && xs[q] <= W - edge && ys[q] >= edge && ys[q] <= H - edge;
      let a = 0;
      while (a < n - 1) {
        // Start a run at the first piece from a with length and both ends inside.
        const dx0 = xs[a + 1] - xs[a], dy0 = ys[a + 1] - ys[a], l0 = Math.hypot(dx0, dy0);
        if (l0 <= 0 || !inside(a) || !inside(a + 1)) { a++; continue; }
        const ux = dx0 / l0, uy = dy0 / l0;
        let e = a + 1;
        while (e < n - 1 && inside(e + 1)) {
          const dx = xs[e + 1] - xs[e], dy = ys[e + 1] - ys[e], l = Math.hypot(dx, dy);
          if (l > 0 && (dx * ux + dy * uy) / l < cosTurn) break;
          e++;
        }
        const cx = xs[e] - xs[a], cy = ys[e] - ys[a], chord = Math.hypot(cx, cy);
        if (chord >= need) {
          let ang = (Math.atan2(cy, cx) * 180) / Math.PI;
          // Upright on the screen: the map image may be turned v.rot degrees clockwise (Rotate).
          let shown = ang + (v.rot || 0);
          shown = ((shown % 360) + 540) % 360 - 180;
          if (shown > 90) ang -= 180;
          else if (shown < -90) ang += 180;
          if (opts.onLine) {
            // In the line (ON_LINE, ON_INDEX): centered on the run, halfway along it.
            let length = 0;
            for (let q = a; q < e; q++) length += Math.hypot(xs[q + 1] - xs[q], ys[q + 1] - ys[q]);
            let mx = (xs[a] + xs[e]) / 2, my = (ys[a] + ys[e]) / 2, walked = 0;
            for (let q = a; q < e; q++) {
              const sl = Math.hypot(xs[q + 1] - xs[q], ys[q + 1] - ys[q]);
              if (sl > 0 && walked + sl >= length / 2) {
                const u = (length / 2 - walked) / sl;
                mx = xs[q] + u * (xs[q + 1] - xs[q]); my = ys[q] + u * (ys[q + 1] - ys[q]);
                break;
              }
              walked += sl;
            }
            cands.push({ text: t, x: mx, y: my, angle: ang, len: chord, width: sz.w, height: sz.h, f });
          } else {
            // Just above the line (beside it when steep), so the line does not run through the text.
            const off = sz.h / 2 + pad / 2, rad = (ang * Math.PI) / 180;
            cands.push({ text: t, x: (xs[a] + xs[e]) / 2 + Math.sin(rad) * off, y: (ys[a] + ys[e]) / 2 - Math.cos(rad) * off, angle: ang, len: chord, width: sz.w, height: sz.h, f });
          }
        }
        a = e;
      }
    }
  }
  // Longest runs first; ties in a fixed order so the same view always gives the same labels.
  cands.sort((p, q) => q.len - p.len || p.x - q.x || p.y - q.y);
  const placed = [], repeatPx = LABEL_REPEAT_IN * dpi;
  for (const cd of cands) {
    if (labelCorners(cd, pad).some(([x, y]) => x < 0 || y < 0 || x > W || y > H)) continue;
    const minRepeat = Math.max(repeatPx, 2 * cd.width);
    let ok = true;
    for (const o of placed) {
      if (o.text === cd.text && (o.x - cd.x) ** 2 + (o.y - cd.y) ** 2 < minRepeat * minRepeat) { ok = false; break; }
      if (labelsOverlap(cd, o, pad)) { ok = false; break; }
    }
    if (ok) placed.push({ text: cd.text, x: cd.x, y: cd.y, angle: cd.angle, width: cd.width, height: cd.height, f: cd.f });
  }
  return placed;
}

/** The corners of a label's box, grown by pad on every side. */
function labelCorners(lp, pad) {
  const a = (lp.angle * Math.PI) / 180, ux = Math.cos(a), uy = Math.sin(a);
  const hw = lp.width / 2 + pad, hh = lp.height / 2 + pad / 2;
  return [[lp.x - ux * hw + uy * hh, lp.y - uy * hw - ux * hh], [lp.x + ux * hw + uy * hh, lp.y + uy * hw - ux * hh],
    [lp.x + ux * hw - uy * hh, lp.y + uy * hw + ux * hh], [lp.x - ux * hw - uy * hh, lp.y - uy * hw + ux * hh]];
}

/** Do two labels' boxes (grown by pad) overlap?  Separating axis test on the 4 edge directions. */
function labelsOverlap(p, q, pad) {
  const reach = (p.width + q.width) / 2 + 2 * pad + (p.height + q.height) / 2;
  if ((p.x - q.x) ** 2 + (p.y - q.y) ** 2 > reach * reach) return false;     // Far apart.
  const a = labelCorners(p, pad), b = labelCorners(q, pad);
  for (const box of [a, b]) {
    for (let e = 0; e < 2; e++) {
      const ax = box[e + 1][0] - box[e][0], ay = box[e + 1][1] - box[e][1];
      let minA = Infinity, maxA = -Infinity, minB = Infinity, maxB = -Infinity;
      for (const [x, y] of a) { const d = x * ax + y * ay; minA = Math.min(minA, d); maxA = Math.max(maxA, d); }
      for (const [x, y] of b) { const d = x * ax + y * ay; minB = Math.min(minB, d); maxB = Math.max(maxB, d); }
      if (maxA < minB || maxB < minA) return false;
    }
  }
  return true;
}

/** ON_LINE / ON_INDEX: the labels of layer L in view v, placed before the layer is drawn. */
function placeLabelsFor(L, v, s) {
  const dpi = s.label.dpi, em = (LABEL_POINTS * dpi) / 72;
  const mctx = new OffscreenCanvas(8, 8).getContext('2d');
  mctx.font = labelFont(dpi);
  return placeLabels(L, v, dpi, (t) => ({ w: mctx.measureText(t).width, h: em }), { onLine: true, indexOnly: !!s.label.indexOnly });
}

/** Clip ctx to the map outside the labels' boxes, so the lines are left out under them (ctx.restore() ends it). */
function clipLabelGaps(ctx, placed, v, dpi) {
  const gap = (1.5 * dpi) / 96;              // Room between the text and the ends of the line.
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, v.width, v.height);
  for (const lp of placed) {
    const c = labelCorners(lp, gap);
    ctx.moveTo(c[0][0], c[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(c[i][0], c[i][1]);
    ctx.closePath();
  }
  ctx.clip('evenodd');
}

function drawLabels(mapCtx, L, v, dpi, placedAhead = null, s = null) {
  // On their own transparent layer: text drawn straight onto the opaque map image gets the
  // browser's color-fringed (LCD) smoothing, which shows black letters with blue and orange edges.
  const layer = new OffscreenCanvas(v.width, v.height);
  const ctx = layer.getContext('2d');
  const em = (LABEL_POINTS * dpi) / 72;
  ctx.font = labelFont(dpi);
  const onLine = !!(s && s.label && s.label.onLine);
  const placed = placedAhead || placeLabels(L, v, dpi, (t) => ({ w: ctx.measureText(t).width, h: em }));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = (3 * dpi) / 96;
  ctx.strokeStyle = 'rgb(255,255,255)';
  ctx.fillStyle = 'rgb(0,0,0)';
  for (const lp of placed) {
    ctx.save();
    ctx.translate(lp.x, lp.y);
    ctx.rotate((lp.angle * Math.PI) / 180);
    if (onLine) {
      // In the line: the line's own color (the index color for index contours), no halo.
      const c = L.cls ? L.cls[lp.f] : 0;
      const rgb = c > 0 && L.rangeColors[c - 1] ? L.rangeColors[c - 1] : s.color;
      ctx.fillStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    } else ctx.strokeText(lp.text, 0, 0);
    ctx.fillText(lp.text, 0, 0);
    ctx.restore();
  }
  if (placed.length) mapCtx.drawImage(layer, 0, 0);
}

/** Test mode: a hash of layer m.layerIndex's label texts (one per feature), to compare sources without listing them. */
function labelHash(m) {
  let h = 2166136261, n = 0;
  for (const t of layers[m.layerIndex].labels || []) {
    const s = t === null ? '\u0000' : t + '\u0001';
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    if (t !== null) n++;
  }
  self.postMessage({ type: 'labelHashResult', id: m.id, hash: h, withText: n });
}

/**
 * Test mode: place the labels of layer m.layerIndex in m.n views just inside m.scale feet to the inch, each
 * centered on a line spread through the layer.  Counts and timings only (no texts).
 */
function labelTest(m) {
  const L = layers[m.layerIndex], dpi = 96, W = 1600, H = 1000, pad = (4 * dpi) / 96;
  const canvas = new OffscreenCanvas(8, 8), ctx = canvas.getContext('2d');
  ctx.font = labelFont(dpi);
  const em = (LABEL_POINTS * dpi) / 72, measure = (t) => ({ w: ctx.measureText(t).width, h: em });
  const out = { views: 0, placed: 0, minPerView: Infinity, maxPerView: 0, emptyViews: 0, overlaps: 0, repeatsTooClose: 0, outside: 0, maxPlaceMs: 0 };
  const step = Math.max(1, Math.floor(L.featRec.length / m.n));
  for (let f = 0; f < L.featRec.length && out.views < m.n; f += step) {
    const b = 4 * f, lon = (L.featBox[b] + L.featBox[b + 2]) / 2, lat = (L.featBox[b + 1] + L.featBox[b + 3]) / 2;
    const ky = METERS_PER_DEGREE / ((0.999 * m.scale * 0.3048) / dpi), kx = ky * Math.cos((lat * Math.PI) / 180);
    const v = { kx, ky, ox: W / 2 - lon * kx, oy: H / 2 + lat * ky, width: W, height: H };
    const t0 = performance.now();
    const placed = placeLabels(L, v, dpi, measure);
    out.maxPlaceMs = Math.max(out.maxPlaceMs, Math.round(performance.now() - t0));
    out.views++;
    out.placed += placed.length;
    if (placed.length === 0) out.emptyViews++;
    out.minPerView = Math.min(out.minPerView, placed.length);
    out.maxPerView = Math.max(out.maxPerView, placed.length);
    for (let i = 0; i < placed.length; i++) {
      if (labelCorners(placed[i], pad).some(([x, y]) => x < 0 || y < 0 || x > W || y > H)) out.outside++;
      for (let j = i + 1; j < placed.length; j++) {
        if (labelsOverlap(placed[i], placed[j], pad)) out.overlaps++;
        if (placed[i].text === placed[j].text) {
          const r = Math.max(LABEL_REPEAT_IN * dpi, 2 * placed[i].width);
          if ((placed[i].x - placed[j].x) ** 2 + (placed[i].y - placed[j].y) ** 2 < r * r - 0.001) out.repeatsTooClose++;
        }
      }
    }
  }
  out.avgPerView = out.views ? Math.round((10 * out.placed) / out.views) / 10 : 0;
  out.pass = out.views > 0 && out.placed > 0 && out.overlaps === 0 && out.repeatsTooClose === 0 && out.outside === 0;
  self.postMessage({ type: 'labelTestResult', id: m.id, result: out });
}

/**
 * Polygon fill (FILL_COLOR, FILL_OPACITY).  Each feature's rings make one path filled with the
 * even-odd rule, so holes (and islands in them) come out right.  Rings reaching far outside the
 * image are clipped to a rectangle just outside it (Sutherland-Hodgman), as on the desktop.
 */
function fillPolygons(ctx, L, v, color, opacity) {
  const style = (c) => `rgba(${c[0]},${c[1]},${c[2]},${opacity})`;
  if (color) ctx.fillStyle = style(color);
  const styles = L.cls ? [color && style(color), ...L.rangeColors.map(style)] : null;   // COLOR_FIELD: none, then each range or value.
  const W = v.width, H = v.height, M = 1000;
  const rect = [-M, -M, W + M, H + M];
  const { ox, oy, kx, ky } = v;
  const c = L.coords, ps = L.partStart, fp = L.featPart, fb = L.featBox;
  for (let f = 0; f < L.featRec.length; f++) {
    const b = 4 * f;
    if (ox + fb[b + 2] * kx < 0 || ox + fb[b] * kx > W || oy - fb[b + 1] * ky < 0 || oy - fb[b + 3] * ky > H) continue;
    if (styles && !styles[L.cls[f]]) continue;              // No fill for the others.
    let any = false;
    ctx.beginPath();
    for (let p = fp[f]; p < fp[f + 1]; p++) {
      const s = ps[p], e = ps[p + 1];
      if (e - s < 3) continue;
      let ring = [], inside = true;
      for (let i = s; i < e; i++) {
        const x = ox + c[2 * i] * kx, y = oy - c[2 * i + 1] * ky;
        const n = ring.length;
        if (n > 0 && i < e - 1 && Math.abs(x - ring[n - 2]) < 0.5 && Math.abs(y - ring[n - 1]) < 0.5) continue;
        ring.push(x, y);
        if (x < rect[0] || x > rect[2] || y < rect[1] || y > rect[3]) inside = false;
      }
      if (!inside) ring = clipRing(ring, rect);
      if (ring.length < 6) continue;
      ctx.moveTo(ring[0], ring[1]);
      for (let i = 2; i < ring.length; i += 2) ctx.lineTo(ring[i], ring[i + 1]);
      ctx.closePath();
      any = true;
    }
    if (any && styles) ctx.fillStyle = styles[L.cls[f]];
    if (any) ctx.fill('evenodd');
  }
}

/** Sutherland-Hodgman clipping of a closed ring [x0, y0, x1, y1, ...] to [minX, minY, maxX, maxY]. */
function clipRing(ring, [minX, minY, maxX, maxY]) {
  let pts = ring;
  for (let edge = 0; edge < 4 && pts.length > 0; edge++) {
    const inside = (x, y) => (edge === 0 ? x >= minX : edge === 1 ? x <= maxX : edge === 2 ? y >= minY : y <= maxY);
    const cross = (ax, ay, bx, by) => {
      const t = edge === 0 ? (minX - ax) / (bx - ax) : edge === 1 ? (maxX - ax) / (bx - ax)
        : edge === 2 ? (minY - ay) / (by - ay) : (maxY - ay) / (by - ay);
      return [ax + t * (bx - ax), ay + t * (by - ay)];
    };
    const out = [];
    let px = pts[pts.length - 2], py = pts[pts.length - 1], pIn = inside(px, py);
    for (let i = 0; i < pts.length; i += 2) {
      const x = pts[i], y = pts[i + 1], cIn = inside(x, y);
      if (cIn) {
        if (!pIn) out.push(...cross(px, py, x, y));
        out.push(x, y);
      } else if (pIn) {
        out.push(...cross(px, py, x, y));
      }
      px = x; py = y; pIn = cIn;
    }
    pts = out;
  }
  return pts;
}

/**
 * Lines and polygon outlines.  A feature whose extent is off the image is skipped without
 * projecting its vertices; a vertex less than 0.5 pixel from the last one kept is dropped; parts
 * reaching far outside the image are clipped segment by segment (huge coordinates upset canvas).
 */
let scratch = new Float64Array(4096);
function drawLines(ctx, L, v, width, color, from = -1, to = 0, order = null) {   // from, to: only these places of L.drawOrder (or of order).
  ctx.strokeStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'butt';
  const W = v.width, H = v.height, pad = width + 2, M = 1000;
  const vminX = -M, vminY = -M, vmaxX = W + M, vmaxY = H + M;
  const { ox, oy, kx, ky } = v;
  const c = L.coords, ps = L.partStart, fp = L.featPart, fb = L.featBox;
  const nFeat = from < 0 ? L.featRec.length : to - from;
  let segs = 0;
  ctx.beginPath();
  for (let q = 0; q < nFeat; q++) {
    const f = from < 0 ? q : (order || L.drawOrder)[from + q];
    const b = 4 * f;
    if (ox + fb[b + 2] * kx < -pad || ox + fb[b] * kx > W + pad || oy - fb[b + 1] * ky < -pad || oy - fb[b + 3] * ky > H + pad) continue;
    for (let p = fp[f]; p < fp[f + 1]; p++) {
      const s = ps[p], e = ps[p + 1];
      if (e - s < 2) continue;
      if (scratch.length < 2 * (e - s)) scratch = new Float64Array(4 * (e - s));
      let n = 0, inside = true;
      let pminX = Infinity, pminY = Infinity, pmaxX = -Infinity, pmaxY = -Infinity;
      for (let i = s; i < e; i++) {
        const x = ox + c[2 * i] * kx, y = oy - c[2 * i + 1] * ky;
        if (n > 0 && i < e - 1 && Math.abs(x - scratch[2 * n - 2]) < 0.5 && Math.abs(y - scratch[2 * n - 1]) < 0.5) continue;
        scratch[2 * n] = x; scratch[2 * n + 1] = y; n++;
        if (x < pminX) pminX = x;
        if (x > pmaxX) pmaxX = x;
        if (y < pminY) pminY = y;
        if (y > pmaxY) pmaxY = y;
        if (x < vminX || x > vmaxX || y < vminY || y > vmaxY) inside = false;
      }
      if (pmaxX < -pad || pminX > W + pad || pmaxY < -pad || pminY > H + pad) continue;
      if (inside) {
        ctx.moveTo(scratch[0], scratch[1]);
        for (let i = 1; i < n; i++) ctx.lineTo(scratch[2 * i], scratch[2 * i + 1]);
        segs += n;
      } else {
        let penX = NaN, penY = NaN;
        for (let i = 0; i < n - 1; i++) {
          const seg = clip(scratch[2 * i], scratch[2 * i + 1], scratch[2 * i + 2], scratch[2 * i + 3], vminX, vminY, vmaxX, vmaxY);
          if (!seg) continue;
          if (seg[0] !== penX || seg[1] !== penY) ctx.moveTo(seg[0], seg[1]);
          ctx.lineTo(seg[2], seg[3]);
          penX = seg[2]; penY = seg[3];
          segs++;
        }
      }
      if (segs > 50000) { ctx.stroke(); ctx.beginPath(); segs = 0; }
    }
  }
  ctx.stroke();
}

/** Liang-Barsky clipping of a segment to a rectangle: [x0, y0, x1, y1] or null. */
function clip(x0, y0, x1, y1, minX, minY, maxX, maxY) {
  const dx = x1 - x0, dy = y1 - y0;
  let t0 = 0, t1 = 1;
  const pq = [[-dx, x0 - minX], [dx, maxX - x0], [-dy, y0 - minY], [dy, maxY - y0]];
  for (const [p, q] of pq) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const t = q / p;
      if (p < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

/** One point symbol of size pixels centered on (x, y). */
function drawSymbol(ctx, shape, x, y, size) {
  const h = size / 2;
  ctx.beginPath();
  switch (shape) {
    case 'SQUARE': ctx.fillRect(x - h, y - h, size, size); return;
    case 'TRIANGLE': ctx.moveTo(x, y - h); ctx.lineTo(x + h, y + h); ctx.lineTo(x - h, y + h); ctx.closePath(); ctx.fill(); return;
    case 'DIAMOND': ctx.moveTo(x, y - h); ctx.lineTo(x + h, y); ctx.lineTo(x, y + h); ctx.lineTo(x - h, y); ctx.closePath(); ctx.fill(); return;
    case 'CROSS':
      ctx.lineWidth = Math.max(2, size / 5);
      ctx.moveTo(x - h, y); ctx.lineTo(x + h, y); ctx.moveTo(x, y - h); ctx.lineTo(x, y + h); ctx.stroke(); return;
    case 'STAR':                           // Five points, one straight up; the inner corners are at 0.4 of the radius.
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? h * 0.4 : h, a = (i * 36 - 90) * Math.PI / 180;
        ctx.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
      }
      ctx.closePath(); ctx.fill(); return;
    default: ctx.ellipse(x, y, h, h, 0, 0, 2 * Math.PI); ctx.fill();
  }
}

/**
 * Draw a point layer quickly: the symbol is drawn once (anti-aliased) at each of 4 x 4 sub-pixel
 * offsets; every point then copies the matching image into the pixels with alpha blending.
 * Points on the same 1/4-pixel position as one already drawn are skipped.
 */
function stampPoints(ctx, L, v, dot, color, shape) {
  const w = v.width, h = v.height;
  const spriteSize = Math.ceil(dot) + 4, half = spriteSize >> 1, n = spriteSize * spriteSize;
  const alpha = [];
  const sc = new OffscreenCanvas(spriteSize, spriteSize);
  const sctx = sc.getContext('2d', { willReadFrequently: true });
  sctx.fillStyle = '#000';
  sctx.strokeStyle = '#000';
  for (let sy = 0; sy < SUB; sy++) {
    for (let sx = 0; sx < SUB; sx++) {
      sctx.clearRect(0, 0, spriteSize, spriteSize);
      drawSymbol(sctx, shape, half + sx / SUB, half + sy / SUB, dot);
      const d = sctx.getImageData(0, 0, spriteSize, spriteSize).data;
      const a = new Uint8Array(n);
      for (let i = 0; i < n; i++) a[i] = d[4 * i + 3];
      alpha.push(a);
    }
  }

  const img = ctx.getImageData(0, 0, w, h);
  const px = new Uint32Array(img.data.buffer);      // 0xAABBGGRR (little-endian).
  let cr = color[0], cg = color[1], cb = color[2];
  let solid = (0xff000000 | (cb << 16) | (cg << 8) | cr) >>> 0;
  const kx = v.kx * SUB, ky = v.ky * SUB, ox = v.ox * SUB, oy = v.oy * SUB;
  const lim = (half + 1) * SUB;
  const gridW = w * SUB + 2 * lim + 1, gridH = h * SUB + 2 * lim + 1;
  const done = new Uint8Array(Math.ceil(gridW * gridH / 8));
  const xy = L.xy, count = xy.length / 2;
  const maxQx = w * SUB + lim, maxQy = h * SUB + lim;

  const order = L.drawOrder;
  let shownClass = -1;
  for (let p = 0; p < count; p++) {
    const i = order ? order[p] : p;
    if (order && L.cls[i] !== shownClass) {                 // COLOR_FIELD: the next range or value, drawn over the ones before it.
      shownClass = L.cls[i];
      [cr, cg, cb] = shownClass === 0 ? color : L.rangeColors[shownClass - 1];
      solid = (0xff000000 | (cb << 16) | (cg << 8) | cr) >>> 0;
      done.fill(0);
    }
    const qx = ox + xy[2 * i] * kx, qy = oy - xy[2 * i + 1] * ky;
    if (!(qx >= -lim && qy >= -lim && qx < maxQx && qy < maxQy)) continue;
    const ix = Math.round(qx), iy = Math.round(qy);
    const cell = (iy + lim) * gridW + (ix + lim);
    const bit = 1 << (cell & 7), byte = cell >> 3;
    if (done[byte] & bit) continue;
    done[byte] |= bit;

    const pxX = Math.floor(ix / SUB), pxY = Math.floor(iy / SUB);
    const a = alpha[(iy - pxY * SUB) * SUB + (ix - pxX * SUB)];
    const x0 = pxX - half, y0 = pxY - half;
    for (let sy = 0; sy < spriteSize; sy++) {
      const y = y0 + sy;
      if (y < 0 || y >= h) continue;
      const row = y * w, srow = sy * spriteSize;
      for (let sx = 0; sx < spriteSize; sx++) {
        const al = a[srow + sx];
        if (al === 0) continue;
        const x = x0 + sx;
        if (x < 0 || x >= w) continue;
        const idx = row + x;
        if (al === 255) {
          px[idx] = solid;
        } else {
          const d = px[idx], inv = 255 - al;
          const r = ((cr * al + (d & 0xff) * inv + 127) / 255) | 0;
          const g = ((cg * al + ((d >>> 8) & 0xff) * inv + 127) / 255) | 0;
          const b = ((cb * al + ((d >>> 16) & 0xff) * inv + 127) / 255) | 0;
          px[idx] = (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

// ======================================================================================
// nearest (ID button)
// The feature drawn nearest the screen position, over all layers, among features visible in
// the panel.  The distance is measured to the edge of the symbol or line, so a click on a point
// drawn on top of a line selects the point; ties go to the layer drawn on top.  A click inside a
// polygon counts as insidePx from it, so a point or line closer than that still wins; inside
// several polygons, the smallest one wins (as DrawMapPC2's NearestFeature).
function nearest(m) {
  self.postMessage({ type: 'nearestResult', id: m.id, result: findNearest(m.view, m.x, m.y, m.halves, m.preferPx || 0, m.hidden, m.insidePx || 0) });
}

/** True if a candidate (distance d, inside, area) beats best: a tie goes to the polygon the click is
 *  inside, then to the smaller polygon, then to the one found first. */
function beatsBest(best, d, inside, area) {
  if (!best || d < best.distance - 1e-6) return true;
  if (d > best.distance + 1e-6) return false;
  if (inside && !best.inside) return true;
  return inside && best.inside && area < best.area;
}

function findNearest(v, x, y, halves, preferPx, hidden, insidePx, reachPx = Infinity) {      // reachPx: features farther than this are not looked at.
  const W = v.width, H = v.height;
  let best = null;
  for (const k of pickOrder.length === layers.length ? pickOrder : layers.keys()) {
    if (hidden && hidden[k]) continue;                        // Turned off in the legend.
    const L = layers[k], half = halves[k];
    if (L.isLine) {
      const c = L.coords, ps = L.partStart, fp = L.featPart, fb = L.featBox;
      for (let f = 0; f < L.featRec.length; f++) {
        const b = 4 * f;
        if (v.ox + fb[b + 2] * v.kx < 0 || v.ox + fb[b] * v.kx > W || v.oy - fb[b + 1] * v.ky < 0 || v.oy - fb[b + 3] * v.ky > H) continue;
        const reach = reachPx + half;
        if (v.ox + fb[b + 2] * v.kx < x - reach || v.ox + fb[b] * v.kx > x + reach || v.oy - fb[b + 1] * v.ky < y - reach || v.oy - fb[b + 3] * v.ky > y + reach) continue;
        let bestV = -1, bestVd2 = Infinity, segD = Infinity;
        let spotX = 0, spotY = 0;                     // The place on the line nearest the click.
        let inside = false;                           // Polygons: even-odd count of the rings around the click.
        for (let p = fp[f]; p < fp[f + 1]; p++) {
          let prevX = 0, prevY = 0;
          for (let i = ps[p]; i < ps[p + 1]; i++) {
            const sx = v.ox + c[2 * i] * v.kx, sy = v.oy - c[2 * i + 1] * v.ky;
            if (insidePx > 0 && L.isPolygon && i > ps[p] && (prevY > y) !== (sy > y) && x < prevX + (y - prevY) * (sx - prevX) / (sy - prevY)) inside = !inside;
            const d2 = (sx - x) ** 2 + (sy - y) ** 2;
            if (d2 < bestVd2) { bestVd2 = d2; bestV = i; }
            if (i > ps[p]) {
              const [nx, ny] = nearestOnSegment(x, y, prevX, prevY, sx, sy);
              const sd = Math.hypot(nx - x, ny - y);
              if (sd < segD) { segD = sd; spotX = nx; spotY = ny; }
            }
            prevX = sx; prevY = sy;
          }
          if (ps[p + 1] - ps[p] === 1 && Math.sqrt(bestVd2) < segD) {
            segD = Math.sqrt(bestVd2);
            spotX = v.ox + c[2 * bestV] * v.kx; spotY = v.oy - c[2 * bestV + 1] * v.ky;
          }
        }
        let d = Math.max(0, segD - half), area = 0;
        if (inside) {
          d = Math.min(d, insidePx);
          area = Math.abs((fb[b + 2] - fb[b]) * v.kx * (fb[b + 3] - fb[b + 1]) * v.ky);
        }
        if (beatsBest(best, d, inside, area)) {
          best = { layerIndex: k, featureIndex: f, record: L.featRec[f], lon: c[2 * bestV], lat: c[2 * bestV + 1], distance: d, spotX, spotY, inside, area };
        }
      }
    } else {
      const xy = L.xy;
      for (let i = 0; i < L.rec.length; i++) {
        const sx = v.ox + xy[2 * i] * v.kx, sy = v.oy - xy[2 * i + 1] * v.ky;
        if (sx < 0 || sy < 0 || sx > W || sy > H) continue;
        const d = Math.max(0, Math.sqrt((sx - x) ** 2 + (sy - y) ** 2) - half);
        if (beatsBest(best, d, false, 0)) {
          best = { layerIndex: k, record: L.rec[i], lon: xy[2 * i], lat: xy[2 * i + 1], distance: d };
        }
      }
    }
  }
  if (best && best.featureIndex !== undefined && preferPx > 0 && !best.inside) {   // Not for a polygon clicked inside: its spot is on the edge.
    // A point feature (e.g. a road intersection) within preferPx of the place on the street
    // nearest the click is shown instead of the street.
    const pt = pointNearSpot(v, best.spotX, best.spotY, preferPx, hidden);
    if (pt) return pt;
  }
  if (best && best.featureIndex !== undefined) {
    // The whole feature, for the highlight: an array of parts, each [lon, lat, lon, lat, ...].
    const L = layers[best.layerIndex];
    best.parts = [];
    for (let p = L.featPart[best.featureIndex]; p < L.featPart[best.featureIndex + 1]; p++) {
      best.parts.push(L.coords.slice(2 * L.partStart[p], 2 * L.partStart[p + 1]));
    }
  }
  return best;
}

function pointNearSpot(v, x, y, maxPx, hidden) {
  let best = null;
  for (let k = 0; k < layers.length; k++) {
    const L = layers[k];
    if (L.isLine || (hidden && hidden[k])) continue;
    const xy = L.xy;
    for (let i = 0; i < L.rec.length; i++) {
      const d = Math.hypot(v.ox + xy[2 * i] * v.kx - x, v.oy - xy[2 * i + 1] * v.ky - y);
      if (d <= maxPx && (!best || d < best.distance)) {
        best = { layerIndex: k, record: L.rec[i], lon: xy[2 * i], lat: xy[2 * i + 1], distance: d };
      }
    }
  }
  return best;
}

function nearestOnSegment(x, y, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
  return [ax + t * dx, ay + t * dy];
}

// ======================================================================================
// record (ID button): one DBF record as [{name, value}].
async function record(m) {
  self.postMessage({ type: 'recordResult', id: m.id, ...await readRecord(m) });
}

/** One DBF record: {fields: [{name, value}], deleted, numRecords}. */
async function readRecord(m) {
  const L = layers[m.layerIndex];
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  if (m.record < 1 || m.record > hd.numRecords) {
    throw new Error(`Record ${m.record} is not in the .DBF file (it has ${hd.numRecords} records).`);
  }
  const start = hd.headerLength + (m.record - 1) * hd.recordLength;
  const bytes = new Uint8Array(await src.read(start, start + hd.recordLength));
  const fields = hd.fields.map((f) => ({
    name: f.name,
    value: hd.decoder.decode(bytes.subarray(f.offset, f.offset + f.length)).replace(/\0/g, '').trim(),
  }));
  return { fields, deleted: bytes[0] === 0x2a, numRecords: hd.numRecords };
}

// ======================================================================================
// mapTip (LAYERn_MAPTIP): the feature nearest the mouse, within tolPx of its symbol or line, among
// the layers in m.tips (MAPTIP layers that are shown and switched on), and its MapTip text: the
// MAPTIP fields of its DBF record, read when the mouse first comes near it (one record, not the
// whole .DBF) and kept.  Nearest feature wins; on a tie the layer drawn on top (as findNearest).
const mapTipTexts = new Map();   // `${layerIndex}:${record}` -> text, or '' (nothing to show)
const MAPTIP_CACHE_MAX = 20000;

async function mapTip(m) {
  const hidden = layers.map((_, k) => !m.tips[k]);
  const best = findNearest(m.view, m.x, m.y, m.halves, 0, hidden, m.tolPx, m.tolPx);      // Inside a polygon counts too; a line or point within reach wins.
  if (!best || best.distance > m.tolPx) {
    self.postMessage({ type: 'mapTipResult', id: m.id, result: null });
    return;
  }
  const v = m.view, k = best.layerIndex;
  const anchor = best.featureIndex !== undefined
    ? (Math.hypot(best.spotX - m.x, best.spotY - m.y) > m.tolPx + m.halves[k] ? { x: m.x, y: m.y } : { x: best.spotX, y: best.spotY })      // Well inside a polygon: at the mouse.
    : { x: v.ox + best.lon * v.kx, y: v.oy - best.lat * v.ky };
  const key = `${k}:${best.record}`;
  let text = mapTipTexts.get(key);
  if (text === undefined) {
    text = await mapTipText(k, best.record, m.tips[k]);
    if (mapTipTexts.size >= MAPTIP_CACHE_MAX) mapTipTexts.clear();
    mapTipTexts.set(key, text);
  }
  self.postMessage({ type: 'mapTipResult', id: m.id, result: text ? { text, layerIndex: k, record: best.record, x: anchor.x, y: anchor.y } : null });
}

/** The MapTip text of one record: the fields side by side ("RD1: MAIN ST, RD2: ELM ST" or "MAIN ST ELM ST"). */
async function mapTipText(k, rec, tip) {
  const L = layers[k];
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  const fields = tip.fields.map((name) => {
    const f = hd.fields.find((x) => x.name.toUpperCase() === name.toUpperCase());
    if (!f) throw new Error(`${L.displayName}: the .DBF file has no field "${name}" (${L.name}_MAPTIP).`);
    return { name, f };
  });
  if (rec < 1 || rec > hd.numRecords) return '';
  const start = hd.headerLength + (rec - 1) * hd.recordLength;
  const bytes = new Uint8Array(await src.read(start, start + hd.recordLength));
  if (bytes[0] === 0x2a) return '';                          // Marked deleted.
  const fieldValue = (f) => hd.decoder.decode(bytes.subarray(f.offset, f.offset + f.length)).replace(/\0/g, '').trim();
  if (tip.format) {                                          // MAPTIP_FORMAT: its own wording ("{RD1} & {RD2}").
    return applyFormat(tip.format, (name) => { const x = fields.find((y) => y.name.toUpperCase() === name.toUpperCase()); return x ? fieldValue(x.f) : ''; });
  }
  const parts = [];
  for (const { name, f } of fields) {
    const value = hd.decoder.decode(bytes.subarray(f.offset, f.offset + f.length)).replace(/\0/g, '').trim();
    if (tip.fieldNames) parts.push(`${name}: ${value}`);
    else if (value.length > 0) parts.push(value);           // Values only: empty ones are left out.
  }
  return parts.join(tip.comma ? ', ' : ' ');
}

async function readDbfHeader(src, cpgDesc) {
  const first = new DataView(await src.read(0, 32));
  const numRecords = first.getUint32(4, true);
  const headerLength = first.getUint16(8, true);
  const recordLength = first.getUint16(10, true);
  const ldid = first.getUint8(29);
  const raw = new Uint8Array(await src.read(32, headerLength));
  const ascii = new TextDecoder('windows-1252');
  const fields = [];
  let offset = 1;                                       // Byte 0 of a record is the deleted flag.
  for (let p = 0; p + 32 <= raw.length && raw[p] !== 0x0d; p += 32) {
    let end = p;
    while (end < p + 11 && raw[end] !== 0) end++;
    const length = raw[p + 16];
    fields.push({ name: ascii.decode(raw.subarray(p, end)).trim(), type: String.fromCharCode(raw[p + 11]), length, offset });
    offset += length;
  }
  // Text encoding: the .CPG file if there is one, else the DBF language driver, else Windows-1252.
  let enc = 'windows-1252';
  const cpg = (await readAllText(cpgDesc)).trim().toUpperCase();
  if (/UTF-?8/.test(cpg) || ldid === 0x00 && cpg === 'UTF8') enc = 'utf-8';
  else if (/^(\d{3,5})$/.test(cpg)) enc = 'windows-' + cpg;
  else if (cpg.length > 0) enc = cpg.toLowerCase();
  let decoder;
  try { decoder = new TextDecoder(enc); } catch { decoder = new TextDecoder('windows-1252'); }
  return { numRecords, headerLength, recordLength, fields, decoder };
}

// ======================================================================================
// Lookups (LAYERn_LOOKUP_FIELDS): an index of a layer's features by the values of its lookup
// fields (for example StreetName and LCity, or RD1, RD2 and TOWN).  Each different combination
// of values is one entry, with the features that have it.  The LOOKUP_SEARCH fields (a subset of
// the lookup fields) are the ones searched.  Only loaded features (inside the search box) count.
const lookups = new Map();  // layerIndex -> {fields: [names], entries: [{values, search: [upper], sortKey, feats}]}
const LOOKUP_MAX_ROWS = 2500;

async function lookupBuild(m) {
  const t0 = performance.now();
  lookups.delete(m.layerIndex);
  const L = layers[m.layerIndex];
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  const fieldOf = (name, key) => {
    const f = hd.fields.find((x) => x.name.toUpperCase() === name.toUpperCase());
    if (!f) throw new Error(`${L.displayName}: the .DBF file has no field "${name}" (${L.name}_${key}).`);
    return f;
  };
  const fs = m.fields.map((name) => fieldOf(name, 'LOOKUP_FIELDS'));
  const searchAt = m.searchFields.map((name) => {
    const i = fs.findIndex((f) => f.name.toUpperCase() === name.toUpperCase());
    if (i < 0) throw new Error(`${L.name}_LOOKUP_SEARCH field "${name}" must also be in ${L.name}_LOOKUP_FIELDS.`);
    return i;
  });
  const sortAt = (m.sortFields || []).map((name) => fs.findIndex((f) => f.name.toUpperCase() === name.toUpperCase())).filter((i) => i >= 0);
  // LOOKUP_SUFFIX: searched together with the first search field ("MAIN" + "ST" = "MAIN ST").
  const suffixAt = m.suffixField ? fs.findIndex((f) => f.name.toUpperCase() === m.suffixField.toUpperCase()) : -1;
  const searchValue = (values, i, k) => (k === 0 && suffixAt >= 0 && values[suffixAt]
    ? values[i] + ' ' + values[suffixAt] : values[i]).toUpperCase();

  // DBF record number -> loaded feature (-1 if the feature was not loaded).
  const recs = L.isLine ? L.featRec : L.rec;
  const featOf = new Int32Array(hd.numRecords + 1).fill(-1);
  for (let i = 0; i < recs.length; i++) if (recs[i] <= hd.numRecords) featOf[recs[i]] = i;

  const byKey = new Map(), entries = [];
  const reader = new SequentialReader(src, hd.headerLength);
  let indexed = 0, nextReport = 0;
  for (let r = 1; r <= hd.numRecords; r++) {
    if (!(await reader.ensure(hd.recordLength))) break;
    const buf = reader.buf, o = reader.off;
    reader.off += hd.recordLength;
    const p = Math.floor(100 * r / hd.numRecords);
    if (p >= nextReport) { self.postMessage({ type: 'progress', percent: p }); nextReport = p + 2; }
    const fi = featOf[r];
    if (fi < 0 || buf[o] === 0x2a) continue;               // Not loaded, or marked deleted.
    const values = fs.map((f) => hd.decoder.decode(buf.subarray(o + f.offset, o + f.offset + f.length)).replace(/\0/g, '').trim());
    if (searchAt.every((i) => values[i].length === 0)) continue;
    const key = values.join('\t').toUpperCase();
    let e = byKey.get(key);
    if (!e) {
      // LOOKUP_SORT fields first (e.g. TOWN), then all the fields; \0 sorts before any letter.
      const sortKey = sortAt.length > 0 ? sortAt.map((i) => values[i].toUpperCase()).join('\0') + '\0\0' + key : key;
      e = { values, search: searchAt.map((i, k) => searchValue(values, i, k)), sortKey, feats: [] };
      byKey.set(key, e);
      entries.push(e);
    }
    e.feats.push(fi);
    indexed++;
  }
  entries.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0));
  const searchNames = searchAt.map((i, k) => (k === 0 && suffixAt >= 0 ? `${fs[i].name} ${fs[suffixAt].name}` : fs[i].name));
  lookups.set(m.layerIndex, { fields: fs.map((f) => f.name), searchFields: searchNames, sorted: sortAt.length > 0, entries });
  self.postMessage({
    type: 'lookupBuilt', id: m.id, fields: fs.map((f) => f.name), entries: entries.length, features: indexed,
    ms: performance.now() - t0,
  });
}

/**
 * Entries whose search fields contain the text (case ignored); those where one starts with it
 * first, unless LOOKUP_SORT is given (then all in that order, e.g. by town).  Text with "&" (two
 * names, e.g. "MAIN ST & ELM") needs one name in one search field and the other in another, in
 * either order.
 */
function lookupFind(m) {
  const lk = lookups.get(m.layerIndex);
  if (!lk) throw new Error('The lookup index is not built.');
  const terms = m.text.split('&').map((s) => s.trim().toUpperCase()).filter((s) => s.length > 0);
  const starts = [], contains = [];
  lk.entries.forEach((e, i) => {
    const rank = matchRank(e.search, terms);
    if (rank === 0 && !lk.sorted) starts.push(i); else if (rank >= 0) contains.push(i);
  });
  const all = starts.concat(contains);
  const rows = all.slice(0, LOOKUP_MAX_ROWS).map((i) => ({
    index: i, values: lk.entries[i].values, count: lk.entries[i].feats.length,
  }));
  self.postMessage({ type: 'lookupFound', id: m.id, fields: lk.fields, searchFields: lk.searchFields, rows, total: all.length });
}

/** 0 = a search field starts with the (first) term, 1 = contained, -1 = no match. */
function matchRank(search, terms) {
  if (terms.length === 0) return -1;
  if (terms.length === 1 || search.length < 2) {
    // One name (with a single search field, "&" is taken as part of the name).
    const q = terms.join(' & ');
    let best = -1;
    for (const s of search) {
      const at = s.indexOf(q);
      if (at === 0) return 0;
      if (at > 0) best = 1;
    }
    return best;
  }
  // Two names: one in each of two different search fields.
  let best = -1;
  for (let i = 0; i < search.length; i++) {
    const a = search[i].indexOf(terms[0]);
    if (a < 0) continue;
    for (let j = 0; j < search.length; j++) {
      if (j === i || search[j].indexOf(terms[1]) < 0) continue;
      const rank = a === 0 && search[j].indexOf(terms[1]) === 0 ? 0 : 1;
      if (rank === 0) return 0;
      best = 1;
    }
  }
  return best;
}

/** The features of one entry, for the highlight, and their Lat/Lon bounds. */
function lookupFeatures(m) {
  const lk = lookups.get(m.layerIndex);
  const e = lk.entries[m.index];
  const L = layers[m.layerIndex];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const features = [];
  for (const f of e.feats) {
    if (L.isLine) {
      const b = 4 * f;
      minX = Math.min(minX, L.featBox[b]); minY = Math.min(minY, L.featBox[b + 1]);
      maxX = Math.max(maxX, L.featBox[b + 2]); maxY = Math.max(maxY, L.featBox[b + 3]);
      const parts = [];
      for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) parts.push(L.coords.slice(2 * L.partStart[p], 2 * L.partStart[p + 1]));
      features.push({ parts });
    } else {
      const lon = L.xy[2 * f], lat = L.xy[2 * f + 1];
      minX = Math.min(minX, lon); minY = Math.min(minY, lat); maxX = Math.max(maxX, lon); maxY = Math.max(maxY, lat);
      features.push({ lon, lat });
    }
  }
  self.postMessage({
    type: 'lookupFeaturesResult', id: m.id, layerIndex: m.layerIndex, isLine: L.isLine, features,
    bounds: { minX, minY, maxX, maxY }, values: e.values,
  });
}

// ======================================================================================
// Find Address (LAYERn_ADDRESS_RANGES): each loaded line has a street name, a town and a range
// of house numbers on each side.  "25 MAIN ST, AUGUSTA" finds the segments of the streets whose
// name matches with 25 in a range (odd and even numbers on their own side when the range ends
// are both odd or both even), and the dot is put at 25's share of the way along the segment.
const addresses = new Map();   // layerIndex -> {feats, street, town, nums, streets, towns}
let addressHits = [];           // Matches of the last addressFind, for addressPoint.
const ADDRESS_MAX_ROWS = 500;
const ADDRESS_OFFSET_FT = 20;   // The dot is this far from the centerline, on the number's side.

/** "25 Main St, Augusta" -> {number: 25, street: 'MAIN ST', town: 'AUGUSTA'}; "25A" and "25-1" keep 25. */
function parseAddress(text) {
  const m = /^\s*(\d{1,7})(?:[A-Za-z]|[-/]\d+)?\s+([^,]+?)\s*(?:,\s*(.*?)\s*)?$/.exec(text);
  if (!m) return null;
  const clean = (s) => (s || '').toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
  const street = clean(m[2]);
  return street ? { number: +m[1], street, town: clean(m[3]) } : null;
}

/** 0 = the street name is the text, 1 = starts with it, 2 = contains it, -1 = no match. */
function streetRank(name, q) {
  if (name === q) return 0;
  const at = name.indexOf(q);
  return at === 0 ? 1 : at > 0 ? 2 : -1;
}

async function addressBuild(m) {
  const t0 = performance.now();
  addresses.delete(m.layerIndex);
  const L = layers[m.layerIndex];
  if (!L.isLine) throw new Error(`${L.name}_ADDRESS_RANGES: ${L.displayName} is not a line layer.`);
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  const fieldOf = (name, key) => {
    const f = hd.fields.find((x) => x.name.toUpperCase() === name.toUpperCase());
    if (!f) throw new Error(`${L.displayName}: the .DBF file has no field "${name}" (${L.name}_${key}).`);
    return f;
  };
  const rangeF = m.ranges.map((n) => fieldOf(n, 'ADDRESS_RANGES'));
  const streetF = m.street.map((n) => fieldOf(n, 'ADDRESS_STREET'));
  const townF = m.town ? fieldOf(m.town, 'ADDRESS_TOWN') : null;

  const featOf = new Int32Array(hd.numRecords + 1).fill(-1);
  for (let i = 0; i < L.featRec.length; i++) if (L.featRec[i] <= hd.numRecords) featOf[L.featRec[i]] = i;

  const text = (buf, o, f) => hd.decoder.decode(buf.subarray(o + f.offset, o + f.offset + f.length)).replace(/\0/g, '').trim();
  const streets = [], streetId = new Map(), towns = [], townId = new Map();
  const intern = (s, list, ids) => { let i = ids.get(s); if (i === undefined) { i = list.length; list.push(s); ids.set(s, i); } return i; };
  const feats = [], street = [], town = [], nums = [];
  const reader = new SequentialReader(src, hd.headerLength);
  let nextReport = 0;
  for (let r = 1; r <= hd.numRecords; r++) {
    if (!(await reader.ensure(hd.recordLength))) break;
    const buf = reader.buf, o = reader.off;
    reader.off += hd.recordLength;
    const p = Math.floor(100 * r / hd.numRecords);
    if (p >= nextReport) { self.postMessage({ type: 'progress', percent: p }); nextReport = p + 2; }
    const fi = featOf[r];
    if (fi < 0 || buf[o] === 0x2a) continue;               // Not loaded, or marked deleted.
    const v = rangeF.map((f) => Math.round(parseFloat(text(buf, o, f))) || 0);
    if (v.every((x) => x === 0)) continue;                 // No house numbers.
    const name = streetF.map((f) => text(buf, o, f)).join(' ').toUpperCase().replace(/\./g, '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    feats.push(fi);
    street.push(intern(name, streets, streetId));
    town.push(townF ? intern(text(buf, o, townF).toUpperCase(), towns, townId) : intern('', towns, townId));
    nums.push(...v);
  }
  addresses.set(m.layerIndex, {
    feats: Int32Array.from(feats), street: Int32Array.from(street), town: Int32Array.from(town),
    nums: Int32Array.from(nums), streets, towns, hasTown: !!townF,
  });
  self.postMessage({ type: 'addressBuilt', id: m.id, segments: feats.length, streets: streets.length, ms: performance.now() - t0 });
}

/** Is number n in the range a..b (either order)?  When a and b are both odd or both even, n must be too. */
function inRange(n, a, b) {
  if (a === 0 && b === 0) return false;
  if (a === 0) a = b; else if (b === 0) b = a;
  if (n < Math.min(a, b) || n > Math.max(a, b)) return false;
  return (a - b) % 2 !== 0 || (n - a) % 2 === 0;
}

function addressFind(m) {
  const ad = addresses.get(m.layerIndex);
  if (!ad) throw new Error('The address index is not built.');
  const r = addressSearch(ad, m.text);
  addressHits = r.hits;
  self.postMessage({ type: 'addressFound', id: m.id, ...r, hits: undefined });
}

/** {hits, error, rows, total, fields} for the typed text. */
function addressSearch(ad, text) {
  const q = parseAddress(text);
  if (!q) return { hits: [], error: 'Type the house number, then the street, for example 25 MAIN ST (and , TOWN if you like).', rows: [], total: 0 };
  const rankOf = ad.streets.map((s) => streetRank(s, q.street));
  const townOk = ad.towns.map((t) => !q.town || t.startsWith(q.town));
  // One hit per street and town: the first segment that holds the number.
  const byKey = new Map();
  let streetSeen = false, low = Infinity, high = -Infinity;
  for (let i = 0; i < ad.feats.length; i++) {
    const s = ad.street[i], t = ad.town[i];
    if (rankOf[s] < 0 || !townOk[t]) continue;
    streetSeen = true;
    for (let side = 0; side < 2; side++) {
      const a = ad.nums[4 * i + 2 * side], b = ad.nums[4 * i + 2 * side + 1];
      for (const x of [a, b]) if (x > 0) { low = Math.min(low, x); high = Math.max(high, x); }
      const key = s * 65536 + t;
      if (!byKey.has(key) && inRange(q.number, a, b)) byKey.set(key, { i, side, from: a, to: b, rank: rankOf[s] });
    }
  }
  const hits = [...byKey.values()].sort((x, y) => x.rank - y.rank ||
    (ad.streets[ad.street[x.i]] < ad.streets[ad.street[y.i]] ? -1 : ad.streets[ad.street[x.i]] > ad.streets[ad.street[y.i]] ? 1 : 0) ||
    (ad.towns[ad.town[x.i]] < ad.towns[ad.town[y.i]] ? -1 : ad.towns[ad.town[x.i]] > ad.towns[ad.town[y.i]] ? 1 : 0));
  // An exact street name hides streets that only start with or contain the text.
  const best = hits.length ? hits[0].rank : 0;
  const kept = hits.filter((h) => h.rank === best || best > 0).map((h) => ({ ...h, number: q.number }));
  let error = '';
  if (kept.length === 0) {
    const where = q.town ? ` in a town starting with ${q.town}` : '';
    error = !streetSeen
      ? `No street name contains "${q.street}"${where}.`
      : `No segment of ${q.street}${where} has number ${q.number}.  Its numbers run from ${low} to ${high}.`;
  }
  const rows = kept.slice(0, ADDRESS_MAX_ROWS).map((h, index) => ({
    index, count: 1,
    values: [`${q.number} ${ad.streets[ad.street[h.i]]}`, ...(ad.hasTown ? [ad.towns[ad.town[h.i]]] : []),
      `${Math.min(h.from || h.to, h.to || h.from)}-${Math.max(h.from, h.to)}`],
  }));
  return { hits: kept, error, rows, total: kept.length, fields: ['Address', ...(ad.hasTown ? ['Town'] : []), 'Segment numbers'] };
}

function addressPoint(m) {
  const ad = addresses.get(m.layerIndex);
  self.postMessage({ type: 'addressPointResult', id: m.id, layerIndex: m.layerIndex, ...addressPlace(ad, layers[m.layerIndex], addressHits[m.index]) });
}

/** The point of one match: the number's share of the way along the segment (by length). */
function addressPlace(ad, L, h) {
  const f = ad.feats[h.i];
  const from = h.from || h.to, to = h.to || h.from;
  const share = from === to ? 0.5 : (h.number - from) / (to - from);
  const parts = [];
  for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) parts.push(L.coords.slice(2 * L.partStart[p], 2 * L.partStart[p + 1]));
  // The pieces of every part, in order (not the gap from one part to the next).
  const cosLat = Math.cos((parts[0][1] * Math.PI) / 180);
  const len = (c, k) => Math.hypot((c[k] - c[k - 2]) * cosLat, c[k + 1] - c[k - 1]);
  let total = 0;
  for (const c of parts) for (let k = 2; k < c.length; k += 2) total += len(c, k);
  let want = share * total, lon = parts[0][0], lat = parts[0][1], ux = 0, uy = 0;
  walk: for (const c of parts) {
    for (let k = 2; k < c.length; k += 2) {
      const d = len(c, k);
      if (d > 0) { ux = (c[k] - c[k - 2]) * cosLat / d; uy = (c[k + 1] - c[k - 1]) / d; }   // Direction of the piece the point is on.
      if (d >= want && d > 0) {
        const t = want / d;
        lon = c[k - 2] + t * (c[k] - c[k - 2]);
        lat = c[k - 1] + t * (c[k + 1] - c[k - 1]);
        break walk;
      }
      want -= d;
      lon = c[k]; lat = c[k + 1];
    }
  }
  // ADDRESS_OFFSET_FT to the side of the range (left or right looking from the line's first point
  // to its last), at a right angle to the centerline.
  const off = (ADDRESS_OFFSET_FT * 0.3048) / 111320, sign = h.side === 0 ? 1 : -1;
  lon += (sign * -uy * off) / cosLat;
  lat += sign * ux * off;
  return {
    lon, lat, features: [{ parts }],
    text: `${h.number} ${ad.streets[ad.street[h.i]]}${ad.hasTown && ad.towns[ad.town[h.i]] ? ', ' + ad.towns[ad.town[h.i]] : ''}`,
    from: Math.min(from, to), to: Math.max(from, to),
  };
}

/**
 * Test mode: n segments spread through the index.  For each, a number from one of its ranges
 * with its street and town is searched as typed text; it passes when a match is on that street
 * and town, holds the number, and its dot lies within that match's segment box.  Counts only.
 */
function addressTest(m) {
  const ad = addresses.get(m.layerIndex), L = layers[m.layerIndex];
  const out = { tried: 0, found: 0, sameStreetTown: 0, dot20ft: 0, dotCloser: 0, dotFarther: 0, rightSide: 0, wrongSide: 0, severalMatches: 0, notFound: 0, maxMs: 0 };
  const step = Math.max(1, Math.floor(ad.feats.length / m.n));
  for (let i = 0; i < ad.feats.length && out.tried < m.n; i += step) {
    let a = ad.nums[4 * i], b = ad.nums[4 * i + 1];
    if (a === 0 && b === 0) { a = ad.nums[4 * i + 2]; b = ad.nums[4 * i + 3]; }
    const lo = Math.min(a || b, b || a), hi = Math.max(a, b);
    const number = lo + 2 * Math.floor((hi - lo) / 4);                   // About the middle, same odd/even as lo.
    const town = ad.towns[ad.town[i]];
    const text = `${number} ${ad.streets[ad.street[i]]}${town ? ', ' + town : ''}`;
    out.tried++;
    const t0 = performance.now();
    const r = addressSearch(ad, text);
    out.maxMs = Math.max(out.maxMs, Math.round(performance.now() - t0));
    if (r.hits.length === 0) { out.notFound++; continue; }
    out.found++;
    if (r.hits.length > 1) out.severalMatches++;
    const h = r.hits.find((x) => ad.street[x.i] === ad.street[i] && ad.town[x.i] === ad.town[i]);
    if (!h) continue;
    out.sameStreetTown++;
    // Distance from the dot to the nearest piece of the line, in feet, and the side it is on.
    const p = addressPlace(ad, L, h), c = Math.cos((p.lat * Math.PI) / 180), m = 111320 / 0.3048;
    let best = Infinity, cross = 0;
    for (const part of p.features[0].parts) {
      for (let k = 2; k < part.length; k += 2) {
        const ax = part[k - 2] * c, ay = part[k - 1], bx = part[k] * c, by = part[k + 1], px = p.lon * c, py = p.lat;
        const vx = bx - ax, vy = by - ay, len2 = vx * vx + vy * vy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
        const d = Math.hypot(px - ax - t * vx, py - ay - t * vy) * m;
        if (d < best) { best = d; cross = vx * (py - ay) - vy * (px - ax); }
      }
    }
    // The side is judged only where the nearest piece is the one the dot was set off (exactly 20 ft);
    // inside a bend another piece can be nearer.
    if (Math.abs(best - ADDRESS_OFFSET_FT) <= 0.1) {
      out.dot20ft++;
      if ((cross > 0) === (h.side === 0)) out.rightSide++; else out.wrongSide++;
    } else if (best < ADDRESS_OFFSET_FT) out.dotCloser++; else out.dotFarther++;
  }
  out.pass = out.tried > 0 && out.sameStreetTown === out.tried && out.wrongSide === 0 && out.dotFarther === 0;
  self.postMessage({ type: 'addressTestResult', id: m.id, result: out });
}

// ======================================================================================
// renderTest (test mode): draw a width x height map at several zoom levels and report only
// timings and the number of pixels that differ from the background.
function renderTest(m) {
  const out = [];
  for (const t of m.views) {
    let best = Infinity, canvas = null;
    for (let rep = 0; rep < 3; rep++) {
      const t0 = performance.now();
      canvas = drawMap(t.view, m.symbols, m.background);
      best = Math.min(best, performance.now() - t0);
    }
    const ctx = canvas.getContext('2d');
    const px = new Uint32Array(ctx.getImageData(0, 0, t.view.width, t.view.height).data.buffer);
    const bg = (0xff000000 | (m.background[2] << 16) | (m.background[1] << 8) | m.background[0]) >>> 0;
    let drawn = 0;
    for (let i = 0; i < px.length; i++) if (px[i] !== bg) drawn++;
    out.push({ zoom: t.zoom, renderMs: Math.round(best), drawnPixels: drawn });
  }
  self.postMessage({ type: 'renderTestResult', id: m.id, results: out });
}

// idTest (test mode): for features spread evenly through each layer, run the ID search at the
// feature (points: the point; lines: a vertex from the middle of a part) on a 200 x 200 view of
// about 0.5 m per pixel, and read its DBF record.  Reports only counts and timings.
async function idTest(m) {
  const out = [];
  for (let k = 0; k < layers.length; k++) {
    const L = layers[k];
    const count = L.isLine ? L.featRec.length : L.rec.length;
    const n = Math.min(m.samples, count);
    let matched = 0, sameSpot = 0, mismatched = 0, noFields = 0, recordErrors = 0;
    let fieldCount = -1;
    const t0 = performance.now();
    for (let s = 0; s < n; s++) {
      const idx = Math.floor(s * (count - 1) / Math.max(n - 1, 1));
      let lon, lat, expected;
      if (L.isLine) {
        const p0 = L.featPart[idx], parts = L.featPart[idx + 1] - p0;
        const p = p0 + (s % parts);
        // The middle of the part's middle segment (a vertex may be shared with a connecting line).
        const ps = L.partStart[p], pn = L.partStart[p + 1] - ps;
        const a = ps + Math.max(0, (pn >> 1) - (pn > 1 ? 1 : 0)), b = Math.min(a + 1, ps + pn - 1);
        lon = (L.coords[2 * a] + L.coords[2 * b]) / 2; lat = (L.coords[2 * a + 1] + L.coords[2 * b + 1]) / 2;
        expected = L.featRec[idx];
      } else {
        lon = L.xy[2 * idx]; lat = L.xy[2 * idx + 1];
        expected = L.rec[idx];
      }
      const ky = 111320 / 0.5, kx = ky * Math.cos(lat * Math.PI / 180);
      const view = { kx, ky, ox: 100 - lon * kx, oy: 100 + lat * ky, width: 200, height: 200 };
      const halves = m.halves;
      const best = findNearest(view, 100, 100, halves);
      if (best && best.layerIndex === k && best.record === expected) matched++;
      else if (best && best.distance === 0) sameSpot++;      // Another feature drawn on the same spot.
      else mismatched++;
      try {
        if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(openSource(L.dbf), L.cpg);
        const hd = L.dbfHeader;
        if (expected < 1 || expected > hd.numRecords) { recordErrors++; continue; }
        fieldCount = hd.fields.length;
        const start = hd.headerLength + (expected - 1) * hd.recordLength;
        const bytes = new Uint8Array(await openSource(L.dbf).read(start, start + hd.recordLength));
        if (bytes.length !== hd.recordLength || hd.fields.length === 0) noFields++;
      } catch {
        recordErrors++;
      }
    }
    out.push({
      layer: L.name, type: L.isLine ? 'LINE' : 'POINT', features: count, samples: n, matched, sameSpot, mismatched,
      recordsWithNoFields: noFields, recordErrors, dbfFields: fieldCount,
      dbfRecords: L.dbfHeader ? L.dbfHeader.numRecords : -1, recordsRead: L.recordsRead,
      avgMs: +((performance.now() - t0) / Math.max(n, 1)).toFixed(1),
    });
  }
  self.postMessage({ type: 'idTestResult', id: m.id, results: out });
}

// ======================================================================================
// profile (Distance, the Profile button; as DrawMapPC2's MainForm.Profile.vb ProfileCrossings):
// where the drawn line m.path ([lon, lat, lon, lat, ...]) crosses the lines of layer m.k (a layer
// with INDEX_FIELD, whose value is each line's elevation), in order along the line.  m.segFeet
// holds each drawn segment's length in feet (geodetic, as the Distance window measures it).
// Replies {points: [{dist, elev, lon, lat, isIndex}]}: dist in feet along the line.
function profile(m) {
  const L = layers[m.k], path = m.path, result = [];
  if (!L || !L.featValue) throw new Error('The layer has no contour values.');
  const nSeg = path.length / 2 - 1, nf = L.featRec.length, C = L.coords;
  let start = 0;
  for (let s = 0; s < nSeg; s++) {
    const aX = path[2 * s], aY = path[2 * s + 1], bX = path[2 * s + 2], bY = path[2 * s + 3];
    const segFeet = m.segFeet[s], lastSeg = s === nSeg - 1;
    const kx = Math.cos((aY + bY) / 2 * Math.PI / 180);      // Lon degrees to the length of Lat degrees here.
    const minX = Math.min(aX, bX), maxX = Math.max(aX, bX), minY = Math.min(aY, bY), maxY = Math.max(aY, bY);
    const ax = aX * kx, ay = aY, dx = (bX - aX) * kx, dy = bY - aY;
    for (let f = 0; f < nf; f++) {
      const elev = L.featValue[f];
      if (Number.isNaN(elev)) continue;
      const b = 4 * f;
      if (L.featBox[b + 2] < minX || L.featBox[b] > maxX || L.featBox[b + 3] < minY || L.featBox[b + 1] > maxY) continue;
      const isIndex = L.cls[f] === 1;
      for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) {
        const p0 = L.partStart[p], p1 = L.partStart[p + 1], len = p1 - p0;
        const closed = len > 2 && C[2 * p0] === C[2 * (p1 - 1)] && C[2 * p0 + 1] === C[2 * (p1 - 1) + 1];
        for (let q = p0; q < p1 - 1; q++) {
          const x0 = C[2 * q], y0 = C[2 * q + 1], x1 = C[2 * q + 2], y1 = C[2 * q + 3];
          if (Math.max(x0, x1) < minX || Math.min(x0, x1) > maxX || Math.max(y0, y1) < minY || Math.min(y0, y1) > maxY) continue;
          const ex = (x1 - x0) * kx, ey = y1 - y0;
          const den = dx * ey - dy * ex;
          if (den === 0) continue;                               // Parallel.
          const wx = x0 * kx - ax, wy = y0 - ay;
          const t = (wx * ey - wy * ex) / den;                   // Along the drawn segment.
          const u = (wx * dy - wy * dx) / den;                   // Along the contour's segment.
          if (t < 0 || t > 1 || (t === 1 && !lastSeg)) continue;                    // A joint of the drawn line counts once.
          if (u < 0 || u > 1 || (u === 1 && (closed || q < p1 - 2))) continue;      // A contour vertex counts once.
          result.push({ dist: start + t * segFeet, elev, isIndex, lon: aX + t * (bX - aX), lat: aY + t * (bY - aY) });
        }
      }
    }
    start += segFeet;
  }
  result.sort((p, q) => p.dist - q.dist);
  // The same contour value at the same place twice (two contour pieces that meet there): once.
  const kept = [];
  for (const p of result) {
    const last = kept[kept.length - 1];
    if (last && Math.abs(last.dist - p.dist) < 0.01 && last.elev === p.elev) continue;
    kept.push(p);
  }
  self.postMessage({ type: 'profileResult', id: m.id, points: kept });
}

// ======================================================================================
// pointHeight (Tools > Show > Elevation; as DrawMapPC2's MainForm.Elevation.vb): the height at
// (m.lat, m.lon), from the contours of layer m.k (a layer with INDEX_FIELD).  Looks from the point
// in 72 directions, up to HEIGHT_REACH_FT, for the first contour each way: those are the contours
// around the point.  The height is in proportion between the nearest one and the nearest one with
// another value.  Replies {found, elev, lo, hi}, found:
//   'on'       within a foot of a contour: its value
//   'between'  between the contours lo and hi
//   'one'      only one value all around (a hilltop, a hollow or level ground): near elev
//   'none'     not known: the contours do not surround the point (outside the mapped area)
const HEIGHT_REACH_FT = 3000;
const HEIGHT_LINES = 36;                // Each gives two opposite directions.
function pointHeight(m) {
  self.postMessage({ type: 'pointHeightResult', id: m.id, ...heightAt(m) });
}

function heightAt(m) {
  const L = layers[m.k];
  if (!L || !L.featValue) throw new Error('The layer has no contour values.');
  const C = L.coords, nf = L.featRec.length, phi = m.lat * Math.PI / 180;
  const ftY = (111132.954 - 559.822 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi)) / 0.3048;              // Feet in a degree of Lat
  const ftX = (111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi)) / 0.3048;  // and of Lon here.
  const rx = HEIGHT_REACH_FT / ftX, ry = HEIGHT_REACH_FT / ftY;
  const minX = m.lon - rx, maxX = m.lon + rx, minY = m.lat - ry, maxY = m.lat + ry;
  const seg = [], val = [];
  for (let f = 0; f < nf; f++) {
    const elev = L.featValue[f], b = 4 * f;
    if (Number.isNaN(elev)) continue;
    if (L.featBox[b + 2] < minX || L.featBox[b] > maxX || L.featBox[b + 3] < minY || L.featBox[b + 1] > maxY) continue;
    for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) {
      for (let q = L.partStart[p]; q < L.partStart[p + 1] - 1; q++) {
        const x0 = C[2 * q], y0 = C[2 * q + 1], x1 = C[2 * q + 2], y1 = C[2 * q + 3];
        if (Math.max(x0, x1) < minX || Math.min(x0, x1) > maxX || Math.max(y0, y1) < minY || Math.min(y0, y1) > maxY) continue;
        seg.push((x0 - m.lon) * ftX, (y0 - m.lat) * ftY, (x1 - m.lon) * ftX, (y1 - m.lat) * ftY);
        val.push(elev);
      }
    }
  }
  const n = 2 * HEIGHT_LINES, dist = new Float64Array(n).fill(Infinity), elevs = new Float64Array(n);
  for (let d = 0; d < HEIGHT_LINES; d++) {
    const a = (d + 0.5) * Math.PI / HEIGHT_LINES, c = Math.cos(a), s = Math.sin(a);
    for (let i = 0; i < val.length; i++) {
      const x0 = seg[4 * i], y0 = seg[4 * i + 1], x1 = seg[4 * i + 2], y1 = seg[4 * i + 3];
      const c0 = c * y0 - s * x0, c1 = c * y1 - s * x1;      // Which side of the line each end is on.
      if ((c0 >= 0) === (c1 >= 0)) continue;
      const u = c0 / (c0 - c1), t = c * (x0 + u * (x1 - x0)) + s * (y0 + u * (y1 - y0));
      const k = t >= 0 ? d : d + HEIGHT_LINES, r = Math.abs(t);
      if (r < dist[k]) { dist[k] = r; elevs[k] = val[i]; }
    }
  }
  const reply = (found, elev, lo, hi) => ({ found, elev, lo, hi });
  let near = -1, seen = 0, gap = 0, run = 0;
  for (let k = 0; k < n; k++) if (dist[k] <= HEIGHT_REACH_FT) { seen++; if (near < 0 || dist[k] < dist[near]) near = k; }
  if (near < 0) return reply('none');
  if (dist[near] <= 1) return reply('on', elevs[near]);
  for (let k = 0; k < 2 * n; k++) { run = dist[k % n] <= HEIGHT_REACH_FT ? 0 : run + 1; gap = Math.max(gap, run); }
  if (seen < n / 2 || gap >= n / 3) return reply('none');          // Open on one side: do not guess.
  let other = -1;
  for (let k = 0; k < n; k++) if (dist[k] <= HEIGHT_REACH_FT && elevs[k] !== elevs[near] && (other < 0 || dist[k] < dist[other])) other = k;
  if (other < 0) return reply('one', elevs[near]);
  const e1 = elevs[near], e2 = elevs[other];
  return reply('between', e1 + (e2 - e1) * dist[near] / (dist[near] + dist[other]), Math.min(e1, e2), Math.max(e1, e2));
}

// ======================================================================================
// whatsHere (Tools > Find > What's Here, as DrawMapPC2's MainForm.WhatsHere.vb): what is at (m.lat, m.lon).
// m.layers has {label, fields, tip, contour} per layer.  Polygon layers: the polygons the spot is in; line
// layers with MAPTIP or WHATS_HERE (not contours): the nearest line with a text within WHATS_REACH_FT.  Point
// layers are left out.  Replies {height, found: [{label, text, feet}], none: [labels of polygon layers with nothing]}.
const WHATS_REACH_FT = 500;
const WHATS_MOST = 4;                   // Overlapping polygons of one layer listed.
const NAME_WORDS = ['NAME', 'TOWN', 'ZONE', 'ZONING', 'LABEL', 'DESCR', 'TYPE'];

async function whatsHere(m) {
  const none = [], wait = m.layers.filter((_, k) => waiting.has(k)).map((q) => q.label);      // Layers still being read are named, not waited for.
  const rows = await Promise.all(m.layers.map(async (q, k) => {
    const L = layers[k];
    if (!L || !L.isLine || waiting.has(k)) return null;
    if (L.isPolygon) {
      const at = polygonsAt(L, m.lat, m.lon);
      if (!at.length) { none[k] = q.label; return null; }
      const texts = [...new Set(await Promise.all(at.slice(0, WHATS_MOST).map((f) => whatsText(k, f, q))))];
      if (at.length > WHATS_MOST) texts.push(`${at.length - WHATS_MOST} more`);
      return { label: q.label, text: texts.join(';  ') };
    }
    if (q.contour || (!q.fields.length && !q.tip)) return null;
    for (const { f, feet } of linesNear(L, m.lat, m.lon)) {
      const text = await whatsText(k, f, q, true);
      if (text) return { label: q.label, text, feet };
    }
    return null;
  }));
  self.postMessage({ type: 'whatsHereResult', id: m.id, found: rows.filter(Boolean), none: none.filter(Boolean), wait,
    height: m.contours >= 0 && !waiting.has(m.contours) ? heightAt({ k: m.contours, lat: m.lat, lon: m.lon }) : null });
}

/** The polygons of L that hold (lat, lon), the smallest box first.  Holes do not count. */
function polygonsAt(L, lat, lon) {
  const C = L.coords, B = L.featBox, found = [];
  for (let f = 0; f < L.featRec.length; f++) {
    const b = 4 * f;
    if (lon < B[b] || lon > B[b + 2] || lat < B[b + 1] || lat > B[b + 3]) continue;
    let inside = false;
    for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) {
      let q = L.partStart[p + 1] - 1;
      for (let i = L.partStart[p]; i < L.partStart[p + 1]; i++) {
        const px = C[2 * i], py = C[2 * i + 1], qx = C[2 * q], qy = C[2 * q + 1];
        if ((py > lat) !== (qy > lat) && lon < qx + (lat - qy) * (px - qx) / (py - qy)) inside = !inside;
        q = i;
      }
    }
    if (inside) found.push({ f, size: (B[b + 2] - B[b]) * (B[b + 3] - B[b + 1]) });
  }
  return found.sort((a, b) => a.size - b.size).map((x) => x.f);
}

/** The lines of L within WHATS_REACH_FT of (lat, lon), the nearest first: [{f, feet}]. */
function linesNear(L, lat, lon) {
  const C = L.coords, B = L.featBox, phi = lat * Math.PI / 180, near = [];
  const ftY = (111132.954 - 559.822 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi)) / 0.3048;
  const ftX = (111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi)) / 0.3048;
  const rx = WHATS_REACH_FT / ftX, ry = WHATS_REACH_FT / ftY;
  for (let f = 0; f < L.featRec.length; f++) {
    const b = 4 * f;
    if (B[b + 2] < lon - rx || B[b] > lon + rx || B[b + 3] < lat - ry || B[b + 1] > lat + ry) continue;
    let feet = Infinity;
    for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) {
      for (let i = L.partStart[p] + 1; i < L.partStart[p + 1]; i++) {
        const x0 = (C[2 * i - 2] - lon) * ftX, y0 = (C[2 * i - 1] - lat) * ftY;
        const [x, y] = nearestOnSegment(0, 0, x0, y0, (C[2 * i] - lon) * ftX, (C[2 * i + 1] - lat) * ftY);
        feet = Math.min(feet, Math.hypot(x, y));
      }
    }
    if (feet <= WHATS_REACH_FT) near.push({ f, feet });
  }
  return near.sort((a, b) => a.feet - b.feet || b.f - a.f);
}

/** What is shown for feature f of layer k: its WHATS_HERE fields, else its MapTip, else a name field, else "yes".  '' for a line without a MapTip. */
async function whatsText(k, f, q, isLine) {
  const L = layers[k], rec = L.featRec[f];
  if (!q.fields.length && q.tip) return (await mapTipText(k, rec, q.tip) || '').trim() || (isLine ? '' : 'yes (no name)');
  let r;
  try {
    r = await readRecord({ layerIndex: k, record: rec });
  } catch (err) {
    return err.message;
  }
  if (!q.fields.length) {
    for (const word of NAME_WORDS) {
      const hit = r.fields.filter((x) => x.value && x.name.toUpperCase().includes(word)).sort((a, b) => a.name.length - b.name.length)[0];      // TOWN before TOWNCODE.
      if (hit) return hit.value;
    }
    return 'yes';
  }
  const bits = [];
  for (const w of q.fields) {
    let value = '';
    if (w.field.toUpperCase() === 'CALC_ACRES') {
      if (L.isPolygon) {
        const parts = [];
        for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) parts.push(L.coords.subarray(2 * L.partStart[p], 2 * L.partStart[p + 1]));
        value = featureAreaText(featureAreaSqMeters(parts));
      }
    } else {
      const hit = r.fields.find((x) => x.name.toUpperCase() === w.field.toUpperCase());
      if (!hit) return `the .DBF file has no field ${w.field} (${L.name}_WHATS_HERE)`;
      value = hit.value;
    }
    if (value) bits.push((w.label ? `${w.label} ` : '') + value);
  }
  return bits.join(', ') || 'yes (its fields are blank)';
}

// ======================================================================================
// near (Tools > Find > Within a distance, as DrawMapPC2's MainForm.Near.vb): the features of layer m.find with any
// part within m.feet of one feature of layer m.source: the one at (m.lat, m.lon) (inside a polygon; for a point or a
// line within m.pickFeet), or feature m.from.  Any layer can be either one, points, lines or polygons.  m.layers has
// {label, fields, tips, displayName} per layer.  Replies {from: {f, box, parts}, fromText, headings, count, touching,
// hits: [{f, feet, row, box, parts}]}, the nearest first (at most NEAR_MOST); {none: true} if nothing is at the spot.
const NEAR_SLACK_FT = 0.01;             // Features that touch can be a hair apart in the file.
const NEAR_MOST = 10000;                // Rows listed.

async function near(m) {
  for (const j of [m.find, m.source]) if (waiting.has(j)) await waiting.get(j);
  const L = layers[m.find], S = layers[m.source];
  let from = m.from ?? -1;
  if (from < 0) from = S.isPolygon ? polygonsAt(S, m.lat, m.lon)[0] ?? -1 : nearestFeature(S, m.lat, m.lon, m.pickFeet);
  if (from < 0) return self.postMessage({ type: 'nearResult', id: m.id, none: true });
  let hits = nearFeatures(L, S, from, m.feet);
  const count = hits.length, touching = hits.filter((h) => h.feet <= NEAR_SLACK_FT).length;
  hits = hits.slice(0, NEAR_MOST);
  const one = [{ f: from }];
  const [headings, words] = await Promise.all([nearRows(L, m.layers[m.find], hits), nearRows(S, m.layers[m.source], one)]);
  const own = m.layers[m.source].fields.length > 0, bits = [];
  one[0].row.forEach((t, j) => {
    if (j === 0 || !t) return;
    bits.push(own && words[j] === 'Acres' ? `${t} acres` : (own && j > 1 ? `${words[j]} ` : '') + t);
  });
  for (const h of hits) { h.box = nearBox(L, h.f); h.parts = partsOf(L, h.f); }
  self.postMessage({ type: 'nearResult', id: m.id, headings, hits, count, touching,
    from: { f: from, box: nearBox(S, from), parts: partsOf(S, from) }, fromText: bits.join(', ') || '(its fields are blank)' });
}

/** The columns of the list for a layer, after the distance: [{head, column}], column -1 for the calculated acres.  WHATS_HERE, else MAPTIP, else a field whose name looks like a name, else the first fields. */
function nearFields(L, q, hd) {
  const names = hd.fields.map((x) => x.name), list = [];
  const column = (name, key) => {
    const c = names.findIndex((x) => x.toUpperCase() === name.toUpperCase());
    if (c < 0) throw new Error(`${L.displayName}: the .DBF file has no field "${name}" (${L.name}${key}).`);
    return c;
  };
  q.fields.forEach((w, j) => {
    const acres = w.field.toUpperCase() === 'CALC_ACRES';
    if (acres && !L.isPolygon) return;
    // A field without a word before it is headed by the layer's label if it is the first, else by its name.
    list.push({ head: w.label || (acres ? 'Acres' : j === 0 ? q.label : w.field), column: acres ? -1 : column(w.field, '_WHATS_HERE') });
  });
  if (!list.length) for (const t of q.tips) { const c = column(t, '_MAPTIP'); list.push({ head: names[c], column: c }); }
  for (const word of NAME_WORDS) {
    if (list.length) break;
    const hit = names.filter((n) => n.toUpperCase().includes(word)).sort((x, y) => x.length - y.length)[0];      // TOWN before TOWNCODE.
    if (hit) list.push({ head: hit, column: names.indexOf(hit) });
  }
  return list.length ? list : names.slice(0, 4).map((n, c) => ({ head: n, column: c }));
}

/** Read the list's columns of every hit into its row; returns the headings. */
async function nearRows(L, q, hits) {
  const dbf = await nearDbf(L, hits.map((h) => nearRecord(L, h.f))), fields = nearFields(L, q, dbf.hd);
  for (const h of hits) h.row = [nearFeetShown(h.feet ?? 0), ...fields.map((x) => (x.column < 0 ? nearAcres(L, h.f) : dbf.text(nearRecord(L, h.f), x.column)))];
  return ['Feet', ...fields.map((x) => x.head)];
}

/** The rows of the CSV file for features m.hits [{f, feet}] of layer m.find: the distance, the calculated acres (polygons) and every .DBF field. */
async function nearCsv(m) {
  const L = layers[m.find], dbf = await nearDbf(L, m.hits.map((h) => nearRecord(L, h.f)));
  const line = (cells) => cells.map((t) => (/[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t)).join(',') + '\r\n';
  const rows = [line(['Distance_ft', ...(L.isPolygon ? ['Calc_Acres'] : []), ...dbf.hd.fields.map((x) => x.name)])];
  for (const h of m.hits) {
    rows.push(line([nearFeetShown(h.feet), ...(L.isPolygon ? [nearAcres(L, h.f)] : []), ...dbf.hd.fields.map((_, c) => dbf.text(nearRecord(L, h.f), c))]));
  }
  self.postMessage({ type: 'nearCsvResult', id: m.id, text: rows.join('') });
}

const nearFeetShown = (feet) => String(Math.floor(feet + 0.5));
const nearAcres = (L, f) => (featureAreaSqMeters(partsOf(L, f)) / SQ_METERS_PER_ACRE).toFixed(3);
const nearCount = (L) => (L.isLine ? L.featRec.length : L.rec.length);
const nearRecord = (L, f) => (L.isLine ? L.featRec[f] : L.rec[f]);
const nearBox = (L, f) => (L.isLine ? [...L.featBox.subarray(4 * f, 4 * f + 4)] : [L.xy[2 * f], L.xy[2 * f + 1], L.xy[2 * f], L.xy[2 * f + 1]]);

/** A feature's parts, each x, y, x, y ...; a point is one part of one spot. */
function partsOf(L, f) {
  if (!L.isLine) return [Float64Array.of(L.xy[2 * f], L.xy[2 * f + 1])];
  const parts = [];
  for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) parts.push(L.coords.slice(2 * L.partStart[p], 2 * L.partStart[p + 1]));
  return parts;
}

/** (record, column) => the text of that field; bytesOf(record) starts at the record. */
const dbfText = (hd, bytesOf) => (rec, c) => {
  if (rec < 1 || rec > hd.numRecords) return '';
  const x = hd.fields[c];
  return hd.decoder.decode(bytesOf(rec).subarray(x.offset, x.offset + x.length)).replace(/\0/g, '').trim();
};

/** The records asked for of a layer's .DBF file, as {hd, text(record, column)}.  A big file is not read whole for a few of them: only the pieces they are in. */
const NEAR_WHOLE_DBF = 8e6, NEAR_PIECES = 60, NEAR_PIECE_GAP = 65536;
async function nearDbf(L, records) {
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  if (L.dbfWhole || (L.dbf.size <= NEAR_WHOLE_DBF && records.length > 1)) return wholeDbf(L);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader, pieces = [], where = new Map();
  for (const rec of [...new Set(records)].filter((r) => r >= 1 && r <= hd.numRecords).sort((x, y) => x - y)) {
    const at = hd.headerLength + (rec - 1) * hd.recordLength, last = pieces[pieces.length - 1];
    if (last && at - last.end <= NEAR_PIECE_GAP) last.end = at + hd.recordLength;
    else pieces.push({ start: at, end: at + hd.recordLength });
    where.set(rec, pieces[pieces.length - 1]);
  }
  if (pieces.length > NEAR_PIECES) return wholeDbf(L);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {      // Six at a time.
    while (next < pieces.length) {
      const p = pieces[next++];
      p.bytes = new Uint8Array(await src.read(p.start, p.end));
    }
  }));
  return { hd, text: dbfText(hd, (rec) => where.get(rec).bytes.subarray(hd.headerLength + (rec - 1) * hd.recordLength - where.get(rec).start)) };
}

/** A layer's whole .DBF file, read once (its records are needed by the hundred): {hd, text(record, column)}. */
async function wholeDbf(L) {
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  if (!L.dbfWhole) {
    L.dbfWhole = (async () => {
      const src = openSource(L.dbf);
      if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
      const hd = L.dbfHeader;
      let bytes;
      if (L.dbf.kind === 'file') bytes = new Uint8Array(await src.read(0, src.size));
      else {
        if (!wholeFiles.has(L.dbf.url)) {
          const r = await fetch(L.dbf.url, { cache: 'no-cache' });      // Without a range the server sends it compressed.
          if (!r.ok) throw new Error('Cannot read ' + L.dbf.url + ' (' + r.status + ')');
          wholeFiles.set(L.dbf.url, Promise.resolve(await r.arrayBuffer()));
        }
        bytes = new Uint8Array(await wholeFiles.get(L.dbf.url));
      }
      return { hd, text: dbfText(hd, (rec) => bytes.subarray(hd.headerLength + (rec - 1) * hd.recordLength)) };
    })();
    L.dbfWhole.catch(() => { L.dbfWhole = null; });      // Try again at the next search.
  }
  return L.dbfWhole;
}

/** Feet in a degree of longitude and of latitude at lat. */
function feetPerDegree(lat) {
  const phi = lat * Math.PI / 180;
  return [(111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi) + 0.118 * Math.cos(5 * phi)) / 0.3048,
    (111132.954 - 559.822 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi)) / 0.3048];
}

/** The sides of feature f in feet east and north of (lat0, lon0): x0, y0, x1, y1 of each.  A point is one side without length. */
function sidesInFeet(L, f, lat0, lon0, ftX, ftY) {
  if (!L.isLine) {
    const x = (L.xy[2 * f] - lon0) * ftX, y = (L.xy[2 * f + 1] - lat0) * ftY;
    return [x, y, x, y];
  }
  const s = [], C = L.coords;
  for (let p = L.featPart[f]; p < L.featPart[f + 1]; p++) {
    for (let i = L.partStart[p] + 1; i < L.partStart[p + 1]; i++) {
      s.push((C[2 * i - 2] - lon0) * ftX, (C[2 * i - 1] - lat0) * ftY, (C[2 * i] - lon0) * ftX, (C[2 * i + 1] - lat0) * ftY);
    }
  }
  return s;
}

/** The point or line of L nearest (lat, lon) within feet, or -1. */
function nearestFeature(L, lat, lon, feet) {
  const [ftX, ftY] = feetPerDegree(lat), rx = feet / ftX, ry = feet / ftY, B = L.isLine ? L.featBox : L.xy, w = L.isLine ? 4 : 2;
  let best = feet * feet, found = -1;
  for (let f = 0; f < nearCount(L); f++) {
    const b = w * f;
    if (B[b + w - 2] < lon - rx || B[b] > lon + rx || B[b + w - 1] < lat - ry || B[b + 1] > lat + ry) continue;
    const s = sidesInFeet(L, f, lat, lon, ftX, ftY);
    for (let p = 0; p < s.length; p += 4) {
      const d = spotGap2(s, p, 0, 0);
      if (d < best || (found < 0 && d <= best)) { best = d; found = f; }
    }
  }
  return found;
}

/** The features of L with any part within feet of feature from of S (not itself): [{f, feet}], the nearest first; those shown at the same whole number of feet in record order. */
function nearFeatures(L, S, from, feet) {
  const [x0, y0, x1, y1] = nearBox(S, from), reach = feet + NEAR_SLACK_FT;
  const lat0 = (y0 + y1) / 2, lon0 = (x0 + x1) / 2, [ftX, ftY] = feetPerDegree(lat0);
  const rx = reach / ftX, ry = reach / ftY, a = sidesInFeet(S, from, lat0, lon0, ftX, ftY), hits = [];
  const B = L.isLine ? L.featBox : L.xy, w = L.isLine ? 4 : 2;      // A point's box is the point.
  for (let f = 0; f < nearCount(L); f++) {
    const b = w * f;
    if ((f === from && L === S) || B[b + w - 2] < x0 - rx || B[b] > x1 + rx || B[b + w - 1] < y0 - ry || B[b + 1] > y1 + ry) continue;
    const d = featureGap(a, S.isPolygon, sidesInFeet(L, f, lat0, lon0, ftX, ftY), L.isPolygon, reach);
    if (d <= reach) hits.push({ f, feet: d });
  }
  return hits.sort((x, y) => Math.floor(x.feet + 0.5) - Math.floor(y.feet + 0.5) || nearRecord(L, x.f) - nearRecord(L, y.f));
}

/** The shortest distance between two features given by their sides; 0 if they touch or overlap, or one is inside the other (a polygon: filled); Infinity if it is more than reach. */
function featureGap(a, aFilled, b, bFilled, reach) {
  if (!a.length || !b.length) return Infinity;
  let best = reach * reach, found = false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let q = 0; q < b.length; q += 2) {
    minX = Math.min(minX, b[q]); maxX = Math.max(maxX, b[q]);
    minY = Math.min(minY, b[q + 1]); maxY = Math.max(maxY, b[q + 1]);
  }
  const close = [];                     // Only the sides of a that can be close enough.
  for (let p = 0; p < a.length; p += 4) {
    if (Math.max(a[p], a[p + 2]) >= minX - reach && Math.min(a[p], a[p + 2]) <= maxX + reach &&
        Math.max(a[p + 1], a[p + 3]) >= minY - reach && Math.min(a[p + 1], a[p + 3]) <= maxY + reach) close.push(p);
  }
  for (let q = 0; q < b.length && close.length; q += 4) {
    const x0 = Math.min(b[q], b[q + 2]), x1 = Math.max(b[q], b[q + 2]), y0 = Math.min(b[q + 1], b[q + 3]), y1 = Math.max(b[q + 1], b[q + 3]);
    for (const p of close) {
      const gx = Math.max(0, x0 - Math.max(a[p], a[p + 2]), Math.min(a[p], a[p + 2]) - x1);
      const gy = Math.max(0, y0 - Math.max(a[p + 1], a[p + 3]), Math.min(a[p + 1], a[p + 3]) - y1);
      if (gx * gx + gy * gy > best) continue;
      const d = sideGap2(a, p, b, q);
      if (d <= best) { best = d; found = true; if (d === 0) return 0; }
    }
  }
  // No sides meet: one, or a part of it, may still lie wholly inside the other.
  if ((aFilled && partInside(a, b)) || (bFilled && partInside(b, a))) return 0;
  return found ? Math.sqrt(best) : Infinity;
}

/** Whether the first point of any part of s is inside the polygon. */
function partInside(polygon, s) {
  for (let p = 0; p < s.length; p += 4) {
    if (p > 0 && s[p] === s[p - 2] && s[p + 1] === s[p - 1]) continue;      // The same part goes on.
    if (insideSides(polygon, s[p], s[p + 1])) return true;
  }
  return false;
}

/** The square of the distance between side p of a and side q of b; 0 if they cross. */
function sideGap2(a, p, b, q) {
  const turn = (s, i, x, y) => (s[i + 2] - s[i]) * (y - s[i + 1]) - (s[i + 3] - s[i + 1]) * (x - s[i]);
  const d1 = turn(b, q, a[p], a[p + 1]), d2 = turn(b, q, a[p + 2], a[p + 3]);
  const d3 = turn(a, p, b[q], b[q + 1]), d4 = turn(a, p, b[q + 2], b[q + 3]);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(spotGap2(b, q, a[p], a[p + 1]), spotGap2(b, q, a[p + 2], a[p + 3]), spotGap2(a, p, b[q], b[q + 1]), spotGap2(a, p, b[q + 2], b[q + 3]));
}

/** The square of the distance from (x, y) to side p of s. */
function spotGap2(s, p, x, y) {
  const [px, py] = nearestOnSegment(x, y, s[p], s[p + 1], s[p + 2], s[p + 3]);
  return (px - x) * (px - x) + (py - y) * (py - y);
}

/** Whether (x, y) is inside the polygon with these sides (holes do not count). */
function insideSides(s, x, y) {
  let inside = false;
  for (let p = 0; p < s.length; p += 4) {
    if ((s[p + 3] > y) !== (s[p + 1] > y) && x < s[p] + (y - s[p + 1]) * (s[p + 2] - s[p]) / (s[p + 3] - s[p + 1])) inside = !inside;
  }
  return inside;
}

// ======================================================================================
// countBox (Tools > Show > Counts within a box, as DrawMapPC2's MainForm.Count.vb): the features of
// each layer in m.layers that have any part inside m.box (lon/lat), with the totals of the
// layer's COUNT_SUM fields, for the layer and for each value of its COUNT_GROUP field.  The
// field values are read from the .DBF file once (all records, in large pieces) and kept.
const countValueCache = new Map();          // `${k}|group|sums` -> {group: string[]|null, sums: Float64Array[]}

async function countBox(m) {
  const bx = m.box, result = [];
  for (const q of m.layers) {
    const L = layers[q.k], recs = [];
    if (L.isLine) {
      for (let f = 0; f < L.featRec.length; f++) if (featureInBox(L, f, bx)) recs.push(L.featRec[f]);
    } else {
      const xy = L.xy;
      for (let i = 0; i < L.rec.length; i++) {
        const x = xy[2 * i], y = xy[2 * i + 1];
        if (x >= bx.minLon && x <= bx.maxLon && y >= bx.minLat && y <= bx.maxLat) recs.push(L.rec[i]);
      }
    }
    const r = { k: q.k, count: recs.length, totals: null, groups: null };
    if (recs.length && (q.group || q.sums.length)) {
      const cv = await countValues(q.k, q.group, q.sums);
      r.totals = q.sums.map(() => 0);
      const groups = cv.group ? new Map() : null;
      for (const rec of recs) {
        let g = null;
        if (groups) {
          const key = cv.group[rec] || '(blank)';
          g = groups.get(key);
          if (!g) groups.set(key, (g = { key, count: 0, sums: q.sums.map(() => 0) }));
          g.count++;
        }
        for (let j = 0; j < q.sums.length; j++) {
          const v = cv.sums[j][rec];
          if (!Number.isNaN(v)) { r.totals[j] += v; if (g) g.sums[j] += v; }
        }
      }
      if (groups) r.groups = [...groups.values()];
    }
    result.push(r);
  }
  self.postMessage({ type: 'countBoxResult', id: m.id, result });
}

async function countValues(k, group, sums) {
  const key = `${k}|${group}|${sums.join(',')}`;
  let cv = countValueCache.get(key);
  if (cv) return cv;
  const L = layers[k];
  if (!L.dbf) throw new Error(`The .DBF file of ${L.displayName} was not found beside the Shape file.`);
  const src = openSource(L.dbf);
  if (!L.dbfHeader) L.dbfHeader = await readDbfHeader(src, L.cpg);
  const hd = L.dbfHeader;
  const field = (name, setting) => {
    const f = hd.fields.find((x) => x.name.toUpperCase() === name.toUpperCase());
    if (!f) throw new Error(`${L.displayName}: the .DBF file has no field "${name}" (${L.name}_${setting}).`);
    return f;
  };
  const gf = group ? field(group, 'COUNT_GROUP') : null;
  const sf = sums.map((s) => field(s, 'COUNT_SUM'));
  const n = hd.numRecords;
  cv = { group: gf ? new Array(n + 1) : null, sums: sf.map(() => new Float64Array(n + 1).fill(NaN)) };
  const perPiece = Math.max(1, Math.floor((4 << 20) / hd.recordLength));       // About 4 MB at a time.
  for (let first = 1; first <= n; first += perPiece) {
    const last = Math.min(n, first + perPiece - 1);
    const start = hd.headerLength + (first - 1) * hd.recordLength;
    const bytes = new Uint8Array(await src.read(start, start + (last - first + 1) * hd.recordLength));
    for (let rec = first; rec <= last; rec++) {
      const o = (rec - first) * hd.recordLength;
      if (o + hd.recordLength > bytes.length) break;
      if (bytes[o] === 0x2a) continue;                                         // Marked deleted.
      const text = (f) => hd.decoder.decode(bytes.subarray(o + f.offset, o + f.offset + f.length)).replace(/\0/g, '').trim();
      if (gf) cv.group[rec] = text(gf);
      for (let j = 0; j < sf.length; j++) {
        const t = text(sf[j]), v = t === '' ? NaN : Number(t);
        if (Number.isFinite(v)) cv.sums[j][rec] = v;
      }
    }
  }
  countValueCache.set(key, cv);
  return cv;
}

/** Whether any part of line or polygon feature f is inside the box (or, for a polygon, the box is inside it). */
function featureInBox(L, f, bx) {
  const fb = L.featBox, b = 4 * f;
  if (fb[b + 2] < bx.minLon || fb[b] > bx.maxLon || fb[b + 3] < bx.minLat || fb[b + 1] > bx.maxLat) return false;
  const c = L.coords, ps = L.partStart, fp = L.featPart;
  const inBox = (x, y) => x >= bx.minLon && x <= bx.maxLon && y >= bx.minLat && y <= bx.maxLat;
  for (let p = fp[f]; p < fp[f + 1]; p++) {
    for (let i = ps[p]; i < ps[p + 1]; i++) {
      const x = c[2 * i], y = c[2 * i + 1];
      if (inBox(x, y)) return true;
      if (i > ps[p] && segmentCrossesBox(c[2 * i - 2], c[2 * i - 1], x, y, bx)) return true;
    }
  }
  if (!L.isPolygon) return false;
  // No edge in the box: it is either outside the polygon or wholly inside it (its center tells).
  const cx = (bx.minLon + bx.maxLon) / 2, cy = (bx.minLat + bx.maxLat) / 2;
  let inside = false;
  for (let p = fp[f]; p < fp[f + 1]; p++) {
    for (let i = ps[p], j = ps[p + 1] - 1; i < ps[p + 1]; j = i++) {
      const xi = c[2 * i], yi = c[2 * i + 1], xj = c[2 * j], yj = c[2 * j + 1];
      if ((yi > cy) !== (yj > cy) && cx < (xj - xi) * (cy - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function segmentCrossesBox(ax, ay, bx2, by2, bx) {
  if (Math.max(ax, bx2) < bx.minLon || Math.min(ax, bx2) > bx.maxLon || Math.max(ay, by2) < bx.minLat || Math.min(ay, by2) > bx.maxLat) return false;
  const corners = [[bx.minLon, bx.minLat], [bx.maxLon, bx.minLat], [bx.maxLon, bx.maxLat], [bx.minLon, bx.maxLat]];
  for (let s = 0; s < 4; s++) {
    const [qx1, qy1] = corners[s], [qx2, qy2] = corners[(s + 1) % 4];
    if (segmentsCross(ax, ay, bx2, by2, qx1, qy1, qx2, qy2)) return true;
  }
  return false;
}

function segmentsCross(p1x, p1y, p2x, p2y, q1x, q1y, q2x, q2y) {
  const cr = (ax, ay, bx2, by2, cx, cy) => (bx2 - ax) * (cy - ay) - (by2 - ay) * (cx - ax);
  const d1 = cr(q1x, q1y, q2x, q2y, p1x, p1y), d2 = cr(q1x, q1y, q2x, q2y, p2x, p2y);
  const d3 = cr(p1x, p1y, p2x, p2y, q1x, q1y), d4 = cr(p1x, p1y, p2x, p2y, q2x, q2y);
  return ((d1 > 0) !== (d2 > 0) || d1 === 0 || d2 === 0) && ((d3 > 0) !== (d4 > 0) || d3 === 0 || d4 === 0);
}
