// config.js - reads DrawMap_LinesAndPoints.cfg, with the same keys and rules as the desktop
// DrawMap (one KEY=value per line; a line starting with ;, # or ' is a comment).
//
//   NUM_LAYERS_TO_DISPLAY  Number of layers to draw (NUM_LAYERS is accepted too).
//   LAYERn                 Shape file of layer n (.SHP; its .SHX, .DBF and .PRJ beside it).
//                          In the web app only the file name counts: the file is looked for in
//                          the opened folder and its subfolders.
//   LAYERn_SYMBOL_TYPE     Points: DOT, SQUARE, TRIANGLE, DIAMOND, CROSS or STAR (default DOT).
//                          Lines and polygons: LINE (the default).
//   LAYERn_SYMBOL_SIZE_MM  Symbol size, or line width for LINE, in millimeters (default 1).
//   LAYERn_SYMBOL_COLOR    Color name (RED, DarkGreen, PALE YELLOW ...), #RRGGBB, or R,G,B.
//                          LAYERn_SYNBOL_COLOR is accepted too.  Default RED.
//   LAYERn_COLOR_FIELD     Color the features by the value of this DBF field: points and lines are
//                          drawn in the color, polygons are filled with it (see FILL_OPACITY).  Needs
//                          COLOR_RANGES or COLOR_VALUES.  Other features keep the layer's own colors.
//   LAYERn_COLOR_RANGES    Ranges of numbers and their colors, e.g. 0-100:BLUE, 100-500:GREEN, 500+:RED.
//                          A range includes its lower number but not its upper one; 500+ is 500 and
//                          over, <0 is under 0.  The highest range is drawn on top.  A name for the
//                          legend may follow a second colon, e.g. 500+:RED:Large.
//   LAYERn_COLOR_VALUES    Single values, text or numbers, with their colors and (optional) names for
//                          the legend, e.g. D:BLUE:Democrat, R:RED:Republican.  Capitals do not count.
//                          A value or name with , ; or : goes in double quotes; "" is the blank value.
//   LAYERn_COLOR_SIZES_MM  Line layers with COLOR_VALUES: the line width of some of the values in
//                          millimeters, e.g. MEDIUM:0.3, LARGE:0.5.  The others are SYMBOL_SIZE_MM wide.
//   LAYERn_INDEX_FIELD     Line layers: draw index contours bolder, e.g. CONTOUR.  A line whose value
//                          is a whole multiple of INDEX_EVERY is an index contour.  Not with COLOR_FIELD.
//   LAYERn_INDEX_EVERY     The index interval in the field's units, e.g. 10 (needed with INDEX_FIELD).
//   LAYERn_INDEX_SIZE_MM   Line width of the index contours in millimeters (default: twice SYMBOL_SIZE_MM).
//   LAYERn_INDEX_COLOR     Color of the index contours (default: SYMBOL_COLOR).
//   LAYERn_HIGHLIGHT       Line layers with COLOR_FIELD or INDEX_FIELD: a see-through band, like a
//                          highlighter pen, under the lines whose value is in these ranges, written
//                          like COLOR_RANGES, e.g. 302+:ORANGE:Over 300 ft.  The lines keep their own
//                          colors and widths.  Each range is a row of the legend.
//   LAYERn_HIGHLIGHT_SIZE_MM   The band's width in millimeters (default 2).
//   LAYERn_HIGHLIGHT_OPACITY   The band's opacity, 0 to 100 percent (default 50).
//   LAYERn_FILL_COLOR      Polygon layers: fill color, written the same way (default: no fill).
//                          The outline is still drawn on top in SYMBOL_COLOR; holes stay empty.
//   LAYERn_FILL_OPACITY    Opacity of the fill in percent, 0 to 100 (default 100 = solid).
//   LAYERn_LOOKUP_FIELDS   DBF fields for a Find box on this layer, e.g. StreetName,LCity: they are
//                          listed for each match (one row per different combination).  Each
//                          layer that has it gets its own box.
//   LAYERn_LOOKUP_SEARCH   The lookup fields searched, e.g. RD1,RD2 (default: the first one).
//                          With two or more, "MAIN ST & ELM" finds one name in each field.
//   LAYERn_LOOKUP_LABEL    The box's label (default: the first lookup field).
//   LAYERn_LOOKUP_SORT     Lookup fields the match list is sorted by, e.g. TOWN (default: names
//                          that start with the text first, then the others).
//   LAYERn_LOOKUP_ORDER    Position of the box among the Find boxes, 1 = leftmost (default: the
//                          layer number).
//   LAYERn_LOOKUP_SUFFIX   A street suffix field (e.g. SUFFIX) searched together with the first
//                          search field: "MAIN ST" finds StreetName MAIN with Suffix ST.  It must
//                          also be in LOOKUP_FIELDS.  The box gets the List of Suffixes button.
//   STREET_SUFFIX_FILE     A CSV file with columns SUFFIX and VALUE (e.g. ST,STREET).  Find Street
//                          and Find Address get a List of Suffixes button that lists it and puts the
//                          chosen suffix in the text; a FULL name typed (MAIN STREET) is searched
//                          as its suffix (MAIN ST).  Only the file name counts (looked for like
//                          the layers).
//   LAYERn_ADDRESS_RANGES  Line layers: the four house-number fields, left from, left to, right
//                          from, right to (e.g. L_ADD_FROM,L_ADD_TO,R_ADD_FROM,R_ADD_TO).  Adds a
//                          Find Address item: "25 MAIN ST, AUGUSTA" puts a dot at number 25.
//   LAYERn_ADDRESS_STREET  The street name fields, joined with spaces (e.g. STREETNAME,SUFFIX).
//   LAYERn_ADDRESS_TOWN    The town field (e.g. LCITY); optional.
//   LAYERn_ADDRESS_LABEL   The item's label (default: Address).
//   LAYERn_ADDRESS_ORDER   Its position among the Find items (default: the layer number).
//   LAYERn_LABEL_FIELDS    Line layers: label the lines with these DBF fields, joined with spaces
//                          (e.g. StreetName,Suffix).  Labels follow the lines; overlapping labels
//                          and repeats of a name close together are left out.
//   LAYERn_LABEL_SCALE     Labels are shown when the map scale is this many feet to the inch on
//                          screen or less, that is, zoomed in at least that far (default 200).
//   LAYERn_LABEL_POSITION  Where the labels go:  ABOVE the line (the default, for street names),
//                          ON_LINE (in the line, which is left out under the text, in the line's
//                          color, as contour numbers on topographic maps), or ON_INDEX (the same,
//                          on the index contours only; needs LAYERn_INDEX_FIELD).
//   LAYERn_MAPTIP          DBF fields shown in a small box above a feature while the mouse is
//                          within 10 feet of it (not on a phone: it has no mouse).
//   LAYERn_MAPTIP_COLOR    The box's background color (default WHITE, the LEGEND box's).
//   LAYERn_MAPTIP_OPACITY  The box's opacity in percent, 0 to 100 (default 78, the LEGEND box's).
//   LAYERn_MAPTIP_SIZE     The size of the box and its text in percent, 50 to 300 (default 100).  Web only.
//   LAYERn_MAPTIP_FIELD_NAMES  T (the default): "RD1: MAIN ST"; F: the value only, "MAIN ST".
//   LAYERn_MAPTIP_COMMA    The fields side by side on one line: T puts ", " between them, F (the
//   LAYERn_MAPTIP_FORMAT   The MapTip's own wording: each {FIELD} (one of the MAPTIP fields) is
//                          replaced by its value, e.g. {RD1} & {RD2} gives "MAIN ST & ELM ST"; it takes
//                          the place of _FIELD_NAMES and _COMMA.  No MapTip if every field is empty.
//                          default) a space.  The MAPTIP_ settings need LAYERn_MAPTIP.
//   LAYERn_COUNT_GROUP     Tools > Show > Counts within a box lists the layer's features in the box by this
//                          DBF field (one field, e.g. ZONE), with a count for each value.
//   LAYERn_COUNT_SUM       Counts within a box totals these number fields (e.g. ACRES), for the layer and per
//                          COUNT_GROUP value.  Without either, the layer gets a plain count.
//   LAYERn_WHATS_HERE      What Find > What's Here lists for this layer: DBF fields, each with a word before it
//                          if you like, e.g. LinkID:Map-Block-Lot, CALC_ACRES (the area from the shape).
//                          Default: the layer's MapTip, else a name field.  Polygon and line layers.  As DrawMapPC2.
//   LAYERn_WHATS_HERE_LABEL  The word that starts its line, e.g. Parcel (default: the Shape file's name).
//   LAYERn_START_OFF       T: the layer is turned off in the legend until you turn it on (default F).  Your own
//                          choice in the legend is kept from then on.  As DrawMapPC2.
//   LAYERn_MIN_SCALE       The layer is drawn only at this many feet to the inch or more (zoomed out).
//   LAYERn_MAX_SCALE       The layer is drawn only at this many feet to the inch or less (zoomed in),
//                          e.g. 2000 for parcels.  Outside its scales a layer is not drawn, labelled,
//                          identified or MapTipped, and its legend name is gray.  As DrawMapPC2.
//   LAYER_ORDER_BOTTOM_TO_TOP  The drawing order as layer numbers, e.g. 10,8,3,7,4,5,2,1,6,9: the first
//                          is drawn first (at the bottom), the last on top.  The legend lists the
//                          layers the other way round, the top layer in its first row.  Numbers above
//                          NUM_LAYERS_TO_DISPLAY are left out; layers not listed are drawn first,
//                          under the others, highest number first.  Default: the highest-numbered
//                          layer first, so LAYER1 ends up on top.  As DrawMapPC2.
//   MAP_BACKGROUND_COLOR   Map background color, written the same way.  Default WHITE.
//   LOWER_LEFT_LAT_LON     One corner of the extract box: Lat,Lon in decimal degrees.
//   UPPER_RIGHT_LAT_LON    The opposite corner.  If both are left out, the whole Shape files
//                          are drawn.
//   WORKING_FOLDER, LAYERn_CREATE_SIDX   Accepted but not used by the web app.
//
// Route tool (fastest route between two clicked points):
//   ROADS_SHAPEFILE        The roads Shape file (UTM).  The Route button appears when it is given.
//   GRAPH_FILE             The road network file (.rgraph) built from it by the Windows DrawMap.
//                          Only the file name counts; it is looked for in the opened folder and
//                          its subfolders.  Default: the roads file's name with .rgraph.
//   PENALTY_FACTOR         Travel time factor for PENALTY_CLASSES roads (default 3).
//   The other routing keys (SPEED_FIELD, ONEWAY_FIELD, ... see the Windows DrawMap) are used
//   when the network file is built, so they are accepted but not used here.

