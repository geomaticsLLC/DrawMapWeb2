// app.js - DrawMap in the browser: draws the Shape file layers named in DrawMap_LinesAndPoints.cfg
// (LAYER1 on top), each with its own symbol, with the same tools as the desktop DrawMap.
//
// The map is a simple equirectangular view: longitude is scaled by cos(middle latitude) so one
// degree east and one degree north have about the same length on screen.  Zoom 1 shows the whole
// search box; each Zoom In doubles the scale.  The view center (centerLon, centerLat) is drawn at
// the center of the map.  All map drawing is in device pixels (CSS pixels x devicePixelRatio).
// The map image is drawn by a Web Worker (worker.js), OVERSCAN of the map size larger on every
// side, so dragging shows real map at the edges; the old image is shown moved/scaled meanwhile.

import { parseConfig, CONFIG_FILE_NAME, cssColor, parseSuffixCsv, applySuffix, fullToSuffix, inScaleRange } from './config.js?v=122';
import { pickFolder, folderFromFileList, storedFolder, canPickFolder, readText, findShapeFile, sampleFolder } from './sources.js?v=122';
import { geodeticDistance, geodeticAzimuth, quadrantBearing } from './geo.js?v=122';
import { PAGE_DPI, SMALLEST_SYMBOLS, PAPERS, pageInches, pageMapArea, pageFileName, canvasBlob, pagePdf, printHtml } from './savemap.js?v=122';
import { polygonAreaSqMeters, areaText, featureAreaSqMeters, featureAreaText, parseLatLon, MAX_LAT, MIN_WEST, MAX_WEST } from './areatools.js?v=122';

const MARGIN_MM = 6;
const MAX_ZOOM = 2 ** 20;
const MIN_ZOOM = 2 ** -10;
const PAN_FRACTION = 0.25;          // Each pan click moves the view by this part of the map size.
const HIGHLIGHT_MS = 2000;
const OVERSCAN = 0.5;
const SCALEBAR_MAX_MM = 40;
const NORTH_ARROW_MM = 14;
const FEET_PER_MILE = 5280;
const MEASURE_PROMPT = 'Left-click successive points to measure distance.  Backspace takes back the last point; right-click finishes the line; Esc, Cancel or another tool ends Distance.';
const MEASURE_DONE_PROMPT = 'Distance: left-click to start a new line; Backspace takes back the last point.  Esc, Cancel or another tool ends Distance.';
const AREA_PROMPT = 'Left-click the corners of the area.  Backspace takes back the last corner; right-click finishes the area; Esc, Cancel or another tool ends Area by polygon.';
const AREA_DONE_PROMPT = 'Area by polygon: left-click to start a new area; Backspace takes back the last corner.  Esc, Cancel or another tool ends Area by polygon.';
const ZOOM_PROMPT_1 = 'Window: left-click one corner of the window.  Esc or another tool ends Window.';
const ZOOM_PROMPT_2 = 'Window: right-click the opposite corner.  Esc or another tool ends Window.';
const DRAG_PROMPT = 'Drag: hold the left mouse button down and move the mouse to move the map.  Esc or another tool ends Drag.';
const ID_PROMPT = 'Click near a symbol, or inside a polygon (Esc or another tool ends ID)';

const $ = (id) => document.getElementById(id);
// The release number: the ?v=N this file was loaded with (tools/set-version.ps1 raises it); only for loading new files.  The V key shows PUBLISHED.
const APP_VERSION = new URL(import.meta.url).searchParams.get('v') || '?';
// When this release was published, YYYYMMDD:HH (written by tools/set-version.ps1): the version people see.
const PUBLISHED = '20261226:06';
const canvas = $('map');
let ctx = canvas.getContext('2d');         // Save or Print Map draws on its page meanwhile (see composePage).
const ui = {
  full: $('btnFull'), zoomIn: $('btnZoomIn'), zoomOut: $('btnZoomOut'), zoomWindow: $('btnZoomWindow'), drag: $('btnDrag'),
  prev: $('btnPrev'), next: $('btnNext'),
  shortcuts: $('btnShortcuts'),
  id: $('btnId'), measure: $('btnMeasure'), open: $('btnOpen'), zoomLabel: $('zoomLabel'),
  bookmarks: $('btnBookmarks'), markups: $('btnMarkups'), saveMap: $('btnSaveMap'),
  tools: $('btnTools'), toolsMenu: $('toolsMenu'), findItems: $('findItems'),
  pans: [...document.querySelectorAll('[data-pan]')],
  prompt: $('prompt'), measureLive: $('measureLive'), start: $('startPanel'),
  route: $('btnRoute'), multiStop: $('btnMultiStop'), driveTime: $('btnDriveTime'), rings: $('btnRings'),
  count: $('btnCount'),  area: $('btnArea'), latLon: $('btnLatLon'), copyLatLon: $('btnCopyLatLon'), elevation: $('btnElevation'), whatsHere: $('btnWhatsHere'), near: $('btnNear'), google: $('btnGoogle'), streetView: $('btnStreetView'),
  status: $('statusText'), progress: $('progress'), coords: $('coordText'),
  rotate: $('btnRotate'), rotateDeg: $('rotateDeg'), rotateBox: $('rotateBox'),
};

// ---- Worker requests ----
const worker = new Worker(new URL('./worker.js?v=122', import.meta.url), { type: 'module' });
const pending = new Map();
let nextId = 1;
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'progress') { ui.progress.value = m.percent; return; }
  if (m.type === 'loaded') { settle('load', m, true); return; }
  if (m.type === 'loadError') { settle('load', m, false); return; }
  if (m.type === 'layerLoaded') { layerArrived(m); return; }
  if (m.type === 'layerFailed') { layerFailed(m); return; }
  const p = pending.get(m.id);
  if (!p) return;
  pending.delete(m.id);
  if (m.type.endsWith('Error')) p.reject(new Error(m.message));
  else p.resolve(m);
};
worker.onerror = (e) => console.error('Worker error', e.message);
function settle(key, m, ok) {
  const p = pending.get(key);
  if (!p) return;
  pending.delete(key);
  if (ok) p.resolve(m); else p.reject(new Error(m.message));
}
function request(type, payload, key) {
  const id = key || nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ ...payload, type, id });
  });
}

// ---- State ----
let cfg = null;             // Parsed configuration (with the files found for each layer).
let data = null;            // {searchBox, layers: [{isLine, featureCount, ...}], elapsedMs} once loaded.
let background = [255, 255, 255];
let zoomFactor = 1;
let centerLon = 0, centerLat = 0;
// <Prev / Next>: every view shown (zoom, window, wheel, pan, drag, Full Extent, Find) is kept;
// <Prev steps back through them and Next> forward again.  A new view after <Prev drops the
// views ahead of it, as a browser's Back/Forward do.
const MAX_VIEWS = 100;
let viewHistory = [], viewIndex = -1, navigating = false;
let cosLat = 1, mapScale = 0, offsetX = 0, offsetY = 0;     // screenX = offsetX + (lon - box.minX) * cosLat * mapScale
let dpr = 1, W = 0, H = 0;                                // Device pixel ratio and map size (device pixels).
// Rotate: the map is turned this many degrees clockwise about the middle of the map (0 = north up).
// Everything on the map is drawn north up (the "map frame") and then turned; clicks are turned back.
let rotation = 0;
let rotateMode = false;                // Rotate is on: a drag on the map turns it.
let rotating = null;                  // A rotate drag: {a0 (pointer angle at the start), r0 (rotation then)}.
let northArrowBox = null;             // The north arrow's box on the screen: a click puts north back up.

let mapImage = null, mapImageView = null;                 // ImageBitmap and the view it was drawn for.
let renderBusy = false, renderingView = null, failedView = null;

let idMode = false, idBusy = false;
let measureMode = false, measurePoints = [], measureTotalFeet = 0;
let measureFinished = false;           // Right-clicked: the next left-click starts a new measurement.
let measureDone = [];                 // Finished lines (areas): [{points, text}], kept on the map and in the window.
let measureCount = 0, measureCurrentText = '';   // The number and window text of the line (area) being clicked.
let copiedText = [];                  // Show > Lat-Lon: the window's lines, one per click.
let streetViewCount = 0;              // Google > Street View: places opened since the tool was chosen.
let measureMouse = null;              // Distance: mouse position for the rubber-band line, or null.
let measureArea = false;              // True: measureMode is the Area tool (it shares Distance's mode).
let prof = null;                      // Elevation profile (Distance, Profile): {k, name, path, segFeet, total, points, hoverX, marker}, or null.
const AREA_FILL_COLOR = 'rgba(144,238,144,0.32)';  // Pale green, see-through.
let goTo = null;                      // Lat, Lon: {lat, lon} of the pale yellow dot, or null.
let lastLatText = '', lastLonText = '';
let copyMode = false;                 // Copy Lat Lon: the next click on the map copies its latitude and longitude.
let streetViewMode = false;           // Launch Street View: a click on a street opens Google Street View there.
let streetViewBusy = false;
let whatsMode = false;                // Find > What's Here: a click on the map lists what is there.
let nearMode = false;                 // Find > Within a distance: a click on a feature lists what is near it.
let nearFound = null;                 // {from, headings, hits, info} of the last search, or null.
let nearPicked = null;                // The hit of the row clicked (gold).
let elevMode = false;                 // Show > Elevation: a click on the map gives the height there.
const ELEV_PROMPT = 'Elevation: left-click a spot on the map to see its height.  Esc, Cancel or another tool ends Elevation.';
const COPY_PROMPT = 'Lat-Lon: left-click a spot on the map to copy its latitude and longitude.  Esc, Cancel or another tool ends Lat-Lon.';
const MEASURE_LINE_COLOR = 'rgb(0,100,0)';         // Dark green: the clicked segments.
const MEASURE_BAND_COLOR = 'rgb(144,238,144)';     // Pale green: last point to the mouse.
let dragMode = false;
// Route tool: the road network is loaded by its own worker (routeworker.js) after the layers.
let routeMode = false, routeReady = false, routeBusy = false;
let routeStart = null;                // Snapped start point {lat, lon} while waiting for the end point.
let routeLegs = [];                   // The legs of the route shown (see route() in routeworker.js; all found), in order.
let routeExtending = false;           // The next click adds a leg to routeLegs.
let routeMulti = false;               // True: the Route tool on is Multi-Stop, else Start-Stop.
let routeHistory = [];                // Start-Stop: the text of each route found, for the window.
let routeLoadId = 0;                  // Stops an older folder's network from being used.
let lookups = [];                                         // Find boxes: [{layerIndex, label, fields, search, built, box}].
let found = null;                                         // Features found with the lookup box (highlighted).
let labelsVersion = 0;                                    // Raised when a layer's label texts arrive.
let loadStatus = '';                                      // Status bar text after loading.
let zoomWindowMode = false, zoomCornerSet = false, zoomCorner = null, zoomMouse = { x: 0, y: 0 };
let bookmarkKey = '';
let markupKey = '';                  // localStorage key of the open data folder's markups (see Manage Markups).                 // localStorage key of the open data folder's bookmarks (see Bookmarks).
// Layers on and off: a check box in front of each legend row.  A click on the row turns its layer
// off (not drawn, not found by ID) or on again.  The choice is kept in this browser, like the
// bookmarks, for each data folder (by Shape file name), so it lasts from one visit to the next.
let layersKey = '';                   // localStorage key of the open data folder's layer settings.
// Last view: the map area on the screen is kept in this browser for each data folder (saved a
// moment after each change, and when the page is closed or hidden) and shown again at the next
// visit, if it overlaps the map frame.  Full Extent shows the whole frame.
let lastViewKey = '';
let lastViewSaved = '', lastViewTimer = 0;
let layerVisible = [];                // One per layer, LAYER1 first.
let legendRows = [];                  // Per layer, LAYER1 first: its legend rows on the canvas {x, y, w, h} (null: not shown; for clicks).
let legendFolded = (() => { try { return localStorage.getItem('drawmap.legendFolded') === '1'; } catch { return false; } })();   // Hide the legend: only its title row shows.
const PLAIN_LINE = [140, 140, 140];       // A line layer (rivers, trails) whose colors are off.
let uncolored = new Set();                // Layers whose colors are off (a click on a color box in the legend); remembered with the layers' on/off.
let legendColorRects = [];              // Where a click turns a layer's colors off or on: {k, x, y, w, h}.
let legendFoldRects = [];              // Per layer: where its fold arrow is pressed {x, y, w, h}, or null (see foldLegendLayer).
let foldedLayers = {};                 // Layers folded to their name in the legend: {shape file name: true}.
let foldedKey = '';                    // localStorage key of the open data folder's folded layers.
let legendTitleRect = null;            // The legend's title row {x, y, w, h}: a click folds or opens the legend.
let legendClick = false;              // The mouse button went down on the legend.
let layerOrder = null;          // Drawing order, bottom first: cfg.drawOrder, or as dragged in the legend.
let layerOrderKey = '';         // localStorage key of the open data folder's layer order.
let legendDrag = null;          // While a legend row is held: { k, y0, active, slot }.
let highlight = null, highlightTimer = 0;
let dragging = false, dragStart = { x: 0, y: 0 }, dragOffset = { x: 0, y: 0 }, dragMoved = false, lastDragMoved = false;
let wheelDelta = 0;

// ======================================================================================
// Opening a folder and loading the layers
async function openFolder(folder) {
  let entries;
  try {
    entries = await folder.entries();
  } catch (err) {
    showMessage('DrawMap', 'The folder cannot be read: ' + err.message);
    return;
  }
  // The configuration file: any .cfg file, or a .txt file whose name starts with "DrawMap" (some
  // browsers do not show .cfg files to web pages).  DrawMap_LinesAndPoints.cfg/.txt come first.
  const cfgs = entries.filter((e) => e.kind === 'file' && (/\.cfg$/i.test(e.name) || /^drawmap.*\.txt$/i.test(e.name)))
    .map((e) => e.name);
  const stem = CONFIG_FILE_NAME.replace(/\.cfg$/i, '').toLowerCase();
  let name = cfgs.find((n) => n.toLowerCase() === stem + '.cfg') || cfgs.find((n) => n.toLowerCase() === stem + '.txt');
  if (!name && cfgs.length === 1) name = cfgs[0];
  if (!name && cfgs.length > 1) name = await chooseConfig(cfgs);
  if (!name) {
    if (cfgs.length === 0) {
      // Say what the browser listed (counts and file types only), to tell a browser that hides
      // files apart from a wrong folder.
      const files = entries.filter((e) => e.kind === 'file');
      const types = new Map();
      for (const f of files) {
        const dot = f.name.lastIndexOf('.');
        const ext = dot > 0 ? f.name.substring(dot).toLowerCase() : '(none)';
        types.set(ext, (types.get(ext) || 0) + 1);
      }
      const typeList = [...types].sort((a, b) => a[0].localeCompare(b[0])).map(([e, n]) => `${e} ${n}`).join(', ');
      showMessage('DrawMap - configuration',
        `${CONFIG_FILE_NAME} was not found in the folder "${folder.name}".\n\n` +
        'Put the configuration file in the folder that holds the Shape files (or in a folder above them) and open that folder.  ' +
        'If it is there, rename it DrawMap_LinesAndPoints.txt: some browsers do not show .cfg files to web pages.\n\n' +
        `The browser listed ${files.length} files and ${entries.length - files.length} folders there` +
        (typeList ? ` (file types: ${typeList})` : '') + `; read with: ${folder.mode || 'unknown'}; ` +
        `browser: ${browserName()}.`);
    }
    return;
  }

  setStatus(`Reading ${name}...`);
  const c = parseConfig(await readText(await folder.file(name)));
  const cache = new Map();
  for (const lc of c.layers) {
    const fileName = lc.shapePath.split(/[\\/]/).pop();
    lc.displayName = `${lc.name} (${fileName})`;
    if (!/\.shp$/i.test(lc.shapePath)) continue;
    const found = await findShapeFile(folder, lc.shapePath, cache);
    if (!found) {
      c.errors.push(`${lc.name} file not found: ${lc.shapePath} (looked for ${fileName} in the folder "${folder.name}" and its subfolders).`);
    } else {
      lc.files = found;
    }
  }
  // Route tool: the road network file is found by name, like the layers.  Missing is not an
  // error: the Route button then says how to make it.
  if (c.routing) {
    const g = await findShapeFile(folder, c.routing.graphName, cache);
    c.routing.desc = g ? g.shp : null;
  }
  // STREET_SUFFIX_FILE: the suffix list for the List of Suffixes button (found by name, like the layers).
  c.suffixes = [];
  if (c.suffixFile) {
    const s = await findShapeFile(folder, c.suffixFile, cache);
    if (!s) {
      c.errors.push(`STREET_SUFFIX_FILE not found: ${c.suffixFile} (looked for it in the folder "${folder.name}" and its subfolders).`);
    } else {
      const r = parseSuffixCsv(await readText(s.shp));
      if (r.error) c.errors.push(`STREET_SUFFIX_FILE ${c.suffixFile}: ${r.error}`);
      c.suffixes = r.list;
    }
  }
  if (c.errors.length > 0) {
    setStatus('Configuration problems - see message.');
    showMessage('DrawMap - configuration', `Problems in ${folder.name}/${name}:\n` + c.errors.map((s) => '  - ' + s).join('\n'));
    return;
  }
  document.title = 'DrawMap';
  bookmarkKey = 'drawmap.bookmarks:' + folder.name;   // Each data folder keeps its own bookmarks.
  loadMarks();
  markupKey = 'drawmap.markups:' + folder.name;
  markupCache = null;
  layersKey = 'drawmap.layers:' + folder.name;
  foldedKey = 'drawmap.legendLayers:' + folder.name;
  foldedLayers = readFoldedLayers();
  layerOrderKey = 'drawmap.layerOrder:' + folder.name;
  layerOrder = null;
  mapTipsKey = 'drawmap.maptips:' + folder.name;
  lastViewKey = 'drawmap.lastview:' + folder.name;
  await loadLayers(c);
}

async function loadLayers(c) {
  resetMap();
  cfg = c;
  background = c.background;
  ui.start.hidden = true;
  setStatus('Loading...');
  ui.progress.value = 0;
  ui.progress.hidden = false;
  invalidate();
  let res;
  try {
    res = await request('load', {
      searchBox: c.useWholeFiles ? null : c.searchBox,
      layers: c.layers.map((lc) => ({
        name: lc.name, displayName: lc.displayName, files: lc.files,
        symbolType: lc.symbolType, symbolTypeGiven: lc.symbolTypeGiven, fill: lc.fill,
        colorField: lc.colorField, calcAcres: lc.calcAcres, colorRanges: lc.colorRanges, colorByValue: lc.colorByValue, indexEvery: lc.indexEvery, colorFieldKey: lc.colorFieldKey, highlight: lc.highlight,
      })),
    }, 'load');
  } catch (err) {
    ui.progress.hidden = true;
    setStatus('Error - see message.');
    showMessage('DrawMap', err.message);
    return;
  }
  ui.progress.value = 0;
  ui.progress.hidden = !res.layers.some((l) => l.pending);      // Goes on for the big layers, which come after the map shows.
  // data.searchBox (used for the view from here on) is the map frame: the extent plus 10%.
  const box = res.searchBox;
  data = { ...res, extent: res.searchBox, searchBox: res.frameBox };
  const counts = data.layers.map((l, k) => layerCountText(k)).join(';  ');
  loadStatus = `${counts}   Lat ${box.minY.toFixed(6)} to ${box.maxY.toFixed(6)}, Lon ${box.minX.toFixed(6)} to ${box.maxX.toFixed(6)}  ` +
    `(${(data.elapsedMs / 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s)` +
    (cfg.useWholeFiles ? '  - whole Shape files' : '');
  setStatus(loadStatus);
  loadLayerVisibility();
  setupLookup();
  setupMapTips();                   // MapTips: the switches and Tools > MapTips.
  showFullExtent();
  restoreLastView();
  loadLabels();
  if (!data.layers.some((l, k) => l.pending && !cfg.layers[k].startOff)) startRouting(c);      // Else when the big layers are there (not waiting for START_OFF layers).
}

/** "LAYER2: 1,234 lines" for the status bar, or "LAYER2: loading..." for a big layer still to come. */
function layerCountText(k) {
  const l = data.layers[k];
  return `${cfg.layers[k].name}: ` + (l.pending ? 'loading...' : `${l.featureCount.toLocaleString()} ${l.isLine ? 'lines' : 'points'}`);
}

/** A big layer has been read after the map was shown (see load in worker.js): draw it, and turn on what needs it. */
function layerArrived(m) {
  if (!data || !data.layers[m.layerIndex]) return;
  const k = m.layerIndex, before = layerCountText(k);
  data.layers[k] = m.layer;
  layerCountChanged(before, layerCountText(k));
  ui.elevation.disabled = profileLayer() < 0;
  if (measureMode && !measureArea && showWin && showWin.kind === 'measure' && profileLayer() >= 0) {      // Distance is open: add its Profile button.
    $('showExtra2').textContent = 'Profile';
    $('showExtra2').onclick = () => { showProfile(); };
    $('showExtra2').hidden = false;
  }
  labelsVersion++;                     // Draws the map again.
  failedView = null;
  invalidate();
  loadLabels(k);
}

function layerFailed(m) {
  if (!data || !data.layers[m.layerIndex]) return;
  const before = layerCountText(m.layerIndex);
  data.layers[m.layerIndex].pending = false;
  layerCountChanged(before, `${cfg.layers[m.layerIndex].name}: not loaded`);
  showMessage('DrawMap', `${m.message}\n\nThe other layers are shown.  Reload the page to try again.`);
}

/** Put a layer's new count in the status bar text; when no layer is still to come, the progress bar goes and the road network is loaded. */
function layerCountChanged(before, after) {
  loadStatus = loadStatus.replace(before, after);
  ui.status.textContent = ui.status.textContent.replace(before, after);
  if (data.layers.some((l, k) => l.pending && !cfg.layers[k].startOff)) return;
  ui.progress.hidden = true;
  if (routingFor !== cfg) startRouting(cfg);      // The road network comes last (once: START_OFF layers may still arrive after it).
}

function resetMap() {
  setRouteMode(false);
  clearRoute();
  if (driveMode) setDriveMode(false);
  if (streetViewMode) setStreetViewMode(false);
  if (elevMode) setElevMode(false);
  if (whatsMode) setWhatsMode(false);
  clearDriveArea();
  goTo = null;                         // Lat, Lon dot.
  routeReady = false;
  routeLoadId++;
  closeToolsMenu();
  closeToolWin();
  setIdMode(false);
  setMeasureMode(false);
  setZoomWindowMode(false);
  setDragMode(false);
  setRotateMode(false);
  rotation = 0;
  data = null;
  highlight = null;
  found = null;
  lookups = [];
  ui.findItems.replaceChildren();
  if (mapImage) mapImage.close();
  mapImage = null;
  mapImageView = null;
  failedView = null;
  viewHistory = [];
  viewIndex = -1;
  setZoom(1);
}

function browserName() {
  const ua = navigator.userAgent;
  const m = ua.match(/Edg\/[\d.]+/) || ua.match(/Firefox\/[\d.]+/) || ua.match(/Chrome\/[\d.]+/) || ua.match(/Version\/[\d.]+.*Safari/);
  return m ? m[0].replace('Edg/', 'Edge/') : 'unknown';
}

function chooseConfig(names) {
  const dlg = $('cfgDlg'), sel = $('cfgSelect');
  sel.innerHTML = '';
  for (const n of names) sel.add(new Option(n, n));
  sel.selectedIndex = 0;
  return new Promise((resolve) => {
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? sel.value : null);
    sel.ondblclick = () => dlg.close('ok');
    dlg.returnValue = '';
    dlg.showModal();
  });
}

// ======================================================================================
// View
function showFullExtent() {
  if (!data) return;
  const box = data.searchBox;
  centerLon = (box.minX + box.maxX) / 2;
  centerLat = (box.minY + box.maxY) / 2;
  setZoom(1);
}

function pan(dx, dy) {
  if (!data || mapScale <= 0) return;
  const f = unturn(dx * PAN_FRACTION * W, -dy * PAN_FRACTION * H);   // The screen direction, in the map frame.
  centerLon += f.x / (cosLat * mapScale);
  centerLat -= f.y / mapScale;
  recordView();
  invalidate();
}

/** Add the current view to the <Prev/Next> list (unless it is the view already there). */
function recordView() {
  if (!data || navigating) return;
  const cur = viewHistory[viewIndex];
  if (cur && cur.zoom === zoomFactor && cur.lon === centerLon && cur.lat === centerLat) return;
  viewHistory.splice(viewIndex + 1);
  viewHistory.push({ zoom: zoomFactor, lon: centerLon, lat: centerLat });
  if (viewHistory.length > MAX_VIEWS) viewHistory.shift();
  viewIndex = viewHistory.length - 1;
  updateHistoryButtons();
}

function updateHistoryButtons() {
  ui.prev.disabled = !(data && viewIndex > 0);
  ui.next.disabled = !(data && viewIndex < viewHistory.length - 1);
}

/** <Prev (step -1) or Next> (step +1). */
function stepView(step) {
  const i = viewIndex + step;
  if (!data || i < 0 || i >= viewHistory.length) return;
  viewIndex = i;
  const v = viewHistory[i];
  centerLon = v.lon;
  centerLat = v.lat;
  navigating = true;
  setZoom(v.zoom);
  navigating = false;
}

function setZoom(z) {
  zoomFactor = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));
  const loaded = !!data;
  ui.zoomIn.disabled = !(loaded && zoomFactor < MAX_ZOOM);
  ui.zoomOut.disabled = !(loaded && zoomFactor > MIN_ZOOM);
  for (const b of [ui.shortcuts, ui.full, ui.zoomWindow, ui.drag, ui.id, ui.tools, ui.measure, ui.area, ui.count, ui.whatsHere, ui.latLon, ui.copyLatLon, ui.bookmarks, ui.markups, ui.saveMap, ui.google, ui.streetView, ...ui.pans]) b.disabled = !loaded;
  for (const b of ui.findItems.querySelectorAll('button')) b.disabled = !loaded || !!b.dataset.notSetUp;
  ui.near.disabled = !loaded;
  ui.elevation.disabled = !loaded || profileLayer() < 0;        // Elevation needs a contour layer.
  for (const b of [ui.route, ui.multiStop, ui.driveTime, ui.rings]) b.disabled = !(loaded && routeReady);
  recordView();
  updateHistoryButtons();
  if (loaded) computeTransform(W, H);
  ui.zoomLabel.textContent = loaded ? zoomText() : '';
  invalidate();
}

/** The scale box text, for example 1" = 50 ft, or 1" = 2.5 mi above 5,280 ft: the ground distance to one inch of screen,
 *  measured like LABEL_SCALE, MIN_SCALE and MAX_SCALE. Needs mapScale for the current view. */
function zoomText() {
  const fpi = currentFeetPerInch();
  if (!isFinite(fpi)) return '';
  if (fpi > 5280) return `1" = ${(fpi / 5280).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mi`;
  return `1" = ${scaleFeetText(fpi)} ft`;
}

/** Feet rounded for the zoom box: 3 significant digits from 100 ft up, whole feet from 10, one decimal below. */
function scaleFeetText(feet) {
  if (feet >= 100) {
    const p = 10 ** (Math.floor(Math.log10(feet)) - 2);
    return (Math.round(feet / p) * p).toLocaleString('en-US');
  }
  return feet >= 10 ? String(Math.round(feet)) : feet.toFixed(1);
}

function marginPx() { return MARGIN_MM * 96 * dpr / 25.4; }

function computeTransform(width, height) {
  const box = data.searchBox;
  cosLat = Math.cos((box.minY + box.maxY) / 2 * Math.PI / 180);
  if (cosLat < 0.01) cosLat = 0.01;
  const m = marginPx();
  const w = Math.max(1, width - 2 * m), h = Math.max(1, height - 2 * m);
  mapScale = Math.min(w / ((box.maxX - box.minX) * cosLat), h / (box.maxY - box.minY)) * zoomFactor;
  offsetX = width / 2 - (centerLon - box.minX) * cosLat * mapScale;
  offsetY = height / 2 - (box.maxY - centerLat) * mapScale;
}

/** The current transform as a view, extended by margin pixels on every side and moved by shift. */
function currentView(margin, shift) {
  const box = data.searchBox;
  const kx = cosLat * mapScale;
  return {
    kx, ky: mapScale,
    ox: offsetX - box.minX * kx + margin + shift.x,
    oy: offsetY + box.maxY * mapScale + margin + shift.y,
    width: W + 2 * margin, height: H + 2 * margin, dpr, vis: layerVisible.map((v, k) => (v ? (uncolored.has(k) ? 2 : 1) : 0)).join(''), labels: labelsVersion,
    rot: rotation,                       // Street labels are kept upright on the turned map.
  };
}

function sameView(a, b) {
  return a && b && a.ox === b.ox && a.oy === b.oy && a.kx === b.kx && a.ky === b.ky &&
    a.width === b.width && a.height === b.height && a.dpr === b.dpr && a.vis === b.vis && a.labels === b.labels && a.rot === b.rot;
}

function targetView() {
  computeTransform(W, H);
  return currentView(Math.round(Math.max(W, H) * OVERSCAN), { x: 0, y: 0 });
}

function toScreen(lon, lat) {
  const box = data.searchBox;
  return { x: offsetX + (lon - box.minX) * cosLat * mapScale, y: offsetY + (box.maxY - lat) * mapScale };
}

function screenToLatLon(p) {
  const box = data.searchBox;
  return { lon: box.minX + (p.x - offsetX) / (cosLat * mapScale), lat: box.maxY - (p.y - offsetY) / mapScale };
}

/** Symbol size (or line width for LINE layers) in device pixels. */
function dotPixels(k) {
  const lc = cfg.layers[k];
  const isLine = data ? data.layers[k].isLine : lc.symbolType === 'LINE';
  return Math.max(isLine ? 1 : 2, lc.symbolSizeMm * 96 * dpr / 25.4);
}

/** Width in pixels of a LAYERn_HIGHLIGHT band (HIGHLIGHT_SIZE_MM; 0 = no highlight). */
function highlightPixels(lc) {
  return lc.highlight && lc.highlight.length ? Math.max(2, lc.highlightSizeMm * 96 * dpr / 25.4) : 0;
}

/** The layers in legend order, top row first: LAYER_ORDER_BOTTOM_TO_TOP the other way round (default LAYER1 first). */
function legendOrder() {
  return [...currentDrawOrder()].reverse();
}

function symbolsForWorker() {
  // rank: the layer's place in LAYER_ORDER_BOTTOM_TO_TOP (0 is drawn first, at the bottom).
  return cfg.layers.map((lc, k) => ({ rank: currentDrawOrder().indexOf(k), sizePx: dotPixels(k), hlPx: highlightPixels(lc), hlOpacity: lc.highlightOpacity, classPx: lc.colorRanges.map((g) => (g.sizeMm > 0 ? Math.max(1, g.sizeMm * 96 * dpr / 25.4) : 0)), color: uncolored.has(k) && !isPolygonLayer(k) ? PLAIN_LINE : lc.color, fill: lc.fill, fillOpacity: lc.fillOpacity, noFill: uncolored.has(k), hidden: !isLayerDrawn(k),
    label: lc.labelFields.length ? { scale: lc.labelScale, dpi: 96 * dpr, onLine: !!lc.labelOnLine, indexOnly: !!lc.labelIndexOnly } : null }));
}

/** Labels (LAYERn_LABEL_FIELDS): the worker reads each layer's texts once; the map is then redrawn. */
async function loadLabels(only) {      // only: just this layer.  A layer still to come gets its labels when it is there.
  const loadedData = data;
  for (let k = 0; k < cfg.layers.length; k++) {
    const lc = cfg.layers[k];
    if (only !== undefined && k !== only) continue;
    if (!lc.labelFields.length || !data.layers[k].isLine || data.layers[k].pending) continue;
    try {
      await request('labelBuild', { layerIndex: k, fields: lc.labelFields });
    } catch (err) {
      if (data === loadedData) showMessage('Labels', err.message);
      continue;
    }
    if (data !== loadedData) return;               // Another folder was opened meanwhile.
    labelsVersion++;
    invalidate();
  }
}

