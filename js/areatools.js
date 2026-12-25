// areatools.js - the Area tool's area on the ellipsoid, and reading a latitude and longitude for
// the Lat, Lon tool.  The same calculations as MainForm.AreaLatLon.vb in the Windows DrawMap.

const WGS_A = 6378137.0;               // WGS 84 / NAD 83 (GRS 80) semi-major axis, m.
const WGS_E2 = 0.00669438002290;       // GRS 80 eccentricity squared.
const E = Math.sqrt(WGS_E2);
const DEG = Math.PI / 180;
export const SQ_METERS_PER_ACRE = 43560 * 0.3048 * 0.3048;

function authalicQ(sinPhi) {
  return (1 - WGS_E2) * (sinPhi / (1 - WGS_E2 * sinPhi * sinPhi) - 1 / (2 * E) * Math.log((1 - E * sinPhi) / (1 + E * sinPhi)));
}
const QP = authalicQ(1);
const RQ2 = WGS_A * WGS_A * QP / 2;   // Authalic radius squared.

/**
 * Area of a polygon of {lat, lon} points on the ellipsoid, in square meters.  The points are
 * mapped with the cylindrical equal-area projection of the authalic sphere (which keeps areas
 * exactly), then the shoelace formula gives the area.
 */
export function polygonAreaSqMeters(pts) {
  if (!pts || pts.length < 3) return 0;
  const x0 = pts[0].lon * DEG, y0 = authalicQ(Math.sin(pts[0].lat * DEG)) / QP;
  const xs = pts.map((p) => p.lon * DEG - x0);                          // Relative to the first point (precision).
  const ys = pts.map((p) => authalicQ(Math.sin(p.lat * DEG)) / QP - y0);
  let sum = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    sum += xs[i] * ys[j] - xs[j] * ys[i];
  }
  return Math.abs(sum) / 2 * RQ2;
}

/** True if most of a few side midpoints of ring a lie inside ring b (a hole may touch b at a corner). */
function ringInside(a, b) {
  const sides = a.length - 1, n = Math.min(5, sides);
  let hits = 0;
  for (let s = 0; s < n; s++) {
    const i = Math.round(s * sides / n) % sides;
    const x = (a[i].lon + a[i + 1].lon) / 2, y = (a[i].lat + a[i + 1].lat) / 2;
    let inside = false, q = b[b.length - 1];
    for (const p of b) {
      if ((p.lat > y) !== (q.lat > y) && x < q.lon + (y - q.lat) * (p.lon - q.lon) / (p.lat - q.lat)) inside = !inside;
      q = p;
    }
    if (inside) hits++;
  }
  return hits * 2 > n;
}

/**
 * Area of a polygon feature in square meters, for ID.  parts: its rings, each [lon, lat, lon, lat, ...].
 * A ring inside an odd number of larger rings is a hole and is subtracted; the others are added.
 * The direction a ring was drawn in is not used, because some files do not follow the standard.
 * The same rule as PolygonAreas.vb in DrawMapPC2.
 */
export function featureAreaSqMeters(parts) {
  const rings = [];
  for (const c of parts) {
    const pts = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i + 1 < c.length; i += 2) {
      const lon = c[i], lat = c[i + 1];
      pts.push({ lon, lat });
      if (lon < minX) minX = lon;
      if (lon > maxX) maxX = lon;
      if (lat < minY) minY = lat;
      if (lat > maxY) maxY = lat;
    }
    const area = polygonAreaSqMeters(pts);
    if (area > 0) rings.push({ pts, area, minX, minY, maxX, maxY });
  }
  rings.sort((a, b) => b.area - a.area);
  let total = 0;
  rings.forEach((a, i) => {
    let depth = 0;
    for (let j = 0; j < i; j++) {                       // Only a larger ring can hold this one.
      const b = rings[j];
      if (a.minX >= b.minX && a.maxX <= b.maxX && a.minY >= b.minY && a.maxY <= b.maxY && ringInside(a.pts, b.pts)) depth++;
    }
    total += depth % 2 === 0 ? a.area : -a.area;
  });
  return Math.max(0, total);
}

/** "12,345 sq ft (0.283 acres)", with square miles from one square mile up. */
export function featureAreaText(sqMeters) {
  const sqFt = sqMeters / (0.3048 * 0.3048), acres = sqFt / 43560;
  const f = (n, d) => n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  return `${f(sqFt, 0)} sq ft (${f(acres, acres < 10 ? 3 : 2)} acres${acres >= 640 ? `, ${f(acres / 640, 2)} sq mi` : ''})`;
}