export const CONFIG_FILE_NAME = 'DrawMap_LinesAndPoints.cfg';
const MAX_LAYERS = 50;
export const LEGEND_ALPHA = 200;   // The LEGEND box: white at this alpha (about 78% opaque), as in the Windows DrawMap.
export const SYMBOLS = ['DOT', 'SQUARE', 'TRIANGLE', 'DIAMOND', 'CROSS', 'STAR', 'LINE'];

const ROUTING_KEYS = ['ROADS_SHAPEFILE', 'GRAPH_FILE', 'SPEED_FIELD', 'ONEWAY_FIELD', 'ONEWAY_FORWARD',
  'ONEWAY_BACKWARD', 'CLASS_FIELD', 'NAME_FIELDS', 'EXCLUDED_CLASSES', 'PENALTY_CLASSES', 'PENALTY_FACTOR',
  'DEFAULT_SPEED_MPH', 'SNAP_TOLERANCE_M', 'TEST_ROUTES'];
const FIXED_KEYS = ['NUM_LAYERS_TO_DISPLAY', 'NUM_LAYERS', 'LAYER_ORDER_BOTTOM_TO_TOP', 'WORKING_FOLDER', 'LOWER_LEFT_LAT_LON',
  'UPPER_RIGHT_LAT_LON', 'MAP_BACKGROUND_COLOR', 'STREET_SUFFIX_FILE', ...ROUTING_KEYS];
const LAYER_KEY = /^LAYER(\d+)(_CREATE_SIDX|_SYMBOL_TYPE|_SYMBOL_SIZE_MM|_SYMBOL_COLOR|_SYNBOL_COLOR|_COLOR_FIELD|_COLOR_RANGES|_COLOR_VALUES|_COLOR_SIZES_MM|_INDEX_FIELD|_INDEX_EVERY|_INDEX_SIZE_MM|_INDEX_COLOR|_HIGHLIGHT|_HIGHLIGHT_SIZE_MM|_HIGHLIGHT_OPACITY|_FILL_COLOR|_FILL_OPACITY|_LOOKUP_FIELDS|_LOOKUP_SEARCH|_LOOKUP_LABEL|_LOOKUP_ORDER|_LOOKUP_SORT|_LOOKUP_SUFFIX|_ADDRESS_RANGES|_ADDRESS_STREET|_ADDRESS_TOWN|_ADDRESS_LABEL|_ADDRESS_ORDER|_LABEL_FIELDS|_LABEL_SCALE|_LABEL_POSITION|_MAPTIP|_MAPTIP_COLOR|_MAPTIP_OPACITY|_MAPTIP_SIZE|_MAPTIP_FIELD_NAMES|_MAPTIP_COMMA|_MAPTIP_FORMAT|_MIN_SCALE|_MAX_SCALE|_COUNT_GROUP|_COUNT_SUM|_WHATS_HERE|_WHATS_HERE_LABEL|_START_OFF)?$/i;

/**
 * Parse the configuration text.  Returns
 *   { errors: [], layers: [{number, name, shapePath, symbolType, symbolTypeGiven, symbolSizeMm, color}],
 *     useWholeFiles, searchBox: {minX, minY, maxX, maxY} | null, background: [r,g,b] }
 * (X = Lon, Y = Lat).  All problems are collected so the file can be fixed in one pass.
 */