// ======================================================================================
// Painting
let paintQueued = false;
function invalidate() {
  if (!paintQueued) {
    paintQueued = true;
    requestAnimationFrame(paint);
  }
}

function fitCanvas() {
  const r = canvas.getBoundingClientRect();
  dpr = window.devicePixelRatio || 1;
  const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
  if (w !== canvas.width || h !== canvas.height) {
    canvas.width = w;
    canvas.height = h;
  }
  W = w;
  H = h;
}

function paint() {
  paintQueued = false;
  fitCanvas();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = cssColor(background);
  ctx.fillRect(0, 0, W, H);
  if (!data || W < 2 || H < 2) return;

  // Start a new background drawing if the view has changed (not while dragging: the overscan
  // margin is shown meanwhile, and the map is redrawn when the button is released).
  const target = targetView();
  const zt = zoomText();             // The scale also changes when the window is resized.
  if (ui.zoomLabel.textContent !== zt) ui.zoomLabel.textContent = zt;
  if (!dragging && !rotating && (!mapImage || !sameView(mapImageView, target)) && !(renderBusy && sameView(renderingView, target)) &&
      !sameView(failedView, target)) {
    startRender(target);
  }
  ctx.save();
  turnContext();              // The map and everything on it turn with Rotate; the legend, scale bar and north arrow do not.
  if (mapImage) drawMapImage();
  drawOnMap();
  drawZoomWindow();
  ctx.restore();
  if (!dragging) scheduleSaveLastView();
  const R = furnitureRect();
  const legendRight = drawLegend(R);
  drawScaleBar(scaleBarRect(R, legendRight), legendRight);
  drawNorthArrow(R);
  drawMapTip();               // MapTips: on top of everything, upright.
}

/** What the tools put on the map: drawn on the screen and on the page of Save or Print Map. */
function drawOnMap() {
  if (found) drawFound();
  if (highlight) drawHighlight();
  drawDriveArea();            // Drive-Time Area.
  drawRoute();
  drawMeasureLine();          // Distance and Area.
  drawMarkups();              // Manage Markups.
  drawMarks();                // Bookmarks > Mark Here.
  drawGoToDot();              // Lat, Lon.
  drawNear();                 // Find > Within a distance.
  drawCountBox();             // Show > Counts within a box.
}

/**
 * Where the legend, scale bar and north arrow go: the map frame on the screen (moved with the map
 * while dragging), cut to the canvas so they stay visible when the frame is larger than the
 * window.  The whole canvas if the frame is off the screen.
 */
function furnitureRect() {
  if (rotation) return { left: 0, top: 0, right: W, bottom: H };   // The turned frame is not a rectangle on the screen.
  const box = data.searchBox;
  const a = toScreen(box.minX, box.maxY), b = toScreen(box.maxX, box.minY);
  const r = {
    left: Math.max(0, a.x + dragOffset.x), top: Math.max(0, a.y + dragOffset.y),
    right: Math.min(W, b.x + dragOffset.x), bottom: Math.min(H, b.y + dragOffset.y),
  };
  return r.right > r.left && r.bottom > r.top ? r : { left: 0, top: 0, right: W, bottom: H };
}

/** R made narrower so the scale bar stays left of the zoom box when they are at the same height;
 *  when that leaves too little room right of the legend (legendRight), R ends above the zoom box instead. */
function scaleBarRect(R, legendRight = 0) {
  const el = ui.zoomLabel;
  if (!el.textContent || !el.offsetWidth) return R;
  const left = el.offsetLeft * dpr, top = el.offsetTop * dpr, gap = 4 * dpr;
  if (R.bottom <= top - gap || R.right <= left) return R;
  const right = Math.max(R.left + 1, left - gap);
  if (right - Math.max(R.left, legendRight) < SCALEBAR_ROOM_MM * 96 * dpr / 25.4) return { ...R, bottom: Math.max(R.top + 1, top - gap) };
  return { ...R, right };
}
const SCALEBAR_ROOM_MM = 45;   // Room the scale bar needs beside the zoom box (its longest bar is SCALEBAR_MAX_MM).

function startRender(v) {
  if (renderBusy) return;
  renderBusy = true;
  renderingView = v;
  request('render', { view: v, symbols: symbolsForWorker(), background }).then((res) => {
    renderBusy = false;
    if (!data) { res.bitmap.close(); return; }
    if (mapImage) mapImage.close();
    mapImage = res.bitmap;
    mapImageView = v;
    invalidate();
  }, (err) => {
    renderBusy = false;
    failedView = v;
    ui.coords.textContent = 'Drawing error: ' + err.message;
  });
}

/** mapImage where it belongs in the current view (moved by the drag; scaled as a preview). */
function drawMapImage() {
  const img = mapImageView;
  const cur = currentView(0, dragOffset);
  const sx = cur.kx / img.kx, sy = cur.ky / img.ky;
  const dx = cur.ox - img.ox * sx, dy = cur.oy - img.oy * sy;
  if (Math.abs(sx - 1) < 1e-6 && Math.abs(sy - 1) < 1e-6) {
    ctx.drawImage(mapImage, Math.round(dx), Math.round(dy));
  } else {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(mapImage, dx, dy, img.width * sx, img.height * sy);
    ctx.imageSmoothingEnabled = true;
  }
}

function drawSymbol(c, shape, x, y, size) {
  const h = size / 2;
  c.beginPath();
  switch (shape) {
    case 'SQUARE': c.fillRect(x - h, y - h, size, size); return;
    case 'TRIANGLE': c.moveTo(x, y - h); c.lineTo(x + h, y + h); c.lineTo(x - h, y + h); c.closePath(); c.fill(); return;
    case 'DIAMOND': c.moveTo(x, y - h); c.lineTo(x + h, y); c.lineTo(x, y + h); c.lineTo(x - h, y); c.closePath(); c.fill(); return;
    case 'CROSS':
      c.lineWidth = Math.max(2, size / 5);
      c.moveTo(x - h, y); c.lineTo(x + h, y); c.moveTo(x, y - h); c.lineTo(x, y + h); c.stroke(); return;
    case 'STAR':                           // Five points, one straight up; the inner corners are at 0.4 of the radius.
      for (let i = 0; i < 10; i++) {
        const r = i % 2 ? h * 0.4 : h, a = (i * 36 - 90) * Math.PI / 180;
        c.lineTo(x + r * Math.cos(a), y + r * Math.sin(a));
      }
      c.closePath(); c.fill(); return;
    default: c.ellipse(x, y, h, h, 0, 0, 2 * Math.PI); c.fill();
  }
}

/** The selected feature in yellow: a point symbol with a dark ring, or the whole line, wider. */
function drawHighlight() {
  const size = dotPixels(highlight.layerIndex);
  if (highlight.parts) {
    const v = currentView(0, dragOffset);
    const w = Math.max(4, size + 3);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [color, width] of [['rgb(105,105,105)', w + 2], ['rgb(255,255,0)', w]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const part of highlight.parts) {
        for (let i = 0; i < part.length; i += 2) {
          const x = v.ox + part[i] * v.kx, y = v.oy - part[i + 1] * v.ky;
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  } else {
    const s = toScreen(highlight.lon, highlight.lat);
    s.x += dragOffset.x;
    s.y += dragOffset.y;
    ctx.fillStyle = 'rgb(255,255,0)';
    ctx.strokeStyle = 'rgb(255,255,0)';
    drawSymbol(ctx, data.layers[highlight.layerIndex].symbolType, s.x, s.y, size);
    const ring = size * 0.75 + 2;
    ctx.strokeStyle = 'rgb(105,105,105)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, ring, ring, 0, 0, 2 * Math.PI);
    ctx.stroke();
  }
}

/** Features found with the lookup box, in yellow (lines wider, with a dark edge). */
function drawFound() {
  const size = dotPixels(found.layerIndex);
  const v = currentView(0, dragOffset);
  if (found.isLine) {
    const w = Math.max(4, size + 3);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    for (const [color, width] of [['rgb(105,105,105)', w + 2], ['rgb(255,255,0)', w]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      for (const f of found.features) {
        for (const part of f.parts) {
          for (let i = 0; i < part.length; i += 2) {
            const x = v.ox + part[i] * v.kx, y = v.oy - part[i + 1] * v.ky;
            if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
        }
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
  } else {
    for (const f of found.features) {
      const x = v.ox + f.lon * v.kx, y = v.oy - f.lat * v.ky;
      ctx.fillStyle = 'rgb(255,255,0)';
      ctx.strokeStyle = 'rgb(255,255,0)';
      drawSymbol(ctx, data.layers[found.layerIndex].symbolType, x, y, size);
      const ring = size * 0.75 + 2;
      ctx.strokeStyle = 'rgb(105,105,105)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(x, y, ring, ring, 0, 0, 2 * Math.PI);
      ctx.stroke();
    }
  }
  if (found.dot) {
    // Find Address: the house number's place on the yellow segment, a red dot with a white ring.
    const x = v.ox + found.dot.lon * v.kx, y = v.oy - found.dot.lat * v.ky, r = 6 * dpr;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r, 0, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgb(220,0,0)';
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
  }
}

// ---- Find (LAYERn_LOOKUP_FIELDS) ----
/** "Find Street" for the label "Street" (a label that starts with Find is kept). */
function findItemText(label) {
  return /^find\b/i.test(label) ? label : 'Find ' + label;
}

/**
 * After loading: one "Find <LOOKUP_LABEL>" item at the top of the Tools list per layer with
 * LOOKUP_FIELDS, in LOOKUP_ORDER.  It asks for the name, then lists the matches (indexes are built
 * on first use).
 */
function setupLookup() {
  found = null;
  ui.findItems.replaceChildren();
  lookups = cfg.layers
    .map((lc, layerIndex) => ({ lc, layerIndex }))
    .filter((x) => x.lc.lookupFields.length > 0)
    .sort((a, b) => a.lc.lookupOrder - b.lc.lookupOrder || a.layerIndex - b.layerIndex)
    .map(({ lc, layerIndex }) => ({
      layerIndex, order: lc.lookupOrder, label: lc.lookupLabel, fields: lc.lookupFields, search: lc.lookupSearch, sort: lc.lookupSort,
      suffixField: lc.lookupSuffix, built: null, lastText: '',
    }));
  // Find Address (LAYERn_ADDRESS_RANGES) items, placed among the others by ADDRESS_ORDER.
  cfg.layers.forEach((lc, layerIndex) => {
    if (lc.address) lookups.push({ layerIndex, order: lc.address.order, label: lc.address.label, address: lc.address, built: null, lastText: '' });
  });
  lookups.sort((a, b) => a.order - b.order || a.layerIndex - b.layerIndex || (a.address ? 1 : 0) - (b.address ? 1 : 0));
  // As DrawMapPC2: Address..., Street... and Intersection... always come first (greyed out when the
  // config file has none); the first address Find goes on Address..., the lookup labelled Street on
  // Street..., the one labelled Intersection on Intersection...; any other follows them.
  const fixed = { address: null, street: null, intersection: null };
  for (const lk of lookups) {
    const key = lk.address ? 'address' : /^street$/i.test(lk.label) ? 'street' : /^intersection$/i.test(lk.label) ? 'intersection' : null;
    if (key && !fixed[key]) fixed[key] = lk;
  }
  const ordered = [fixed.address, fixed.street, fixed.intersection].map((lk, i) => lk || { placeholder: ['Address', 'Street', 'Intersection'][i] });
  ordered.push(...lookups.filter((lk) => !Object.values(fixed).includes(lk)));
  for (const lk of ordered) {
    if (lk.placeholder) {
      const btn = Object.assign(document.createElement('button'), {
        className: 'menuItem', type: 'button', textContent: lk.placeholder + '…', disabled: true, title: 'Not set up in the config file' });
      btn.dataset.notSetUp = '1';
      ui.findItems.append(btn);
      continue;
    }
    const isFixed = Object.values(fixed).includes(lk);
    const btn = Object.assign(document.createElement('button'), {
      className: 'menuItem toggle', type: 'button', textContent: (isFixed ? (lk.address ? 'Address' : lk.label.replace(/^\w/, (c) => c.toUpperCase())) : lk.label) + '…', disabled: !data,
      title: lk.address
        ? 'A house number and street, for example 25 MAIN ST, and the town after a comma if you like.'
        : lk.search.length > 1
          ? `Searches ${lk.search.join(' and ')}: one name, or two separated by & for where they meet.`
          : `Searches ${lk.search[0]}: a name or part of one.`,
    });
    btn.setAttribute('role', 'menuitemcheckbox');
    btn.setAttribute('aria-pressed', 'false');
    btn.onclick = () => { closeToolsMenu(); askLookup(lk, btn); };
    ui.findItems.append(btn);
  }
}

/**
 * Find Street, Find Intersection ...: a window beside the map that asks for the name; each Find
 * finds it and the window stays open for the next one (Cancel, Esc or another tool closes it).
 */
function askLookup(lk, btn) {
  if (!data) return;
  if (toolWin && toolWin.button === btn) { closeToolWin(); return; }   // Choosing it again ends it.
  const dlg = $('findDlg'), input = $('findText');
  $('findTitle').textContent = findItemText(lk.label);
  $('findHelp').textContent = lk.address
    ? 'Type the house number, street name, and suffix. For example: 25 Main St\n' +
      (usesSuffixes(lk) ? "If you don't know the suffix, click the List of Suffixes button to display the complete list then select one.\n" : '') +
      'Add a comma followed by the Town Name if more than one Town has that Street. For example: 25 Main St, Biddeford.'
    : lk.search.length > 1
      ? `Type one name, or two names separated by & to find where they meet (for example MAIN ST & ELM).\nSearches ${lk.search.join(' and ')}.`
      : usesSuffixes(lk)
        ? "Type the street name and suffix, or part of the name. For example: Main St\n" +
          "If you don't know the suffix, click the List of Suffixes button to display the complete list then select one."
        : `Type a name, or part of one.\nSearches ${lk.search[0]}.`;
  $('findHelp').textContent += '\nThis window stays open for the next Find; Cancel or Esc closes it.';
  input.value = lk.lastText;
  input.onkeydown = toolInputKeys;                    // Typing here is not a map shortcut; Esc closes the window.
  $('findCancel').onclick = closeToolWin;             // Not a submit button, so Enter finds.
  setupSuffixList(lk, input);
  // Find (or Enter) finds without closing the window.
  $('findOk').onclick = (e) => {
    e.preventDefault();
    let text = input.value.trim();
    if (!text) return;
    lk.lastText = text;
    if (usesSuffixes(lk)) text = fullToSuffix(text, cfg.suffixes);   // MAIN STREET is searched as MAIN ST.
    input.select();
    runLookup(lk, text).finally(() => { if (toolWin && toolWin.el === dlg) { input.focus(); input.select(); } });
  };
  showToolDialog(dlg, btn);
  input.focus();
  input.select();
}

/** Find Address, and Find boxes with LOOKUP_SUFFIX, use the STREET_SUFFIX_FILE list. */
function usesSuffixes(lk) {
  return cfg.suffixes && cfg.suffixes.length > 0 && (!!lk.address || !!lk.suffixField);
}

/**
 * The List of Suffixes button: shows the suffix list (SUFFIX and VALUE) under the text box; a click
 * (or Enter) on a row puts that suffix in the text, replacing a suffix or VALUE already at
 * the end of the street.
 */
function setupSuffixList(lk, input) {
  const btn = $('findSuffix'), list = $('suffixList');
  btn.hidden = !usesSuffixes(lk);
  list.hidden = true;
  btn.setAttribute('aria-expanded', 'false');
  if (btn.hidden) return;
  list.replaceChildren(...cfg.suffixes.map((x) => new Option(`${x.suffix.padEnd(6, ' ')} ${x.full}`, x.suffix)));
  const show = (on) => {
    list.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) { list.selectedIndex = -1; list.focus(); } else input.focus();
  };
  btn.onclick = () => show(list.hidden);
  const pick = () => {
    if (list.selectedIndex < 0) return;
    input.value = applySuffix(input.value, list.value, cfg.suffixes);
    show(false);
  };
  list.onclick = (e) => { if (e.target.tagName === 'OPTION') pick(); };
  list.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); pick(); } else if (e.key === 'Escape') { e.preventDefault(); show(false); }
  };
}

function ensureLookup(lk) {
  if (!lk.built) {
    const lc = cfg.layers[lk.layerIndex];
    setStatus(`Building the ${lk.label} lookup index (reading ${lc.displayName}'s .DBF file)...`);
    ui.progress.value = 0;
    ui.progress.hidden = false;
    const built = lk.address
      ? request('addressBuild', { layerIndex: lk.layerIndex, ranges: lk.address.ranges, street: lk.address.street, town: lk.address.town })
      : request('lookupBuild', { layerIndex: lk.layerIndex, fields: lk.fields, searchFields: lk.search, sortFields: lk.sort, suffixField: lk.suffixField });
    lk.built = built.finally(() => {
      ui.progress.hidden = true;
      setStatus(loadStatus);
    });
    lk.built.catch(() => { lk.built = null; });         // Try again on the next Find.
  }
  return lk.built;
}

async function runLookup(lk, text) {
  if (!data || !text) return;
  if (lk.address) { await runAddress(lk, text); return; }
  let res;
  try {
    await ensureLookup(lk);
    res = await request('lookupFind', { layerIndex: lk.layerIndex, text });
  } catch (err) {
    showMessage('Find', err.message);
    return;
  }
  if (res.rows.length === 0) {
    showMessage('Find', `No ${res.searchFields.join(' or ')} contains "${text}".`);
  } else if (res.rows.length === 1) {
    await zoomToEntry(lk, res.rows[0].index);
  } else {
    const index = await chooseEntry(lk, res, text);
    if (index !== null) await zoomToEntry(lk, index);
  }
}

/** The pick list: one row per different combination of the lookup fields.  Resolves to the entry or null. */
function chooseEntry(lk, res, text) {
  const dlg = $('lookupDlg'), table = $('lookupTable');
  const isLine = data.layers[lk.layerIndex].isLine;
  $('lookupTitle').textContent = `${lk.label}: ${res.total.toLocaleString()} matches for "${text}"`;
  const head = table.tHead.rows[0];
  head.innerHTML = '';
  for (const f of res.fields) head.insertCell().outerHTML = `<th>${f.replace(/[<>&]/g, '')}</th>`;
  if (!lk.address) head.insertCell().outerHTML = `<th>${isLine ? 'Segments' : 'Points'}</th>`;
  const body = table.tBodies[0];
  body.innerHTML = '';
  let sel = 0;
  const select = (i) => {
    body.rows[sel]?.classList.remove('sel');
    sel = Math.max(0, Math.min(body.rows.length - 1, i));
    body.rows[sel].classList.add('sel');
    body.rows[sel].scrollIntoView({ block: 'nearest' });
  };
  res.rows.forEach((r, i) => {
    const tr = body.insertRow();
    for (const v of r.values) tr.insertCell().textContent = v;
    if (!lk.address) {
      const n = tr.insertCell();
      n.textContent = r.count.toLocaleString();
      n.className = 'num';
    }
    tr.onclick = () => { select(i); dlg.close('ok'); };   // A click zooms to that entry.
  });
  $('lookupNote').textContent = (res.total > res.rows.length
    ? `Showing the first ${res.rows.length.toLocaleString()} of ${res.total.toLocaleString()}.  Type more of the name to narrow the list.  `
    : '') + 'Click a row to zoom to it.';
  select(0);
  return new Promise((resolve) => {
    dlg.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { select(sel + 1); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { select(sel - 1); e.preventDefault(); }
      else if (e.key === 'Enter') { dlg.close('ok'); e.preventDefault(); }
    };
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? res.rows[sel].index : null);
    dlg.returnValue = '';
    dlg.showModal();
    $('lookupOk').focus();
  });
}
/** Zoom to the features of a lookup entry and highlight them until Esc or the next Find. */
async function zoomToEntry(lk, index) {
  let r;
  try {
    r = await request('lookupFeatures', { layerIndex: lk.layerIndex, index });
  } catch (err) {
    showMessage('Find', err.message);
    return;
  }
  found = { layerIndex: r.layerIndex, isLine: r.isLine, features: r.features };
  const b = r.bounds;
  computeTransform(W, H);
  const MIN_SPAN = 0.004;                              // About 400 m: a single point is not zoomed in too far.
  const bw = Math.max((b.maxX - b.minX) * 1.1, MIN_SPAN), bh = Math.max((b.maxY - b.minY) * 1.1, MIN_SPAN);
  const m = marginPx();
  const need = Math.min(Math.max(1, W - 2 * m) / (bw * cosLat), Math.max(1, H - 2 * m) / bh);
  centerLon = (b.minX + b.maxX) / 2;
  centerLat = (b.minY + b.maxY) / 2;
  const n = r.features.length;
  setStatus(`Found ${r.values.join(', ')}: ${n.toLocaleString()} ${r.isLine ? (n === 1 ? 'segment' : 'segments') : (n === 1 ? 'point' : 'points')} ` +
    '(highlighted in yellow; Esc clears it).');
  setZoom(zoomFactor * need / mapScale);
}

/** Find Address: one match zooms to it; several are listed first. */
async function runAddress(lk, text) {
  let res;
  try {
    await ensureLookup(lk);
    res = await request('addressFind', { layerIndex: lk.layerIndex, text });
  } catch (err) {
    showMessage(findItemText(lk.label), err.message);
    return;
  }
  if (res.error) { showMessage(findItemText(lk.label), res.error); return; }
  const index = res.rows.length === 1 ? 0 : await chooseEntry(lk, res, text);
  if (index === null) return;
  let r;
  try {
    r = await request('addressPoint', { layerIndex: lk.layerIndex, index });
  } catch (err) {
    showMessage(findItemText(lk.label), err.message);
    return;
  }
  found = { layerIndex: r.layerIndex, isLine: true, features: r.features, dot: { lon: r.lon, lat: r.lat } };
  // Center on the dot, about 400 m across (closer than that is kept).
  computeTransform(W, H);
  const SPAN = 0.004, m = marginPx();
  const need = Math.min(Math.max(1, W - 2 * m) / (SPAN * cosLat), Math.max(1, H - 2 * m) / SPAN);
  centerLon = r.lon;
  centerLat = r.lat;
  setStatus(`Found ${r.text}: the dot is on the segment numbered ${r.from} to ${r.to} (Esc clears it).`);
  setZoom(Math.max(zoomFactor, zoomFactor * need / mapScale));
}

function clearFound() {
  found = null;
  setStatus(loadStatus);
  invalidate();
}

function drawMeasureLine() {
  if (!measureMode) return;
  for (const d of measureDone) drawMeasured(d.points, false);
  if (measurePoints.length > 0) drawMeasured(measurePoints, true);
  drawProfileMarker();
}

/** One line (area): current = the one being clicked, which has the rubber band to the mouse. */
function drawMeasured(points, current) {
  const pts = points.map((m) => {
    const s = toScreen(m.lon, m.lat);
    return { x: s.x + dragOffset.x, y: s.y + dragOffset.y };
  });
  ctx.lineWidth = 2 * dpr;
  ctx.lineJoin = 'miter';
  if (measureArea) drawAreaShape(pts, current);
  // Rubber band: pale green from the last point to the mouse (not while dragging the map).
  if (current && measureMouse && !dragging) {
    const last = pts[pts.length - 1];
    ctx.strokeStyle = MEASURE_BAND_COLOR;
    ctx.beginPath();
    ctx.moveTo(last.x, last.y);
    ctx.lineTo(measureMouse.x, measureMouse.y);
    ctx.stroke();
  }
  ctx.strokeStyle = MEASURE_LINE_COLOR;
  if (pts.length >= 2) {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.stroke();
  }
  const r = 3 * dpr;
  ctx.lineWidth = 1;
  for (const p of pts) {
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, r, r, 0, 0, 2 * Math.PI);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.stroke();
  }
}

/**
 * Area: the shading (pale green, with the mouse as the next corner) and the dashed pale green
 * line that closes the polygon: from the mouse to the first corner, or from the last corner when
 * the mouse is off the map.  The rubber band and the dark green sides are drawn as for Distance.
 */
function drawAreaShape(pts, current) {
  const haveMouse = current && measureMouse && !dragging;
  const shape = haveMouse ? [...pts, measureMouse] : pts;
  if (shape.length >= 3) {
    ctx.fillStyle = AREA_FILL_COLOR;
    ctx.beginPath();
    shape.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
    ctx.closePath();
    ctx.fill();
  }
  const from = haveMouse && pts.length >= 2 ? measureMouse : !haveMouse && pts.length >= 3 ? pts[pts.length - 1] : null;
  if (from) {
    ctx.strokeStyle = MEASURE_BAND_COLOR;
    ctx.setLineDash([6 * dpr, 4 * dpr]);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(pts[0].x, pts[0].y);
    ctx.stroke();
    ctx.setLineDash([]);
  }
}

/** Lat, Lon: the pale see-through yellow dot. */
function drawGoToDot() {
  if (!goTo) return;
  const s = toScreen(goTo.lon, goTo.lat), r = 8 * dpr;
  ctx.beginPath();
  ctx.ellipse(s.x + dragOffset.x, s.y + dragOffset.y, r, r, 0, 0, 2 * Math.PI);
  ctx.fillStyle = 'rgba(255,255,0,0.5)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(190,160,0,0.7)';
  ctx.lineWidth = dpr;
  ctx.stroke();
}

// ---- Show > Counts within a box (as DrawMapPC2's MainForm.Count.vb) ----
// Drag a box on the map: the features of each layer drawn on the map that have any part inside it
// are counted and listed in the Counts within a box window; a layer with LAYERn_COUNT_SUM also gets the
// totals of those number fields, and one with LAYERn_COUNT_GROUP a line per value of that field.
// The box stays on the map until the next box or the end of the tool.  The field values are read
// from the .DBF files by the worker, once, the first time they are needed.
let countMode = false, countDrag = null, countBox = null, countVersion = 0;
const COUNT_PROMPT = 'Counts within a box: drag a box on the map (hold the left button down).  Esc, Cancel or another tool ends it.';

function setCountMode(on) {
  countMode = on;
  countDrag = null;
  countBox = null;
  countVersion++;
  ui.count.setAttribute('aria-pressed', String(on));
  showPrompt(on ? COUNT_PROMPT : '');
  if (on) {
    openShowWin('count', 'Counts within a box', 'Drag a box on the map: the features with any part inside it are counted for each layer drawn.  ' +
      'Layers with COUNT_SUM and COUNT_GROUP get totals.  Cancel or Esc ends Counts within a box.',
      { label: 'Copy', onclick: () => {
        const t = $('showText').textContent;
        if (t) navigator.clipboard.writeText(t).then(() => setStatus('Counts within a box: the list was copied to the clipboard.'), () => setStatus('The list could not be copied.'));
      } });
  } else closeShowWin('count');
  setCursor();
  invalidate();
}

function countMouseUp(p) {
  const d = countDrag;
  countDrag = null;
  const minPx = 4 * dpr;
  if (Math.abs(d.a.x - p.x) < minPx || Math.abs(d.a.y - p.y) < minPx) { invalidate(); return; }   // A click, not a box.
  const a = screenToLatLon(d.a), b = screenToLatLon(p);
  countBox = { minLon: Math.min(a.lon, b.lon), minLat: Math.min(a.lat, b.lat), maxLon: Math.max(a.lon, b.lon), maxLat: Math.max(a.lat, b.lat) };
  invalidate();
  countInBox(countBox);
}

async function countInBox(box) {
  const version = ++countVersion;
  setShowText('Counting...');
  const drawn = cfg.layers.map((lc, k) => ({ k, group: lc.countGroup, sums: lc.countSums })).filter((q) => isLayerDrawn(q.k));
  const lines = [];
  const corners = [{ lon: box.minLon, lat: box.minLat }, { lon: box.maxLon, lat: box.minLat }, { lon: box.maxLon, lat: box.maxLat }, { lon: box.minLon, lat: box.maxLat }];
  lines.push('Box: ' + areaText(polygonAreaSqMeters(corners) / (0.3048 * 0.3048)));
  if (!drawn.length) lines.push('No layer is drawn on the map.');
  else {
    try {
      const res = (await request('countBox', { box, layers: drawn })).result;
      if (version !== countVersion || !countMode) return;   // Another box, or the tool ended, meanwhile.
      const amount = (v) => v.toLocaleString(undefined, { maximumFractionDigits: 2 });
      const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });   // R2 before R10.
      for (const r of res) {
        const lc = cfg.layers[r.k];
        lines.push('', `${lc.name}  ${shapeTitle(r.k)}: ${r.count.toLocaleString()} ${r.count === 1 ? 'feature' : 'features'}`);
        if (r.totals) lc.countSums.forEach((f, j) => lines.push(`   ${f} total: ${amount(r.totals[j])}`));
        if (r.groups) {
          lines.push(`   By ${lc.countGroup}:`);
          for (const g of r.groups.sort((x, y) => coll.compare(x.key, y.key))) {
            lines.push(`      ${g.key}: ${g.count.toLocaleString()}` + lc.countSums.map((f, j) => `,  ${f} ${amount(g.sums[j])}`).join(''));
          }
        }
      }
    } catch (err) {
      if (version !== countVersion) return;
      lines.push('', 'The count failed: ' + err.message);
    }
  }
  setShowText(lines.join('\n'));
  $('showText').scrollTop = 0;
  setStatus('Counts within a box: see the Counts within a box window.');
}

/** The Shape file's name without its folder and extension, for the Counts within a box list. */
function shapeTitle(k) {
  const p = cfg.layers[k].shapePath || '';
  return p.split(/[\\/]/).pop().replace(/\.shp$/i, '');
}

/** The box being dragged, or the last one, in orange. */
function drawCountBox() {
  if (!countMode) return;
  let a, b;
  if (countDrag) { a = countDrag.a; b = countDrag.b; }
  else if (countBox) { a = toScreen(countBox.minLon, countBox.maxLat); b = toScreen(countBox.maxLon, countBox.minLat); }
  else return;
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(a.x - b.x), h = Math.abs(a.y - b.y);
  ctx.fillStyle = 'rgba(255,140,0,0.18)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgb(255,140,0)';
  ctx.lineWidth = 2 * dpr;
  ctx.setLineDash([4 * dpr, 2 * dpr]);
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
  ctx.setLineDash([]);
}

function drawZoomWindow() {
  if (!zoomWindowMode || !zoomCornerSet) return;
  const a = toScreen(zoomCorner.lon, zoomCorner.lat);
  const x = Math.min(a.x, zoomMouse.x), y = Math.min(a.y, zoomMouse.y);
  const w = Math.abs(a.x - zoomMouse.x), h = Math.abs(a.y - zoomMouse.y);
  ctx.fillStyle = 'rgba(65,105,225,0.16)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgb(65,105,225)';
  ctx.lineWidth = dpr;
  ctx.setLineDash([3 * dpr, 1 * dpr]);
  ctx.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(w), Math.round(h));
  ctx.setLineDash([]);
}

function uiFont(scale = 1, bold = false) {
  return `${bold ? 'bold ' : ''}${12 * scale * dpr}px "Segoe UI", system-ui, sans-serif`;
}

/** Ground distance of one screen pixel, east-west along the view center latitude. */
function metersPerPixel() {
  if (mapScale <= 0) return 0;
  const degPerPixel = 1 / (cosLat * mapScale);
  const pixels = Math.max(1, Math.min(100, 1 / degPerPixel));       // Keep the test line <= 1 degree.
  const lat = Math.max(-89, Math.min(89, centerLat));
  return geodeticDistance(lat, centerLon, lat, centerLon + pixels * degPerPixel) / pixels;
}

function niceNumber(max) {
  if (max <= 0) return 0;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [5, 2, 1]) if (m * p <= max) return m * p;
  return p;
}

/**
 * Scale bar centered at the bottom of R: 4 black/white segments in feet (under 1 mile) or miles.
 * It moves right if it would overlap the legend (minLeft = the legend's right edge).
 */