/** "12,345 sq ft    0.28 ac    0.00 sq mi". */
export function areaText(sqFt) {
  const f2 = (n) => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${Math.round(sqFt).toLocaleString()} sq ft    ${f2(sqFt / 43560)} ac    ${f2(sqFt / 27878400)} sq mi`;
}

// The accepted latitudes and longitudes (degrees; longitudes west).  Same as MainForm.AreaLatLon.vb.
export const MAX_LAT = 45, MIN_WEST = 65, MAX_WEST = 72;

const DEGREES = /^([NSEW])?\s*([+-])?\s*(\d+(?:\.\d*)?|\.\d+)\s*°?\s*([NSEW])?$/i;

/** A number of degrees; the positive/negative letters set the sign.  Null if it is not one. */
function parseDegrees(text, positive, negative) {
  const m = DEGREES.exec(text.trim());
  if (!m) return null;
  const letter = ((m[1] || '') + (m[4] || '')).toUpperCase();
  if (letter.length > 1) return null;
  if (letter && letter !== positive && letter !== negative) return null;
  if (letter && m[2]) return null;                       // Both a sign and a letter.
  let value = parseFloat(m[3]);
  if (!Number.isFinite(value)) return null;
  if (m[2] === '-' || letter === negative) value = -value;
  return { value, signed: !!m[2] || !!letter };
}

/**
 * A Google Maps address copied from the browser's address bar: its map center and zoom are in
 * "@44.532215,-69.440862,15z" (or, in satellite view, "@lat,lon,1234m", which has no zoom level).
 * The api=1 form "center=lat,lon&zoom=15" is read too.  Returns {lat, lon, zoom} (zoom is null
 * when the address has none), or null when the text is not such an address.
 */
export function parseGoogleMapsAddress(text) {
  if (/goo\.gl\//i.test(text || '')) {
    return { error: 'A short Google link (goo.gl) does not hold the location.  Copy the address from the browser\'s address bar instead.' };
  }
  if (!/google\.[a-z.]+\/maps/i.test(text || '')) return null;
  const num = '(-?\\d+(?:\\.\\d+)?)';
  let m = new RegExp(`@${num},${num}(?:,(\\d+(?:\\.\\d+)?)z)?`).exec(text);
  if (m) return { lat: Number(m[1]), lon: Number(m[2]), zoom: m[3] ? Number(m[3]) : null };
  m = new RegExp(`[?&](?:center|ll)=${num}(?:,|%2C)${num}`, 'i').exec(text);
  if (m) {
    const z = /[?&]zoom=(\d+(?:\.\d+)?)/i.exec(text);
    return { lat: Number(m[1]), lon: Number(m[2]), zoom: z ? Number(z[1]) : null };
  }
  return { error: 'This Google Maps address has no map center in it.  Move the Google map a little, then copy the address bar again.' };
}

/**
 * Read a latitude and a longitude in decimal degrees.  A letter N, S, E or W before or after a
 * number gives its sign.  Both may be typed in the latitude box ("44.31, -69.78") with the
 * longitude box left empty.  A longitude typed without a sign or letter is west.  The latitude must
 * be MAX_LAT or less and the longitude MIN_WEST to MAX_WEST degrees west; the point may be outside
 * the map.  Returns {lat, lon} or {error}.
 */
export function parseLatLon(latText, lonText) {
  latText = (latText || '').trim();
  lonText = (lonText || '').trim();
  const g = parseGoogleMapsAddress(latText);
  if (g) {
    if (g.error) return g;
    if (g.lat < -90 || g.lat > MAX_LAT) return { error: `The Google Maps address is at latitude ${g.lat}; it must be ${MAX_LAT} or less.` };
    if (g.lon < -MAX_WEST || g.lon > -MIN_WEST) return { error: `The Google Maps address is at longitude ${g.lon}; it must be ${MIN_WEST} to ${MAX_WEST} west.` };
    return g;
  }
  if (!lonText) {
    const parts = latText.split(/[,;]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length === 2) [latText, lonText] = parts;
  }
  if (!latText) return { error: 'Type the latitude.' };
  if (!lonText) return { error: 'Type the longitude.' };
  const la = parseDegrees(latText, 'N', 'S');
  if (!la) return { error: 'The latitude is not a number in decimal degrees.' };
  const lo = parseDegrees(lonText, 'E', 'W');
  if (!lo) return { error: 'The longitude is not a number in decimal degrees.' };
  let lon = lo.value;
  if (!lo.signed && lon > 0) lon = -lon;                 // West without the minus sign.
  if (la.value < -90 || la.value > MAX_LAT) return { error: `The latitude must be ${MAX_LAT} or less.` };
  if (lon < -MAX_WEST || lon > -MIN_WEST) return { error: `The longitude must be ${MIN_WEST} to ${MAX_WEST} west (-${MAX_WEST} to -${MIN_WEST}).` };
  return { lat: la.value, lon };
}