export function parseConfig(text) {
  const lines = text.split(/\r\n|\r|\n/);
  const errors = [];
  const values = new Map();          // First value of each key (upper case).

  // Check every line: unknown keys, missing '=', two settings on a line, conflicting duplicates.
  lines.forEach((line, i) => {
    const t = line.trim();
    if (t.length === 0 || t[0] === ';' || t[0] === '#' || t[0] === "'") return;
    const where = `Line ${i + 1}: `;
    const eq = t.indexOf('=');
    const key = (eq > 0 ? t.substring(0, eq) : t).trim();
    const val = eq > 0 ? t.substring(eq + 1).trim() : '';
    const ukey = key.toUpperCase();
    if (!FIXED_KEYS.includes(ukey) && !LAYER_KEY.test(key)) {
      errors.push(`${where}unknown setting "${key}".`);
    } else if (eq < 0) {
      errors.push(`${where}"${key}" has no "=".`);
    } else if (val.includes('=')) {
      errors.push(`${where}more than one "=" (put each setting on its own line).`);
    } else if (values.has(ukey) && values.get(ukey).toUpperCase() !== val.toUpperCase()) {
      errors.push(`${where}${key} is given twice with different values ("${values.get(ukey)}" and "${val}").`);
    } else if (!values.has(ukey)) {
      values.set(ukey, val);
    }
  });
  const value = (k) => values.get(k.toUpperCase()) || '';

  const cfg = { errors, layers: [], useWholeFiles: false, searchBox: null, background: [255, 255, 255] };

  // LOWER_LEFT_LAT_LON / UPPER_RIGHT_LAT_LON: both, or neither (= the whole Shape files).
  const givenLL = value('LOWER_LEFT_LAT_LON').length > 0;
  const givenUR = value('UPPER_RIGHT_LAT_LON').length > 0;
  cfg.useWholeFiles = !givenLL && !givenUR;
  if (!cfg.useWholeFiles) {
    if (!givenLL || !givenUR) {
      errors.push(`${givenLL ? 'UPPER_RIGHT_LAT_LON' : 'LOWER_LEFT_LAT_LON'} is missing (give both corners, or neither to draw the whole Shape files).`);
    } else {
      const a = readLatLon('LOWER_LEFT_LAT_LON', value, errors);
      const b = readLatLon('UPPER_RIGHT_LAT_LON', value, errors);
      if (a && b) {
        cfg.searchBox = {
          minX: Math.min(a.lon, b.lon), minY: Math.min(a.lat, b.lat),
          maxX: Math.max(a.lon, b.lon), maxY: Math.max(a.lat, b.lat),
        };
        if (cfg.searchBox.maxX <= cfg.searchBox.minX || cfg.searchBox.maxY <= cfg.searchBox.minY) {
          errors.push('LOWER_LEFT_LAT_LON and UPPER_RIGHT_LAT_LON give a box with zero width or height.');
        }
      }
    }
  }

  // MAP_BACKGROUND_COLOR (default white)
  const bg = value('MAP_BACKGROUND_COLOR');
  if (bg.length > 0) {
    const c = parseColor(bg);
    if (c) cfg.background = c;
    else errors.push(`MAP_BACKGROUND_COLOR must be a color name, #RRGGBB, or R,G,B (found "${bg}").`);
  }

  // NUM_LAYERS_TO_DISPLAY (or NUM_LAYERS)
  let countText = value('NUM_LAYERS_TO_DISPLAY');
  if (countText.length === 0) countText = value('NUM_LAYERS');
  let count = 0;
  if (countText.length === 0) {
    errors.push('NUM_LAYERS_TO_DISPLAY is missing.');
  } else if (!/^[+-]?\d+$/.test(countText) || +countText < 1 || +countText > MAX_LAYERS) {
    errors.push(`NUM_LAYERS_TO_DISPLAY must be a whole number from 1 to ${MAX_LAYERS} (found "${countText}").`);
  } else {
    count = +countText;
  }

  for (let n = 1; n <= count; n++) cfg.layers.push(readLayer(n, value, errors));

  // LAYER_ORDER_BOTTOM_TO_TOP: cfg.drawOrder, indexes into cfg.layers in drawing order, bottom first
  // (each layer once).  Numbers past the layers drawn are left out and repeats count once; layers
  // not listed go first (under the others), highest number first.
  const listed = [];
  for (const part of value('LAYER_ORDER_BOTTOM_TO_TOP').split(/[,; ]+/).filter((s) => s.length > 0)) {
    if (!/^\d+$/.test(part) || +part < 1) {
      errors.push(`LAYER_ORDER_BOTTOM_TO_TOP must be layer numbers separated by commas, e.g. 3,1,2 (found "${part}").`);
      break;
    }
    if (+part <= count && !listed.includes(+part - 1)) listed.push(+part - 1);
  }
  cfg.drawOrder = [];
  for (let k = count - 1; k >= 0; k--) if (!listed.includes(k)) cfg.drawOrder.push(k);
  cfg.drawOrder.push(...listed);

  // Route tool: {graphName, penaltyFactor}, or null when ROADS_SHAPEFILE is not given.
  cfg.routing = null;
  const roads = value('ROADS_SHAPEFILE');
  if (roads.length > 0) {
    const graphPath = value('GRAPH_FILE') || roads.replace(/\.shp$/i, '') + '.rgraph';
    const pf = value('PENALTY_FACTOR');
    let penaltyFactor = 3;
    if (pf.length > 0) {
      if (!Number.isFinite(+pf) || +pf < 1) errors.push(`PENALTY_FACTOR must be a number of 1 or more (found "${pf}").`);
      else penaltyFactor = +pf;
    }
    cfg.routing = { graphName: graphPath.split(/[\\/]/).pop(), penaltyFactor };
  }
  // STREET_SUFFIX_FILE: the suffix list's file name ('' = none).
  cfg.suffixFile = value('STREET_SUFFIX_FILE').split(/[\\/]/).pop();
  return cfg;
}

/**
 * The STREET_SUFFIX_FILE CSV: a header row naming the columns SUFFIX and VALUE (any order, case
 * ignored; other columns are ignored; with only two columns, the one that is not SUFFIX is the
 * full name whatever it is called), then one suffix per row.  Values may be in double quotes.
 * Returns {list: [{suffix, full}] in file order (upper case), error: ''}.
 */
/** Whether layer lc is drawn at a map scale of feetPerInch (LAYERn_MIN_SCALE and _MAX_SCALE). */
export function inScaleRange(lc, feetPerInch) {
  if (lc.maxScale > 0 && feetPerInch > lc.maxScale) return false;
  if (lc.minScale > 0 && feetPerInch < lc.minScale) return false;
  return true;
}

/** The field names in a MAPTIP_FORMAT, in order ("{RD1} & {RD2}": RD1, RD2). */
export function formatFields(format) {
  return [...format.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1].trim());
}

/** MAPTIP_FORMAT text: each {FIELD} replaced by value(name), runs of spaces made one, trimmed; '' when every field is empty. */
export function applyFormat(format, value) {
  let any = false;
  const t = format.replace(/\{([^{}]+)\}/g, (_, f) => { const v = String(value(f.trim()) ?? '').trim(); if (v) any = true; return v; });
  return any ? t.replace(/\s+/g, ' ').trim() : '';
}

/** A COLOR_SIZES_MM setting, e.g. "INTERSTATE:0.8, US:0.5": the sizeMm of those COLOR_VALUES (as ColorRanges.vb). */
export function readColorSizes(key, text, list, errors) {
  const pattern = /\s*("[^"]*"|[^,;:"]+):\s*(\d+\.?\d*|\.\d+)\s*(?:[,;]|$)/y;
  const unquote = (s) => { const t = s.trim(); return t.length >= 2 && t[0] === '"' ? t.slice(1, -1).trim() : t; };
  let at = 0;
  while (text.slice(at).trim().length > 0) {
    pattern.lastIndex = at;
    const m = pattern.exec(text);
    if (!m) {
      errors.push(`${key} must be values with line widths, like INTERSTATE:0.8, US:0.5 (problem at "${text.slice(at).trim()}").`);
      return;
    }
    at = pattern.lastIndex;
    const shown = unquote(m[1]), mm = Number(m[2]);
    const r = list.find((x) => x.value === normalizeValue(shown));
    if (!r) errors.push(`${key}: "${shown}" is not one of the COLOR_VALUES.`);
    else if (r.sizeMm > 0) errors.push(`${key}: the value "${shown}" is given twice.`);
    else if (!(mm > 0 && mm <= 50)) errors.push(`${key}: the width of "${shown}" must be greater than 0 and at most 50.`);
    else r.sizeMm = mm;
  }
}