function drawScaleBar(R, minLeft = 0) {
  const mpp = metersPerPixel();
  if (!(mpp > 0)) return;
  const pxPerMm = 96 * dpr / 25.4;
  const margin = 4 * pxPerMm;
  ctx.font = uiFont();
  const minX = minLeft > 0 ? minLeft + 3 * pxPerMm + ctx.measureText('0').width / 2 + 4 * dpr : 0;
  // Shorter than SCALEBAR_MAX_MM if R has less room (keeping space for the end label).
  const room = R.right - margin - 4 * dpr - ctx.measureText('000 miles').width / 2 - Math.max(minX, R.left + margin);
  const maxPx = Math.max(10 * dpr, Math.min(SCALEBAR_MAX_MM * pxPerMm, room));
  const maxFeet = maxPx * mpp / 0.3048;
  let length, unit, feet;
  if (maxFeet < FEET_PER_MILE) {
    length = niceNumber(maxFeet); unit = 'ft'; feet = length;
  } else {
    length = niceNumber(maxFeet / FEET_PER_MILE); unit = length === 1 ? 'mile' : 'miles'; feet = length * FEET_PER_MILE;
  }
  if (length <= 0) return;
  const barW = feet * 0.3048 / mpp, barH = 1.6 * pxPerMm;
  const label = `${length.toLocaleString(undefined, { maximumFractionDigits: 3 })} ${unit}`;
  ctx.textBaseline = 'top';
  const textH = 15 * dpr;
  const labelW = ctx.measureText(label).width;
  const maxLeft = R.right - margin - 4 * dpr - labelW / 2 - barW;
  const x = Math.round(Math.min(Math.max((R.left + R.right - barW) / 2, minX), Math.max(minX, maxLeft)));
  const y = Math.round(R.bottom - margin - barH);
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(x - 4 * dpr, y - textH - 4 * dpr, barW + labelW / 2 + 8 * dpr, textH + barH + 8 * dpr);
  const segW = barW / 4;
  for (let k = 0; k < 4; k++) {
    ctx.fillStyle = k % 2 === 0 ? '#000' : '#fff';
    ctx.fillRect(x + k * segW, y, segW, barH);
  }
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, Math.round(barW), Math.round(barH));
  ctx.fillStyle = '#000';
  ctx.fillText('0', x - ctx.measureText('0').width / 2, y - textH);
  ctx.fillText(label, x + barW - labelW / 2, y - textH);
}

/** True north arrow at the upper right of R (meridians are vertical, so north is straight up). */
function drawNorthArrow(R) {
  const pxPerMm = 96 * dpr / 25.4;
  const h = NORTH_ARROW_MM * pxPerMm, w = h * 0.5, margin = 4 * pxPerMm;
  ctx.font = uiFont(1.3, true);
  ctx.textBaseline = 'top';
  const nW = ctx.measureText('N').width, nH = 20 * dpr;
  let cx = R.right - margin - Math.max(w, nW) / 2;
  const nTop = R.top + margin;
  const top = nTop + nH;
  let bw = Math.max(w, nW) + 8 * dpr, bh = nH + h + 8 * dpr, bx = cx - bw / 2, by = nTop - 4 * dpr;
  if (rotation) { cx -= (bh - bw) / 2; bx = cx - bh / 2; bw = bh; }   // Turned: a square box (same right edge), so the arrow fits at any angle.
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(bx, by, bw, bh);
  if (!composing) {
    northArrowBox = { left: bx, top: by, right: bx + bw, bottom: by + bh };
    placeRotateBox();
  }
  ctx.save();
  if (rotation) {
    const mx = bx + bw / 2, my = by + bh / 2;
    ctx.translate(mx, my);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.translate(-mx, -my);
  }
  const tip = [cx, top], notch = [cx, top + h * 0.75], left = [cx - w / 2, top + h], right = [cx + w / 2, top + h];
  const poly = (pts, fill) => {
    ctx.beginPath();
    pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  poly([tip, left, notch], '#000');
  poly([tip, notch, right], '#fff');
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 1;
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  [tip, left, notch, right].forEach((p, i) => (i === 0 ? ctx.moveTo(p[0], p[1]) : ctx.lineTo(p[0], p[1])));
  ctx.closePath();
  ctx.stroke();
  ctx.fillStyle = '#000';
  ctx.fillText('N', cx - nW / 2, nTop);
  ctx.restore();
}

/**
 * Legend at the lower left of R: the title LEGEND, then one row per layer (LAYER1 first) with a check
 * box (checked = the layer is drawn; a click on the row turns it off or on), its symbol, in its color and size, and the Shape file name.  Point layers show their symbol, line
 * layers a line, polygon layers an outlined square.  A layer with COLOR_FIELD has its name and field, then
 * a row for each range or value.  Returns the legend's right edge (0 if none).
 * On a page (Save or Print Map): only the layers that are drawn, open, without check boxes, MapTip bubbles and arrows.
 */
/** The legend's fold arrow: pointing down while the legend is open, right while it is folded. */
function drawFoldArrow(x, cy, w, folded) {
  ctx.save();
  ctx.fillStyle = '#555';
  ctx.beginPath();
  if (folded) { ctx.moveTo(x + w * 0.2, cy - w / 2); ctx.lineTo(x + w, cy); ctx.lineTo(x + w * 0.2, cy + w / 2); }
  else { ctx.moveTo(x, cy - w * 0.35); ctx.lineTo(x + w, cy - w * 0.35); ctx.lineTo(x + w / 2, cy + w * 0.45); }
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Whether canvas position p is on the legend's title row. */
function onLegendTitle(p) {
  const r = legendTitleRect;
  return !!r && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
}

/** The folded layers of this data folder: {shape file name: true}. */
function readFoldedLayers() {
  try {
    const s = JSON.parse(localStorage.getItem(foldedKey) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};                          // Every list open.
  }
}

/** Whether only the name of layer k shows in the legend. */
function isLegendLayerFolded(k) {
  return foldedLayers[layerKey(cfg.layers[k])] === true;
}

/** Fold layer k's legend list to its name, or open it again (the layer stays on the map); remembered in this browser. */
function foldLegendLayer(k, folded) {
  const key = layerKey(cfg.layers[k]);
  if (folded) foldedLayers[key] = true; else delete foldedLayers[key];
  try { localStorage.setItem(foldedKey, JSON.stringify(foldedLayers)); } catch { /* Not saved: it still works now. */ }
  hideMapTip();
  setStatus(`${layerTitle(k)} ${folded ? 'folded in the legend; it is still on the map.' : 'opened in the legend.'}`);
  invalidate();
}

/** The layer whose legend fold arrow is at canvas position p, or -1. */
function legendFoldAt(p) {
  return legendFoldRects.findIndex((r) => r && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h);
}

const isPolygonLayer = (k) => !!data && /^POLYGON/.test(data.layers[k].shapeType);

/** Whether layer k has colors to turn off: polygons with fills, or lines with COLOR_FIELD (not INDEX_FIELD). */
function hasColors(k) {
  const lc = cfg.layers[k];
  if (isPolygonLayer(k)) return !!(lc.fill || lc.colorField);
  return data.layers[k].isLine && !!lc.colorField && !lc.indexEvery;
}

/** The layer whose legend color box is at canvas position p, or -1. */
function legendColorAt(p) {
  const r = legendColorRects.find((b) => p.x >= b.x && p.x < b.x + b.w && p.y >= b.y && p.y < b.y + b.h);
  return r ? r.k : -1;
}

/** Turn layer k's colors off (polygons keep their outlines, lines are thin and gray) or on again; the browser remembers it. */
function toggleLayerColors(k) {
  if (!uncolored.delete(k)) uncolored.add(k);
  saveLayerVisibility();
  hideMapTip();
  const lc = cfg.layers[k];
  setStatus(`${lc.name} (${lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, '')}) colors ${uncolored.has(k) ? 'off; click a color box again to turn them on' : 'on'}.`);
  invalidate();
}

/** The color box beside the name of a layer with a list: stripes of its colors, empty when they are off. */
function drawColorsBox(k, x, y, size) {
  const lc = cfg.layers[k], n = 3;
  if (!uncolored.has(k)) {
    for (let i = 0; i < n; i++) {
      ctx.fillStyle = cssColor(lc.colorRanges[Math.round(i * (lc.colorRanges.length - 1) / (n - 1))].color, Math.max(lc.fillOpacity, 0.63));
      ctx.fillRect(x + size * i / n, y, size / n, size);
    }
  }
  ctx.strokeStyle = '#505050';
  ctx.lineWidth = dpr;
  ctx.strokeRect(x, y, size, size);
}

/** Fold the legend away to its title row, or open it again; remembered in this browser. */
function setLegendFolded(folded) {
  legendFolded = folded;
  try { localStorage.setItem('drawmap.legendFolded', folded ? '1' : '0'); } catch { /* Not saved: it still works now. */ }
  hideMapTip();
  setStatus(folded ? 'Legend folded: the arrow beside LEGEND opens it again.' : 'Legend open.');
  invalidate();
}

const LEGEND_TITLE = 'LEGEND';
const LEGEND_ROW_SCALE = 0.8;           // A legend row is this much of the text's line height (as DrawMapPC2's LegendRowScale).
const LEGEND_FONT_SCALE = 0.8;           // The legend's text is a little smaller than the rest (as DrawMapPC2), so its rows are closer.
function drawLegend(R) {
  legendRows = cfg ? cfg.layers.map(() => null) : [];
  legendTitleRect = null;
  legendTipRects = cfg ? cfg.layers.map(() => null) : [];
  legendFoldRects = cfg ? cfg.layers.map(() => null) : [];
  legendColorRects = [];
  if (!cfg || !data) return 0;
  const pxPerMm = 96 * dpr / 25.4;
  const margin = 4 * pxPerMm, pad = 4 * dpr, gap = 6 * dpr;
  const sampleW = 8 * pxPerMm;
  ctx.font = uiFont(LEGEND_FONT_SCALE);
  ctx.textBaseline = 'middle';
  const textH = 15 * dpr * LEGEND_FONT_SCALE;
  const rows = legendOrder().flatMap((k) => {      // LAYER_ORDER_BOTTOM_TO_TOP, top layer first.
    if (composing && !composing.drawn[k]) return [];
    const lc = cfg.layers[k];
    const size = dotPixels(k);
    const row = {
      k, first: true, hasSymbol: true,
      label: lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, ''),
      size, color: cssColor(uncolored.has(k) && !isPolygonLayer(k) ? PLAIN_LINE : lc.color), isLine: data.layers[k].isLine,
      polygon: /^POLYGON/.test(data.layers[k].shapeType), symbol: data.layers[k].symbolType,
      fill: lc.fill && !uncolored.has(k) ? cssColor(lc.fill, lc.fillOpacity) : null,
      h: Math.max(textH * LEGEND_ROW_SCALE, Math.min(size, 3 * textH)) + 1 * dpr,
    };
    if (!lc.colorField || (composing && uncolored.has(k))) return [row];
    const list = [{ ...row, label: `${row.label} (${lc.calcAcres ? 'acres' : lc.colorField})`, hasSymbol: false, h: textH * LEGEND_ROW_SCALE + 1 * dpr }];
    if (!isLayerVisible(k)) return list;           // An unchecked layer's symbol list is collapsed.
    list[0].canFold = !composing;                  // The arrow beside its name folds the list; the layer stays on the map.
    if (!composing && isLegendLayerFolded(k)) return list;
    for (const g of lc.colorRanges) {
      list.push({ ...row, first: false, label: g.label, ...(row.polygon ? { fill: uncolored.has(k) ? null : cssColor(g.color, lc.fillOpacity) } : { color: uncolored.has(k) ? row.color : cssColor(g.color) }),
        ...(g.sizeMm > 0 && !uncolored.has(k) ? { lineW: Math.max(1, g.sizeMm * 96 * dpr / 25.4) } : {}) });
    }
    if (data.layers[k].classCounts[0] > 0) list.push({ ...row, first: false, label: lc.otherLabel || 'other' });
    for (const g of lc.highlight || []) {            // LAYERn_HIGHLIGHT: a band under a line.
      const bandW = highlightPixels(lc);
      list.push({ ...row, first: false, label: g.label, band: cssColor(g.color, lc.highlightOpacity), bandW, h: Math.max(row.h, bandW + 2 * dpr) });
    }
    return list;
  });
  if (!rows.length) return 0;
  const textW = Math.max(...rows.map((r) => ctx.measureText(r.label).width));
  ctx.font = uiFont(LEGEND_FONT_SCALE, true);
  const titleW = ctx.measureText(LEGEND_TITLE).width, titleH = textH + 4 * dpr;
  ctx.font = uiFont(LEGEND_FONT_SCALE);
  const checkW = Math.max(9 * dpr, Math.round(textH * 0.75));
  const tipW = cfg.layers.some((_, k) => hasMapTip(k)) ? checkW + gap : 0;   // The column of MapTip bubbles.
  const sx = composing ? pad : pad + checkW + gap + tipW;   // Symbol sample, right of the check box (and the MapTip bubble).
  const arrowW = Math.round(textH * 0.5), sideW = arrowW;   // The fold arrow at the upper left (as much room at the right, so LEGEND stays centered).
  const titleBoxW = titleW + 2 * (gap + sideW + pad);
  const folded = legendFolded && !composing;
  const shown = folded ? [] : rows;         // Folded: the title row only.
  const boxW = folded ? titleBoxW : Math.max(sx + sampleW + gap + textW + pad, pad + titleW + pad, titleBoxW);
  const boxH = pad + titleH + shown.reduce((s, r) => s + r.h, 0) + pad;
  const x0 = Math.round(R.left + margin), y0 = Math.round(R.bottom - margin - boxH);
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(x0, y0, boxW, boxH);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.round(boxW) - 1, Math.round(boxH) - 1);
  ctx.font = uiFont(LEGEND_FONT_SCALE, true);
  ctx.fillStyle = '#000';
  ctx.fillText(LEGEND_TITLE, x0 + (boxW - titleW) / 2, y0 + pad + titleH / 2);
  legendTitleRect = { x: x0, y: y0, w: boxW, h: pad + titleH };
  if (!composing) drawFoldArrow(x0 + pad, y0 + pad + titleH / 2, arrowW, legendFolded);
  ctx.fillStyle = '#000';
  ctx.font = uiFont(LEGEND_FONT_SCALE);
  let y = y0 + pad + titleH;
  shown.forEach((r) => {
    const cx = x0 + sx + sampleW / 2, cy = y + r.h / 2;
    const visible = isLayerVisible(r.k);
    if (r.first) {
      legendRows[r.k] = { x: x0, y, w: boxW, h: r.h };
      if (!composing) drawCheckBox(Math.round(x0 + pad), Math.round(cy - checkW / 2), checkW, visible);
      if (!composing && hasMapTip(r.k)) {                                  // The MapTip bubble (on or off).
        const t = { x: Math.round(x0 + pad + checkW + gap), y: Math.round(cy - checkW / 2), w: checkW, h: checkW };
        legendTipRects[r.k] = t;
        drawMapTipToggle(t.x, t.y, t.w, isMapTipOn(r.k), visible);
      }
      if (r.canFold) {                                       // The fold arrow, just left of the name.
        const ax = x0 + sx + sampleW - arrowW;
        drawFoldArrow(ax, cy, arrowW, isLegendLayerFolded(r.k));
        legendFoldRects[r.k] = { x: ax - arrowW, y, w: arrowW * 2 + gap, h: r.h };
      }
    } else {
      legendRows[r.k].h += r.h;                             // A click on a range's row is a click on its layer.
    }
    ctx.fillStyle = r.color;
    ctx.strokeStyle = r.color;
    if (!composing && visible && hasColors(r.k)) {              // Its color boxes turn its colors off and on.
      const s = Math.min(sampleW, textH * LEGEND_ROW_SCALE) * 0.8;
      const bx = r.canFold ? Math.min(cx - s / 2, x0 + sx + sampleW - arrowW - s - 4 * dpr) : cx - s / 2;   // Clear of the fold arrow.
      legendColorRects.push(r.polygon || !r.hasSymbol ? { k: r.k, x: bx - 2 * dpr, y, w: s + 4 * dpr, h: r.h }
        : { k: r.k, x: x0 + sx, y, w: sampleW, h: r.h });      // A line layer: the whole sample line.
      if (!r.hasSymbol) drawColorsBox(r.k, bx, cy - s / 2, s);
    }
    if (!r.hasSymbol) {
      // The first row of a layer with COLOR_FIELD: only its name (and the colors box).
    } else if (r.polygon) {
      const s = Math.min(sampleW, textH * LEGEND_ROW_SCALE) * 0.8;
      if (r.fill) {
        ctx.fillStyle = r.fill;
        ctx.fillRect(cx - s / 2, cy - s / 2, s, s);
      }
      ctx.lineWidth = r.size;
      ctx.strokeRect(cx - s / 2, cy - s / 2, s, s);
    } else if (r.isLine) {
      if (r.band) {                             // LAYERn_HIGHLIGHT: the band, then the line over it.
        ctx.save();
        ctx.strokeStyle = r.band;
        ctx.lineWidth = r.bandW;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(x0 + sx + r.bandW / 2, cy);
        ctx.lineTo(x0 + sx + sampleW - r.bandW / 2, cy);
        ctx.stroke();
        ctx.restore();
      }
      ctx.lineWidth = r.lineW || r.size;   // lineW: INDEX_SIZE_MM.
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.moveTo(x0 + sx, cy);
      ctx.lineTo(x0 + sx + sampleW, cy);
      ctx.stroke();
    } else {
      drawSymbol(ctx, r.symbol, cx, cy, Math.min(r.size, 3 * textH));
    }
    ctx.fillStyle = composing || (visible && isLayerInScale(r.k)) ? '#000' : '#808080';   // Gray: off, or outside its scales.
    ctx.fillText(r.label, x0 + sx + sampleW + gap, cy);
    y += r.h;
  });
  if (!composing) drawLegendDropLine(x0, boxW);           // Dragging a row to reorder the layers.
  return x0 + boxW;
}

// ======================================================================================
// Modes: ID, Distance, Window and Drag exclude each other.
function setCursor() {
  canvas.classList.toggle('cross', idMode || measureMode || zoomWindowMode || routeMode || copyMode || markupMode || driveMode || streetViewMode || elevMode || whatsMode || nearMode || countMode);
  canvas.classList.toggle('grab', dragMode || rotateMode);
}

/** Drag: the left button held down on the map moves the map (same scale). */
function setDragMode(on) {
  if (on && idMode) setIdMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && markupMode) setMarkupMode(false);
  if (on && driveMode) setDriveMode(false);
  dragMode = on;
  ui.drag.setAttribute('aria-pressed', String(on));
  setCursor();
  showPrompt(on ? DRAG_PROMPT : '');
}

function showPrompt(text) {
  ui.prompt.textContent = text;
  ui.prompt.hidden = text.length === 0;
}

function setIdMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && markupMode) setMarkupMode(false);
  if (on && driveMode) setDriveMode(false);
  idMode = on;
  if (!on) closeRecord();
  ui.id.setAttribute('aria-pressed', String(on));
  setCursor();
  ui.coords.textContent = on ? ID_PROMPT : '';
}

function setMeasureMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && markupMode) setMarkupMode(false);
  if (on && driveMode) setDriveMode(false);
  measureMode = on;
  ui.measure.setAttribute('aria-pressed', String(on && !measureArea));
  ui.area.setAttribute('aria-pressed', String(on && measureArea));
  clearMeasurement();
  showPrompt(on ? (measureArea ? AREA_PROMPT : MEASURE_PROMPT) : '');
  if (on) {
    openShowWin('measure', measureArea ? 'Area by polygon' : 'Distance', measureArea
      ? 'Left-click the corners; right-click finishes the area (it stays on the map).  Undo (or Backspace) takes back the last corner.  Cancel or Esc ends Area by polygon.'
      : 'Left-click points; the total is on each segment\'s line.  Right-click finishes the line (it stays on the map).  Undo (or Backspace) takes back the last point.' +
        (profileLayer() >= 0 ? '  Profile shows the heights along the line, read from the contours.' : '') + '  Cancel or Esc ends Distance.',
      { label: measureArea ? 'Undo last corner' : 'Undo last point', onclick: () => { undoMeasurePoint(); canvas.focus(); } },
      !measureArea && profileLayer() >= 0 ? { label: 'Profile', onclick: () => { showProfile(); } } : null);
  } else {
    closeShowWin('measure');
  }
  closeProfile();
  setCursor();
  invalidate();
}

/** Remove every line (area): the one being clicked and the finished ones. */
function clearMeasurement() {
  measurePoints = [];
  measureDone = [];
  measureCount = 0;
  measureCurrentText = '';
  measureTotalFeet = 0;
  measureFinished = false;
  measureMouse = null;
  ui.measureLive.hidden = true;
}

/** The window: the finished lines (areas), then the one being clicked. */
function showMeasureText() {
  setShowText([...measureDone.map((d) => d.text), measureCurrentText].filter((t) => t.length > 0).join('\n\n'));
}

/**
 * Right-click in Distance or Area: the line (area) is finished and stays on the map and in the
 * window; the tool stays on and the next left-click starts another.  A line of one point (an area
 * of fewer than 3 corners) is dropped and its number used again.
 */
function finishMeasurement() {
  if (measurePoints.length === 0 || measureFinished) return;
  if (measurePoints.length >= (measureArea ? 3 : 2)) measureDone.push({ points: measurePoints, text: measureCurrentText });
  else measureCount--;
  measurePoints = [];
  measureCurrentText = '';
  measureTotalFeet = 0;
  measureFinished = true;
  measureMouse = null;
  ui.measureLive.hidden = true;
  showPrompt(measureArea ? AREA_DONE_PROMPT : MEASURE_DONE_PROMPT);
  showMeasureText();
  invalidate();
}

function setZoomWindowMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && markupMode) setMarkupMode(false);
  if (on && driveMode) setDriveMode(false);
  zoomWindowMode = on;
  zoomCornerSet = false;
  ui.zoomWindow.setAttribute('aria-pressed', String(on));
  setCursor();
  showPrompt(on ? ZOOM_PROMPT_1 : '');
  invalidate();
}