export function parseSuffixCsv(text) {
  const rows = text.split(/\r\n|\r|\n/).filter((l) => l.trim().length > 0).map(splitCsvLine);
  if (rows.length === 0) return { list: [], error: 'the file is empty.' };
  const head = rows[0].map((h) => h.trim().toUpperCase());
  const s = head.indexOf('SUFFIX');
  let f = head.indexOf('VALUE');
  if (f < 0) f = head.indexOf('FULL');                    // The older name.
  if (f < 0 && s >= 0 && head.length === 2) f = 1 - s;   // Two columns: the other one is the full name, whatever its name.
  if (s < 0 || f < 0) return { list: [], error: 'the first row must name the columns SUFFIX and VALUE.' };
  const list = [], seen = new Set();
  for (const r of rows.slice(1)) {
    const suffix = (r[s] || '').trim().toUpperCase(), full = (r[f] || '').trim().toUpperCase();
    if (!suffix || seen.has(suffix + '\t' + full)) continue;
    seen.add(suffix + '\t' + full);
    list.push({ suffix, full });
  }
  return { list, error: list.length ? '' : 'it has no rows after the header.' };
}

/** One CSV line: comma-separated, "quoted" values may hold commas and "" for a quote. */
function splitCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/**
 * Put a chosen suffix in typed street text: the last word of the street part (before a comma) is
 * replaced when it is already a suffix or FULL name from the list, else the suffix is added.
 * "25 MAIN STREET, AUGUSTA" + ST -> "25 MAIN ST, AUGUSTA".
 */
export function applySuffix(text, suffix, list) {
  const comma = text.indexOf(',');
  const street = (comma >= 0 ? text.slice(0, comma) : text).trim(), rest = comma >= 0 ? text.slice(comma) : '';
  const words = street.split(/\s+/).filter((w) => w.length > 0);
  const known = (w) => list.some((x) => x.suffix === w.toUpperCase() || x.full === w.toUpperCase());
  if (words.length > 1 && known(words[words.length - 1])) words[words.length - 1] = suffix; else words.push(suffix);
  return words.join(' ') + rest;
}

/** A FULL name at the end of the street part is searched as its suffix: "MAIN STREET" -> "MAIN ST". */
export function fullToSuffix(text, list) {
  const comma = text.indexOf(',');
  const street = (comma >= 0 ? text.slice(0, comma) : text).trim(), rest = comma >= 0 ? text.slice(comma) : '';
  const words = street.split(/\s+/).filter((w) => w.length > 0);
  if (words.length < 2) return text;
  const last = words[words.length - 1].toUpperCase();
  if (list.some((x) => x.suffix === last)) return text;          // Already a suffix (ST, or CT that is also a FULL elsewhere).
  const hit = list.find((x) => x.full === last);
  if (!hit) return text;
  words[words.length - 1] = hit.suffix;
  return words.join(' ') + rest;
}