/** "1,234 ft (0.23 mi.)": whole feet, then miles to two decimals. */
function feetAndMiles(feet) {
  const mi = (feet / 5280).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${Math.round(feet).toLocaleString()} ft (${mi} mi.)`;
}

/** "Corners: 4    Perimeter:  1,234 ft (0.23 mi.)    Area:  12,345 sq ft ..." for a closed polygon. */
function areaLine(pts) {
  const sqFt = polygonAreaSqMeters(pts) / 0.09290304;
  return `Corners: ${pts.length}    Perimeter:  ${feetAndMiles(polygonPerimeterFeet(pts))}    Area:  ${areaText(sqFt)}`;
}

/** Geodetic perimeter of a closed polygon of {lat, lon} points, in feet. */
function polygonPerimeterFeet(pts) {
  if (pts.length < 2) return 0;
  let meters = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    meters += geodeticDistance(a.lat, a.lon, b.lat, b.lon);
  }
  return meters / 0.3048;
}

/**
 * Distance tool: the bearing and distance from the last clicked point to the mouse, and the
 * total including that leg.  Area tool (from the 2nd corner on): the perimeter and area of the
 * polygon closed through the mouse, as if the mouse were the next corner.  Hidden while there
 * is no clicked point, the mouse is off the map, or the map is being dragged.
 */
function updateMeasureLive() {
  if (!measureMode || measureFinished || measurePoints.length < (measureArea ? 2 : 1) || !measureMouse || dragging || mapScale <= 0) {
    ui.measureLive.hidden = true;
    return;
  }
  const m = screenToLatLon(measureMouse);
  if (measureArea) {
    ui.measureLive.textContent = 'With cursor:  ' + areaLine([...measurePoints, m]);
  } else {
    const a = measurePoints[measurePoints.length - 1];
    const feet = geodeticDistance(a.lat, a.lon, m.lat, m.lon) / 0.3048;
    const bearing = feet > 0 ? quadrantBearing(geodeticAzimuth(a.lat, a.lon, m.lat, m.lon)) : '-';
    ui.measureLive.textContent = `To cursor:  ${bearing}, ${feetAndMiles(feet)}    Total:  ${feetAndMiles(measureTotalFeet + feet)}`;
  }
  ui.measureLive.style.top = (ui.prompt.offsetTop + ui.prompt.offsetHeight + 8) + 'px';
  ui.measureLive.hidden = false;
}

/** Distance (area false) or Area (true) chosen in the Tools list: on, switch, or off. */
function toggleMeasure(area) {
  closeToolsMenu();
  if (!data) return;
  if (measureMode && measureArea === area) { setMeasureMode(false); return; }
  measureArea = area;
  setMeasureMode(true);
}

// ---- Lat, Lon: go to a latitude and longitude (a window that stays open for the next Go to) ----
function askLatLon() {
  closeToolsMenu();
  if (!data) return;
  if (toolWin && toolWin.button === ui.latLon) { closeToolWin(); return; }   // Choosing it again ends it.
  const dlg = $('latLonDlg'), latBox = $('latText'), lonBox = $('lonText'), note = $('latLonNote');
  $('latLonHelp').textContent = `Decimal degrees, for example 44.3106 and -69.7795.  Latitude up to ${MAX_LAT}; ` +
    `longitude ${MIN_WEST} to ${MAX_WEST} west (the minus sign may be left out).  The point may be outside the map.\n` +
    'Or paste a Google Maps address (copied from the address bar) into Latitude: the map moves to Google\'s center and takes its scale.\n' +
    'This window stays open for the next Go to; Cancel or Esc closes it.';
  latBox.value = lastLatText;
  lonBox.value = lastLonText;
  note.textContent = '';
  for (const b of [latBox, lonBox]) b.onkeydown = toolInputKeys;   // Typing here is not a map shortcut; Esc closes the window.
  $('latLonCancel').onclick = closeToolWin;
  $('latLonGo').onclick = (e) => {
    e.preventDefault();                                            // Go to (or Enter) keeps the window open.
    const r = parseLatLon(latBox.value, lonBox.value);
    if (r.error) { note.textContent = r.error; return; }
    note.textContent = '';
    lastLatText = r.zoom !== undefined ? '' : latBox.value.trim();     // A pasted Google address is not kept.
    lastLonText = r.zoom !== undefined ? '' : lonBox.value.trim();
    goToLatLon(r.lat, r.lon, r.zoom);
    latBox.focus();
    latBox.select();
  };
  showToolDialog(dlg, ui.latLon);
  latBox.focus();
  latBox.select();
}

// ---- Copy Lat Lon: the next click (not a drag) on the map copies that point ----
function setCopyMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && markupMode) setMarkupMode(false);
  if (on && driveMode) setDriveMode(false);
  copyMode = on;
  copiedText = [];
  ui.copyLatLon.setAttribute('aria-pressed', String(on));
  showPrompt(on ? COPY_PROMPT : '');
  if (on) openShowWin('copy', 'Lat-Lon', 'Left-click a spot on the map: its Lat, Lon is listed here and copied to the clipboard, ready to paste into Find > Lat-Lon or Google Maps.  Cancel or Esc ends Lat-Lon.');
  else closeShowWin('copy');
  setCursor();
}

/** "43.657012, -70.258134": latitude first, six decimals (about 10 cm); Go to Lat Lon and Google Maps take it. */
function latLonText(lat, lon) {
  return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
}

/** A click of Copy Lat Lon: copy the point and mark it with the pale yellow dot (the tool stays on for the next click). */
function copyLatLonAt(p) {
  const ll = screenToLatLon(p), text = latLonText(ll.lat, ll.lon);
  goTo = { lat: ll.lat, lon: ll.lon };
  invalidate();
  const list = (note) => {
    copiedText.push(`${copiedText.length + 1}.  ${text}`);
    setShowText(copiedText.join('\n') + note);
  };
  const done = () => list('    (on the clipboard)');
  const failed = () => {
    list('    (this browser did not allow copying)');
    showMessage('Lat-Lon', `This browser did not allow copying.  The point is ${text}`);
  };
  const oldWay = () => (copyTextOldWay(text) ? done() : failed());   // For browsers that refuse the clipboard API.
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, oldWay);
  else oldWay();
}

/**
 * A modal note titled title in the middle of the window that closes itself after ms milliseconds;
 * its Cancel button (or Esc) runs onCancel (it ends the tool named title).  Without onCancel: a note
 * about something done, with an OK button that only closes it.
 */
let noteTimer = 0;
function showTimedNote(text, ms, title, onCancel) {
  const dlg = $('noteDlg');
  $('noteTitle').textContent = title;
  $('noteText').textContent = text;
  $('noteCancel').textContent = onCancel ? 'Cancel' : 'OK';
  $('noteCancel').title = onCancel ? `End ${title}` : 'Close this message';
  clearTimeout(noteTimer);
  dlg.oncancel = () => { dlg.returnValue = 'cancel'; };              // Esc.
  dlg.onclose = () => { if (dlg.returnValue === 'cancel' && onCancel) onCancel(); };
  if (!dlg.open) { dlg.returnValue = ''; dlg.showModal(); }
  noteTimer = setTimeout(() => { if (dlg.open) dlg.close('timeout'); }, ms);
}

/** Copy text through a hidden text box (document.execCommand); true if the browser copied it. */
function copyTextOldWay(text) {
  const box = document.createElement('textarea');
  box.value = text;
  box.setAttribute('readonly', '');
  box.style.cssText = 'position:fixed;left:-1000px;top:0;opacity:0';
  document.body.appendChild(box);
  box.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { ok = false; }
  box.remove();
  canvas.focus();
  return ok;
}

/**
 * Center the map on (lat, lon) and mark it with the pale yellow dot.  googleZoom (from a pasted
 * Google Maps address) also sets the scale to Google's: the reverse of googleMapUrl.  Without it
 * the scale stays as it is.
 */
function goToLatLon(lat, lon, googleZoom) {
  goTo = { lat, lon };
  centerLon = lon;
  centerLat = lat;
  let z = zoomFactor;
  if (googleZoom) {
    const target = GOOGLE_M_PER_PX_AT_ZOOM_0 * Math.cos(lat * Math.PI / 180) / 2 ** googleZoom;   // Meters per CSS pixel.
    const now = metersPerPixel() * dpr;
    if (now > 0 && target > 0) z = zoomFactor * now / target;
  }
  setZoom(z);                          // Records the view (for <Prev) and redraws.
  setStatus(`Go to:  Lat ${lat.toFixed(6)}  Lon ${lon.toFixed(6)}` + (googleZoom ? `  (Google zoom ${googleZoom})` : ''));
}

function addMeasurePoint(p) {
  if (mapScale <= 0) return;
  if (measurePoints.length === 0) {     // A new line (or area): it gets the next number.
    if (measureFinished) {
      measureFinished = false;
      showPrompt(measureArea ? AREA_PROMPT : MEASURE_PROMPT);
    }
    measureCount++;
    measureTotalFeet = 0;
    measureCurrentText = `${measureArea ? 'Area' : 'Line'} ${measureCount}:`;
  }
  measurePoints.push(screenToLatLon(p));
  setMeasureCurrentText();
  showMeasureText();
  updateMeasureLive();
  invalidate();
}

/**
 * The window text and running total of the line (area) being clicked, from its points: for
 * Distance a line per segment with its bearing, length and the total so far.
 */
function setMeasureCurrentText() {
  measureTotalFeet = 0;
  if (measureArea) {
    measureCurrentText = `Area ${measureCount}:  ` + (measurePoints.length >= 3 ? areaLine(measurePoints) : '(at least 3 corners)');
    return;
  }
  measureCurrentText = `Line ${measureCount}:`;
  for (let i = 1; i < measurePoints.length; i++) {
    const a = measurePoints[i - 1], b = measurePoints[i];
    const feet = geodeticDistance(a.lat, a.lon, b.lat, b.lon) / 0.3048;
    measureTotalFeet += feet;
    const bearing = quadrantBearing(geodeticAzimuth(a.lat, a.lon, b.lat, b.lon));
    measureCurrentText += `\n  Segment ${i}, ${bearing}, ${feetAndMiles(feet)}    Total:  ${feetAndMiles(measureTotalFeet)}`;
  }
}

/**
 * Undo (the window's button) or Backspace in Distance or Area: take back the last point (corner).
 * After a right-click it opens the last finished line (area) again and takes back its last point,
 * so each Undo goes one click further back.  Taking back a line's only point removes the line.
 */
function undoMeasurePoint() {
  if (!measureMode) return;
  if (measurePoints.length === 0) {
    if (measureDone.length === 0) return;           // Nothing to take back.
    measurePoints = measureDone.pop().points;       // Its number is still measureCount.
    measureFinished = false;
    showPrompt(measureArea ? AREA_PROMPT : MEASURE_PROMPT);
  }
  measurePoints.pop();
  if (measurePoints.length === 0) {                 // The line is gone: its number is used again.
    measureCount--;
    measureCurrentText = '';
    measureTotalFeet = 0;
    measureFinished = measureDone.length > 0;
    showPrompt(measureFinished ? (measureArea ? AREA_DONE_PROMPT : MEASURE_DONE_PROMPT) : (measureArea ? AREA_PROMPT : MEASURE_PROMPT));
  } else {
    setMeasureCurrentText();
  }
  showMeasureText();
  updateMeasureLive();
  invalidate();
}

function zoomWindowClick(button, p) {
  if (mapScale <= 0) return;
  if (button === 0) {
    zoomCorner = screenToLatLon(p);
    zoomCornerSet = true;
    zoomMouse = p;
    showPrompt(ZOOM_PROMPT_2);
    invalidate();
  } else if (button === 2 && zoomCornerSet) {
    const a = toScreen(zoomCorner.lon, zoomCorner.lat);
    const rectW = Math.abs(p.x - a.x), rectH = Math.abs(p.y - a.y);
    if (rectW < 3 * dpr || rectH < 3 * dpr) return;        // Too small: wait for another right-click.
    const b = screenToLatLon(p);
    const m = marginPx();
    const ratio = Math.min(Math.max(1, W - 2 * m) / rectW, Math.max(1, H - 2 * m) / rectH);
    centerLon = (zoomCorner.lon + b.lon) / 2;
    centerLat = (zoomCorner.lat + b.lat) / 2;
    // Stay in Zoom Window mode, ready for the next window.
    zoomCornerSet = false;
    showPrompt(ZOOM_PROMPT_1);
    setZoom(zoomFactor * ratio);
  }
}

// ---- Route ----
// Fastest route between two clicked points on the roads of ROADS_SHAPEFILE, read from the road
// network file (.rgraph) that the Windows DrawMap builds.  The same search as the Windows DrawMap.
const ROUTE_COLOR = 'rgba(0,90,255,0.82)';
const MAX_SNAP_FEET = 3281;           // 1,000 m, as in routeworker.js.

let routeWorker = null;
const routePending = new Map();
let routeNextId = 1;
function routeRequest(type, payload) {
  if (!routeWorker) {
    routeWorker = new Worker(new URL('./routeworker.js?v=122', import.meta.url), { type: 'module' });
    routeWorker.onmessage = (e) => {
      const m = e.data, p = routePending.get(m.id);
      if (!p) return;
      routePending.delete(m.id);
      if (m.type.endsWith('Error')) p.reject(new Error(m.message)); else p.resolve(m);
    };
    routeWorker.onerror = (e) => {
      for (const p of routePending.values()) p.reject(new Error(e.message || 'The routing worker failed.'));
      routePending.clear();
    };
  }
  const id = routeNextId++;
  return new Promise((resolve, reject) => {
    routePending.set(id, { resolve, reject });
    routeWorker.postMessage({ ...payload, type, id });
  });
}

let routingFor = null;                   // The configuration whose road network was asked for.
async function startRouting(c) {
  routingFor = c;
  if (!c.routing) return;
  const myLoad = ++routeLoadId;
  const routeButtons = [ui.route, ui.multiStop, ui.driveTime, ui.rings];
  for (const b of routeButtons) b.disabled = true;
  const setTitles = (t) => { for (const b of routeButtons) b.title = t; };
  if (!c.routing.desc) {
    setTitles(`Not available: the road network file ${c.routing.graphName} was not found in the folder.  ` +
      'Open the same configuration once in the Windows DrawMap to build it, then put it beside the roads Shape file.');
    return;
  }
  setTitles('Loading the road network...');
  setStatus(loadStatus + '   Loading the road network...');
  let res;
  try {
    res = await routeRequest('load', { desc: c.routing.desc, penaltyFactor: c.routing.penaltyFactor });
  } catch (err) {
    if (myLoad !== routeLoadId) return;
    setTitles('Not available: ' + err.message);
    setStatus(loadStatus + '   Routing NOT available.');
    showMessage('DrawMap - routing', 'The road network could not be loaded:\n' + err.message);
    return;
  }
  if (myLoad !== routeLoadId) return;
  routeReady = true;
  for (const b of routeButtons) b.disabled = !data;
  ui.driveTime.title = 'Left-click a point and enter minutes (for example 5, 10, 15): the roads you can reach in that time are shaded';
  ui.rings.title = 'Left-click a point and tick 5 to 10 and/or 10 to 15 minutes: the roads you reach only in that time are shaded';
  ui.route.title = 'Fastest route: left-click the start, then the stop';
  ui.multiStop.title = 'Fastest route: left-click the start, then each stop; right-click finishes the route';
  const base = loadStatus;             // Now, not at the start: START_OFF layers may have arrived meanwhile and changed it.
  loadStatus = base + `   Routing ready (${(res.ms / 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s).`;
  if (ui.status.textContent.startsWith(base)) setStatus(loadStatus);
}

/** Route > Start-Stop or Multi-Stop chosen in the Tools list: on, switch, or off. */
function chooseRoute(multi) {
  closeToolsMenu();
  if (!data || !routeReady) return;
  if (routeMode && routeMulti === multi) { setRouteMode(false); return; }
  if (routeMode) setRouteMode(false);
  routeMulti = multi;
  setRouteMode(true);
}
function routeToolName() { return routeMulti ? 'Multi-Stop' : 'Start-Stop'; }
function routePrompt1() { return `${routeToolName()}: left-click the START point.  Esc, Cancel or another tool ends ${routeToolName()} and removes the route.`; }
function routePrompt2() { return `${routeToolName()}: now left-click the STOP point.  Right-click cancels this start point.`; }
const ROUTE_PROMPT_3 = 'Multi-Stop: left-click the NEXT stop to extend the route, or right-click to finish it.  Esc or Cancel ends Multi-Stop and removes the route.';
function routePromptDone() { return `${routeToolName()}: left-click the START point of a new route.  Esc, Cancel or another tool ends ${routeToolName()} and removes the route.`; }

function setRouteMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && markupMode) setMarkupMode(false);
  if (on && driveMode) setDriveMode(false);
  routeMode = on;
  ui.route.setAttribute('aria-pressed', String(on && !routeMulti));
  ui.multiStop.setAttribute('aria-pressed', String(on && routeMulti));
  clearRoute();                         // A new Route starts with no route; ending it removes the route.
  showPrompt(on ? routePrompt1() : '');
  if (on) {
    openShowWin('route', routeToolName(), routeMulti
      ? 'Left-click the start, then each stop; right-click finishes the route.  Export to Google opens it as Google Maps directions.  Cancel or Esc ends Multi-Stop.'
      : 'Left-click the start, then the stop.  Every route found is listed here; Export to Google opens the one on the map as Google Maps directions.  Cancel or Esc ends Start-Stop.',
    { label: 'Export to Google', onclick: exportRouteToGoogle });
  } else {
    closeShowWin('route');
  }
  setCursor();
  invalidate();
}

function clearRoute() {
  routeLegs = [];
  routeHistory = [];
  routeExtending = false;
  routeStart = null;
  if (showWin && showWin.kind === 'route') setShowText('');
  invalidate();
}

/**
 * Right-click: finish the route (it stays on the map, with its text) or drop a start point that
 * has no end yet.  The tool stays on; the next left-click starts a new route.
 */
function finishRoute() {
  if (!routeExtending && !routeStart) return;
  routeExtending = false;
  routeStart = null;
  showPrompt(routePromptDone());
  invalidate();
}

/** Esc: end the Route tool and remove the route. */
function escapeRoute() {
  if (routeMode) setRouteMode(false);
  clearRoute();
}

/**
 * The Route window's Export to Google button: open Google Maps driving directions in a new tab from
 * the route's start, through its stops, to its end.  With no route on the map: say so for 3 seconds
 * (its Cancel, or Esc, also ends the Route tool).
 */
const GOOGLE_MAX_STOPS = 9;             // Waypoints a Google Maps directions link takes.
function exportRouteToGoogle() {
  if (routeLegs.length === 0) {
    showTimedNote('You must first have a Route to export.', 3000, 'Export to Google', () => { if (routeMode) setRouteMode(false); });
    return;
  }
  const points = [routeLegs[0].start, ...routeLegs.map((leg) => leg.finish)];
  const stops = points.length - 2;
  window.open(googleDirectionsUrl(points), '_blank', 'noopener');
  if (stops > GOOGLE_MAX_STOPS) {
    showMessage('Export to Google', `Google Maps takes at most ${GOOGLE_MAX_STOPS} stops between the start and the end; this route has ${stops}.  ` +
      `The first ${GOOGLE_MAX_STOPS} stops and the end were sent.`);
  }
}
function googleDirectionsUrl(points) {
  const ll = (p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;
  let url = 'https://www.google.com/maps/dir/?api=1&travelmode=driving' +
    `&origin=${ll(points[0])}&destination=${ll(points[points.length - 1])}`;
  const between = points.slice(1, 1 + Math.min(GOOGLE_MAX_STOPS, Math.max(0, points.length - 2))).map(ll);
  if (between.length > 0) url += '&waypoints=' + between.join('%7C');
  return url;
}

async function routeClick(p) {
  // First click = start point, second = stop (then find the route).  Multi-Stop: each later click
  // adds a leg from the current end to the point clicked.  Start-Stop: the next click starts a new route.
  if (!routeReady || routeBusy || mapScale <= 0) return;
  const clicked = screenToLatLon(p);
  routeBusy = true;
  document.body.style.cursor = 'progress';
  try {
    if (!routeExtending && !routeStart) {
      const s = (await routeRequest('snap', clicked)).point;
      if (!routeMode) return;
      if (!s) {
        showPrompt(`${routeToolName()}: no drivable road within ${MAX_SNAP_FEET.toLocaleString()} ft of that point.  Click the START point again.`);
        return;
      }
      routeStart = s;
      routeLegs = [];
      if (routeMulti) setShowText('');  // Start-Stop keeps the earlier routes in the window.
      showPrompt(routePrompt2());
      invalidate();
      return;
    }
    const from = routeExtending ? routeLegs[routeLegs.length - 1].finish : routeStart;
    const info = (await routeRequest('route', { from, to: clicked })).info;
    if (!routeMode) return;
    if (routeExtending) {
      // A further leg: if it fails, the route so far stays and another point can be clicked.
      if (!info.found) {
        showPrompt('Multi-Stop: ' + (info.snapFailed ? info.message : 'no route to that point. ' + info.message) + '  Click another NEXT stop, or Esc.');
        return;
      }
      routeLegs.push(info);
      showPrompt(ROUTE_PROMPT_3);
      showRouteText();
      fitRoute();
      invalidate();
      return;
    }
    routeStart = null;
    if (info.snapFailed) {
      showPrompt(`${routeToolName()}: ${info.message}  Click the START point again.`);
      invalidate();
      return;
    }
    if (!info.found) {
      showPrompt(routePrompt1());
      setShowText([...routeHistory, 'No route found.\n' + info.message].join('\n\n'));
      invalidate();
      return;
    }
    routeLegs = [info];
    routeExtending = routeMulti;        // Start-Stop: the route is finished; the next click starts a new one.
    showPrompt(routeMulti ? ROUTE_PROMPT_3 : routePromptDone());
    showRouteText();
    fitRoute();
    invalidate();
  } catch (err) {
    showMessage('DrawMap - routing', err.message);
  } finally {
    routeBusy = false;
    document.body.style.cursor = '';
  }
}

/** "1 h 05 min", "12 min" or "45 s". */
function formatTime(seconds) {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** Miles, or feet under a tenth of a mile (for how far a clicked point is from the road). */
function formatDistance(meters) {
  const miles = meters / 1609.344;
  if (miles < 0.1) return `${Math.round(meters / 0.3048).toLocaleString()} ft`;
  return `${miles.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} mi`;
}

/** Miles to two decimals: "1.25 mi". */
function miles(meters) {
  return `${(meters / 1609.344).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} mi`;
}

/**
 * The window: for each leg its distance and time (from the second leg on, also the totals), then
 * its streets; after the first leg each street also shows the total distance from the start.  A
 * line follows every leg.
 */
const ROUTE_RULE = '─'.repeat(40);
function showRouteText() {
  const lines = [];
  let totalMeters = 0, totalSeconds = 0, n = 0;
  routeLegs.forEach((info, leg) => {
    totalMeters += info.meters;
    totalSeconds += info.seconds;
    if (leg === 0) {
      lines.push(`${routeLegs.length === 1 ? 'Fastest route' : 'Leg 1'}:  ${miles(info.meters)},  ${formatTime(info.seconds)}`);
      lines.push(`Start ${formatDistance(info.startSnapMeters)} and end ${formatDistance(info.finishSnapMeters)} from the points clicked.`);
    } else {
      lines.push(`Leg ${leg + 1}:  ${miles(info.meters)},  ${formatTime(info.seconds)}     Total:  ${miles(totalMeters)},  ${formatTime(totalSeconds)}`);
      lines.push(`End ${formatDistance(info.finishSnapMeters)} from the point clicked.`);
    }
    if (info.movedToMainNetwork) {
      lines.push('(The nearest road to a clicked point is not joined to the road network;', ' the nearest joined road was used.)');
    }
    lines.push('');
    let running = totalMeters - info.meters;
    for (const s of info.steps) {
      n++;
      running += s.meters;
      lines.push(`${String(n).padStart(3)}. ${s.name}  -  ${miles(s.meters)}` + (leg === 0 ? '' : `    Total:  ${miles(running)}`));
    }
    lines.push(ROUTE_RULE);
  });
  const text = lines.join('\n');
  if (routeMulti) {
    setShowText(text);
  } else {
    // Start-Stop: each route found is added as "Route n" below the earlier ones.
    routeHistory.push(`Route ${routeHistory.length + 1}:\n${text}`);
    setShowText(routeHistory.join('\n\n'));
  }
}

/** Zoom out (keeping the scale if it already fits) so the whole route is on screen. */
function fitRoute() {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const leg of routeLegs) {
    for (const [lon, lat] of leg.path) {
      if (lon < minX) minX = lon;
      if (lon > maxX) maxX = lon;
      if (lat < minY) minY = lat;
      if (lat > maxY) maxY = lat;
    }
  }
  if (minX === Infinity) return;
  computeTransform(W, H);
  const a = toScreen(minX, maxY), b = toScreen(maxX, minY);
  const m = marginPx();
  if (a.x >= m && a.y >= m && b.x <= W - m && b.y <= H - m) return;
  const rectW = Math.max(1, b.x - a.x), rectH = Math.max(1, b.y - a.y);
  const ratio = Math.min(Math.max(1, W - 2 * m) / rectW, Math.max(1, H - 2 * m) / rectH) * 0.9;
  centerLon = (minX + maxX) / 2;
  centerLat = (minY + maxY) / 2;
  setZoom(zoomFactor * Math.min(1, ratio));
}

function drawRoute() {
  if (routeStart) drawRouteDot(routeStart, '#32cd32');
  if (!routeLegs.length) return;
  ctx.strokeStyle = ROUTE_COLOR;
  ctx.lineWidth = 5 * dpr;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const leg of routeLegs) {
    ctx.beginPath();
    leg.path.forEach(([lon, lat], i) => {
      const s = toScreen(lon, lat);
      if (i === 0) ctx.moveTo(s.x + dragOffset.x, s.y + dragOffset.y); else ctx.lineTo(s.x + dragOffset.x, s.y + dragOffset.y);
    });
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  drawRouteDot(routeLegs[0].start, '#32cd32');
  for (let i = 0; i < routeLegs.length - 1; i++) drawRouteDot(routeLegs[i].finish, '#ffffff');   // Points between legs.
  drawRouteDot(routeLegs[routeLegs.length - 1].finish, '#ff0000');
}
function drawRouteDot(p, color, radius = 6) {
  const s = toScreen(p.lon, p.lat), r = radius * dpr;
  ctx.beginPath();
  ctx.ellipse(s.x + dragOffset.x, s.y + dragOffset.y, r, r, 0, 0, 2 * Math.PI);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = '#000';
  ctx.lineWidth = dpr;
  ctx.stroke();
}

// ---- Show > Area within time limit, and Area by time rings ----
// Area within time limit: left-click a point, then type one or more numbers of minutes (for
// example 5, 10, 15).  The point is moved to the nearest drivable road and the roads that can be
// reached from it in each time are shaded: the shortest time green, then orange, red, purple and
// blue.  Area by time rings: left-click a point, then tick 5 to 10 and/or 10 to 15 minutes: only
// the roads first reached in that time are shaded (orange, red); nothing past 15 minutes.  The
// window lists the miles of road in each.  Both use the Route tools' road network, speeds, one-way
// rules and penalties (see driveTime() and driveRings() in routeworker.js).  Another left-click
// replaces the area.  Esc, Cancel or another tool ends the tool and removes the area; Cancel in the
// minutes box skips that click.
const DRIVE_COLORS = ['rgba(0,170,60,0.86)', 'rgba(255,150,0,0.86)', 'rgba(220,30,30,0.86)', 'rgba(150,60,200,0.86)', 'rgba(0,110,230,0.86)'];
const DRIVE_COLOR_NAMES = ['green', 'orange', 'red', 'purple', 'blue'];
const DRIVE_MAX_MINUTES = 120;
const DRIVE_HINT = 'Left-click the starting point, then type the minutes of driving: the roads you can reach in that time are shaded.  ' +
  'A new click replaces the area.  Cancel or Esc ends Area within time limit and removes the area.';
const RINGS_HINT = 'Left-click the starting point, then tick 5 to 10 and/or 10 to 15 minutes: the roads you reach only in that time are shaded.  ' +
  'A new click replaces the area.  Cancel or Esc ends Area by time rings and removes the area.';
let driveMode = false, driveInfo = null, driveBusy = false, driveMinutesText = '5, 10, 15';
let driveBeyond = false;                // True: driveMode is Area by time rings.
let ring10 = true, ring15 = true;       // The rings last ticked.

/** The Show item of the time-limit tool that is on (or last chosen). */
function driveItem() { return driveBeyond ? ui.rings : ui.driveTime; }
function driveToolName() { return driveBeyond ? 'Area by time rings' : 'Area within time limit'; }

/** Area within time limit (beyond false) or Area by time rings (true) chosen in the Tools list: on, switch, or off. */
function chooseDrive(beyond) {
  closeToolsMenu();
  if (!data || !routeReady) return;
  if (driveMode && driveBeyond === beyond) { setDriveMode(false); return; }
  if (driveMode) setDriveMode(false);
  driveBeyond = beyond;
  setDriveMode(true);
}

/** The ring color: orange for the 5 to 10 minute ring, red for 10 to 15. */
function beyondColorIndex(minutes) { return minutes <= 10 ? 1 : 2; }

function setDriveMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && markupMode) setMarkupMode(false);
  driveMode = on;
  ui.driveTime.setAttribute('aria-pressed', String(on && !driveBeyond));
  ui.rings.setAttribute('aria-pressed', String(on && driveBeyond));
  clearDriveArea();
  if (on) openShowWin('drive', driveToolName(), driveBeyond ? RINGS_HINT : DRIVE_HINT);
  else closeShowWin('drive');
  setCursor();
  invalidate();
}

function clearDriveArea() {
  driveInfo = null;
  if (showWin && showWin.kind === 'drive') setShowText('');
  invalidate();
}

/** Esc: end the tool and remove the area. */
function escapeDrive() {
  if (driveMode) setDriveMode(false);
  clearDriveArea();
}

/** The numbers in text (commas, spaces or semicolons between them), smallest first: {values} or {error}. */
function parseDriveMinutes(text) {
  const values = [];
  for (const part of text.split(/[\s,;]+/).filter((s) => s.length > 0)) {
    const v = Number(part);
    if (!Number.isFinite(v)) return { error: `"${part}" is not a number.` };
    if (v <= 0 || v > DRIVE_MAX_MINUTES) return { error: `Each number of minutes must be more than 0 and at most ${DRIVE_MAX_MINUTES}.` };
    if (!values.includes(v)) values.push(v);
  }
  if (values.length === 0) return { error: 'Type at least one number of minutes.' };
  if (values.length > DRIVE_COLORS.length) return { error: `Type at most ${DRIVE_COLORS.length} numbers.` };
  return { values: values.sort((a, b) => a - b) };
}

/** Ask for the minutes: the numbers, or null if the user cancels. */
function askDriveMinutes() {
  return new Promise((resolve) => {
    const dlg = $('dtDlg'), input = $('dtMinutes'), note = $('dtNote');
    let answer = null;
    input.value = driveMinutesText;
    note.textContent = '';
    input.onkeydown = (e) => e.stopPropagation();
    $('dtOk').onclick = (e) => {
      e.preventDefault();
      const r = parseDriveMinutes(input.value);
      if (r.error) { note.textContent = r.error; return; }
      answer = r.values;
      driveMinutesText = r.values.join(', ');
      dlg.close('ok');
    };
    $('dtCancel').onclick = () => dlg.close('cancel');
    dlg.onclose = () => resolve(answer);
    dlg.showModal();
    input.select();
  });
}

/** Ask for the rings: [10] (5 to 10 minutes), [15] (10 to 15) or both, or null if the user cancels. */
function askRingMinutes() {
  return new Promise((resolve) => {
    const dlg = $('ringsDlg'), a = $('ring10'), b = $('ring15'), note = $('ringsNote');
    let answer = null;
    a.checked = ring10;
    b.checked = ring15;
    note.textContent = '';
    $('ringsOk').onclick = (e) => {
      e.preventDefault();
      if (!a.checked && !b.checked) { note.textContent = 'Tick at least one.'; return; }
      ring10 = a.checked;
      ring15 = b.checked;
      answer = [...(ring10 ? [10] : []), ...(ring15 ? [15] : [])];
      dlg.close('ok');
    };
    $('ringsCancel').onclick = () => dlg.close('cancel');
    dlg.onclose = () => resolve(answer);
    dlg.showModal();
    $('ringsOk').focus();
  });
}

async function driveClick(p) {
  if (!routeReady || driveBusy || mapScale <= 0) return;
  const clicked = screenToLatLon(p);
  driveBusy = true;
  try {
    const s = await routeRequest('snap', clicked);
    if (!s.point) {
      setShowText(`No drivable road within ${MAX_SNAP_FEET.toLocaleString()} ft of that point.  Click another point.`);
      return;
    }
    const minutes = driveBeyond ? await askRingMinutes() : await askDriveMinutes();
    if (!minutes || !driveMode) return;                // Cancel (or Esc) in the minutes box skips this click.
    canvas.classList.add('busy');
    const info = (await routeRequest(driveBeyond ? 'driveRings' : 'driveTime', { from: clicked, minutes })).info;
    if (!driveMode) return;
    if (!info.found) {
      setShowText(info.message + '  Click another point.');
      return;
    }
    driveInfo = info;
    showDriveText();
    fitDriveArea();
    invalidate();
  } catch (err) {
    showMessage(driveToolName(), 'The area could not be worked out: ' + err.message);
  } finally {
    driveBusy = false;
    canvas.classList.remove('busy');
  }
}

function showDriveText() {
  const lines = [`${driveToolName()} from ${driveInfo.start.lat.toFixed(6)}, ${driveInfo.start.lon.toFixed(6)}`];
  if (driveInfo.snapMeters >= 1) lines.push(`(moved ${formatDistance(driveInfo.snapMeters)} to the nearest road)`);
  const mi = (m) => (m / 1609.344).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  driveInfo.bands.forEach((b, i) => {
    if (driveBeyond) {
      lines.push(`${String(b.fromMinutes).padStart(2)} to ${String(b.minutes).padStart(2)} min  ${DRIVE_COLOR_NAMES[beyondColorIndex(b.minutes)].padEnd(7)} ${mi(b.meters)} mi of road`);
    } else {
      lines.push(`${String(b.minutes).padStart(4)} min  ${DRIVE_COLOR_NAMES[i].padEnd(7)} ${mi(b.meters)} mi of road`);
    }
  });
  if (!driveInfo.onMainNetwork) lines.push('This road is not joined to the main road network.');
  setShowText(lines.join('\n'));
}

/** Zoom out (keeping the scale if it already fits) so the whole area is on screen. */
function fitDriveArea() {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const band of driveInfo.bands) {
    const c = band.coords;
    for (let i = 0; i < c.length; i += 2) {
      if (c[i] < minX) minX = c[i];
      if (c[i] > maxX) maxX = c[i];
      if (c[i + 1] < minY) minY = c[i + 1];
      if (c[i + 1] > maxY) maxY = c[i + 1];
    }
  }
  if (minX === Infinity) return;
  computeTransform(W, H);
  const a = toScreen(minX, maxY), b = toScreen(maxX, minY);
  const m = marginPx();
  if (a.x >= m && a.y >= m && b.x <= W - m && b.y <= H - m) return;
  const rectW = Math.max(1, b.x - a.x), rectH = Math.max(1, b.y - a.y);
  const ratio = Math.min(Math.max(1, W - 2 * m) / rectW, Math.max(1, H - 2 * m) / rectH) * 0.9;
  centerLon = (minX + maxX) / 2;
  centerLat = (minY + maxY) / 2;
  setZoom(zoomFactor * Math.min(1, ratio));
}

function drawDriveArea() {
  if (!driveInfo) return;
  ctx.lineWidth = 6 * dpr;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // The longest time first, so each shorter time is drawn over it.
  for (let i = driveInfo.bands.length - 1; i >= 0; i--) {
    const { coords, starts, minutes } = driveInfo.bands[i];
    ctx.strokeStyle = DRIVE_COLORS[driveBeyond ? beyondColorIndex(minutes) : i];
    ctx.beginPath();
    for (let k = 0; k < starts.length - 1; k++) {
      for (let j = starts[k]; j < starts[k + 1]; j++) {
        const s = toScreen(coords[2 * j], coords[2 * j + 1]);
        if (j === starts[k]) ctx.moveTo(s.x + dragOffset.x, s.y + dragOffset.y); else ctx.lineTo(s.x + dragOffset.x, s.y + dragOffset.y);
      }
    }
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  drawRouteDot(driveInfo.start, '#ffffff', driveBeyond ? 12 : 6);   // Time rings: a dot twice the size.
}

// ---- ID ----
const ID_PREFER_POINT_FEET = 25;   // A point (intersection) this close to the street found is shown instead.

// ID: a click inside a polygon counts as this many CSS pixels from it, so a point or line closer still wins.
const ID_INSIDE_PX = 5;

async function identify(p) {
  // ID mode stays on, so the user can identify one feature after another: the record window does
  // not block the map, and each new click closes it and opens it again with the new record.
  closeRecord();
  computeTransform(W, H);
  const v = currentView(0, { x: 0, y: 0 });
  const halves = cfg.layers.map((_, k) => dotPixels(k) / 2);
  const mpp = metersPerPixel();
  const preferPx = mpp > 0 ? ID_PREFER_POINT_FEET * 0.3048 / mpp : 0;
  const sel = (await request('nearest', { view: v, x: p.x, y: p.y, halves, preferPx, insidePx: ID_INSIDE_PX * dpr, hidden: cfg.layers.map((_, k) => !isLayerDrawn(k)) })).result;
  if (!sel) {
    showMessage('ID', 'There is no map feature in the map area.');
    return;
  }
  highlight = sel;
  clearTimeout(highlightTimer);
  highlightTimer = setTimeout(() => { highlight = null; invalidate(); }, HIGHLIGHT_MS);
  invalidate();

  idBusy = true;
  document.body.style.cursor = 'progress';
  let rec;
  try {
    rec = await request('record', { layerIndex: sel.layerIndex, record: sel.record });
  } catch (err) {
    showMessage('ID', err.message);
    return;
  } finally {
    idBusy = false;
    document.body.style.cursor = '';
  }
  showRecord(sel, rec);
}

// The ID window's headings Field and Value sort its list: increasing, then decreasing, then back to
// the order of the file.  The next record is shown in the same order until the page is closed.
let recordSort = { column: -1, down: false };      // column: 0 = Field, 1 = Value, -1 = the file's order.

/** rows ([field, value]) in the order chosen; the first areaRows (Calculated area) stay first.  Numbers go by size and before
 *  text; capitals do not count; a blank value is always last; equal ones keep the file's order.  (As RecordDialog.vb in DrawMapPC2.) */
function sortRecordRows(rows, areaRows, { column, down }) {
  if (column < 0) return rows;
  const body = rows.slice(areaRows).map((row) => {
    const text = String(row[column] ?? '').trim();
    const isNumber = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text);
    return { row, kind: text === '' ? 2 : isNumber ? 0 : 1, value: isNumber ? Number(text) : text.toUpperCase() };
  });
  const compare = (a, b) => a.kind - b.kind || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
  const filled = body.filter((b) => b.kind < 2).sort((a, b) => (down ? compare(b, a) : compare(a, b)));
  return [...rows.slice(0, areaRows), ...filled.map((b) => b.row), ...body.filter((b) => b.kind === 2).map((b) => b.row)];
}

function showRecord(sel, rec) {
  $('recordTitle').textContent = `DBF Record ${sel.record.toLocaleString()}`;
  $('recordInfo').textContent = `${cfg.layers[sel.layerIndex].displayName}\n` +
    `Record ${sel.record.toLocaleString()}   Lat ${sel.lat.toFixed(6)}   Lon ${sel.lon.toFixed(6)}` +
    (rec.deleted ? '\n(This record is marked as deleted in the .DBF file.)' : '');
  // Polygons: the area calculated from the shape (not from the .DBF file) comes first.
  const sqMeters = sel.parts && /^POLYGON/.test(data.layers[sel.layerIndex].shapeType) ? featureAreaSqMeters(sel.parts) : 0;
  const rows = rec.fields.map((f) => [f.name, f.value]);
  const areaRows = sqMeters > 0 ? 1 : 0;
  if (areaRows) rows.unshift(['Calculated area', featureAreaText(sqMeters)]);
  const headings = [...$('recordTable').tHead.rows[0].cells];
  const showRows = () => {
    const body = $('recordTable').tBodies[0];
    body.innerHTML = '';
    for (const [name, value] of sortRecordRows(rows, areaRows, recordSort)) {
      const tr = body.insertRow();
      tr.insertCell().textContent = name;
      tr.insertCell().textContent = value;
    }
    headings.forEach((th, c) => {
      const on = recordSort.column === c;
      th.setAttribute('aria-sort', !on ? 'none' : recordSort.down ? 'descending' : 'ascending');
      th.querySelector('span').textContent = !on ? '' : recordSort.down ? '\u25BC' : '\u25B2';
    });
  };
  headings.forEach((th, c) => {
    th.querySelector('button').onclick = () => {
      if (recordSort.column !== c) recordSort = { column: c, down: false };
      else if (!recordSort.down) recordSort = { column: c, down: true };
      else recordSort = { column: -1, down: false };
      showRows();
    };
  });
  showRows();
  $('recordCopy').onclick = () => {
    // The headings, then every row in the order shown, with a tab between the columns.
    const text = [['Field', 'Value'], ...sortRecordRows(rows, areaRows, recordSort)].map((r) => r.join('\t')).join('\n');
    const done = () => showTimedNote(`All ${rows.length.toLocaleString()} data rows were copied to the clipboard.\nThey replaced what was previously there.`, 3000, 'Copy');
    const oldWay = () => (copyTextOldWay(text) ? done() : showMessage('Copy', 'This browser did not allow copying.'));
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, oldWay);
    else oldWay();
  };
  // Close keeps ID on for the next click; Cancel (or Esc) ends ID.
  const dlg = $('recordDlg');
  dlg.oncancel = () => { dlg.returnValue = 'cancel'; };
  dlg.onclose = () => { if (dlg.returnValue === 'cancel' && idMode) setIdMode(false); };
  dlg.returnValue = '';
  dlg.classList.add('toolWin');      // Non-modal, at the top right of the map, so the map can still be clicked.
  dlg.show();
}

/** ID: close the record window, if open, without ending ID (a new click replaces it, or ID was ended). */
function closeRecord() {
  const dlg = $('recordDlg');
  if (dlg.open) dlg.close('replaced');
}

function showMessage(title, text) {
  $('msgTitle').textContent = title;
  $('msgText').textContent = text;
  const dlg = $('msgDlg');
  if (!dlg.open) dlg.showModal();
}

function setStatus(text) {
  ui.status.textContent = text;
  ui.status.title = text;
}

// ======================================================================================
// Mouse and keyboard
// ---- Rotate ----
/** A screen vector (device pixels) turned back into the map frame. */
function unturn(x, y) {
  if (!rotation) return { x, y };
  const a = -rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

/** The map-frame position (north up) under a screen position. */
function toFrame(p) {
  if (!rotation) return p;
  const v = unturn(p.x - W / 2, p.y - H / 2);
  return { x: W / 2 + v.x, y: H / 2 + v.y };
}

/** The map-frame position of a pointer event: what every map tool works with. */
function mapPos(e) { return toFrame(eventPos(e)); }

/** Turn the drawing context about the middle of the map (the map is drawn north up after this). */
function turnContext() {
  if (!rotation) return;
  ctx.translate(W / 2, H / 2);
  ctx.rotate(rotation * Math.PI / 180);
  ctx.translate(-W / 2, -H / 2);
}

/** Draw a text (draw()) turned back about (x, y), so it reads upright on the turned map. */
function uprightAt(x, y, draw) {
  if (!rotation) { draw(); return; }
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-rotation * Math.PI / 180);
  ctx.translate(-x, -y);
  draw();
  ctx.restore();
}

function pointerAngle(p) { return Math.atan2(p.y - H / 2, p.x - W / 2); }

function onNorthArrow(p) {
  const b = northArrowBox;
  return !!b && p.x >= b.left && p.x <= b.right && p.y >= b.top && p.y <= b.bottom;
}

/** Set the rotation (degrees clockwise, kept from 0 to 360). */
function setRotation(deg) {
  if (!Number.isFinite(deg)) return;
  let r = ((deg % 360) + 360) % 360;
  if (Math.abs(r) < 1e-9 || Math.abs(r - 360) < 1e-9) r = 0;
  if (r === rotation) return;
  rotation = r;
  showRotation();
  invalidate();
}

/** The degrees box below Rotate: shown while Rotate is on or the map is turned. */
function showRotation() {
  const box = ui.rotateDeg;
  box.hidden = rotation === 0 && !rotateMode;
  if (document.activeElement !== box) box.value = `${Math.round(rotation * 10) / 10}°`;
}

/** The Rotate button and the degrees box go just below the north arrow. */
function placeRotateBox() {
  const b = northArrowBox, el = ui.rotateBox;
  el.hidden = !data || !b;
  if (el.hidden) return;
  el.style.left = `${(b.left + b.right) / 2 / dpr - el.offsetWidth / 2}px`;
  el.style.top = `${b.bottom / dpr + 6}px`;
}

function setRotateMode(on) {
  if (on === rotateMode) return;
  rotateMode = on;
  ui.rotate.setAttribute('aria-pressed', String(on));
  setCursor();
  showRotation();
  showPrompt(on ? 'Rotate: drag on the map to turn it about its middle, or type the degrees in the box below Rotate and press Enter.  ' +
    'Click the North arrow to put north back up.  Rotate again or Esc ends Rotate.' : '');
}

function endRotateDrag() {
  if (!rotating) return;
  rotating = null;
  canvas.classList.remove('move');
  invalidate();                        // The map is drawn again, with its street labels upright.
}

/** North arrow: north back up; the degrees box goes away. */
function northUp() {
  setRotateMode(false);
  setRotation(0);
  showRotation();
}

ui.rotate.onclick = () => {
  if (!data) return;
  if (!rotateMode) endOtherTools(ui.rotate);
  setRotateMode(!rotateMode);
};
ui.rotateDeg.onkeydown = (e) => {
  e.stopPropagation();                 // Typing here is not a map shortcut.
  if (e.key === 'Enter') {
    e.preventDefault();
    setRotation(parseFloat(ui.rotateDeg.value.replace(/[^\d.+-]/g, '')));
    ui.rotateDeg.blur();
    showRotation();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    ui.rotateDeg.blur();
    showRotation();
  }
};
ui.rotateDeg.onblur = () => showRotation();

function eventPos(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) * dpr, y: (e.clientY - r.top) * dpr };
}

canvas.addEventListener('pointerdown', (e) => {
  canvas.focus();
  lastDragMoved = false;
  // A left click on a legend row turns its layer off or on (whatever tool is active).
  legendClick = false;
  hideMapTip();
  if (e.button === 0 && data) {
    if (onLegendTitle(eventPos(e))) {             // The legend's title row: fold or open the legend.
      legendClick = true;
      setLegendFolded(!legendFolded);
      return;
    }
    const tipRow = legendTipAt(eventPos(e));      // The MapTip bubble in a legend row: that layer's MapTips on or off.
    if (tipRow >= 0) {
      legendClick = true;
      setMapTip(tipRow, !isMapTipOn(tipRow));
      legendTipHover = -1;
      return;
    }
    const colorRow = legendColorAt(eventPos(e));  // A color box: that polygon layer's colors off or on.
    if (colorRow >= 0) {
      legendClick = true;
      toggleLayerColors(colorRow);
      legendTipHover = -1;
      return;
    }
    const foldRow = legendFoldAt(eventPos(e));    // The arrow beside a layer's name: hide or show its list.
    if (foldRow >= 0) {
      legendClick = true;
      foldLegendLayer(foldRow, !isLegendLayerFolded(foldRow));
      legendTipHover = -1;
      return;
    }
    const row = legendRowAt(eventPos(e));
    if (row >= 0) {
      legendClick = true;
      legendPress(row, eventPos(e));          // On release: a click turns it off or on, a drag moves it.
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (onNorthArrow(eventPos(e))) {               // The north arrow puts north back up.
      legendClick = true;
      northUp();
      return;
    }
    if (rotateMode && mapScale > 0) {               // Rotate: the drag turns the map about its middle.
      rotating = { a0: pointerAngle(eventPos(e)), r0: rotation };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('move');
      return;
    }
  }
  if (countMode && e.button === 0 && data && mapScale > 0) {   // Counts within a box: the drag draws the box.
    countDrag = { a: mapPos(e), b: mapPos(e) };
    canvas.setPointerCapture(e.pointerId);
    return;
  }
  // In ID mode the click selects a feature; in Zoom Window mode it sets a corner.
  if (e.button !== 0 || idMode || zoomWindowMode || !data || mapScale <= 0) return;
  dragging = true;
  dragMoved = false;
  dragStart = mapPos(e);
  dragOffset = { x: 0, y: 0 };
  canvas.setPointerCapture(e.pointerId);
});

// Distance: the rubber-band line goes when the mouse leaves the map.
canvas.addEventListener('pointerleave', () => {
  hideMapTip();
  if (measureMouse) { measureMouse = null; updateMeasureLive(); invalidate(); }
});

canvas.addEventListener('pointermove', (e) => {
  if (!data || mapScale <= 0) return;
  const sp = eventPos(e), p = toFrame(sp);
  if (legendDrag) { legendDragMove(sp, 3 * dpr); return; }   // Dragging a legend row.
  const tipRow = dragging || rotating ? -1 : legendTipAt(sp);
  canvas.classList.toggle('legendRow', !dragging && !rotating && (tipRow >= 0 || legendRowAt(sp) >= 0 || onLegendTitle(sp) || onNorthArrow(sp)));
  const colorRow = dragging || rotating || tipRow >= 0 ? -1 : legendColorAt(sp);
  const foldRow = dragging || rotating || tipRow >= 0 || colorRow >= 0 ? -1 : legendFoldAt(sp);
  const hover = colorRow >= 0 ? COLOR_HOVER + colorRow : foldRow >= 0 ? FOLD_HOVER + foldRow : tipRow;
  if (hover !== legendTipHover) {                   // What a click on the legend bubble or fold arrow does.
    legendTipHover = hover;
    canvas.title = colorRow >= 0 ? `Colors ${uncolored.has(colorRow) ? 'off: click to turn them on' : `on: click to turn them off (${isPolygonLayer(colorRow) ? 'the outlines stay' : 'the lines stay, in gray'})`}` : foldRow >= 0 ? (isLegendLayerFolded(foldRow) ? "Click to show this layer's list" : "Click to hide this layer's list (the layer stays on the map)") :
      tipRow < 0 ? '' : `MapTips ${isMapTipOn(tipRow) ? 'on' : 'off'}: click to turn them ${isMapTipOn(tipRow) ? 'off' : 'on'}`;
  }
  if (e.pointerType === 'mouse' && !dragging && !rotating) {   // MapTips: none on a phone or tablet (no mouse).
    if (tipRow >= 0 || legendRowAt(sp) >= 0 || onLegendTitle(sp)) hideMapTip();
    else updateMapTip(p);
  }
  if (rotating) {
    let d = (pointerAngle(sp) - rotating.a0) * 180 / Math.PI;
    setRotation(Math.round(rotating.r0 + d));
    return;
  }
  if (dragging) {
    const dx = p.x - dragStart.x, dy = p.y - dragStart.y;
    if (!dragMoved && (Math.abs(dx) > 3 * dpr || Math.abs(dy) > 3 * dpr)) {
      dragMoved = true;
      canvas.classList.add('move');
    }
    if (dragMoved) {
      dragOffset = { x: Math.round(dx), y: Math.round(dy) };
      invalidate();
    }
  }
  if (zoomWindowMode && zoomCornerSet) {
    zoomMouse = p;
    invalidate();
  }
  if (countDrag) { countDrag.b = p; invalidate(); }       // Counts within a box: the box follows the mouse.
  if (measureMode && measurePoints.length > 0 && !measureFinished && e.pointerType === 'mouse') {   // Distance: the rubber band follows the mouse.
    measureMouse = p;
    updateMeasureLive();
    invalidate();
  }
  if (!idMode) {
    const ll = screenToLatLon({ x: p.x - dragOffset.x, y: p.y - dragOffset.y });
    ui.coords.textContent = `Lat ${ll.lat.toFixed(6)}  Lon ${ll.lon.toFixed(6)}`;
  }
});

canvas.addEventListener('pointerup', (e) => {
  if (legendDrag) { const k = legendDrag.k; legendClick = false; if (!legendDragEnd()) toggleLayer(k); return; }   // A legend row: off or on, or moved.
  if (legendClick) { legendClick = false; return; }   // That click was on the legend.
  if (rotating) { endRotateDrag(); return; }
  const p = mapPos(e);
  if (countDrag) { countMouseUp(p); return; }            // Counts within a box: the box is done.
  if (zoomWindowMode) {
    zoomWindowClick(e.button, p);
  } else if (e.button === 0) {
    endDrag();
    if (measureMode && !lastDragMoved) addMeasurePoint(p);
    else if (routeMode && !lastDragMoved) routeClick(p);
    else if (copyMode && !lastDragMoved && data) copyLatLonAt(p);
    else if (elevMode && !lastDragMoved && data) elevationClick(p);
    else if (whatsMode && !lastDragMoved && data) whatsHereClick(p);
    else if (nearMode && !lastDragMoved && data) nearClick(p);
    else if (markupMode && !lastDragMoved && data) markupClick(p);
    else if (driveMode && !lastDragMoved && data) driveClick(p);
    else if (streetViewMode && !lastDragMoved && data) streetViewClick(p);
    else if (idMode && !idBusy && data) identify(p);
  } else if (e.button === 2 && markupMode) {
    markupFinishLine();                 // Right-click finishes a markup line.
  } else if (e.button === 2 && measureMode) {
    finishMeasurement();                // Right-click finishes this measurement; the tool stays on.
  } else if (e.button === 2 && routeMode) {
    finishRoute();                      // Right-click finishes this route (it stays on the map); the tool stays on.
  }
  // Drive-Time Area: each left-click makes a finished area, so a right-click does nothing.
});
canvas.addEventListener('pointercancel', () => { countDrag = null; endDrag(); endRotateDrag(); });
canvas.addEventListener('lostpointercapture', () => { endDrag(); endRotateDrag(); if (legendDrag) { legendDrag = null; canvas.classList.remove('move'); invalidate(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function endDrag() {
  if (!dragging) return;
  dragging = false;
  lastDragMoved = dragMoved;
  dragMoved = false;
  canvas.classList.remove('move');
  const d = dragOffset;
  dragOffset = { x: 0, y: 0 };
  if (d.x !== 0 || d.y !== 0) {
    centerLon -= d.x / (cosLat * mapScale);
    centerLat += d.y / mapScale;
    recordView();
  }
  invalidate();
}

// Each wheel notch forward zooms in (x2), back zooms out; the point under the mouse becomes the
// center of the zoomed map.  Touchpads send less than a notch at a time, so movement adds up.
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!data || mapScale <= 0) return;
  const unit = e.deltaMode === 1 ? 100 / 3 : e.deltaMode === 2 ? 300 : 1;
  wheelDelta -= e.deltaY * unit;
  const n = wheelDelta / 100;                       // A notch can arrive as 99.9999997 on scaled displays.
  const notches = Math.trunc(n + Math.sign(n) * 0.001);
  if (notches === 0) return;
  wheelDelta -= notches * 100;
  const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoomFactor * 2 ** notches));
  if (newZoom === zoomFactor) return;
  const ll = screenToLatLon(mapPos(e));
  centerLon = ll.lon;
  centerLat = ll.lat;
  setZoom(newZoom);
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || document.querySelector('dialog[open]:modal')) return;   // A modal box handles its own Esc.
  if (!ui.toolsMenu.hidden) closeToolsMenu();
  else if (rotateMode) setRotateMode(false);
  else if (markupMode) setMarkupMode(false);          // Cancels the markup being made; the next Esc closes Manage Markups.
  else if (toolWin) closeToolWin();                   // Find, Go to Lat Lon, Bookmarks, Markups.
  else if (idMode) setIdMode(false);
  else if (copyMode) setCopyMode(false);
  else if (elevMode) setElevMode(false);
  else if (whatsMode) setWhatsMode(false);
  else if (countMode) setCountMode(false);               // Counts within a box: end it and remove the box.
  else if (streetViewMode) setStreetViewMode(false);
  else if (driveMode) escapeDrive();
  else if (measureMode) setMeasureMode(false);
  else if (zoomWindowMode) setZoomWindowMode(false);
  else if (dragMode) setDragMode(false);
  else if (routeMode || routeLegs.length || routeStart) escapeRoute();
  else if (driveInfo) escapeDrive();
  else if (found) clearFound();
  else if (goTo) { goTo = null; invalidate(); }          // Lat, Lon dot.
  else return;
  e.preventDefault();
});

// ---- Keyboard shortcuts (as DrawMapPC2's MainForm.Keys.vb) ----
// Each key does what its button does (nothing while that button is grayed out).  Not taken
// while typing in a box, with Ctrl, Alt or Cmd held, or while a box (dialog) is open.
const SHORTCUT_HELP = [
  ['F', 'Full Extent'], ['+ or =', 'Zoom In'], ['-', 'Zoom Out'], ['Arrows', 'Pan left, right, up, down'],
  ['P / N', '<Prev / Next>'], ['W', 'Window'], ['D', 'Drag'], ['I', 'ID'], ['T', 'MapTips all on, or all off'],
  ['L', 'Hide or show the legend'], ['O', "Layers back in the configuration file's order"], ['B', 'Bookmarks...'], ['M', 'Markups...'], ['Backspace', 'Take back the last point while measuring'], ['Esc', 'End the tool in use'], ['V', 'Show the version'], ['?', 'Show or close this list'],
];

// Tools > Shortcuts... (or the ? key): the keys in a panel that stays open while the map is used.
// It moves by its title bar (as the Markups and Bookmarks panels) and opens again where it was
// left, also on the next visit (this browser's local storage).  Cancel or choosing it again closes it.
const SC_POS_KEY = 'drawmap.shortcutsPos';
function toggleShortcutsPanel() {
  const panel = $('scPanel');
  if (!panel.hidden) { closeShortcutsPanel(); return; }
  const table = $('scTable');
  if (!table.rows.length) {
    for (const [k, t] of SHORTCUT_HELP) {
      const tr = table.insertRow();
      tr.insertCell().textContent = k;
      tr.insertCell().textContent = t;
    }
  }
  panel.hidden = false;
  if (!panelPos.scPanel) {
    try { const p = JSON.parse(localStorage.getItem(SC_POS_KEY)); if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) panelPos.scPanel = p; } catch { /* None saved. */ }
  }
  if (!panelPos.scPanel) {                        // The first time: the lower right of the map, clear of the other panels.
    const m = $('mapArea').getBoundingClientRect(), r = panel.getBoundingClientRect();
    panelPos.scPanel = { x: m.right - r.width - 12, y: m.bottom - r.height - 44 };
  }
  placePanel(panel);
  ui.shortcuts.setAttribute('aria-pressed', 'true');
}
function closeShortcutsPanel() {
  const panel = $('scPanel');
  if (panel.hidden) return;
  panel.hidden = true;
  ui.shortcuts.setAttribute('aria-pressed', 'false');
  try { if (panelPos.scPanel) localStorage.setItem(SC_POS_KEY, JSON.stringify(panelPos.scPanel)); } catch { /* Not saved. */ }
}

function pressButton(b) {
  if (!b || b.disabled) return false;
  b.click();
  return true;
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented || !data) return;
  if (document.querySelector('dialog[open]')) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  let done = false;
  switch (e.key) {
    case 'f': case 'F': done = pressButton(ui.full); break;
    case '+': case '=': done = pressButton(ui.zoomIn); break;
    case '-': case '_': done = pressButton(ui.zoomOut); break;
    case 'ArrowLeft': done = pressButton(ui.pans[0]); break;
    case 'ArrowRight': done = pressButton(ui.pans[1]); break;
    case 'ArrowUp': done = pressButton(ui.pans[2]); break;
    case 'ArrowDown': done = pressButton(ui.pans[3]); break;
    case 'p': case 'P': done = pressButton(ui.prev); break;
    case 'n': case 'N': done = pressButton(ui.next); break;
    case 'w': case 'W': done = pressButton(ui.zoomWindow); break;
    case 'd': case 'D': done = pressButton(ui.drag); break;
    case 'i': case 'I': done = pressButton(ui.id); break;
    case 'b': case 'B': if (!ui.toolsMenu.hidden) closeToolsMenu(); done = pressButton(ui.bookmarks); break;
    case 'm': case 'M': if (!ui.toolsMenu.hidden) closeToolsMenu(); done = pressButton(ui.markups); break;
    case 'l': case 'L': setLegendFolded(!legendFolded); done = true; break;
    case 'o': case 'O': resetLayerOrder(); done = true; break;
    case 't': case 'T':
      if (cfg.layers.some((_, k) => hasMapTip(k))) {
        setAllMapTips(!cfg.layers.some((_, k) => isMapTipOn(k)));
        done = true;
      }
      break;
    case 'v': case 'V': setStatus(`DrawMap version ${PUBLISHED}.`); done = true; break;
    case '?': if (!ui.toolsMenu.hidden) closeToolsMenu(); toggleShortcutsPanel(); done = true; break;
    case 'Backspace': if (measureMode) { undoMeasurePoint(); done = true; } break;
  }
  if (done) e.preventDefault();
});

/** The shortcut keys in the buttons' tooltips. */
function addKeyTips() {
  const add = (b, key) => { if (b && !b.title.includes('(key ')) b.title += ` (key ${key})`; };
  add(ui.full, 'F'); add(ui.zoomIn, '+'); add(ui.zoomOut, '-');
  ['Left arrow', 'Right arrow', 'Up arrow', 'Down arrow'].forEach((k, i) => add(ui.pans[i], k));
  add(ui.prev, 'P'); add(ui.next, 'N'); add(ui.zoomWindow, 'W'); add(ui.drag, 'D');
  add(ui.id, 'I'); add(ui.bookmarks, 'B'); add(ui.markups, 'M');
  ui.shortcuts.onclick = () => { closeToolsMenu(); toggleShortcutsPanel(); };
  $('scCancel').onclick = closeShortcutsPanel;
  $('scClose').onclick = closeShortcutsPanel;
}
addKeyTips();

// ---- Buttons ----
ui.full.onclick = showFullExtent;
ui.zoomIn.onclick = () => setZoom(zoomFactor * 2);
ui.zoomOut.onclick = () => setZoom(zoomFactor / 2);
ui.zoomWindow.onclick = () => { if (data) setZoomWindowMode(!zoomWindowMode); };
ui.drag.onclick = () => { if (data) setDragMode(!dragMode); };
ui.prev.onclick = () => stepView(-1);
ui.next.onclick = () => stepView(1);
for (const b of ui.pans) {
  const [dx, dy] = b.dataset.pan.split(',').map(Number);
  b.onclick = () => pan(dx, dy);
}
ui.id.onclick = () => { closeToolsMenu(); if (data && !idBusy) setIdMode(!idMode); };
ui.measure.onclick = () => toggleMeasure(false);
ui.area.onclick = () => toggleMeasure(true);
ui.count.onclick = () => { closeToolsMenu(); if (data) setCountMode(!countMode); };
ui.latLon.onclick = askLatLon;
ui.copyLatLon.onclick = () => { closeToolsMenu(); if (data) setCopyMode(!copyMode); };
ui.route.onclick = () => chooseRoute(false);
ui.multiStop.onclick = () => chooseRoute(true);
ui.driveTime.onclick = () => chooseDrive(false);
ui.rings.onclick = () => chooseDrive(true);
$('showCancel').onclick = endShowTool;
$('showClose').onclick = endShowTool;
// Choosing a tool (Window, Drag, or a tool in the Tools list) ends the other tools; its own click
// (handled first) turned it on or off.  Zoom, pan, <Prev Next> and Launch Google Map do not.
$('toolbar').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const isTool = b === ui.zoomWindow || b === ui.drag ||
    (b.closest('#toolsMenu') && b !== ui.google && !b.classList.contains('subHead') && !b.closest('#mapTipItems') && b !== ui.shortcuts && b !== ui.saveMap);
  if (isTool) endOtherTools(b);
});

// ---- Last view (restored at the next visit) ----
/** The map area on the screen as [minLon, minLat, maxLon, maxLat], or null. */
function visibleArea() {
  if (!data || mapScale <= 0 || W < 2 || H < 2) return null;
  const a = screenToLatLon({ x: 0, y: 0 }), c = screenToLatLon({ x: W, y: H });
  return [Math.min(a.lon, c.lon), Math.min(a.lat, c.lat), Math.max(a.lon, c.lon), Math.max(a.lat, c.lat)];
}

function saveLastView() {
  clearTimeout(lastViewTimer);
  const v = visibleArea();
  if (!v || !lastViewKey) return;
  const text = JSON.stringify(v);
  if (text === lastViewSaved) return;
  try {
    localStorage.setItem(lastViewKey, text);
    lastViewSaved = text;
  } catch {
    // The next visit shows the whole map instead.
  }
}

/** Save the view a moment after it stops changing (called by each paint). */
function scheduleSaveLastView() {
  clearTimeout(lastViewTimer);
  lastViewTimer = setTimeout(saveLastView, 1000);
}
addEventListener('pagehide', saveLastView);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveLastView(); });

/** Show the area saved at the last visit, as large as it fits (like a bookmark), if it overlaps the frame. */
function restoreLastView() {
  let v;
  try {
    v = JSON.parse(localStorage.getItem(lastViewKey) || 'null');
  } catch {
    return;
  }
  lastViewSaved = '';
  if (!Array.isArray(v) || v.length !== 4 || !v.every(Number.isFinite)) return;
  const [minLon, minLat, maxLon, maxLat] = v, f = data.searchBox;
  if (maxLon <= minLon || maxLat <= minLat || minLon > f.maxX || maxLon < f.minX || minLat > f.maxY || maxLat < f.minY) return;
  fitCanvas();
  computeTransform(W, H);
  const w = (maxLon - minLon) * cosLat * mapScale, h = (maxLat - minLat) * mapScale;
  if (!(w > 0 && h > 0)) return;
  centerLon = (minLon + maxLon) / 2;
  centerLat = (minLat + maxLat) / 2;
  setZoom(zoomFactor * Math.min(W / w, H / h));
}

// ---- Layers on and off (legend check boxes) ----
const layerKey = (lc) => lc.shapePath.split(/[\\/]/).pop().toLowerCase();
const colorsKey = (lc) => layerKey(lc) + ' (colors)';      // Whether its colors are on, kept in the same place.

/** The saved settings of this data folder: {shape file name: true (on) / false (off)}. */
function readLayerSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(layersKey) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};                          // Every layer on rather than no map.
  }
}

/** Every layer on, except those saved as off, and START_OFF layers never turned on or off yet. */
function loadLayerVisibility() {
  const saved = readLayerSettings();
  uncolored = new Set(cfg.layers.map((_, k) => k).filter((k) => hasColors(k) && saved[colorsKey(cfg.layers[k])] === false));
  layerVisible = cfg.layers.map((lc) => saved[layerKey(lc)] ?? !lc.startOff);
}

/** Save this configuration's layers; settings of Shape files not in it are kept. */
function saveLayerVisibility() {
  const saved = readLayerSettings();
  cfg.layers.forEach((lc, k) => { saved[layerKey(lc)] = layerVisible[k]; if (hasColors(k)) saved[colorsKey(lc)] = !uncolored.has(k); });
  try {
    localStorage.setItem(layersKey, JSON.stringify(saved));
  } catch (err) {
    showMessage('Legend', 'The layer settings could not be saved in this browser: ' + err.message);
  }
}

function isLayerVisible(k) {
  return k >= layerVisible.length || layerVisible[k];
}

/** Ground feet shown by one inch of screen at the current scale (as feetPerInch in worker.js). */
function currentFeetPerInch() {
  return mapScale > 0 ? (111320 / mapScale / 0.3048) * 96 * dpr : Infinity;
}

/** Whether layer k is within its LAYERn_MIN_SCALE and _MAX_SCALE at the current scale. */
function isLayerInScale(k) {
  return !cfg || k >= cfg.layers.length || inScaleRange(cfg.layers[k], currentFeetPerInch());
}

/** Whether layer k is drawn now: checked in the legend and within its scales (also for ID and MapTips). */
function isLayerDrawn(k) {
  return isLayerVisible(k) && isLayerInScale(k);
}

/** The layer whose legend row is at canvas position p, or -1. */
function legendRowAt(p) {
  return legendRows.findIndex((r) => r && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h);
}

/** Turn layer k off or on, save the choice, and redraw the map. */
function toggleLayer(k) {
  if (k < 0 || k >= layerVisible.length) return;
  layerVisible[k] = !layerVisible[k];
  if (!layerVisible[k] && highlight && highlight.layerIndex === k) highlight = null;
  saveLayerVisibility();
  hideMapTip();
  const lc = cfg.layers[k];
  setStatus(`${lc.name} (${lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, '')}) ${layerVisible[k] ? 'shown' : 'hidden'}.`);
  invalidate();
}

const LAYER_ORDER_UNDO = "Press O to go back to the configuration file's order.";

// ---- Reorder the layers by dragging in the legend ----
// Hold a layer's legend row and move it up or down: a black line shows where it will go, and on
// release the layer moves there (the top row is drawn on top).  A click or tap without moving still
// turns the layer off or on.  The order is kept in this browser for this data folder, with the
// configuration file's order of that time: when the file's LAYER_ORDER_BOTTOM_TO_TOP (or its layers)
// change, the file's order is used again.  The O key (Web) puts the layers back in the file's order.

/** The drawing order in use, bottom first. */
function currentDrawOrder() {
  if (!layerOrder || layerOrder.length !== cfg.layers.length) layerOrder = loadLayerOrder();
  return layerOrder;
}

function loadLayerOrder() {
  const fromCfg = [...cfg.drawOrder];
  try {
    const s = JSON.parse(localStorage.getItem(layerOrderKey) || 'null');
    const o = s && s.cfg === fromCfg.join(',') && Array.isArray(s.order) ? s.order : null;
    if (o && o.length === fromCfg.length && new Set(o).size === o.length && o.every((k) => Number.isInteger(k) && k >= 0 && k < fromCfg.length)) return o;
  } catch { /* None saved, or not readable: the file's order. */ }
  return fromCfg;
}

function saveLayerOrder() {
  try {
    if (layerOrder.join(',') === cfg.drawOrder.join(',')) localStorage.removeItem(layerOrderKey);
    else localStorage.setItem(layerOrderKey, JSON.stringify({ cfg: cfg.drawOrder.join(','), order: layerOrder }));
  } catch { /* Not saved: the order still holds until the page is closed. */ }
}

/** The legend slot (0 = above the top row) nearest canvas height y. */
function legendSlotAt(y) {
  const order = legendOrder();
  for (let j = 0; j < order.length; j++) {
    const r = legendRows[order[j]];
    if (r && y < r.y + r.h / 2) return j;
  }
  return order.length;
}

/** The pointer went down on layer k's legend row: a click or the start of a drag. */
function legendPress(k, sp) {
  legendDrag = { k, y0: sp.y, active: false, slot: 0 };
}

/** The pointer moved while a legend row is held (slop: how far before it counts as a drag). */
function legendDragMove(sp, slop) {
  if (!legendDrag.active && Math.abs(sp.y - legendDrag.y0) > slop) {
    legendDrag.active = true;
    hideMapTip();
  }
  if (!legendDrag.active) return;
  const slot = legendSlotAt(sp.y);
  if (slot !== legendDrag.slot) { legendDrag.slot = slot; invalidate(); }
  canvas.classList.add('move');
  setStatus(`Let go to move ${layerTitle(legendDrag.k)} here in the legend (the top row is drawn on top).`);
}

/** The pointer came up after legendPress: true if the row was dragged (and the layer moved). */
function legendDragEnd() {
  const d = legendDrag;
  legendDrag = null;
  if (!d || !d.active) return false;
  canvas.classList.remove('move');
  moveLayer(d.k, d.slot);
  return true;
}

/** Move layer k to legend slot (before that row; the row count = the bottom). */
function moveLayer(k, slot) {
  const order = legendOrder();                 // Top first.
  const from = order.indexOf(k);
  if (from < 0) return;
  if (slot > from) slot--;
  slot = Math.max(0, Math.min(order.length - 1, slot));
  if (slot === from) { setStatus(`${layerTitle(k)} was not moved.`); invalidate(); return; }
  order.splice(from, 1);
  order.splice(slot, 0, k);
  layerOrder = order.reverse();                // Bottom first.
  saveLayerOrder();
  setStatus(`${layerTitle(k)} moved${slot === 0 ? ' to the top' : slot === order.length - 1 ? ' to the bottom' : ''}.  ${LAYER_ORDER_UNDO}`);
  invalidate();
}

/** The layers back in the configuration file's order. */
function resetLayerOrder() {
  if (currentDrawOrder().join(',') === cfg.drawOrder.join(',')) { setStatus("The layers are already in the configuration file's order."); return; }
  layerOrder = [...cfg.drawOrder];
  saveLayerOrder();
  setStatus("The layers are back in the configuration file's order.");
  invalidate();
}

/** While a legend row is dragged: the row shaded and a black line where it will go. */
function drawLegendDropLine(x0, boxW) {
  if (!legendDrag || !legendDrag.active || !legendRows[legendDrag.k]) return;
  const order = legendOrder();
  const last = legendRows[order[order.length - 1]];
  const y = legendDrag.slot < order.length ? legendRows[order[legendDrag.slot]].y : last.y + last.h;
  const r = legendRows[legendDrag.k];
  ctx.fillStyle = 'rgba(0,0,0,0.24)';
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.fillStyle = '#000';
  const w = Math.max(2, Math.round(2 * dpr));
  ctx.fillRect(x0 + 2, Math.round(y - w / 2), boxW - 4, w);
}

/** A check box at (x, y): white square, dark border, and a check mark if checked. */
function drawCheckBox(x, y, size, checked) {
  ctx.fillStyle = '#fff';
  ctx.fillRect(x, y, size, size);
  ctx.strokeStyle = 'rgb(80,80,80)';
  ctx.lineWidth = Math.max(1, Math.round(dpr));
  ctx.strokeRect(x + ctx.lineWidth / 2, y + ctx.lineWidth / 2, size - ctx.lineWidth, size - ctx.lineWidth);
  if (!checked) return;
  ctx.strokeStyle = '#000';
  ctx.lineWidth = Math.max(1.5 * dpr, size / 7);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  ctx.moveTo(x + size * 0.22, y + size * 0.52);
  ctx.lineTo(x + size * 0.42, y + size * 0.72);
  ctx.lineTo(x + size * 0.78, y + size * 0.28);
  ctx.stroke();
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
}

// ---- MapTips (LAYERn_MAPTIP) ----
// While the mouse is within MAPTIP_FEET of a feature of a layer with MAPTIP (shown, and its
// MapTips switched on), a small box above the feature shows its MAPTIP fields side by side on one
// line, in the layer's MAPTIP_COLOR at MAPTIP_OPACITY (default the LEGEND box's white at 78%), with
// the LEGEND box's thin border.  It goes when the mouse moves away, the map moves or the mouse
// leaves the map; near another feature it shows that one.  Only the record under the mouse is read
// from the .DBF (see mapTip in worker.js).  As MainForm.MapTips.vb in DrawMapPC2.
// Each MAPTIP layer's MapTips are switched on or off with the speech bubble in its legend row or
// with Tools > MapTips (one entry per layer, All On, All Off); the switches are kept in this
// browser for each data folder, like the layers' own on/off.  Every MAPTIP layer starts on.
const MAPTIP_FONT_SCALE = 0.72;   // The MapTip text is smaller than the rest, with little room above and below: a box about 2/3 as high (as in Windows).
const MAPTIP_FEET = 10;
let mapTip = null;              // {text, x, y (screen, upright), back, lift, key}
let mapTipBusy = false;         // A request is out ...
let mapTipNext = null;          // ... and the latest mouse position waits for it.
let mapTipGen = 0;              // Raised when the box is hidden, so an answer still on its way is dropped.
let mapTipError = false;        // A MapTip problem was shown (once per folder).
let mapTipOn = [];
let mapTipsKey = '';            // localStorage key of the open data folder's MapTip switches.
let legendTipRects = [];        // Per layer: its legend bubble {x, y, w, h}, or null.
let legendTipHover = -1;        // The layer whose bubble the mouse is on, FOLD_HOVER + the layer for its fold arrow, COLOR_HOVER + it for its color boxes, or -1.
const FOLD_HOVER = 1000000;
const COLOR_HOVER = 2000000;

function hasMapTip(k) { return !!cfg && k >= 0 && k < cfg.layers.length && cfg.layers[k].mapTipFields.length > 0; }
function isMapTipOn(k) { return hasMapTip(k) && (k >= mapTipOn.length || mapTipOn[k]); }
function layerTitle(k) {
  const lc = cfg.layers[k];
  return `${lc.name} (${lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, '')})`;
}

function readMapTipSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(mapTipsKey) || '{}');
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  } catch {
    return {};                          // All on rather than none.
  }
}

function saveMapTipSwitches() {
  const saved = readMapTipSettings();
  cfg.layers.forEach((lc, k) => { if (hasMapTip(k)) saved[layerKey(lc)] = mapTipOn[k]; });
  try {
    localStorage.setItem(mapTipsKey, JSON.stringify(saved));
  } catch (err) {
    showMessage('MapTips', 'The MapTip settings could not be saved in this browser: ' + err.message);
  }
}

/** After loading: the switches, and Tools > MapTips (left out when no layer has MAPTIP). */
function setupMapTips() {
  hideMapTip();
  mapTipError = false;
  const saved = readMapTipSettings();
  mapTipOn = cfg.layers.map((lc) => saved[layerKey(lc)] !== false);
  const items = $('mapTipItems');
  items.replaceChildren();
  const tipLayers = cfg.layers.map((_, k) => k).filter(hasMapTip);
  $('mapTipWrap').hidden = tipLayers.length === 0;
  const item = (text, title, onclick) => {
    const b = Object.assign(document.createElement('button'), { className: 'menuItem', type: 'button', textContent: text, title });
    b.onclick = () => { closeToolsMenu(); onclick(); };
    items.append(b);
    return b;
  };
  for (const k of tipLayers) {
    const b = item(layerTitle(k), `MapTips of ${layerTitle(k)} on or off`, () => setMapTip(k, !isMapTipOn(k)));
    b.classList.add('toggle');
    b.setAttribute('role', 'menuitemcheckbox');
    b.dataset.layer = String(k);
  }
  items.append(Object.assign(document.createElement('hr'), { className: 'menuSep' }));
  item('All On', 'MapTips on for every layer that has them', () => setAllMapTips(true));
  item('All Off', 'MapTips off for every layer that has them', () => setAllMapTips(false));
  updateMapTipItems();
}

function updateMapTipItems() {
  for (const b of $('mapTipItems').querySelectorAll('button[data-layer]')) b.setAttribute('aria-pressed', String(isMapTipOn(+b.dataset.layer)));
}

/** Switch the MapTips of layer k (a MAPTIP layer) on or off, save it, and redraw the legend. */
function setMapTip(k, on) {
  if (!hasMapTip(k)) return;
  mapTipOn[k] = on;
  saveMapTipSwitches();
  hideMapTip();
  updateMapTipItems();
  setStatus(`MapTips ${on ? 'on' : 'off'} for ${layerTitle(k)}.`);
  invalidate();
}

function setAllMapTips(on) {
  if (!data) return;
  cfg.layers.forEach((_, k) => { if (hasMapTip(k)) mapTipOn[k] = on; });
  saveMapTipSwitches();
  hideMapTip();
  updateMapTipItems();
  setStatus(`MapTips ${on ? 'on' : 'off'} for every layer that has them.`);
  invalidate();
}

function hideMapTip() {
  mapTipGen++;
  mapTipNext = null;
  if (mapTip) { mapTip = null; invalidate(); }
}

/** The view a MapTip box belongs to: it goes when the map moves, zooms, turns or is resized. */
function mapTipViewKey() { return `${offsetX},${offsetY},${mapScale},${rotation},${W},${H}`; }

/** The mouse is at map-frame position p: ask the worker for the MapTip there (one request at a time). */
function updateMapTip(p) {
  if (!data || !cfg || mapScale <= 0) return;
  const tips = cfg.layers.map((lc, k) => isMapTipOn(k) && isLayerDrawn(k)
    ? { fields: lc.mapTipFields, fieldNames: lc.mapTipFieldNames, comma: lc.mapTipComma, format: lc.mapTipFormat } : null);
  if (!tips.some((t) => t)) { hideMapTip(); return; }
  if (mapTipBusy) { mapTipNext = p; return; }
  mapTipBusy = true;
  computeTransform(W, H);
  const v = currentView(0, { x: 0, y: 0 });
  const key = mapTipViewKey(), gen = mapTipGen, loaded = data;
  const mpp = metersPerPixel();
  const tolPx = mpp > 0 ? MAPTIP_FEET * 0.3048 / mpp : 0;
  const halves = cfg.layers.map((_, k) => dotPixels(k) / 2);
  request('mapTip', { view: v, x: p.x, y: p.y, halves, tolPx, tips }).then((m) => {
    if (data !== loaded || gen !== mapTipGen) return;
    const r = m.result;
    if (!r || key !== mapTipViewKey() || dragging || rotating) {
      if (mapTip) { mapTip = null; invalidate(); }
      return;
    }
    const lc = cfg.layers[r.layerIndex];
    const s = fromFrame({ x: r.x, y: r.y });
    if (mapTip && mapTip.text === r.text && mapTip.x === s.x && mapTip.y === s.y) return;
    mapTip = { text: r.text, x: s.x, y: s.y, key, lift: dotPixels(r.layerIndex) / 2, size: lc.mapTipSize,
      back: `rgba(${lc.mapTipColor[0]},${lc.mapTipColor[1]},${lc.mapTipColor[2]},${(lc.mapTipAlpha / 255).toFixed(3)})` };
    invalidate();
  }).catch((err) => {
    if (!mapTipError && data === loaded) { mapTipError = true; showMessage('MapTips', err.message); }
  }).finally(() => {
    mapTipBusy = false;
    if (mapTipNext) { const q = mapTipNext; mapTipNext = null; updateMapTip(q); }
  });
}

/** The screen position (upright) of a map-frame position: the inverse of toFrame. */
function fromFrame(p) {
  if (!rotation) return { x: p.x, y: p.y };
  const a = rotation * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  const x = p.x - W / 2, y = p.y - H / 2;
  return { x: W / 2 + x * c - y * s, y: H / 2 + x * s + y * c };
}

/** The MapTip box: centered above the feature, below it if there is no room, kept inside the map. */
function drawMapTip() {
  if (!mapTip) return;
  if (mapTip.key !== mapTipViewKey() || dragging || rotating) { mapTip = null; return; }
  const size = mapTip.size;                    // LAYERn_MAPTIP_SIZE.
  ctx.font = uiFont(MAPTIP_FONT_SCALE * size);
  ctx.textBaseline = 'middle';
  const pad = 4 * dpr * size, padY = 2 * dpr * size, textH = 15 * dpr * MAPTIP_FONT_SCALE * size;
  const w = Math.ceil(ctx.measureText(mapTip.text).width + 2 * pad), h = Math.ceil(textH + 2 * padY);
  const lift = mapTip.lift + 4 * dpr;
  let x = Math.round(mapTip.x - w / 2), y = Math.round(mapTip.y - lift - h);
  if (y < 0) y = Math.round(mapTip.y + lift);
  x = Math.max(0, Math.min(W - w, x));
  y = Math.max(0, Math.min(H - h, y));
  ctx.fillStyle = mapTip.back;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.fillStyle = '#000';
  ctx.fillText(mapTip.text, x + pad, y + h / 2);
}

/** The layer whose legend MapTip bubble is at canvas position p, or -1. */
function legendTipAt(p) {
  const m = 2 * dpr;
  return legendTipRects.findIndex((r) => r && p.x >= r.x - m && p.x < r.x + r.w + m && p.y >= r.y - m && p.y < r.y + r.h + m);
}

/** The legend bubble: yellow with three dots when on, white with a red slash when off; faded while the layer is hidden. */
function drawMapTipToggle(x, y, size, on, shown) {
  const h = size * 0.72, tail = size * 0.28, rad = size * 0.18;
  ctx.save();
  ctx.globalAlpha = shown ? 1 : 110 / 255;
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + size, y, x + size, y + h, rad);
  ctx.arcTo(x + size, y + h, x, y + h, rad);
  ctx.lineTo(x + size * 0.45, y + h);
  ctx.lineTo(x + size * 0.22, y + h + tail);            // The tail, lower left.
  ctx.lineTo(x + size * 0.25, y + h);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + size, y, rad);
  ctx.closePath();
  ctx.fillStyle = on ? 'gold' : '#fff';
  ctx.fill();
  ctx.strokeStyle = on ? 'rgb(60,60,60)' : 'gray';
  ctx.lineWidth = Math.max(1, dpr);
  ctx.stroke();
  if (on) {
    ctx.fillStyle = 'rgb(60,60,60)';
    const d = Math.max(1.5 * dpr, size * 0.12);
    for (let i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(x + size * i / 4, y + h / 2, d / 2, 0, 2 * Math.PI);
      ctx.fill();
    }
  } else {
    ctx.strokeStyle = 'firebrick';
    ctx.lineWidth = Math.max(1.5 * dpr, size / 8);
    ctx.beginPath();
    ctx.moveTo(x + size * 0.1, y + h + tail * 0.5);
    ctx.lineTo(x + size * 0.9, y);
    ctx.stroke();
  }
  ctx.restore();
}

// ---- Bookmarks ----
// Map views the user chose to save under a name.  Each is the visible map area in Lat/Lon, kept in
// this browser's local storage (one list per data folder) so they last from one visit to the next.

function loadBookmarks() {
  try {
    const list = JSON.parse(localStorage.getItem(bookmarkKey) || '[]');
    return Array.isArray(list) ? list.filter((b) => b && typeof b.name === 'string' &&
      [b.minLon, b.minLat, b.maxLon, b.maxLat].every(Number.isFinite) && b.maxLon > b.minLon && b.maxLat > b.minLat) : [];
  } catch {
    return [];
  }
}

function saveBookmarks(list) {
  try {
    localStorage.setItem(bookmarkKey, JSON.stringify(list));
    return true;
  } catch (err) {
    showMessage('Bookmarks', 'The bookmarks could not be saved in this browser: ' + err.message);
    return false;
  }
}

/**
 * Manage Bookmarks: a panel beside the map with the saved views A-Z (click one to zoom to it),
 * New..., Delete and Cancel.  It stays open until Cancel, Esc, choosing it again, or another tool.
 */
let bookmarkSelected = null;            // The name of the bookmark last clicked.
function openBookmarksPanel() {
  closeToolsMenu();
  if (!data) return;
  if (toolWin && toolWin.button === ui.bookmarks) { closeToolWin(); return; }   // Choosing it again ends it.
  const panel = $('bmPanel');
  panel.hidden = false;
  fillBookmarksPanel();
  placePanel(panel);
  openToolWin(panel, ui.bookmarks, () => { panel.hidden = true; });
}

function fillBookmarksPanel() {
  const box = $('bmList');
  box.textContent = '';
  // Named bookmarks A-Z, then the numbered marks in number order.
  const list = loadBookmarks().sort((a, b) => (markNumber(a.name) - markNumber(b.name)) ||
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  if (list.length === 0) box.appendChild(Object.assign(document.createElement('div'), { className: 'mkEmpty', textContent: '(no bookmarks yet: New… saves this view)' }));
  if (!list.some((b) => b.name === bookmarkSelected)) bookmarkSelected = null;
  for (const bm of list) {
    box.appendChild(Object.assign(document.createElement('button'), {
      type: 'button', className: 'mkRow' + (bm.name === bookmarkSelected ? ' selected' : ''), textContent: bm.name,
      title: 'Zoom to this view', onclick: () => { bookmarkSelected = bm.name; fillBookmarksPanel(); zoomToBookmark(bm); } }));
  }
  $('bmPanelDelete').disabled = !bookmarkSelected;
}

function deleteBookmark() {
  const name = bookmarkSelected;
  if (!name || !confirm(`Delete the bookmark "${name}"?`)) return;
  if (saveBookmarks(loadBookmarks().filter((b) => b.name !== name))) setStatus(`Bookmark "${name}" deleted.`);
  removeMark(name);
  bookmarkSelected = null;
  fillBookmarksPanel();
}

function newBookmark() {
  if (!data || mapScale <= 0) return;
  const dlg = $('bmDlg'), input = $('bmName'), note = $('bmNote'), save = $('bmSave');
  input.value = '';
  note.textContent = '';
  save.textContent = 'Save';
  let replaceName = null;               // Set once the user has been told the name is taken.
  input.oninput = () => { replaceName = null; note.textContent = ''; save.textContent = 'Save'; };
  save.onclick = (e) => {
    const name = input.value.trim();
    if (!name) { e.preventDefault(); note.textContent = 'Type a name.'; return; }
    const taken = loadBookmarks().find((b) => b.name.toUpperCase() === name.toUpperCase());
    if (taken && replaceName !== taken.name) {
      e.preventDefault();
      replaceName = taken.name;
      note.textContent = `There is already a bookmark "${taken.name}". Click Replace to save this view in its place.`;
      save.textContent = 'Replace';
    }
  };
  dlg.onclose = () => {
    if (dlg.returnValue !== 'ok') return;
    const name = input.value.trim();
    if (!name) return;
    computeTransform(W, H);
    const a = screenToLatLon({ x: 0, y: 0 }), c = screenToLatLon({ x: W, y: H });
    const list = loadBookmarks().filter((b) => b.name.toUpperCase() !== name.toUpperCase());
    removeMark(name);
    list.push({ name, minLon: Math.min(a.lon, c.lon), minLat: Math.min(a.lat, c.lat), maxLon: Math.max(a.lon, c.lon), maxLat: Math.max(a.lat, c.lat) });
    if (saveBookmarks(list)) setStatus(`Bookmark "${name}" saved.`);
    bookmarkSelected = name;
    if (!$('bmPanel').hidden) fillBookmarksPanel();
  };
  $('bmCancel').onclick = () => dlg.close('cancel');   // Not a submit button, so Enter saves.
  dlg.returnValue = '';
  dlg.showModal();
  input.focus();
}


// ---- Mark Here (as DrawMapPC2): the Bookmarks panel's Mark Here saves the view under the next
// number and marks the center of the map with that number in a red circle.  The numbers go up
// from one visit to the next: the next number is kept with the marks in this browser.
let marks = { next: 1, points: {} };    // points: {name: [lon, lat]}.
function marksKey() { return bookmarkKey.replace(/^drawmap\.bookmarks:/, 'drawmap.marks:'); }
function markNumber(name) { return /^\d+$/.test(name) ? Number(name) : 0; }
function loadMarks() {
  let m = {};
  try { m = JSON.parse(localStorage.getItem(marksKey()) || '{}') || {}; } catch { m = {}; }
  const points = {};
  if (m.points && typeof m.points === 'object') {
    for (const [name, p] of Object.entries(m.points)) if (Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)) points[name] = p;
  }
  let next = Number.isInteger(m.next) && m.next > 0 ? m.next : 1;
  for (const name of Object.keys(points)) next = Math.max(next, markNumber(name) + 1);   // Never below a number used.
  marks = { next, points };
}
function saveMarks() {
  try { localStorage.setItem(marksKey(), JSON.stringify(marks)); } catch { /* The bookmark is saved; only its dot is lost. */ }
}
/** A bookmark deleted or replaced: its mark goes too. */
function removeMark(name) {
  const key = Object.keys(marks.points).find((k) => k.toUpperCase() === name.toUpperCase());
  if (key === undefined) return;
  delete marks.points[key];
  saveMarks();
  invalidate();
}
function markHere() {
  if (!data || mapScale <= 0) return;
  const list = loadBookmarks();
  let n = marks.next;
  while (list.some((b) => b.name === String(n))) n++;
  const name = String(n);
  computeTransform(W, H);
  const a = screenToLatLon({ x: 0, y: 0 }), c = screenToLatLon({ x: W, y: H }), mid = screenToLatLon({ x: W / 2, y: H / 2 });
  list.push({ name, minLon: Math.min(a.lon, c.lon), minLat: Math.min(a.lat, c.lat), maxLon: Math.max(a.lon, c.lon), maxLat: Math.max(a.lat, c.lat) });
  if (!saveBookmarks(list)) return;
  marks.points[name] = [mid.lon, mid.lat];
  marks.next = n + 1;
  saveMarks();
  bookmarkSelected = name;
  if (!$('bmPanel').hidden) fillBookmarksPanel();
  setStatus(`Mark ${name} saved at the center of the map.`);
  invalidate();
}
/** Each mark: its number in white on a red circle with a white edge. */
function drawMarks() {
  const names = Object.keys(marks.points);
  if (names.length === 0 || mapScale <= 0) return;
  ctx.save();
  ctx.font = uiFont(1.1, true);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const textH = 16 * dpr;
  for (const name of names) {
    const [lon, lat] = marks.points[name];
    const s = toScreen(lon, lat), x = s.x + dragOffset.x, y = s.y + dragOffset.y;
    const r = Math.max(ctx.measureText(name).width, textH) / 2 + 3 * dpr;
    ctx.beginPath();
    ctx.ellipse(x, y, r, r, 0, 0, 2 * Math.PI);
    ctx.fillStyle = '#ff0000';
    ctx.fill();
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    uprightAt(x, y, () => ctx.fillText(name, x, y + dpr));
  }
  ctx.restore();
}

/** Show the bookmark's area, as large as it fits in the map. */
function zoomToBookmark(bm) {
  if (!data) return;
  computeTransform(W, H);
  const w = (bm.maxLon - bm.minLon) * cosLat * mapScale, h = (bm.maxLat - bm.minLat) * mapScale;   // Its size now, in pixels.
  if (!(w > 0 && h > 0)) return;
  centerLon = (bm.minLon + bm.maxLon) / 2;
  centerLat = (bm.minLat + bm.maxLat) / 2;
  setZoom(zoomFactor * Math.min(W / w, H / h));
  setStatus(`Bookmark "${bm.name}"`);
}

// ======================================================================================
// Manage Markups: points and lines the user draws on the map, each with a text.  Tools >
// Manage Markups opens a small panel with the list and New, Delete and Cancel buttons (it stays
// open until Cancel, Esc, choosing it again, or another tool).  New asks
// Point or Line and the text; then a point is one click on the map, a line is clicks for its
// points and a right-click to finish (Esc cancels).  A click on an entry recenters the map on
// that markup at the map scale it was made at.  Every markup is drawn in magenta with its text.
// They are kept in this browser's local storage, one list per data folder, as
// {text, line, pts: [[lon, lat], ...], mpp} (mpp: meters per CSS pixel when it was made).
const MARKUP_COLOR = 'rgb(200,0,200)';
let markupMode = false, markupDraft = null, markupSelected = null;
const MARKUP_POINT_PROMPT = 'New markup point: click the spot on the map.  Esc to cancel.';
const MARKUP_LINE_PROMPT = 'New markup line: click its points, then right-click to finish.  Esc to cancel.';

function loadMarkups() {
  try {
    const list = JSON.parse(localStorage.getItem(markupKey) || '[]');
    return Array.isArray(list) ? list.filter((m) => m && typeof m.text === 'string' && Array.isArray(m.pts) &&
      m.pts.length >= (m.line ? 2 : 1) && m.pts.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) : [];
  } catch {
    return [];
  }
}

function saveMarkups(list) {
  try {
    localStorage.setItem(markupKey, JSON.stringify(list));
    return true;
  } catch (err) {
    showMessage('Markups', 'The markups could not be saved in this browser: ' + err.message);
    return false;
  }
}

let markupCache = null;                 // The saved list, for drawing (re-read after each change).
function markupList() {
  if (!markupCache) markupCache = loadMarkups();
  return markupCache;
}

function markupLabel(m) {
  return `${m.text}   (${m.line ? `line, ${m.pts.length} points` : 'point'})`;
}

function sameMarkup(a, b) {
  return a && b && a.text === b.text && a.line === b.line && JSON.stringify(a.pts) === JSON.stringify(b.pts);
}

/**
 * The panel: the markups A-Z (click to go there), New, Delete and Cancel.  It stays open until
 * Cancel, Esc, choosing it again, or another tool.
 */
function openMarkupsPanel() {
  if (!data) return;
  closeToolsMenu();
  if (toolWin && toolWin.button === ui.markups) { closeToolWin(); return; }    // Choosing it again ends it.
  const panel = $('mkPanel');
  panel.hidden = false;
  fillMarkupsPanel();
  placePanel(panel);
  openToolWin(panel, ui.markups, () => {
    if (markupMode) setMarkupMode(false);              // Closing the panel ends a markup being made.
    panel.hidden = true;
  });
}

// A panel (Markups, Bookmarks) opens the first time in the center of the screen (Markups) or at the
// top right of the map (Bookmarks); the user can move it by its title bar (mouse or finger), and it
// opens again where it was left.
const panelPos = {};
function placePanel(panel) {
  const r = panel.getBoundingClientRect(), pos = panelPos[panel.id];
  let x, y;
  if (pos) ({ x, y } = pos);
  else if (panel.id === 'mkPanel') { x = (innerWidth - r.width) / 2; y = (innerHeight - r.height) / 2; }
  else { const m = $('mapArea').getBoundingClientRect(); x = m.right - r.width - 12; y = m.top + 48; }
  panel.style.left = Math.round(Math.max(0, Math.min(x, innerWidth - r.width))) + 'px';
  panel.style.top = Math.round(Math.max(0, Math.min(y, innerHeight - r.height))) + 'px';
}
for (const panel of document.querySelectorAll('.toolPanel')) {
  const head = panel.querySelector('.mkHead');
  let grab = null;
  head.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const r = panel.getBoundingClientRect();
    grab = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    head.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  head.addEventListener('pointermove', (e) => {
    if (!grab) return;
    panelPos[panel.id] = { x: e.clientX - grab.dx, y: e.clientY - grab.dy };
    placePanel(panel);
  });
  const end = () => { grab = null; };
  head.addEventListener('pointerup', end);
  head.addEventListener('pointercancel', end);
}
function fillMarkupsPanel() {
  const box = $('mkList');
  box.textContent = '';
  const list = markupList().slice().sort((a, b) => a.text.localeCompare(b.text, undefined, { sensitivity: 'base' }));
  if (list.length === 0) box.appendChild(Object.assign(document.createElement('div'), { className: 'mkEmpty', textContent: '(no markups yet: New… makes one)' }));
  if (!list.some((m) => sameMarkup(m, markupSelected))) markupSelected = null;
  for (const m of list) {
    box.appendChild(Object.assign(document.createElement('button'), {
      type: 'button', className: 'mkRow' + (sameMarkup(m, markupSelected) ? ' selected' : ''), textContent: markupLabel(m),
      title: 'Go to this markup', onclick: () => { markupSelected = m; fillMarkupsPanel(); goToMarkup(m); } }));
  }
  $('mkDelete').disabled = !markupSelected;
}

function newMarkup() {
  if (!data || mapScale <= 0) return;
  const dlg = $('mkDlg'), input = $('mkText'), note = $('mkNote');
  input.value = '';
  note.textContent = '';
  $('mkPoint').checked = true;
  input.onkeydown = (e) => e.stopPropagation();          // Typing here is not a map shortcut.
  // OK starts the tool itself (not through the dialog's close event).
  $('mkOk').onclick = (e) => {
    e.preventDefault();
    const text = input.value.replace(/\s+/g, ' ').trim();
    if (!text) { note.textContent = 'Type a text for the markup.'; return; }
    const line = $('mkLine').checked;
    dlg.close('ok');
    markupDraft = { text, line, pts: [], mpp: 0 };
    setMarkupMode(true);
  };
  $('mkCancel').onclick = () => dlg.close('cancel');
  dlg.showModal();
  input.focus();
}

function setMarkupMode(on) {
  if (on && dragMode) setDragMode(false);
  if (on && idMode) setIdMode(false);
  if (on && measureMode) setMeasureMode(false);
  if (on && zoomWindowMode) setZoomWindowMode(false);
  if (on && routeMode) setRouteMode(false);
  if (on && copyMode) setCopyMode(false);
  if (on && driveMode) setDriveMode(false);
  markupMode = on;
  if (!on) markupDraft = null;
  showPrompt(on ? (markupDraft.line ? MARKUP_LINE_PROMPT : MARKUP_POINT_PROMPT) : '');
  setCursor();
  invalidate();
}

/** A click on the map while making a markup. */
function markupClick(p) {
  if (!markupDraft || mapScale <= 0) return;
  const ll = screenToLatLon(p);
  markupDraft.pts.push([ll.lon, ll.lat]);
  if (markupDraft.line) invalidate();
  else finishMarkup();
}

/** Right-click: finish a line (it needs two points). */
function markupFinishLine() {
  if (!markupDraft || !markupDraft.line) return;
  if (markupDraft.pts.length < 2) { setStatus('A markup line needs at least two points; click more, or press Esc to cancel.'); return; }
  finishMarkup();
}

function finishMarkup() {
  const m = markupDraft;
  m.mpp = metersPerPixel() * dpr;                         // Per CSS pixel.
  const list = loadMarkups();
  list.push(m);
  setMarkupMode(false);
  if (saveMarkups(list)) setStatus(`Markup "${m.text}" saved.`);
  markupCache = null;
  markupSelected = m;
  if (!$('mkPanel').hidden) fillMarkupsPanel();
  invalidate();
}

/** Center the map on the markup (a line: the middle of its extent) at the scale it was made at. */
function goToMarkup(m) {
  if (!data || mapScale <= 0) return;
  if (markupMode) setMarkupMode(false);
  const lons = m.pts.map((p) => p[0]), lats = m.pts.map((p) => p[1]);
  centerLon = (Math.min(...lons) + Math.max(...lons)) / 2;
  centerLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  computeTransform(W, H);
  const now = metersPerPixel() * dpr;
  setZoom(now > 0 && m.mpp > 0 ? zoomFactor * now / m.mpp : zoomFactor);
  setStatus(`Markup "${m.text}"`);
}

function deleteMarkup() {
  const m = markupSelected;
  if (!m || !confirm(`Delete the markup "${m.text}"?`)) return;
  if (saveMarkups(loadMarkups().filter((x) => !sameMarkup(x, m)))) setStatus(`Markup "${m.text}" deleted.`);
  markupCache = null;
  markupSelected = null;
  fillMarkupsPanel();
  invalidate();
}

function drawMarkups() {
  const list = markupList();
  if (list.length === 0 && !markupDraft) return;
  ctx.save();
  ctx.font = `bold ${12 * dpr}px "Segoe UI", system-ui, sans-serif`;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const m of list) drawOneMarkup(m);
  if (markupDraft && markupDraft.pts.length > 0) drawOneMarkup(markupDraft);
  ctx.restore();
}

function drawOneMarkup(m) {
  const pts = m.pts.map((p) => { const s = toScreen(p[0], p[1]); return { x: s.x + dragOffset.x, y: s.y + dragOffset.y }; });
  const r = 5 * dpr;
  let at = pts[0];
  if (m.line && pts.length >= 2) {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (const p of pts.slice(1)) ctx.lineTo(p.x, p.y);
    ctx.strokeStyle = MARKUP_COLOR;
    ctx.lineWidth = 3 * dpr;
    ctx.stroke();
    at = midwayAlong(pts);
  } else {
    for (const p of pts) {                                // A point, or the first point of a line being drawn.
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r, r, 0, 0, 2 * Math.PI);
      ctx.fillStyle = MARKUP_COLOR;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
    }
  }
  // The text to the right of the point (or of the middle of the line), with a white halo.
  const x = at.x + r + 4 * dpr, y = at.y + 4 * dpr;
  uprightAt(at.x, at.y, () => {
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 4 * dpr;
    ctx.strokeText(m.text, x, y);
    ctx.fillStyle = MARKUP_COLOR;
    ctx.fillText(m.text, x, y);
  });
}

/** The point halfway along a polyline (by length on the screen). */
function midwayAlong(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  let run = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    if (seg > 0 && run + seg >= total / 2) {
      const t = (total / 2 - run) / seg;
      return { x: pts[i - 1].x + t * (pts[i].x - pts[i - 1].x), y: pts[i - 1].y + t * (pts[i].y - pts[i - 1].y) };
    }
    run += seg;
  }
  return pts[0];
}

// ======================================================================================
// Save or Print Map (as MainForm.SaveMap.vb in DrawMapPC2; the paper sizes and the PDF file are in savemap.js)
// Puts the map now on the screen on a page: a title, the map in a frame, the legend (only the layers that are drawn, without
// check boxes), the scale, scale bar and north arrow, and the date.  The page is saved as a PDF or PNG file, or printed.
// It shows everything in the map window, drawn again at PAGE_DPI (not a copy of the screen), so it is sharp; the paper's shape
// differs from the window's, so a little more map shows at two of the sides.  The scale on the page is the page's own: 1" is
// an inch of paper.  A layer or its labels are on the page when they are on the screen (the scale limits are tested with the
// screen's scale).
// How: the worker draws the layers for a larger view.  What lies on top (route, markups, legend...) is drawn by the same
// functions as on the screen, with ctx, dpr, W, H and the map transform set for the page meanwhile (see onPage).
let composing = null;                  // While a page is drawn: {drawn: [true for each layer on the page]}.
const pageChoice = { title: '', paper: 0, landscape: null, legend: true, scale: true, date: true };   // Kept while the page is open.  landscape: null = as the window.

/** Page inches x 96 for one CSS pixel of the screen: the largest that keeps the whole map window in the map area. */
function pageScale(o) {
  const a = pageMapArea(o);
  return Math.min(a.w * 96 * dpr / Math.max(1, W), a.h * 96 * dpr / Math.max(1, H));
}
const pageSymbolScale = (o) => Math.min(1, Math.max(SMALLEST_SYMBOLS, pageScale(o)));

/** The page (a canvas) at dpi pixels to the inch. */
async function makePage(o, dpi) {
  fitCanvas();
  computeTransform(W, H);
  const a = pageMapArea(o), box = data.searchBox, loaded = data;
  const symbols = pageSymbolScale(o), screenFpi = currentFeetPerInch();
  const at = { lon: centerLon, lat: centerLat, cosLat, scale: mapScale / dpr * pageScale(o) };      // scale: CSS pixels on paper for a degree.
  const drawn = cfg.layers.map((_, k) => isLayerDrawn(k) && !data.layers[k].pending);
  // The layers.  Turned (Rotate): a square that covers the area at any angle.
  let width = Math.ceil(a.w * dpi), height = Math.ceil(a.h * dpi);
  if (rotation) width = height = Math.ceil(Math.hypot(width, height)) + 2;
  const ky = at.scale * dpi / 96, kx = ky * cosLat;
  const view = { kx, ky, ox: width / 2 - at.lon * kx, oy: height / 2 + at.lat * ky, width, height, dpr: dpi / 96 * symbols, rot: rotation };
  const old = dpr;
  let list;
  try { dpr = view.dpr; list = symbolsForWorker(); } finally { dpr = old; }
  list.forEach((s, k) => {
    s.hidden = !drawn[k];
    if (s.label) s.label = screenFpi <= s.label.scale ? { ...s.label, scale: Infinity } : null;
  });
  const { bitmap } = await request('render', { view, symbols: list, background });
  if (data !== loaded) { bitmap.close(); throw new Error('Another folder was opened.'); }
  const page = document.createElement('canvas');
  const size = pageInches(o);
  page.width = Math.round(size.w * dpi);
  page.height = Math.round(size.h * dpi);
  composePage(page, o, dpi, bitmap, { at, box, drawn, symbols });
  bitmap.close();
  return page;
}

function composePage(page, o, dpi, map, { at, box, drawn, symbols }) {
  const c = page.getContext('2d', { alpha: false }), a = pageMapArea(o);
  const px = { x: Math.round(a.x * dpi), y: Math.round(a.y * dpi), w: Math.round(a.w * dpi), h: Math.round(a.h * dpi) };
  c.fillStyle = '#fff';
  c.fillRect(0, 0, page.width, page.height);
  c.save();
  c.beginPath();
  c.rect(px.x, px.y, px.w, px.h);
  c.clip();
  if (rotation) {
    c.save();
    c.imageSmoothingQuality = 'high';
    c.translate(px.x + px.w / 2, px.y + px.h / 2);
    c.rotate(rotation * Math.PI / 180);
    c.drawImage(map, -map.width / 2, -map.height / 2);
    c.restore();
  } else c.drawImage(map, px.x, px.y);

  /** Run draw() with everything the drawing functions use set for the page, its symbols at size (1 = full size). */
  const onPage = (size, draw) => {
    const kept = { ctx, W, H, dpr, mapScale, offsetX, offsetY, cosLat, dragOffset, measureMouse };
    c.save();
    c.translate(px.x, px.y);
    c.scale(dpi / 96 * size, dpi / 96 * size);
    try {
      composing = { drawn };
      ctx = c;
      dpr = 1;
      W = a.w * 96 / size;
      H = a.h * 96 / size;
      cosLat = at.cosLat;
      mapScale = at.scale / size;
      offsetX = W / 2 - (at.lon - box.minX) * cosLat * mapScale;
      offsetY = H / 2 - (box.maxY - at.lat) * mapScale;
      dragOffset = { x: 0, y: 0 };
      measureMouse = null;                // No rubber band on paper.
      draw();
    } finally {
      ({ ctx, W, H, dpr, mapScale, offsetX, offsetY, cosLat, dragOffset, measureMouse } = kept);
      composing = null;
      c.restore();
      invalidate();                       // The screen's legend rows are measured again.
    }
  };
  onPage(symbols, () => { turnContext(); drawOnMap(); });
  onPage(1, () => {
    const R = { left: 0, top: 0, right: W, bottom: H };
    const legendRight = o.legend ? drawLegend(R) : 0;
    if (!o.scale) return;
    const top = drawPageScale(R);
    const right = top.x - 4;
    drawScaleBar(right - legendRight < SCALEBAR_ROOM_MM * 96 / 25.4 ? { ...R, bottom: top.y - 4 } : { ...R, right }, legendRight);
    drawNorthArrow(R);
  });
  c.restore();

  // The frame, title and date.
  c.strokeStyle = '#000';
  c.lineWidth = Math.max(1, dpi * 0.012);
  c.strokeRect(px.x, px.y, px.w, px.h);
  c.fillStyle = '#000';
  const font = (em, bold) => `${bold ? 'bold ' : ''}${em}px "Segoe UI", system-ui, sans-serif`;
  const title = o.title.trim(), margin = 0.5 * dpi;
  if (title) {
    let em = 20 / 72 * dpi;
    c.font = font(em, true);
    const w = c.measureText(title).width;
    if (w > px.w) c.font = font(em *= px.w / w, true);      // A long title: smaller, on one line.
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(title, px.x + px.w / 2, margin + (px.y - margin) * 0.42);
  }
  if (o.date) {
    c.font = font(8 / 72 * dpi, false);
    c.textAlign = 'right';
    c.textBaseline = 'top';
    c.fillText(new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' }), px.x + px.w, px.y + px.h + 0.04 * dpi);
  }
}

/** The page's scale (1" of paper), at the lower right of R, like the screen's scale box: its place {x, y}. */
function drawPageScale(R) {
  const text = zoomText();
  ctx.font = uiFont();
  const w = ctx.measureText(text).width + 12, h = 22, x = R.right - w - 8, y = R.bottom - h - 8;
  ctx.fillStyle = 'rgba(255,255,255,0.784)';
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, w, h);
  ctx.fillStyle = '#000';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 6, y + h / 2);
  return { x, y };
}

// ---- The Save or Print Map window ----
let pagePreviewBusy = false, pagePreviewAgain = false, pageTyping = 0, pageWorking = false;

function openSaveMap() {
  closeToolsMenu();
  if (!data || pageWorking) return;
  if (pageChoice.landscape === null) pageChoice.landscape = W >= H;
  const list = $('pgPaper');
  if (!list.options.length) for (const p of PAPERS) list.add(new Option(p.name));
  $('pgTitle').value = pageChoice.title;
  list.selectedIndex = pageChoice.paper;
  $(pageChoice.landscape ? 'pgWide' : 'pgTall').checked = true;
  $('pgLegend').checked = pageChoice.legend;
  $('pgScale').checked = pageChoice.scale;
  $('pgDate').checked = pageChoice.date;
  $('pgTypeRow').hidden = typeof window.showSaveFilePicker === 'function';      // Else the browser's own Save As window asks.
  $('saveMapDlg').showModal();
  $('pgTitle').focus();
  pageChanged();
}

function pageChanged() {
  clearTimeout(pageTyping);
  Object.assign(pageChoice, { title: $('pgTitle').value, paper: $('pgPaper').selectedIndex, landscape: $('pgWide').checked,
    legend: $('pgLegend').checked, scale: $('pgScale').checked, date: $('pgDate').checked });
  $('pgState').textContent = data.layers.some((l, k) => l.pending && isLayerDrawn(k)) ? 'Some layers are still loading; they are not on the page yet.' : '';
  showPagePreview();
}

/** The preview is drawn again after each change; one drawing at a time. */
async function showPagePreview() {
  pagePreviewAgain = true;
  if (pagePreviewBusy) return;
  pagePreviewBusy = true;
  try {
    while (pagePreviewAgain && $('saveMapDlg').open) {
      pagePreviewAgain = false;
      const o = { ...pageChoice }, size = pageInches(o), room = $('pgPreview').getBoundingClientRect(), d = window.devicePixelRatio || 1;
      const css = Math.min((room.width - 16) / size.w, (room.height - 16) / size.h);
      const page = await makePage(o, css * d);
      page.style.width = `${size.w * css}px`;
      page.style.height = `${size.h * css}px`;
      $('pgPreview').replaceChildren(page);
    }
  } catch (err) {
    $('pgState').textContent = 'The preview could not be drawn: ' + err.message;
  } finally {
    pagePreviewBusy = false;
  }
}

/** Run work() with the window's controls off; its text goes to the window's last line. */
async function pageWork(text, work) {
  const controls = [...$('saveMapDlg').querySelectorAll('input, select, button')];
  pageWorking = true;
  for (const x of controls) x.disabled = true;
  $('pgState').textContent = text;
  try {
    $('pgState').textContent = await work();
  } catch (err) {
    $('pgState').textContent = '';
    showMessage('Save or Print Map', err.message);
  } finally {
    pageWorking = false;
    for (const x of controls) x.disabled = false;
  }
}

async function savePage() {
  if (pageWorking) return;
  pageChanged();
  const o = { ...pageChoice }, name = pageFileName(o.title);
  let handle = null, file = `${name}.${$('pgType').value}`;
  if (typeof window.showSaveFilePicker === 'function') {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: `${name}.pdf`, id: 'drawmap-page',
        types: [{ description: 'PDF file', accept: { 'application/pdf': ['.pdf'] } }, { description: 'PNG picture', accept: { 'image/png': ['.png'] } }] });
    } catch (err) {
      if (err.name !== 'AbortError') showMessage('Save or Print Map', 'The map could not be saved: ' + err.message);
      return;
    }
    file = handle.name;
  }
  await pageWork('Saving...', async () => {
    try {
      const page = await makePage(o, PAGE_DPI);
      const blob = /\.png$/i.test(file) ? await canvasBlob(page, 'image/png') : await pagePdf(page, pageInches(o));
      if (handle) {
        const f = await handle.createWritable();
        await f.write(blob);
        await f.close();
        return `Saved: ${file}`;
      }
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = file;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      return `Saved to the browser's download folder: ${file}`;
    } catch (err) {
      throw new Error('The map could not be saved: ' + err.message);
    }
  });
}