function readLayer(n, value, errors) {
  const key = `LAYER${n}`;
  const layer = {
    number: n, name: key, shapePath: value(key), symbolType: 'DOT', symbolTypeGiven: false,
    symbolSizeMm: 1.0, color: [255, 0, 0], lookupFields: [], lookupSearch: [], lookupSort: [], lookupLabel: '', lookupOrder: n, lookupSuffix: '',
    address: null,   // Find Address: {ranges: [4 fields], street: [fields], town: field or '', label, order}
    labelFields: [], labelScale: 200,   // Labels along the lines: DBF fields, shown at labelScale feet per inch or less.
  };
  const fieldList = (k) => {
    const s = value(`${key}${k}`);
    if (s.length === 0) return [];
    const names = s.split(/[,;]/).map((f) => f.trim()).filter((f) => f.length > 0);
    if (names.some((f) => !/^[A-Za-z0-9_]{1,11}$/.test(f))) {
      errors.push(`${key}${k} must be DBF field names separated by commas (found "${s}").`);
      return [];
    }
    return names;
  };
  layer.lookupFields = fieldList('_LOOKUP_FIELDS');
  if (layer.lookupFields.length > 0) {
    layer.lookupSearch = fieldList('_LOOKUP_SEARCH');
    if (layer.lookupSearch.length === 0) layer.lookupSearch = [layer.lookupFields[0]];
    const missing = layer.lookupSearch.filter((s) => !layer.lookupFields.some((f) => f.toUpperCase() === s.toUpperCase()));
    if (missing.length > 0) errors.push(`${key}_LOOKUP_SEARCH fields must also be in ${key}_LOOKUP_FIELDS (not there: ${missing.join(', ')}).`);
    layer.lookupSort = fieldList('_LOOKUP_SORT');
    const notListed = layer.lookupSort.filter((s) => !layer.lookupFields.some((f) => f.toUpperCase() === s.toUpperCase()));
    if (notListed.length > 0) errors.push(`${key}_LOOKUP_SORT fields must also be in ${key}_LOOKUP_FIELDS (not there: ${notListed.join(', ')}).`);
    const suffix = fieldList('_LOOKUP_SUFFIX');
    if (suffix.length > 1) errors.push(`${key}_LOOKUP_SUFFIX must be one field.`);
    else if (suffix.length === 1 && !layer.lookupFields.some((f) => f.toUpperCase() === suffix[0].toUpperCase())) {
      errors.push(`${key}_LOOKUP_SUFFIX field must also be in ${key}_LOOKUP_FIELDS (not there: ${suffix[0]}).`);
    } else if (suffix.length === 1) layer.lookupSuffix = suffix[0];
    layer.lookupLabel = value(`${key}_LOOKUP_LABEL`) || layer.lookupFields[0];
    const order = value(`${key}_LOOKUP_ORDER`);
    if (order.length > 0) {
      if (/^\d{1,3}$/.test(order)) layer.lookupOrder = +order;
      else errors.push(`${key}_LOOKUP_ORDER must be a whole number (found "${order}").`);
    }
  }
  const ranges = fieldList('_ADDRESS_RANGES');
  const street = fieldList('_ADDRESS_STREET');
  const town = fieldList('_ADDRESS_TOWN');
  const addressGiven = ['_ADDRESS_RANGES', '_ADDRESS_STREET', '_ADDRESS_TOWN', '_ADDRESS_LABEL', '_ADDRESS_ORDER']
    .some((k) => value(key + k).length > 0);
  if (addressGiven) {
    const before = errors.length;
    if (ranges.length !== 4) errors.push(`${key}_ADDRESS_RANGES must be four fields: left from, left to, right from, right to.`);
    if (street.length === 0) errors.push(`${key}_ADDRESS_STREET is missing (the street name fields, e.g. STREETNAME,SUFFIX).`);
    if (town.length > 1) errors.push(`${key}_ADDRESS_TOWN must be one field.`);
    let order = n;
    const o = value(`${key}_ADDRESS_ORDER`);
    if (o.length > 0) {
      if (/^\d{1,3}$/.test(o)) order = +o;
      else errors.push(`${key}_ADDRESS_ORDER must be a whole number (found "${o}").`);
    }
    if (errors.length === before) {
      layer.address = { ranges, street, town: town[0] || '', label: value(`${key}_ADDRESS_LABEL`) || 'Address', order };
    }
  }
  // LAYERn_LABEL_FIELDS, _LABEL_SCALE (field names are checked against the DBF when the labels are read).
  layer.labelFields = fieldList('_LABEL_FIELDS');
  const ls = value(`${key}_LABEL_SCALE`);
  if (ls.length > 0) {
    const ft = Number(ls);
    if (Number.isFinite(ft) && ft > 0) layer.labelScale = ft;
    else errors.push(`${key}_LABEL_SCALE must be a number of feet to the inch greater than 0 (found "${ls}").`);
  }
  // LAYERn_MAPTIP (fields shown in a box while the mouse is near a feature; checked against the
  // DBF when a record is read), _MAPTIP_COLOR and _MAPTIP_OPACITY (the box; default the LEGEND
  // box's white at 78%), _MAPTIP_FIELD_NAMES (T: "RD1: MAIN ST"; F: "MAIN ST") and _MAPTIP_COMMA
  // (T: ", " between the fields; F: a space).  As in the Windows DrawMap (AppConfig.vb).
  layer.mapTipFields = fieldList('_MAPTIP');
  layer.mapTipColor = [255, 255, 255];
  layer.mapTipAlpha = LEGEND_ALPHA;
  const tc = value(`${key}_MAPTIP_COLOR`), to = value(`${key}_MAPTIP_OPACITY`);
  const tn = value(`${key}_MAPTIP_FIELD_NAMES`), tm = value(`${key}_MAPTIP_COMMA`);
  if ((tc || to || tn || tm) && !value(`${key}_MAPTIP`)) {
    errors.push(`${key}_MAPTIP_COLOR, _MAPTIP_OPACITY, _MAPTIP_FIELD_NAMES and _MAPTIP_COMMA need ${key}_MAPTIP.`);
  }
  if (tc) {
    const rgb = parseColor(tc);
    if (rgb) layer.mapTipColor = rgb;
    else errors.push(`${key}_MAPTIP_COLOR must be a color name, #RRGGBB, or R,G,B (found "${tc}").`);
  }
  if (to) {
    const pct = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(to) ? parseFloat(to) : NaN;
    if (!(pct >= 0 && pct <= 100)) errors.push(`${key}_MAPTIP_OPACITY must be a percentage from 0 to 100 (found "${to}").`);
    else layer.mapTipAlpha = Math.round(pct * 2.55);
  }
  layer.mapTipSize = 1;                  // _MAPTIP_SIZE: the box and its text, 1 = 100 percent.
  const ts = value(`${key}_MAPTIP_SIZE`);
  if (ts) {
    const pct = /^\d+(\.\d+)?$/.test(ts) ? parseFloat(ts) : NaN;
    if (!value(`${key}_MAPTIP`)) errors.push(`${key}_MAPTIP_SIZE needs ${key}_MAPTIP.`);
    else if (!(pct >= 50 && pct <= 300)) errors.push(`${key}_MAPTIP_SIZE must be a percentage from 50 to 300 (found "${ts}").`);
    else layer.mapTipSize = pct / 100;
  }
  const trueFalse = (k, text, dflt) => {
    const u = text.toUpperCase();
    if (u === '') return dflt;
    if (u === 'T' || u === 'TRUE') return true;
    if (u === 'F' || u === 'FALSE') return false;
    errors.push(`${key}${k} must be T or F (found "${text}").`);
    return dflt;
  };
  layer.mapTipFieldNames = trueFalse('_MAPTIP_FIELD_NAMES', tn, true);
  layer.mapTipComma = trueFalse('_MAPTIP_COMMA', tm, false);
  // LAYERn_MAPTIP_FORMAT: each {FIELD} (one of the MAPTIP fields) replaced by its value.
  layer.mapTipFormat = '';
  const tf = value(`${key}_MAPTIP_FORMAT`);
  if (tf) {
    const names = formatFields(tf);
    if (!layer.mapTipFields.length) errors.push(`${key}_MAPTIP_FORMAT needs ${key}_MAPTIP.`);
    else if (!names.length) errors.push(`${key}_MAPTIP_FORMAT must name at least one field in braces, for example {RD1} & {RD2} (found "${tf}").`);
    else {
      const missing = names.filter((f) => !layer.mapTipFields.some((m) => m.toUpperCase() === f.toUpperCase()));
      if (missing.length) errors.push(`${key}_MAPTIP_FORMAT names ${missing.join(', ')}, which is not in ${key}_MAPTIP.`);
      else layer.mapTipFormat = tf;
    }
  }
  // LAYERn_WHATS_HERE: FIELD or FIELD:word, separated by commas (the fields are checked at the click), and its label.
  layer.whatsHere = [];
  for (const item of value(`${key}_WHATS_HERE`).split(',').map((s) => s.trim()).filter(Boolean)) {
    const at = item.indexOf(':'), field = (at < 0 ? item : item.slice(0, at)).trim();
    if (/^[A-Za-z0-9_]{1,11}$/.test(field)) layer.whatsHere.push({ field, label: at < 0 ? '' : item.slice(at + 1).trim() });
    else errors.push(`${key}_WHATS_HERE must be DBF field names separated by commas, each with a word after a colon if you like (found "${item}").`);
  }
  layer.whatsHereLabel = value(`${key}_WHATS_HERE_LABEL`);
  layer.startOff = trueFalse('_START_OFF', value(`${key}_START_OFF`), false);
  // LAYERn_COUNT_GROUP (one field) and _COUNT_SUM (number fields): Tools > Show > Counts within a box
  // lists the features in the box by that field, with totals (checked against the DBF when counted).
  const cg = fieldList('_COUNT_GROUP');
  if (cg.length > 1) errors.push(`${key}_COUNT_GROUP must be one DBF field name (found "${value(`${key}_COUNT_GROUP`)}").`);
  layer.countGroup = cg.length === 1 ? cg[0] : '';
  layer.countSums = fieldList('_COUNT_SUM');
  // LAYERn_MIN_SCALE and _MAX_SCALE: drawn only between these map scales (feet to the inch; 0 = no limit).
  const scaleLimit = (k) => {
    const t = value(`${key}${k}`);
    if (!t) return 0;
    const ft = Number(t);
    if (Number.isFinite(ft) && ft > 0) return ft;
    errors.push(`${key}${k} must be a number of feet to the inch greater than 0 (found "${t}").`);
    return 0;
  };
  layer.minScale = scaleLimit('_MIN_SCALE');
  layer.maxScale = scaleLimit('_MAX_SCALE');
  if (layer.minScale > 0 && layer.maxScale > 0 && layer.minScale >= layer.maxScale) {
    errors.push(`${key}_MIN_SCALE must be less than ${key}_MAX_SCALE.`);
    layer.minScale = 0; layer.maxScale = 0;
  }
  if (layer.shapePath.length === 0) {
    errors.push(`${key} is missing.`);
  } else if (!/\.shp$/i.test(layer.shapePath)) {
    errors.push(`${key} must be a .SHP file: ${layer.shapePath}`);
  }

  const t = value(`${key}_SYMBOL_TYPE`);
  if (t.length > 0) {
    if (SYMBOLS.includes(t.toUpperCase())) {
      layer.symbolType = t.toUpperCase();
      layer.symbolTypeGiven = true;
    } else {
      errors.push(`${key}_SYMBOL_TYPE must be DOT, SQUARE, TRIANGLE, DIAMOND, CROSS, STAR or LINE (found "${t}").`);
    }
  }

  const s = value(`${key}_SYMBOL_SIZE_MM`);
  if (s.length > 0) {
    const mm = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s) ? parseFloat(s) : NaN;
    if (!(mm > 0 && mm <= 50)) {
      errors.push(`${key}_SYMBOL_SIZE_MM must be a number of millimeters from 0 to 50 (found "${s}").`);
    } else {
      layer.symbolSizeMm = mm;
    }
  }

  let c = value(`${key}_SYMBOL_COLOR`);
  if (c.length === 0) c = value(`${key}_SYNBOL_COLOR`);
  if (c.length > 0) {
    const rgb = parseColor(c);
    if (rgb) layer.color = rgb;
    else errors.push(`${key}_SYMBOL_COLOR must be a color name, #RRGGBB, or R,G,B (found "${c}").`);
  }

  // LAYERn_COLOR_FIELD with LAYERn_COLOR_RANGES or LAYERn_COLOR_VALUES (the field is checked when the layer is loaded).
  layer.colorField = '';
  layer.colorRanges = [];
  layer.colorByValue = false;
  const colorFields = fieldList('_COLOR_FIELD'), rangeText = value(`${key}_COLOR_RANGES`), valueText = value(`${key}_COLOR_VALUES`);
  const colorFieldGiven = value(`${key}_COLOR_FIELD`).length > 0;
  if (colorFields.length > 1) errors.push(`${key}_COLOR_FIELD must be one field.`);
  else if (colorFields.length === 1 && rangeText.length === 0 && valueText.length === 0) errors.push(`${key}_COLOR_FIELD needs ${key}_COLOR_RANGES or ${key}_COLOR_VALUES.`);
  else if (rangeText.length > 0 && !colorFieldGiven) errors.push(`${key}_COLOR_RANGES needs ${key}_COLOR_FIELD.`);
  else if (valueText.length > 0 && !colorFieldGiven) errors.push(`${key}_COLOR_VALUES needs ${key}_COLOR_FIELD.`);
  if (rangeText.length > 0 && valueText.length > 0) {
    errors.push(`${key} can have ${key}_COLOR_RANGES or ${key}_COLOR_VALUES, not both.`);
  } else if (rangeText.length > 0) {
    layer.colorRanges = readColorRanges(`${key}_COLOR_RANGES`, rangeText, errors);
  } else if (valueText.length > 0) {
    layer.colorRanges = readColorValues(`${key}_COLOR_VALUES`, valueText, errors);
    layer.colorByValue = true;
  }
  if (colorFields.length === 1) layer.colorField = colorFields[0];
  // CALC_ACRES: polygons by the acres calculated from the shape, not a DBF field (as DrawMapPC2).
  layer.calcAcres = layer.colorField.toUpperCase() === 'CALC_ACRES';
  if (layer.calcAcres && layer.colorByValue) errors.push(`${key}_COLOR_FIELD=CALC_ACRES needs ${key}_COLOR_RANGES, not COLOR_VALUES.`);
  // LAYERn_COLOR_SIZES_MM: line widths of the COLOR_VALUES (as DrawMapPC2).
  const sizeText = value(`${key}_COLOR_SIZES_MM`);
  if (sizeText.length > 0) {
    if (layer.colorByValue) readColorSizes(`${key}_COLOR_SIZES_MM`, sizeText, layer.colorRanges, errors);
    else errors.push(`${key}_COLOR_SIZES_MM needs ${key}_COLOR_VALUES.`);
  }

  // LAYERn_INDEX_FIELD, INDEX_EVERY, INDEX_SIZE_MM, INDEX_COLOR: index contours, drawn bolder.  They use
  // the COLOR_FIELD machinery with one class, the index contours (checked when the layer is loaded).
  layer.indexEvery = 0;
  layer.colorFieldKey = '_COLOR_FIELD';
  layer.otherLabel = 'other';
  const indexFields = fieldList('_INDEX_FIELD'), everyText = value(`${key}_INDEX_EVERY`);
  const indexSize = value(`${key}_INDEX_SIZE_MM`), indexColor = value(`${key}_INDEX_COLOR`);
  if (indexFields.length === 0) {
    for (const other of ['_INDEX_EVERY', '_INDEX_SIZE_MM', '_INDEX_COLOR']) {
      if (value(key + other).length > 0) errors.push(`${key}${other} needs ${key}_INDEX_FIELD.`);
    }
  } else if (indexFields.length > 1) {
    errors.push(`${key}_INDEX_FIELD must be one field.`);
  } else if (colorFieldGiven) {
    errors.push(`${key} can have ${key}_COLOR_FIELD or ${key}_INDEX_FIELD, not both.`);
  } else {
    const isNum = (s) => /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(s);
    let every = 0;
    if (everyText.length === 0) errors.push(`${key}_INDEX_FIELD needs ${key}_INDEX_EVERY, e.g. 10.`);
    else if (!isNum(everyText) || !(parseFloat(everyText) > 0) || !Number.isFinite(parseFloat(everyText))) errors.push(`${key}_INDEX_EVERY must be a number greater than 0 (found "${everyText}").`);
    else every = parseFloat(everyText);
    const index = { lo: -Infinity, hi: Infinity, color: layer.color, sizeMm: layer.symbolSizeMm * 2, label: '' };
    if (indexSize.length > 0) {
      const mm = isNum(indexSize) ? parseFloat(indexSize) : NaN;
      if (!(mm > 0 && mm <= 50)) errors.push(`${key}_INDEX_SIZE_MM must be a number greater than 0 and at most 50 (found "${indexSize}").`);
      else index.sizeMm = mm;
    }
    if (indexColor.length > 0) {
      const rgb = parseColor(indexColor);
      if (rgb) index.color = rgb;
      else errors.push(`${key}_INDEX_COLOR must be a color name, #RRGGBB, or R,G,B (found "${indexColor}").`);
    }
    if (every > 0) {
      index.label = `index (every ${every})`;
      layer.colorField = indexFields[0];
      layer.colorFieldKey = '_INDEX_FIELD';
      layer.colorRanges = [index];
      layer.indexEvery = every;
      layer.otherLabel = 'intermediate';
    }
  }

  // LAYERn_HIGHLIGHT, _HIGHLIGHT_SIZE_MM, _HIGHLIGHT_OPACITY: see-through bands under the lines whose
  // COLOR_FIELD or INDEX_FIELD value is in the ranges (line layers; checked when the layer is loaded).
  layer.highlight = [];
  layer.highlightSizeMm = 2;
  layer.highlightOpacity = 0.5;
  const hlText = value(`${key}_HIGHLIGHT`), hlSize = value(`${key}_HIGHLIGHT_SIZE_MM`), hlOpacity = value(`${key}_HIGHLIGHT_OPACITY`);
  if (hlText.length > 0) {
    if (!layer.colorField) errors.push(`${key}_HIGHLIGHT needs ${key}_COLOR_FIELD or ${key}_INDEX_FIELD (the field whose values it highlights).`);
    else if (layer.colorByValue) errors.push(`${key}_HIGHLIGHT needs a field of numbers: it cannot be used with ${key}_COLOR_VALUES.`);
    else layer.highlight = readColorRanges(`${key}_HIGHLIGHT`, hlText, errors);
  }
  if ((hlSize.length > 0 || hlOpacity.length > 0) && hlText.length === 0) errors.push(`${key}${hlSize.length > 0 ? '_HIGHLIGHT_SIZE_MM' : '_HIGHLIGHT_OPACITY'} needs ${key}_HIGHLIGHT.`);
  if (hlSize.length > 0) {
    const mm = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(hlSize) ? parseFloat(hlSize) : NaN;
    if (mm > 0 && mm <= 50) layer.highlightSizeMm = mm;
    else errors.push(`${key}_HIGHLIGHT_SIZE_MM must be a number greater than 0 and at most 50 (found "${hlSize}").`);
  }
  if (hlOpacity.length > 0) {
    const pct = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(hlOpacity) ? parseFloat(hlOpacity) : NaN;
    if (pct >= 0 && pct <= 100) layer.highlightOpacity = pct / 100;
    else errors.push(`${key}_HIGHLIGHT_OPACITY must be a percentage from 0 to 100 (found "${hlOpacity}").`);
  }

  // LAYERn_LABEL_POSITION: ABOVE (default), ON_LINE, or ON_INDEX (in the line, index contours only).
  layer.labelOnLine = false;
  layer.labelIndexOnly = false;
  const pos = value(`${key}_LABEL_POSITION`).trim().toUpperCase().replace(/ /g, '_');
  if (pos === 'ON_LINE' || pos === 'ONLINE') layer.labelOnLine = true;
  else if (pos === 'ON_INDEX' || pos === 'ONINDEX') {
    if (layer.indexEvery > 0) { layer.labelOnLine = true; layer.labelIndexOnly = true; }
    else errors.push(`${key}_LABEL_POSITION=ON_INDEX needs ${key}_INDEX_FIELD and ${key}_INDEX_EVERY (the index contours to label).`);
  } else if (pos !== '' && pos !== 'ABOVE') errors.push(`${key}_LABEL_POSITION must be ABOVE, ON_LINE or ON_INDEX (found "${value(`${key}_LABEL_POSITION`)}").`);

  // LAYERn_FILL_COLOR and LAYERn_FILL_OPACITY (polygon layers; checked when the layer is loaded).
  layer.fill = null;
  layer.fillOpacity = 1;
  const fc = value(`${key}_FILL_COLOR`), fo = value(`${key}_FILL_OPACITY`);
  if (fo.length > 0) {
    const pct = /^[+-]?(\d+\.?\d*|\.\d+)$/.test(fo) ? parseFloat(fo) : NaN;
    if (!(pct >= 0 && pct <= 100)) errors.push(`${key}_FILL_OPACITY must be a percentage from 0 to 100 (found "${fo}").`);
    else if (fc.length === 0 && !colorFieldGiven) errors.push(`${key}_FILL_OPACITY needs ${key}_FILL_COLOR or ${key}_COLOR_FIELD.`);
    else layer.fillOpacity = Math.round(pct * 2.55) / 255;    // Same steps as the desktop's alpha.
  }
  if (fc.length > 0) {
    const rgb = parseColor(fc);
    if (rgb) layer.fill = rgb;
    else errors.push(`${key}_FILL_COLOR must be a color name, #RRGGBB, or R,G,B (found "${fc}").`);
  }
  return layer;
}