/** Print: the browser's own print window, with the page alone in a hidden frame. */
async function printPage() {
  if (pageWorking) return;
  pageChanged();
  const o = { ...pageChoice };
  await pageWork('Getting the page ready...', async () => {
    try {
      const url = URL.createObjectURL(await canvasBlob(await makePage(o, PAGE_DPI), 'image/png'));
      $('pgFrame')?.remove();
      const frame = document.createElement('iframe');
      frame.id = 'pgFrame';
      frame.setAttribute('aria-hidden', 'true');
      const ready = new Promise((resolve) => { frame.onload = resolve; });
      frame.srcdoc = printHtml(url, pageInches(o));
      document.body.append(frame);                       // Removed at the next Print: some browsers go on printing from it.
      await ready;
      URL.revokeObjectURL(url);
      frame.contentWindow.focus();
      frame.contentWindow.print();
      return '';
    } catch (err) {
      throw new Error('The map could not be printed: ' + err.message);
    }
  });
}

ui.saveMap.onclick = openSaveMap;
$('pgTitle').addEventListener('input', () => { clearTimeout(pageTyping); pageTyping = setTimeout(pageChanged, 400); });      // When typing pauses.
for (const id of ['pgPaper', 'pgWide', 'pgTall', 'pgLegend', 'pgScale', 'pgDate']) $(id).addEventListener('change', pageChanged);
$('saveMapDlg').querySelector('form').addEventListener('submit', (e) => e.preventDefault());      // Enter in the title does not close the window.
$('saveMapDlg').addEventListener('cancel', (e) => { if (pageWorking) e.preventDefault(); });      // Esc: not in the middle of a file.
$('saveMapDlg').addEventListener('close', () => { clearTimeout(pageTyping); pageChoice.title = $('pgTitle').value; $('pgPreview').replaceChildren(); canvas.focus(); });
$('pgSave').onclick = savePage;
$('pgPrint').onclick = printPage;
$('pgCancel').onclick = () => $('saveMapDlg').close();