/**
 * A COLOR_RANGES setting, e.g. "0-100:BLUE, 100-500:GREEN, 500+:RED" (the same rules as
 * ColorRanges.vb in the Windows DrawMap)  ->  [{lo, hi, color, label}], lowest first: lo <= value < hi.
 */
const MAX_RANGES = 100;
export function readColorRanges(key, text, errors) {
  const num = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)';
  const found = [...text.matchAll(new RegExp(`(?:^|[,;])\\s*(?:<\\s*(${num})|(${num})\\s*\\+|(${num})\\s*-\\s*(${num}))\\s*:`, 'g'))];
  if (found.length === 0 || found[0].index !== 0) {
    errors.push(`${key} must be ranges with colors, like 0-100:BLUE, 100-500:GREEN, 500+:RED (found "${text}").`);
    return [];
  }
  const list = found.map((m, i) => {
    let colorText = text.slice(m.index + m[0].length, i + 1 < found.length ? found[i + 1].index : text.length).trim();
    if (i === found.length - 1) colorText = colorText.replace(/[,; ]+$/, '');
    let name = '';                                   // An optional name for the legend: 302+:ORANGE:Over 300 ft.
    const colon = colorText.indexOf(':');
    if (colon >= 0) {
      name = colorText.slice(colon + 1).trim().replace(/^"(.*)"$/, '$1').trim();
      colorText = colorText.slice(0, colon).trim();
    }
    const r = { lo: -Infinity, hi: Infinity, color: parseColor(colorText), label: '' };
    if (m[1] !== undefined) { r.hi = +m[1]; r.label = `under ${m[1]}`; }
    else if (m[2] !== undefined) { r.lo = +m[2]; r.label = `${m[2]} and over`; }
    else {
      r.lo = +m[3];
      r.hi = +m[4];
      r.label = `${m[3]} - ${m[4]}`;
      if (r.lo >= r.hi) errors.push(`${key}: the range ${r.label} must go from a lower to a higher number.`);
    }
    if (name) r.label = name;
    if (!r.color) errors.push(`${key}: the color of the range ${r.label} must be a color name, #RRGGBB, or R,G,B (found "${colorText}").`);
    return r;
  });
  if (list.length > MAX_RANGES) errors.push(`${key} can have at most ${MAX_RANGES} ranges.`);
  list.sort((a, b) => (a.lo < b.lo ? -1 : a.lo > b.lo ? 1 : 0));
  for (let i = 1; i < list.length; i++) {
    if (list[i].lo < list[i - 1].hi) errors.push(`${key}: the ranges ${list[i - 1].label} and ${list[i].label} overlap.`);
  }
  return list;
}