// ---- Tools: the drop-down list of Find, Route, Distance and Bookmarks ----
function openToolsMenu() {
  ui.toolsMenu.hidden = false;
  ui.tools.setAttribute('aria-expanded', 'true');
}
function closeToolsMenu() {
  ui.toolsMenu.hidden = true;
  for (const w of ui.toolsMenu.querySelectorAll('.subWrap.open')) w.classList.remove('open');
  ui.tools.setAttribute('aria-expanded', 'false');
}
// Measure, Find, Show, Route and MapTips open their list to the right, and so does Google inside Show:
// when the mouse is over them, or a click or tap.  The lists it is inside stay open.
for (const w of ui.toolsMenu.querySelectorAll('.subWrap')) {
  const openThis = () => {
    for (const o of ui.toolsMenu.querySelectorAll('.subWrap.open')) if (o !== w && !o.contains(w)) o.classList.remove('open');
    w.classList.add('open');
    // No room on the right (Tools is near the right edge): the list opens to the left instead.
    const list = w.querySelector(':scope > .subMenu');
    list.classList.remove('toLeft');
    const outer = w.parentElement.closest('.subMenu');           // Show, for Google: the same way.
    if ((outer && outer.classList.contains('toLeft')) || list.getBoundingClientRect().right > innerWidth - 2) list.classList.add('toLeft');
  };
  w.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') openThis(); });
  w.querySelector('.subHead').addEventListener('click', openThis);
}
// The mouse over a plain item closes the lists open beside it: ID, Bookmarks and
// Markups close every list; Lat-Lon or an Area item in Show closes Google.
for (const b of ui.toolsMenu.querySelectorAll(':scope > button, .subMenu > button')) {
  const list = b.parentElement;
  b.addEventListener('pointerenter', () => { for (const o of list.querySelectorAll('.subWrap.open')) o.classList.remove('open'); });
}
ui.tools.onclick = () => {
  if (!data) return;
  if (ui.toolsMenu.hidden) openToolsMenu();
  else closeToolsMenu();
};
ui.bookmarks.onclick = openBookmarksPanel;
$('bmPanelNew').onclick = newBookmark;
$('bmPanelMark').onclick = markHere;
$('bmPanelDelete').onclick = deleteBookmark;
$('bmPanelCancel').onclick = closeToolWin;
$('bmPanelClose').onclick = closeToolWin;
ui.markups.onclick = openMarkupsPanel;
$('mkNew').onclick = newMarkup;
$('mkDelete').onclick = deleteMarkup;
$('mkClose').onclick = closeToolWin;
$('mkCancelPanel').onclick = closeToolWin;