/**
 * A COLOR_VALUES setting, e.g. "D:BLUE:Democrat, R:RED:Republican" (the same rules as ColorRanges.vb)
 * ->  [{value, number, color, label}] in the order given.  value is as compared (see normalizeValue);
 * number is the value as a number, or NaN.
 */
export function readColorValues(key, text, errors) {
  const pattern = /\s*("[^"]*"|[^,;:"]+):\s*(\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}|[^,;:"]+)(?::\s*("[^"]*"|[^,;:"]*))?\s*(?:[,;]|$)/y;
  const unquote = (s) => { const t = s.trim(); return t.length >= 2 && t[0] === '"' ? t.slice(1, -1).trim() : t; };
  const list = [];
  let at = 0;
  while (text.slice(at).trim().length > 0) {
    pattern.lastIndex = at;
    const m = pattern.exec(text);
    if (!m) {
      errors.push(`${key} must be values with colors, like D:BLUE:Democrat, R:RED:Republican (problem at "${text.slice(at).trim()}").`);
      return list;
    }
    at = pattern.lastIndex;
    const shown = unquote(m[1]);
    const r = { value: normalizeValue(shown), number: numberOf(shown), color: parseColor(m[2]), label: unquote(m[3] || '') || shown || '(blank)' };
    if (!r.color) errors.push(`${key}: the color of "${shown}" must be a color name, #RRGGBB, or R,G,B (found "${m[2].trim()}").`);
    if (list.some((x) => x.value === r.value || x.number === r.number)) errors.push(`${key}: the value "${shown}" is given twice.`);
    list.push(r);
  }
  if (list.length > MAX_RANGES) errors.push(`${key} can have at most ${MAX_RANGES} values.`);
  return list;
}

/** A value as it is compared for COLOR_VALUES: in capitals, with single spaces. */
export function normalizeValue(s) {
  return s.trim().replace(/\s+/g, ' ').toUpperCase();
}

/** The number in a text, or NaN. */
export function numberOf(s) {
  const t = s.trim();
  const v = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(t) ? +t : NaN;
  return Number.isFinite(v) ? v : NaN;
}

function readLatLon(key, value, errors) {
  const v = value(key);
  const parts = v.split(/[,; \t]+/).filter((p) => p.length > 0);
  const num = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
  if (parts.length !== 2 || !num.test(parts[0]) || !num.test(parts[1])) {
    errors.push(`${key} must be two numbers: Lat,Lon (found "${v}").`);
    return null;
  }
  const lat = parseFloat(parts[0]), lon = parseFloat(parts[1]);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    errors.push(`${key} is out of range: Lat must be -90..90 and Lon -180..180 (found "${v}").`);
    return null;
  }
  return { lat, lon };
}

// The named colors of .NET (System.Drawing.KnownColor, without the system colors), which are the
// CSS/X11 names; "PaleYellow" is added as in the desktop DrawMap.
const NAMED = {
  aliceblue: 'f0f8ff', antiquewhite: 'faebd7', aqua: '00ffff', aquamarine: '7fffd4', azure: 'f0ffff',
  beige: 'f5f5dc', bisque: 'ffe4c4', black: '000000', blanchedalmond: 'ffebcd', blue: '0000ff',
  blueviolet: '8a2be2', brown: 'a52a2a', burlywood: 'deb887', cadetblue: '5f9ea0', chartreuse: '7fff00',
  chocolate: 'd2691e', coral: 'ff7f50', cornflowerblue: '6495ed', cornsilk: 'fff8dc', crimson: 'dc143c',
  cyan: '00ffff', darkblue: '00008b', darkcyan: '008b8b', darkgoldenrod: 'b8860b', darkgray: 'a9a9a9',
  darkgreen: '006400', darkkhaki: 'bdb76b', darkmagenta: '8b008b', darkolivegreen: '556b2f',
  darkorange: 'ff8c00', darkorchid: '9932cc', darkred: '8b0000', darksalmon: 'e9967a',
  darkseagreen: '8fbc8f', darkslateblue: '483d8b', darkslategray: '2f4f4f', darkturquoise: '00ced1',
  darkviolet: '9400d3', deeppink: 'ff1493', deepskyblue: '00bfff', dimgray: '696969', dodgerblue: '1e90ff',
  firebrick: 'b22222', floralwhite: 'fffaf0', forestgreen: '228b22', fuchsia: 'ff00ff', gainsboro: 'dcdcdc',
  ghostwhite: 'f8f8ff', gold: 'ffd700', goldenrod: 'daa520', gray: '808080', green: '008000',
  greenyellow: 'adff2f', honeydew: 'f0fff0', hotpink: 'ff69b4', indianred: 'cd5c5c', indigo: '4b0082',
  ivory: 'fffff0', khaki: 'f0e68c', lavender: 'e6e6fa', lavenderblush: 'fff0f5', lawngreen: '7cfc00',
  lemonchiffon: 'fffacd', lightblue: 'add8e6', lightcoral: 'f08080', lightcyan: 'e0ffff',
  lightgoldenrodyellow: 'fafad2', lightgray: 'd3d3d3', lightgreen: '90ee90', lightpink: 'ffb6c1',
  lightsalmon: 'ffa07a', lightseagreen: '20b2aa', lightskyblue: '87cefa', lightslategray: '778899',
  lightsteelblue: 'b0c4de', lightyellow: 'ffffe0', lime: '00ff00', limegreen: '32cd32', linen: 'faf0e6',
  magenta: 'ff00ff', maroon: '800000', mediumaquamarine: '66cdaa', mediumblue: '0000cd',
  mediumorchid: 'ba55d3', mediumpurple: '9370db', mediumseagreen: '3cb371', mediumslateblue: '7b68ee',
  mediumspringgreen: '00fa9a', mediumturquoise: '48d1cc', mediumvioletred: 'c71585', midnightblue: '191970',
  mintcream: 'f5fffa', mistyrose: 'ffe4e1', moccasin: 'ffe4b5', navajowhite: 'ffdead', navy: '000080',
  oldlace: 'fdf5e6', olive: '808000', olivedrab: '6b8e23', orange: 'ffa500', orangered: 'ff4500',
  orchid: 'da70d6', palegoldenrod: 'eee8aa', palegreen: '98fb98', paleturquoise: 'afeeee',
  palevioletred: 'db7093', papayawhip: 'ffefd5', peachpuff: 'ffdab9', peru: 'cd853f', pink: 'ffc0cb',
  plum: 'dda0dd', powderblue: 'b0e0e6', purple: '800080', rebeccapurple: '663399', red: 'ff0000',
  rosybrown: 'bc8f8f', royalblue: '4169e1', saddlebrown: '8b4513', salmon: 'fa8072', sandybrown: 'f4a460',
  seagreen: '2e8b57', seashell: 'fff5ee', sienna: 'a0522d', silver: 'c0c0c0', skyblue: '87ceeb',
  slateblue: '6a5acd', slategray: '708090', snow: 'fffafa', springgreen: '00ff7f', steelblue: '4682b4',
  tan: 'd2b48c', teal: '008080', thistle: 'd8bfd8', tomato: 'ff6347', turquoise: '40e0d0', violet: 'ee82ee',
  wheat: 'f5deb3', white: 'ffffff', whitesmoke: 'f5f5f5', yellow: 'ffff00', yellowgreen: '9acd32',
  paleyellow: 'ffffcc',
};

/** Color name (spaces and underscores ignored), #RRGGBB or R,G,B  ->  [r, g, b], or null. */
export function parseColor(text) {
  const t = text.trim();
  if (t.startsWith('#')) {
    return /^#[0-9a-f]{6}$/i.test(t) ? hex(t.substring(1)) : null;
  }
  const parts = t.split(',');
  if (parts.length === 3) {
    const v = parts.map((p) => p.trim());
    if (!v.every((p) => /^\d{1,3}$/.test(p))) return null;
    const n = v.map(Number);
    return n.every((x) => x <= 255) ? n : null;
  }
  const h = NAMED[t.replace(/[ _]/g, '').toLowerCase()];
  return h ? hex(h) : null;
}

function hex(h) {
  return [parseInt(h.substring(0, 2), 16), parseInt(h.substring(2, 4), 16), parseInt(h.substring(4, 6), 16)];
}

export function cssColor(rgb, alpha = 1) {
  return alpha === 1 ? `rgb(${rgb[0]},${rgb[1]},${rgb[2]})` : `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}