// ======================================================================================
// Tools stay on until Esc, their Cancel button, choosing them again, or choosing another tool.
// Map tools (Window, Drag, ID, Find Route, Copy Lat Lon, Measure Distance, Measure Area,
// Drive-Time Area) stay on after each use.  Window tools (Find Street, Find Intersection, Find
// Address ..., Go to Lat Lon, Manage Bookmarks, Manage Markups) stay open beside the map after
// each Find / Go to / pick, ready for the next one.  Only one tool is on at a time.  Zoom, pan,
// <Prev, Next>, Launch Google Map and Launch Street View leave the tool on.
let toolWin = null;                     // The open window tool: {el, button, close}, or null.

/** Note el as the open window tool of button (choosing button again or another tool closes it). */
function openToolWin(el, button, close) {
  closeToolWin();
  toolWin = { el, button, close };
  button.setAttribute('aria-pressed', 'true');
}

/** Close the open window tool (Find, Go to Lat Lon, Bookmarks, Markups); true if one was open. */
function closeToolWin() {
  if (!toolWin) return false;
  const w = toolWin;
  toolWin = null;
  w.button.setAttribute('aria-pressed', 'false');
  w.close();
  return true;
}

/** End every tool except keep's (the toolbar button or Tools item just chosen; its own click turned it on or off). */
function endOtherTools(keep) {
  if (idMode && keep !== ui.id) setIdMode(false);
  if (dragMode && keep !== ui.drag) setDragMode(false);
  if (zoomWindowMode && keep !== ui.zoomWindow) setZoomWindowMode(false);
  if (measureMode && keep !== (measureArea ? ui.area : ui.measure)) setMeasureMode(false);
  if (routeMode && keep !== (routeMulti ? ui.multiStop : ui.route)) setRouteMode(false);
  if (copyMode && keep !== ui.copyLatLon) setCopyMode(false);
  if (countMode && keep !== ui.count) setCountMode(false);
  if (driveMode && keep !== driveItem()) setDriveMode(false);
  if (markupMode && keep !== ui.markups) setMarkupMode(false);
  if (streetViewMode && keep !== ui.streetView) setStreetViewMode(false);
  if (elevMode && keep !== ui.elevation) setElevMode(false);
  if (whatsMode && keep !== ui.whatsHere) setWhatsMode(false);
  if (toolWin && toolWin.button !== keep) closeToolWin();
  if (rotateMode && keep !== ui.rotate) setRotateMode(false);
}

// ---- The window of a Show, Route or Google tool (as DrawMapPC2): what to do, the results, an
// optional button (Export to Google) and Cancel.  kind: 'measure', 'copy', 'elev', 'route',
// 'drive' or 'street'.  The tool's own set...Mode opens and closes it; Cancel (or ✕) ends the tool.
let showWin = null;                     // {kind}, or null.
function openShowWin(kind, title, hint, extra, extra2) {
  const panel = $('showPanel'), x = $('showExtra'), x2 = $('showExtra2');
  showWin = { kind };
  $('showTitle').textContent = title;
  $('showHint').textContent = hint;
  $('showText').textContent = '';
  x.hidden = !extra;
  if (extra) { x.textContent = extra.label; x.onclick = extra.onclick; }
  x2.hidden = !extra2;                  // A second button (Distance: Profile), before Cancel.
  if (extra2) { x2.textContent = extra2.label; x2.onclick = extra2.onclick; }
  panel.hidden = false;
  placePanel(panel);
}
function closeShowWin(kind) {
  if (!showWin || showWin.kind !== kind) return;
  showWin = null;
  $('showPanel').hidden = true;
}
function setShowText(text) {
  const t = $('showText');
  t.textContent = text;
  t.scrollTop = t.scrollHeight;         // Show the newest lines.
}
/** Cancel in the window: end its tool (ending Distance, Area, Route or an area tool removes what it drew). */
function endShowTool() {
  if (!showWin) return;
  const kind = showWin.kind;
  if (kind === 'measure' && measureMode) setMeasureMode(false);
  else if (kind === 'copy' && copyMode) setCopyMode(false);
  else if (kind === 'elev' && elevMode) setElevMode(false);
  else if (kind === 'whats' && whatsMode) setWhatsMode(false);
  else if (kind === 'count' && countMode) setCountMode(false);
  else if (kind === 'route' && routeMode) setRouteMode(false);
  else if (kind === 'drive' && driveMode) setDriveMode(false);
  else if (kind === 'street' && streetViewMode) setStreetViewMode(false);
  closeShowWin(kind);
  canvas.focus();
}

// ---- Elevation profile (Distance, the Profile button; as DrawMapPC2's MainForm.Profile.vb) ----
// Draw a line with Distance, then press Profile: the heights along the line are read from the
// contour layer (the first line layer with LAYERn_INDEX_FIELD, whose field holds each line's
// elevation).  Every place where the line crosses a contour is a point of the profile: its
// distance along the line (geodetic feet, as in the Distance window) and the contour's value;
// between two crossings the height is drawn as a straight slope.  Where the line crosses the same
// contour twice in a row the hilltop (or hollow) between is not known: that stretch is dashed.
// Before the first crossing and after the last the height is not known, so the profile starts
// and ends there.  Moving the mouse (or a finger) over the chart shows the distance and height
// there and a red dot on the map line; both stay when the mouse leaves the chart.  Save CSV
// downloads the points.  Slopes take the elevations to be in feet, the unit of the distances.
const PROFILE_STEEP_MIN_FT = 20;        // Steepest is the average slope over at least this.
const PROFILE_COLOR = 'rgb(139,69,19)'; // SaddleBrown, as the Windows DrawMap.

/** The contour layer: the first line layer with INDEX_FIELD values, or -1. */
function profileLayer() {
  if (!data) return -1;
  return data.layers.findIndex((l) => l.hasValues);
}

/** Profile: the line being clicked (2 points or more), else the last finished one. */
async function showProfile() {
  const path = measurePoints.length >= 2 ? measurePoints.slice()
    : measureDone.length > 0 ? measureDone[measureDone.length - 1].points.slice() : null;
  if (!path) {
    showMessage('Elevation profile', 'Draw a line first: left-click two or more points on the map, then press Profile.');
    return;
  }
  const k = profileLayer();
  if (k < 0) return;
  const segFeet = [];
  for (let i = 1; i < path.length; i++) segFeet.push(geodeticDistance(path[i - 1].lat, path[i - 1].lon, path[i].lat, path[i].lon) / 0.3048);
  const flat = [];
  for (const p of path) flat.push(p.lon, p.lat);
  let res;
  try {
    res = await request('profile', { k, path: flat, segFeet });
  } catch (err) {
    showMessage('Elevation profile', err.message);
    return;
  }
  const lc = cfg.layers[k];
  prof = {
    k, name: `${lc.shapePath.split(/[\\/]/).pop().replace(/\.shp$/i, '')} (${lc.colorField})`,
    path, segFeet, total: segFeet.reduce((a, b) => a + b, 0), points: res.points, hoverX: -1, marker: null,
  };
  openProfile();
  invalidate();
}

const fmt0 = (x) => x.toLocaleString(undefined, { maximumFractionDigits: 0 });

/** The text above the chart: crossings, lowest, highest, climb, descent, steepest. */
function profileSummary() {
  const pts = prof.points;
  let s = `${prof.name}:  ${fmt0(pts.length)} contour crossings along ${feetAndMiles(prof.total)}.`;
  if (pts.length < 2) return s + '  The line must cross at least two contours for a profile.';
  let lo = Infinity, hi = -Infinity, climb = 0, descent = 0, flat = false;
  for (const p of pts) { lo = Math.min(lo, p.elev); hi = Math.max(hi, p.elev); }
  for (let i = 1; i < pts.length; i++) {
    const de = pts[i].elev - pts[i - 1].elev;
    if (de > 0) climb += de; else descent -= de;
    if (de === 0) flat = true;
  }
  // Steepest: the average slope over a stretch of at least PROFILE_STEEP_MIN_FT, so two close
  // contours a few feet apart do not give a misleading figure (a shorter line: its whole length).
  let steep = 0, steepAt = 0;
  const steepMin = Math.min(PROFILE_STEEP_MIN_FT, pts[pts.length - 1].dist - pts[0].dist);
  if (steepMin > 0) {
    let j = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      if (j <= i) j = i + 1;
      while (j < pts.length - 1 && pts[j].dist - pts[i].dist < steepMin) j++;
      const dd = pts[j].dist - pts[i].dist;
      if (dd < steepMin) break;
      const sl = Math.abs(pts[j].elev - pts[i].elev) / dd;
      if (sl > steep) { steep = sl; steepAt = (pts[i].dist + pts[j].dist) / 2; }
    }
  }
  const change = pts[pts.length - 1].elev - pts[0].elev;
  s += `\nLowest ${fmt0(lo)} ft, highest ${fmt0(hi)} ft.  Climb ${fmt0(climb)} ft, descent ${fmt0(descent)} ft ` +
    `(start to end: ${change > 0 ? '+' : ''}${fmt0(change)} ft).  Steepest ${fmt0(steep * 100)}% (over ${fmt0(PROFILE_STEEP_MIN_FT)} ft or more) at ${fmt0(steepAt)} ft along.`;
  s += `\nFirst contour at ${fmt0(pts[0].dist)} ft along, last at ${fmt0(pts[pts.length - 1].dist)} ft: the height before and after them is not known.`;
  if (flat) s += '  Dashed: the same contour crossed twice; the hilltop or hollow between is not known (within one contour interval).';
  return s;
}

/** Open the profile window below the Distance window (or show the new profile in it). */
function openProfile() {
  const panel = $('profilePanel');
  $('profileInfo').textContent = profileSummary();
  if (panel.hidden) {
    panel.hidden = false;
    const sp = $('showPanel');
    if (!sp.hidden) {                   // Below the Distance window; placePanel keeps it on the screen.
      const r = sp.getBoundingClientRect(), pr = panel.getBoundingClientRect();
      panelPos.profilePanel = { x: Math.min(r.left, innerWidth - pr.width), y: r.bottom + 4 };
    }
    placePanel(panel);
  }
  drawProfileChart();
}

/** Close the profile window (Cancel, ✕, or Distance ends). */
function closeProfile() {
  const panel = $('profilePanel');
  if (!panel || (panel.hidden && !prof)) return;
  panel.hidden = true;
  prof = null;
  invalidate();
}

/** A round step (1, 2 or 5 times a power of 10) of about range / count. */
function niceStep(range, count) {
  if (range <= 0) return 1;
  const raw = range / count, p = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 5, 10]) if (raw <= m * p) return m * p;
  return 10 * p;
}

/** The chart's plot area (device pixels) and its ranges. */
function profileFrame(c, g, textH) {
  const pts = prof.points;
  let lo = Infinity, hi = -Infinity;
  for (const p of pts) { lo = Math.min(lo, p.elev); hi = Math.max(hi, p.elev); }
  const yStep = niceStep(Math.max(hi - lo, 1), 5);
  const y0 = Math.floor(lo / yStep) * yStep;
  let y1 = Math.ceil(hi / yStep) * yStep;
  if (y1 <= y0) y1 = y0 + yStep;
  const x1 = Math.max(prof.total, 1);
  const left = g.measureText(fmt0(-y1) + ' ft').width + 10 * dpr, right = 16 * dpr;
  const top = 10 * dpr, bottom = textH * 2.7 + 6 * dpr;
  const plot = { left, top, width: Math.max(10, c.width - left - right), height: Math.max(10, c.height - top - bottom) };
  plot.right = plot.left + plot.width; plot.bottom = plot.top + plot.height;
  return {
    plot, x0: 0, x1, y0, y1, yStep,
    px: (d) => plot.left + d / x1 * plot.width,
    py: (e) => plot.bottom - (e - y0) / (y1 - y0) * plot.height,
  };
}

/** The height at feet along the line, between the crossings around it (null outside them). */
function profileHeightAt(feet) {
  const pts = prof.points;
  if (pts.length < 2 || feet < pts[0].dist || feet > pts[pts.length - 1].dist) return null;
  for (let i = 1; i < pts.length; i++) {
    if (feet <= pts[i].dist) {
      const dd = pts[i].dist - pts[i - 1].dist, t = dd > 0 ? (feet - pts[i - 1].dist) / dd : 0;
      return pts[i - 1].elev + t * (pts[i].elev - pts[i - 1].elev);
    }
  }
  return pts[pts.length - 1].elev;
}

/** The point at feet along the line ({lat, lon}), as the Distance window measures it. */
function profilePlace(feet) {
  let start = 0;
  const path = prof.path;
  for (let s = 0; s < path.length - 1; s++) {
    const seg = prof.segFeet[s];
    if (feet <= start + seg || s === path.length - 2) {
      const t = seg > 0 ? Math.max(0, Math.min(1, (feet - start) / seg)) : 0;
      return { lat: path[s].lat + t * (path[s + 1].lat - path[s].lat), lon: path[s].lon + t * (path[s + 1].lon - path[s].lon) };
    }
    start += seg;
  }
  return path[0];
}

function drawProfileChart() {
  const c = $('profileCanvas');
  if (!prof || $('profilePanel').hidden) return;
  const d = window.devicePixelRatio || 1;
  c.width = Math.max(1, Math.round(c.clientWidth * d));
  c.height = Math.max(1, Math.round(c.clientHeight * d));
  const g = c.getContext('2d');
  const fontPx = parseFloat(getComputedStyle(c).fontSize) || 13;
  g.font = `${fontPx * dpr}px ${getComputedStyle(c).fontFamily}`;
  g.textBaseline = 'top';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  const textH = fontPx * 1.25 * dpr;
  if (prof.points.length < 2) {
    g.fillStyle = 'gray';
    g.fillText('Fewer than two contours are crossed: no profile.', 10 * dpr, 10 * dpr);
    return;
  }
  const fr = profileFrame(c, g, textH), P = fr.plot;
  const line = (x0, y0, x1, y1) => { g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); };
  g.lineWidth = 1;
  g.strokeStyle = 'rgb(225,225,225)';
  g.fillStyle = '#000';
  for (let y = fr.y0; y <= fr.y1 + fr.yStep / 1000; y += fr.yStep) {      // Elevation lines and labels.
    const py = Math.round(fr.py(y)) + 0.5;
    line(P.left, py, P.right, py);
    const t = fmt0(y) + ' ft';
    g.fillText(t, P.left - g.measureText(t).width - 4 * dpr, py - textH / 2);
  }
  const miles = fr.x1 >= 2 * 5280, unit = miles ? 5280 : 1;               // Distance: feet, or miles for a long line.
  const xStep = niceStep(fr.x1 / unit, 6) * unit;
  for (let x = 0; x <= fr.x1 + xStep / 1000; x += xStep) {
    const px = Math.round(fr.px(x)) + 0.5;
    line(px, P.top, px, P.bottom);
    const t = miles ? (x / 5280).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' mi' : fmt0(x) + ' ft';
    const w = g.measureText(t).width;
    g.fillText(t, Math.min(px - w / 2, P.right - w + 14 * dpr), P.bottom + textH / 2 + 2 * dpr);   // Below the lowest elevation label.
  }
  g.strokeStyle = 'gray';
  g.strokeRect(Math.round(P.left) + 0.5, Math.round(P.top) + 0.5, Math.round(P.width), Math.round(P.height));
  const caption = 'Distance along the line';
  g.fillStyle = 'dimgray';
  g.fillText(caption, P.left + (P.width - g.measureText(caption).width) / 2, P.bottom + textH * 1.5 + 5 * dpr);
  // The profile: straight between crossings, dashed where the same contour is crossed twice.
  const pts = prof.points;
  g.strokeStyle = PROFILE_COLOR;
  g.lineWidth = 2 * dpr;
  g.lineJoin = 'round';
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    g.setLineDash(a.elev === b.elev ? [6 * dpr, 4 * dpr] : []);
    line(fr.px(a.dist), fr.py(a.elev), fr.px(b.dist), fr.py(b.elev));
  }
  g.setLineDash([]);
  g.fillStyle = PROFILE_COLOR;
  for (const p of pts) {
    const r = (p.isIndex ? 3 : 2) * dpr;
    g.beginPath(); g.arc(fr.px(p.dist), fr.py(p.elev), r, 0, 2 * Math.PI); g.fill();
  }
  // The mouse: a line across the chart and the distance and height there.
  if (prof.hoverX >= 0) {
    const hx = prof.hoverX, dist = (hx - P.left) / P.width * fr.x1, h = profileHeightAt(dist);
    g.strokeStyle = 'red';
    g.lineWidth = 1;
    line(Math.round(hx) + 0.5, P.top, Math.round(hx) + 0.5, P.bottom);
    const t = `${fmt0(dist)} ft along,  ` + (h === null ? 'height not known' : h.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + ' ft');
    const w = g.measureText(t).width, tx = Math.min(hx + 6 * dpr, P.right - w);
    g.fillStyle = 'rgba(255,255,255,0.86)';
    g.fillRect(tx, P.top + 2, w, textH);
    g.fillStyle = 'red';
    g.fillText(t, tx, P.top + 2);
    if (h !== null) { g.beginPath(); g.arc(hx, fr.py(h), 3 * dpr, 0, 2 * Math.PI); g.fill(); }
  }
}

/** The mouse (or a finger) on the chart: the place along the line, on the chart and on the map. */
function profilePointer(e) {
  if (!prof || prof.points.length < 2) return;
  const c = $('profileCanvas'), r = c.getBoundingClientRect(), d = window.devicePixelRatio || 1;
  const g = c.getContext('2d');
  const fontPx = parseFloat(getComputedStyle(c).fontSize) || 13;
  g.font = `${fontPx * dpr}px ${getComputedStyle(c).fontFamily}`;
  const fr = profileFrame(c, g, fontPx * 1.25 * dpr), x = (e.clientX - r.left) * d;
  if (x < fr.plot.left || x > fr.plot.right) { prof.hoverX = -1; prof.marker = null; }
  else { prof.hoverX = x; prof.marker = profilePlace((x - fr.plot.left) / fr.plot.width * fr.x1); }
  drawProfileChart();
  invalidate();
}

/** The red dot on the map line for the mouse on the chart (drawn with the Distance lines). */
function drawProfileMarker() {
  if (!prof || !prof.marker) return;
  const s = toScreen(prof.marker.lon, prof.marker.lat), r = 5 * dpr;
  ctx.beginPath();
  ctx.ellipse(s.x + dragOffset.x, s.y + dragOffset.y, r, r, 0, 0, 2 * Math.PI);
  ctx.fillStyle = 'red';
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#fff';
  ctx.stroke();
}

/** Save CSV: the profile's points (distance, elevation, index contour, Lat, Lon) as a download. */
function saveProfileCsv() {
  if (!prof || prof.points.length === 0) return;
  let s = 'Distance_ft,Elevation,Index,Lat,Lon\r\n';
  for (const p of prof.points) s += `${p.dist.toFixed(1)},${p.elev},${p.isIndex ? 1 : 0},${p.lat.toFixed(7)},${p.lon.toFixed(7)}\r\n`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([s], { type: 'text/csv' }));
  a.download = 'DrawMap_Profile.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('profileCanvas').addEventListener('pointermove', profilePointer);
$('profileCanvas').addEventListener('pointerdown', profilePointer);
$('profileSave').onclick = saveProfileCsv;
$('profileCancel').onclick = () => { closeProfile(); canvas.focus(); };
$('profileClose').onclick = () => { closeProfile(); canvas.focus(); };
new ResizeObserver(() => drawProfileChart()).observe($('profileCanvas'));

/** Show a non-modal dialog (Find, Go to Lat Lon) as the window tool of button, at the top right of the map. */
function showToolDialog(dlg, button) {
  openToolWin(dlg, button, () => { if (dlg.open) dlg.close(); });
  dlg.classList.add('toolWin');
  // Closed another way (it should not be): forget it.
  dlg.onclose = () => {
    if (toolWin && toolWin.el === dlg) { toolWin.button.setAttribute('aria-pressed', 'false'); toolWin = null; }
  };
  if (!dlg.open) dlg.show();
}

/** Typing in a window tool's box is not a map shortcut; Esc there closes the window tool. */
function toolInputKeys(e) {
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeToolWin(); }
}

/**
 * Google Map: the Google Maps address for the center of this view at about the same scale.
 * Google's zoom level z shows 156543.03392 * cos(lat) / 2^z meters per screen (CSS) pixel, so
 * z = log2(156543.03392 * cos(lat) / our meters per CSS pixel).  Google rounds the zoom in the
 * @lat,lon,<z>z form down to a whole level, so it is rounded to the nearest level here: Google's
 * scale is then within about 1.4 times ours.  The same scale shows more or less ground than here
 * when the Google window is wider or narrower than this map.
 */
const GOOGLE_M_PER_PX_AT_ZOOM_0 = 156543.03392;
function googleMapUrl() {
  const mpp = metersPerPixel() * dpr;                         // Per CSS pixel, as Google counts.
  const lat = Math.max(-85, Math.min(85, centerLat));
  let z = mpp > 0 ? Math.log2(GOOGLE_M_PER_PX_AT_ZOOM_0 * Math.cos(lat * Math.PI / 180) / mpp) : 15;
  z = Math.max(1, Math.min(21, Math.round(z)));
  return { url: `https://www.google.com/maps/@${lat.toFixed(6)},${centerLon.toFixed(6)},${z}z`, zoom: z, mpp };
}
ui.google.onclick = () => {
  if (!data) return;
  closeToolsMenu();
  window.open(googleMapUrl().url, '_blank', 'noopener');
};
/**
 * Launch Street View: a click tool.  Left-click a street: Google Street View opens in a new tab at
 * the point on the street nearest the click (Google's Maps URLs, map_action=pano).  A "street" is a
 * line of a street layer (a line layer that Find Street or Find Address searches; if there is none,
 * any line layer) drawn within STREET_VIEW_PX screen pixels of the click.  Where there is none, a
 * warning shows in the middle of the window for five seconds and nothing opens.  The tool stays on;
 * Esc, choosing it again, another tool, or Cancel in the warning ends it.
 *
 * Finding the street takes a moment (the worker), and some browsers (Safari) then block the new tab
 * as a pop-up, because it no longer follows the click at once.  window.open returns null when it is
 * blocked; the Street View window's Open Street View button then holds the place, and its own click
 * opens it (as DrawMap Phone).
 */
const STREET_VIEW_PX = 10;
const STREET_VIEW_HINT = 'Left-click a street on the map to open Google Street View there, in a new tab.  ' +
  'Click as many streets as you like; each place opened is listed here.  Cancel or Esc ends Street View.';
function streetViewUrl(lat, lon) {
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lon.toFixed(6)}`;
}
let streetViewPending = null;          // Blocked: {url, text} for the Open Street View button, or null.
function setStreetViewMode(on) {
  streetViewMode = on;
  ui.streetView.setAttribute('aria-pressed', String(on));
  streetViewCount = 0;
  if (on) openShowWin('street', 'Street View', STREET_VIEW_HINT, { label: 'Open Street View', onclick: openPendingStreetView });
  else closeShowWin('street');
  setStreetViewPending(null);
  setCursor();
}
/** Open Street View in a new tab; false when the browser blocked it. */
function openStreetView(url) {
  const w = window.open(url, '_blank');
  if (!w) return false;
  try { w.opener = null; } catch { /* Another site's window. */ }
  return true;
}
/** The Open Street View button of the Street View window: shown only while a blocked place waits. */
function setStreetViewPending(p) {
  streetViewPending = p;
  if (showWin && showWin.kind === 'street') $('showExtra').hidden = !p;
}
function addStreetViewLine(line) {
  const t = $('showText');
  setShowText(t.textContent + (t.textContent ? '\n' : '') + line);
}
function openPendingStreetView() {
  const p = streetViewPending;
  if (!p) return;
  setStreetViewPending(null);
  if (openStreetView(p.url)) {
    streetViewCount++;
    addStreetViewLine(`${streetViewCount}.  Opened at  ${p.text}`);
    setStatus(`Street View opened at  ${p.text}`);
  } else {
    showMessage('Street View', `This browser does not allow DrawMap to open a new tab.  Allow pop-ups for this site in the browser's settings, or open Google Maps at  ${p.text}`);
  }
}
/** The layers searched for a street: line layers with Find Street or Find Address, else every line layer. */
function streetLayers() {
  const lines = cfg.layers.map((lc, k) => k).filter((k) => data.layers[k] && data.layers[k].isLine);
  const withFind = lines.filter((k) => cfg.layers[k].lookupSuffix || cfg.layers[k].address);
  return withFind.length ? withFind : lines;
}
async function streetViewClick(p) {
  if (streetViewBusy || mapScale <= 0) return;
  computeTransform(W, H);
  const v = currentView(0, { x: 0, y: 0 });
  const streets = new Set(streetLayers());
  if ([...streets].some((k) => data.layers[k].pending)) { setStatus('The roads are still loading.  Click again in a moment.'); return; }
  const halves = cfg.layers.map((_, k) => dotPixels(k) / 2);
  const hidden = cfg.layers.map((_, k) => !streets.has(k) || !isLayerDrawn(k));
  streetViewBusy = true;
  let sel;
  try {
    sel = (await request('nearest', { view: v, x: p.x, y: p.y, halves, preferPx: 0, hidden })).result;
  } catch (err) {
    showMessage('Street View', err.message);
    return;
  } finally {
    streetViewBusy = false;
  }
  if (!sel || sel.featureIndex === undefined || sel.distance > STREET_VIEW_PX * dpr) {
    showTimedNote('There is no street under the cursor.  Click on a street to open Street View.', 5000,
      'Street View', () => { if (streetViewMode) setStreetViewMode(false); });
    return;
  }
  const ll = screenToLatLon({ x: sel.spotX, y: sel.spotY });
  const url = streetViewUrl(ll.lat, ll.lon), text = latLonText(ll.lat, ll.lon);
  if (openStreetView(url)) {
    setStreetViewPending(null);
    streetViewCount++;
    addStreetViewLine(`${streetViewCount}.  Opened at  ${text}`);
    setStatus(`Street View opened at  ${text}`);
  } else {
    setStreetViewPending({ url, text });
    addStreetViewLine(`The browser held the new tab back:  press Open Street View to open it at  ${text}`);
    setStatus(`The browser held Street View back:  press Open Street View in the Street View window`);
  }
}
ui.streetView.onclick = () => {
  closeToolsMenu();
  if (data) setStreetViewMode(!streetViewMode);
};

// ---- Show > Elevation (as DrawMapPC2's MainForm.Elevation.vb): each click lists the height there ----
// The height is read from the contour layer (profileLayer), whether or not it is drawn: worker.js, pointHeight.
const ELEV_HINT = 'Left-click a spot on the map: its elevation is listed here, read from the contours around it.  ' +
  'Click as many spots as you like.  Cancel or Esc ends Elevation.';
let elevBusy = false;
let elevLines = [];                     // The Elevation window's lines, one per click.
const fmt1 = (x) => x.toLocaleString(undefined, { maximumFractionDigits: 1 });
/** A pointHeight reply as text: "about 41.3 ft  (between the 40 and 42 ft contours)". */
function heightText(r) {
  if (r.found === 'on') return `${fmt1(r.elev)} ft  (on the ${fmt1(r.elev)} ft contour)`;
  if (r.found === 'between') return `about ${r.elev.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ft  (between the ${fmt1(r.lo)} and ${fmt1(r.hi)} ft contours)`;
  if (r.found === 'one') return `near ${fmt1(r.elev)} ft  (only the ${fmt1(r.elev)} ft contour is around it: a hilltop, a hollow or level ground)`;
  return 'not known  (the contours do not surround this spot)';
}
function setElevMode(on) {
  if (on) endOtherTools(ui.elevation);   // First: ending a tool clears the prompt.
  elevMode = on;
  elevLines = [];
  ui.elevation.setAttribute('aria-pressed', String(on));
  if (on) showPrompt(ELEV_PROMPT);
  else if (ui.prompt.textContent.startsWith('Elevation:')) showPrompt('');   // Not the next tool's prompt.
  if (on) openShowWin('elev', 'Elevation', ELEV_HINT);
  else closeShowWin('elev');
  setCursor();
}
async function elevationClick(p) {
  const k = profileLayer();
  if (elevBusy || k < 0 || mapScale <= 0) return;
  const ll = screenToLatLon(p);
  elevBusy = true;
  let r;
  try {
    r = await request('pointHeight', { k, lat: ll.lat, lon: ll.lon });
  } catch (err) {
    showMessage('Elevation', err.message);
    return;
  } finally {
    elevBusy = false;
  }
  if (!elevMode) return;                // Ended meanwhile.
  goTo = { lat: ll.lat, lon: ll.lon };
  invalidate();
  const text = heightText(r);
  elevLines.push(`${elevLines.length + 1}.  ${text}   at  ${latLonText(ll.lat, ll.lon)}`);
  setShowText(elevLines.join('\n'));
  setStatus(`Elevation:  ${text}`);
}
ui.elevation.onclick = () => { closeToolsMenu(); if (data) setElevMode(!elevMode); };

// ---- Find > What's Here (as DrawMapPC2's MainForm.WhatsHere.vb): each click lists what is at the spot ----
// The polygon of every polygon layer the spot is in, the nearest line of the line layers with MAPTIP or
// WHATS_HERE, and the elevation, also from layers that are turned off: worker.js, whatsHere.
const WHATS_PROMPT = "What's Here: left-click a spot on the map to list what is there.  Esc, Cancel or another tool ends it.";
const WHATS_HINT = 'Left-click a spot on the map: the parcel, street, town, zones, water and elevation there are listed, also from ' +
  "layers that are turned off.  Each click makes a new list.  Cancel or Esc ends What's Here.";
let whatsBusy = false;
function setWhatsMode(on) {
  if (on) endOtherTools(ui.whatsHere);   // First: ending a tool clears the prompt.
  whatsMode = on;
  ui.whatsHere.setAttribute('aria-pressed', String(on));
  if (on) showPrompt(WHATS_PROMPT);
  else if (ui.prompt.textContent.startsWith("What's Here:")) showPrompt('');
  if (on) openShowWin('whats', "What's Here", WHATS_HINT);
  else closeShowWin('whats');
  setCursor();
}
/** The lines of the list for a spot: the position, the elevation, one line per layer, and the layers with nothing there. */
async function whatsHereLines(lat, lon) {
  const r = await request('whatsHere', { lat, lon, contours: profileLayer(), layers: cfg.layers.map((lc) => ({
    fields: lc.whatsHere, contour: lc.indexEvery > 0,
    label: lc.whatsHereLabel || lc.shapePath.split(/[\\/]/).pop().replace(/\.[^.]*$/, '').replace(/_/g, ' '),
    tip: lc.mapTipFields.length ? { fields: lc.mapTipFields, fieldNames: lc.mapTipFieldNames, comma: lc.mapTipComma, format: lc.mapTipFormat } : null,
  })) });
  const lines = [latLonText(lat, lon)];
  if (r.height) lines.push(`Elevation:  ${heightText(r.height)}`);
  for (const x of r.found) lines.push(`${x.label}:  ${x.text}${x.feet === undefined ? '' : `  (${Math.round(x.feet).toLocaleString()} ft away)`}`);
  if (r.none.length) lines.push(`Nothing here from:  ${r.none.join(', ')}`);
  if (r.wait.length) lines.push(`Still loading, click again in a moment:  ${r.wait.join(', ')}`);
  return lines;
}
async function whatsHereClick(p) {
  if (whatsBusy || mapScale <= 0) return;
  const ll = screenToLatLon(p);
  goTo = { lat: ll.lat, lon: ll.lon };
  invalidate();
  setShowText('Looking...');
  whatsBusy = true;
  let lines;
  try {
    lines = await whatsHereLines(ll.lat, ll.lon);
  } catch (err) {
    if (whatsMode) setShowText('');
    showMessage("What's Here", err.message);
    return;
  } finally {
    whatsBusy = false;
  }
  if (!whatsMode) return;               // Ended meanwhile.
  setShowText(lines.join('\n'));
  $('showText').scrollTop = 0;          // From the top, not the end.
  setStatus(`What's Here:  ${lines[0]}`);
}
ui.whatsHere.onclick = () => { closeToolsMenu(); if (data) setWhatsMode(!whatsMode); };

// ---- Find > Within a distance (as DrawMapPC2's MainForm.Near.vb) ----
// Two lists choose the layers: Find on layer (what is listed) and Using one feature from layer (what is clicked), for
// example all crashes within 1,000 ft of an intersection.  Any layer can be either one, points, lines or polygons, also
// when it is turned off.  What has any part within the distance of the clicked feature's edge is listed and shown in
// blue, the clicked one in orange, the one of the row clicked in gold (worker.js, near).  The columns are the layer's
// WHATS_HERE fields, else its MAPTIP fields, else a name field.  The headings sort the list; Copy and Save CSV use the
// order shown.
const NEAR_PROMPT = 'Find within a distance: left-click one feature to list what is near it.  Esc, Cancel or another tool ends it.';
const NEAR_MAX_FT = 5280;
const NEAR_PICK_PIXELS = 12;            // A point or line this close to the click is chosen.
let nearVersion = 0;
let nearFind = -1, nearSource = -1;     // The layers of the two lists, kept until the page is closed; -1 = not chosen yet.
let nearFrom = -1;                      // The clicked feature, or -1.
let nearSort = { column: -1, down: false };      // column -1 = by distance, as found.

const nearName = (k) => cfg.layers[k].shapePath.split(/[\\/]/).pop().replace(/\.[^.]*$/, '');
const nearLayers = () => cfg.layers.map((lc, k) => ({ fields: lc.whatsHere, tips: lc.mapTipFields, label: lc.whatsHereLabel || nearName(k).replace(/_/g, ' ') }));

/** Both lists start on the parcels (the first polygon layer with WHATS_HERE), else the first polygon layer, else LAYER1. */
function fillNearLists() {
  const n = cfg.layers.length;
  if (nearFind < 0 || nearFind >= n || nearSource >= n) {
    const all = cfg.layers.map((_, k) => k);
    nearFind = nearSource = all.find((k) => isPolygonLayer(k) && cfg.layers[k].whatsHere.length) ?? all.find(isPolygonLayer) ?? 0;
  }
  for (const [id, k] of [['nearFindLayer', nearFind], ['nearFromLayer', nearSource]]) {
    $(id).replaceChildren(...cfg.layers.map((_, j) => new Option(nearName(j), j)));
    $(id).value = k;
  }
}

function nearClickText() {
  return `${isPolygonLayer(nearSource) ? 'Click inside a feature of' : 'Click on a feature of'} ${nearName(nearSource)} on the map.` +
    (isLayerDrawn(nearSource) ? '' : isLayerVisible(nearSource) ? '  (It is not drawn at this scale: zoom in to see it.)' : '  (It is turned off: turn it on in the legend to see it.)');
}

/** Empty the list and the map's marks (the layers changed); a search still running is dropped. */
function clearNear() {
  nearVersion++;
  nearFound = null;
  nearPicked = null;
  showNearRows();
  invalidate();
}

function setNearMode(on) {
  if (!on) { if (nearMode) closeToolWin(); return; }
  endOtherTools(ui.near);               // First: ending a tool clears the prompt.
  nearMode = true;
  const panel = $('nearPanel');
  nearFrom = -1;
  fillNearLists();
  clearNear();
  $('nearInfo').textContent = nearClickText();
  $('nearFind').disabled = true;
  showPrompt(NEAR_PROMPT);
  panel.hidden = false;
  placePanel(panel);
  openToolWin(panel, ui.near, () => {
    nearMode = false;
    nearVersion++;
    nearFound = null;
    nearPicked = null;
    panel.hidden = true;
    if (ui.prompt.textContent.startsWith('Find within a distance:')) showPrompt('');
    setCursor();
    invalidate();
    canvas.focus();
  });
  setCursor();
}

function nearClick(p) {
  if (mapScale <= 0) return;
  const ll = screenToLatLon(p);
  findNear({ lat: ll.lat, lon: ll.lon, pickFeet: metersPerPixel() / 0.3048 * NEAR_PICK_PIXELS * dpr });
}

/** List what is within the distance typed of the feature at spot {lat, lon, pickFeet}, or again of {from}. */
async function findNear(where) {
  const box = $('nearFeet'), text = box.value.trim().replace(/,/g, ''), feet = Number(text);
  if (!/^(\d+\.?\d*|\.\d+)$/.test(text) || feet > NEAR_MAX_FT) {
    $('nearInfo').textContent = `The distance must be a number from 0 to ${NEAR_MAX_FT.toLocaleString()} feet.`;
    box.focus();
    box.select();
    return;
  }
  const version = ++nearVersion;
  $('nearInfo').textContent = 'Searching...';
  let r;
  try {
    r = await request('near', { ...where, find: nearFind, source: nearSource, feet, layers: nearLayers() });
  } catch (err) {
    if (version === nearVersion) $('nearInfo').textContent = 'The search failed: ' + err.message;
    return;
  }
  if (version !== nearVersion || !nearMode) return;      // Another search, or the tool ended, meanwhile.
  if (r.none) {
    setStatus(`Find within a distance: there is no feature of ${nearName(nearSource)} at that spot.`);
    $('nearInfo').textContent = nearFound ? nearFound.info : `There is no feature of that layer at that spot.  ${nearClickText()}`;
    return;
  }
  nearFound = r;
  nearPicked = null;
  nearFrom = r.from.f;
  const within = feet.toLocaleString(undefined, { maximumFractionDigits: 2 }), n = r.count.toLocaleString();
  r.info = `From ${nearName(nearSource)}:  ${r.fromText}\nWithin ${within} ft:  ${n} ${nearFind !== nearSource ? 'of' : r.count === 1 ? 'other of' : 'others of'} ${nearName(nearFind)}, ` +
    `${r.touching.toLocaleString()} of them touching or overlapping it` +
    (r.count > r.hits.length ? `\nOnly the nearest ${r.hits.length.toLocaleString()} are listed: use a shorter distance to see them all.` : '');
  $('nearInfo').textContent = r.info;
  $('nearFind').disabled = false;
  showNearRows();
  invalidate();
  setStatus(`Find within a distance: ${n} of ${nearName(nearFind)} found within ${within} ft.`);
}

/** The hits in the order shown. */
function nearShown() {
  if (!nearFound) return [];
  const byRow = new Map(nearFound.hits.map((h) => [h.row, h]));
  return sortRecordRows(nearFound.hits.map((h) => h.row), 0, nearSort).map((row) => byRow.get(row));
}

function showNearRows() {
  const head = $('nearTable').tHead.rows[0], body = $('nearTable').tBodies[0], hits = nearShown();
  head.replaceChildren(...(nearFound ? nearFound.headings : []).map((name, c) => {
    const th = document.createElement('th'), b = document.createElement('button'), arrow = document.createElement('span');
    const on = nearSort.column === c;
    b.type = 'button';
    b.title = 'Sort: increasing, decreasing, then by distance';
    b.textContent = name;
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = !on ? '' : nearSort.down ? '\u25BC' : '\u25B2';
    b.append(arrow);
    b.onclick = () => {
      if (nearSort.column !== c) nearSort = { column: c, down: false };
      else if (!nearSort.down) nearSort = { column: c, down: true };
      else nearSort = { column: -1, down: false };
      showNearRows();
    };
    th.setAttribute('aria-sort', !on ? 'none' : nearSort.down ? 'descending' : 'ascending');
    th.append(b);
    return th;
  }));
  body.replaceChildren(...hits.map((h) => {
    const tr = document.createElement('tr');
    for (const t of h.row) tr.insertCell().textContent = t;
    if (h === nearPicked) tr.className = 'sel';
    tr.onclick = () => {
      for (const x of body.querySelectorAll('.sel')) x.className = '';
      tr.className = 'sel';
      pickNear(h);
    };
    return tr;
  }));
  $('nearTableWrap').scrollTop = 0;
  $('nearCopy').disabled = $('nearSave').disabled = !hits.length;
}

/** A row was chosen: show that feature in gold, and center the map on it if it is off the screen. */
function pickNear(h) {
  nearPicked = h;
  const lon = (h.box[0] + h.box[2]) / 2, lat = (h.box[1] + h.box[3]) / 2, s = toScreen(lon, lat);
  if (s.x < 0 || s.y < 0 || s.x > W || s.y > H) {
    centerLon = lon;
    centerLat = lat;
    setZoom(zoomFactor);                // The same scale; <Prev goes back.
  }
  invalidate();
}

function copyNear() {
  const hits = nearShown();
  if (!hits.length) return;
  const text = [nearFound.headings, ...hits.map((h) => h.row)].map((r) => r.join('\t')).join('\n');
  const done = () => showTimedNote(`All ${hits.length.toLocaleString()} data rows were copied to the clipboard.\nThey replaced what was previously there.`, 3000, 'Copy');
  const oldWay = () => (copyTextOldWay(text) ? done() : showMessage('Copy', 'This browser did not allow copying.'));
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, oldWay);
  else oldWay();
}

/** Save CSV: the distance, the calculated acres and every .DBF field of each row, in the order shown, as a download. */
async function saveNearCsv() {
  const hits = nearShown();
  if (!hits.length) return;
  let r;
  try {
    r = await request('nearCsv', { find: nearFind, hits: hits.map((h) => ({ f: h.f, feet: h.feet })) });
  } catch (err) {
    showMessage('Find within a distance', err.message);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + r.text], { type: 'text/csv' }));      // With a mark, so Excel reads it as UTF-8.
  a.download = 'DrawMap_Within_Distance.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

/** The features found in blue, the clicked one in orange, and the one of the row clicked in gold: polygons filled and outlined, lines wide, points as dots with a white ring. */
function drawNear() {
  if (!nearMode || !nearFound) return;
  const v = currentView(0, dragOffset), pad = 12 * dpr;
  const draw = (kind, { box, parts }, fill, edge, width, dot) => {
    const x0 = v.ox + box[0] * v.kx, x1 = v.ox + box[2] * v.kx, y0 = v.oy - box[3] * v.ky, y1 = v.oy - box[1] * v.ky;
    if (x1 < -pad || y1 < -pad || x0 > v.width + pad || y0 > v.height + pad) return;      // Off the screen.
    ctx.beginPath();
    if (kind === 'point') {
      ctx.arc(x0, y0, dot * dpr, 0, 2 * Math.PI);
      ctx.fillStyle = edge;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 2 * dpr;
      ctx.stroke();
      return;
    }
    for (const part of parts) {
      for (let i = 0; i < part.length; i += 2) {
        const x = v.ox + part[i] * v.kx, y = v.oy - part[i + 1] * v.ky;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
    }
    if (fill && kind === 'polygon') { ctx.fillStyle = fill; ctx.fill('evenodd'); }
    ctx.lineJoin = ctx.lineCap = 'round';
    ctx.strokeStyle = edge;
    ctx.lineWidth = (kind === 'polygon' ? width : 2 * width) * dpr;
    ctx.stroke();
  };
  const kindOf = (k) => (isPolygonLayer(k) ? 'polygon' : data.layers[k].isLine ? 'line' : 'point');
  const kind = kindOf(nearFind), from = kindOf(nearSource);
  const clicked = () => draw(from, nearFound.from, 'rgba(255,140,0,0.51)', 'rgb(200,90,0)', 3, 7);
  ctx.save();
  for (const h of nearFound.hits) draw(kind, h, 'rgba(30,110,230,0.35)', 'rgb(20,80,200)', 2, 5);
  if (from !== 'point') clicked();
  if (nearPicked) {                     // Gold, with a dark edge so that it shows on a light map too.
    draw(kind, nearPicked, null, 'rgb(90,60,0)', 5, 9);
    draw(kind, nearPicked, 'rgba(255,215,0,0.59)', 'rgb(255,215,0)', 3.5, 7);
  }
  if (from === 'point') clicked();      // A clicked point stays on top: a gold line would hide it.
  ctx.restore();
}

ui.near.onclick = () => { closeToolsMenu(); if (data) setNearMode(!nearMode); };
const findNearAgain = () => { if (nearFrom >= 0) findNear({ from: nearFrom }); else $('nearInfo').textContent = nearClickText(); };
$('nearFind').onclick = findNearAgain;
$('nearFindLayer').onchange = () => {
  nearFind = Number($('nearFindLayer').value);
  nearSort = { column: -1, down: false };      // The columns are others.
  clearNear();
  findNearAgain();
};
$('nearFromLayer').onchange = () => {
  nearSource = Number($('nearFromLayer').value);
  nearFrom = -1;
  $('nearFind').disabled = true;
  clearNear();
  $('nearInfo').textContent = nearClickText();
};
$('nearFeet').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('nearFind').click(); } });
$('nearCopy').onclick = copyNear;
$('nearSave').onclick = saveNearCsv;
$('nearCancel').onclick = closeToolWin;
$('nearClose').onclick = closeToolWin;
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#toolsWrap')) return;
  if (!ui.toolsMenu.hidden) closeToolsMenu();
});

async function chooseFolder() {
  if (canPickFolder) {
    let folder;
    try {
      folder = await pickFolder();
    } catch (err) {
      if (err.name !== 'AbortError') showMessage('DrawMap', 'The folder cannot be opened: ' + err.message);
      return;
    }
    await openFolder(folder);
  } else {
    $('folderInput').click();
  }
}
ui.open.onclick = chooseFolder;
$('btnStartOpen').onclick = chooseFolder;
$('folderInput').onchange = (e) => {
  if (e.target.files.length > 0) openFolder(folderFromFileList(e.target.files));
  e.target.value = '';
};

/** Open a sample data set published with the page (data/<name>/). */
async function openSample(name) {
  let folder;
  try {
    folder = sampleFolder(name);
    await folder.list();
  } catch (err) {
    showMessage('DrawMap', `The sample data "${name}" cannot be opened: ${err.message}`);
    return;
  }
  await openFolder(folder);
}
$('btnSample').onclick = () => openSample('maine');

new ResizeObserver(invalidate).observe($('mapArea'));
window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`).addEventListener?.('change', invalidate);

// ---- Start: reopen the folder of the last visit if the browser allows it. ----
async function start() {
  setZoom(1);
  $('browserNote').hidden = canPickFolder;
  const params = new URLSearchParams(location.search);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  if (local && params.has('testdata')) {
    const m = await import('./testhooks.js?v=122');
    m.install({ openFolder, request, routeRequest, getState, setView, invalidate, makePage });
    return;
  }
  // ?data=<name> opens a sample data set published with the page (e.g. ?data=maine).
  if (params.get('data')) {
    await openSample(params.get('data'));
    return;
  }
  const stored = await storedFolder();
  if (!stored) return;
  if (await stored.granted()) {
    try { await openFolder(await stored.open()); return; } catch { /* Ask with the button below. */ }
  }
  const btn = $('btnReopen');
  btn.textContent = `Open "${stored.name}" again`;
  $('reopenRow').hidden = false;
  btn.onclick = async () => {
    try {
      await openFolder(await stored.open());
    } catch (err) {
      showMessage('DrawMap', err.message);
    }
  };
}

// ---- For the test page (testhooks.js) ----
function getState() {
  return { cfg, data, zoomFactor, centerLon, centerLat, W, H, dpr, mapImageView, renderBusy, symbols: cfg ? symbolsForWorker() : null,
    routeReady, routeMode, routeStart, routeLegs, found, toScreen: (lon, lat) => toScreen(lon, lat),
    googleUrl: data ? googleMapUrl().url : '' };
}
function setView(z, lon, lat) {
  if (lon !== undefined) { centerLon = lon; centerLat = lat; }
  setZoom(z);
}

start();

// ---- New version notice ----
// The page asks the site for index.html now and then (on load, every 30 minutes and when the
// page is shown again).  If it loads a newer app.js?v=N than this one, a bar at the top says so,
// with a Reload button.  Nothing is shown when this copy's version is unknown (no ?v=).
const VERSION_CHECK_MS = 30 * 60 * 1000;
let versionNoticeShown = false;

async function checkForNewVersion() {
  const mine = Number(APP_VERSION);
  if (versionNoticeShown || !Number.isFinite(mine) || !navigator.onLine) return;
  try {
    const r = await fetch(new URL('index.html', location.href), { cache: 'no-store' });
    if (!r.ok) return;
    const page = await r.text();
    const m = /js\/app\.js\?v=(\d+)/.exec(page);
    const date = /name="published" content="([^"]+)"/.exec(page);   // Its publish date, for the bar.
    if (m && Number(m[1]) > mine) showVersionNotice(date ? date[1] : '');
  } catch { /* Offline or blocked: try again later. */ }
}

function showVersionNotice(date) {
  versionNoticeShown = true;
  const bar = document.createElement('div');
  bar.id = 'versionNotice';
  bar.setAttribute('role', 'status');
  const text = document.createElement('span');
  text.textContent = `A new version of DrawMap${date ? ` (${date})` : ''} is ready.`;
  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Reload';
  reload.title = 'Load the new version now (the map view is kept)';
  reload.onclick = () => { saveLastView(); location.reload(); };
  const later = document.createElement('button');
  later.type = 'button';
  later.textContent = 'Later';
  later.title = 'Hide this; the new version loads the next time DrawMap is opened';
  later.onclick = () => bar.remove();
  bar.append(text, reload, later);
  document.body.append(bar);
}

setTimeout(checkForNewVersion, 5000);
setInterval(checkForNewVersion, VERSION_CHECK_MS);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkForNewVersion(); });
