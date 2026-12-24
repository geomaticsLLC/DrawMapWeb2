// sources.js - access to the folder the user opened.  The files are read by the browser on the
// user's own computer; nothing is uploaded anywhere.
//
// A "folder" object has:   name;  entries() -> [{name, kind: 'file' | 'directory'}];
//                          file(name) -> file descriptor;  dir(name) -> folder
// A file descriptor is something a Web Worker can receive (see openSource in worker.js):
//   {kind: 'file', file: File}          a file chosen by the user
//   {kind: 'http', url, size, hash}     the published sample data (hash: of a big file kept in this browser, see openWhole in worker.js), or the
//                                       local test server (tools/devserver.ps1)

/** A folder opened with showDirectoryPicker (Chrome, Edge, Opera). */
class HandleFolder {
  constructor(handle, path) {
    this.h = handle;
    this.name = handle.name;
    this.path = path || handle.name;
    this.mode = 'folder access';
  }
  async entries() {
    const out = [];
    for await (const [name, h] of this.h.entries()) out.push({ name, kind: h.kind });
    return out;
  }
  async file(name) {
    const fh = await this.h.getFileHandle(name);
    return { kind: 'file', file: await fh.getFile() };
  }
  async dir(name) {
    return new HandleFolder(await this.h.getDirectoryHandle(name), this.path + '/' + name);
  }
}

/** A folder chosen with <input type="file" webkitdirectory> (every browser). */
class ListFolder {
  constructor(name, path, node) {
    this.name = name;
    this.path = path;
    this.mode = 'file list';
    this.node = node;     // {files: Map(name -> File), dirs: Map(name -> node)}
  }
  static fromFileList(fileList) {
    const root = { files: new Map(), dirs: new Map() };
    let rootName = '';
    for (const f of fileList) {
      const parts = (f.webkitRelativePath || f.name).split('/');
      rootName = parts.length > 1 ? parts[0] : rootName;
      let node = root;
      for (let i = 1; i < parts.length - 1; i++) {
        if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { files: new Map(), dirs: new Map() });
        node = node.dirs.get(parts[i]);
      }
      node.files.set(parts[parts.length - 1], f);
    }
    return new ListFolder(rootName || 'folder', rootName || 'folder', root);
  }
  async entries() {
    return [...[...this.node.files.keys()].map((name) => ({ name, kind: 'file' })),
      ...[...this.node.dirs.keys()].map((name) => ({ name, kind: 'directory' }))];
  }
  async file(name) {
    const f = this.node.files.get(name);
    if (!f) throw new Error('File not found: ' + name);
    return { kind: 'file', file: f };
  }
  async dir(name) {
    return new ListFolder(name, this.path + '/' + name, this.node.dirs.get(name));
  }
}

/**
 * A folder read over HTTP: the local test server (tools/devserver.ps1, which lists a folder with
 * "?list"), or the sample data published with this page (data/<name>/, listed in files.json,
 * written by tools/make-manifest.ps1).
 */
export class HttpFolder {
  constructor(base, name, site) {
    this.base = base;
    this.name = name || 'testdata';
    this.path = this.name;
    this.site = !!site;
    this.mode = site ? 'sample data' : 'test server';
    this.listing = null;
  }
  async list() {
    if (!this.listing) {
      const url = this.base + (this.site ? 'files.json' : '?list');
      const r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`Cannot list ${this.base} (${r.status})`);
      this.listing = await r.json();
    }
    return this.listing;
  }
  async entries() {
    return (await this.list()).map((e) => ({ name: e.name, kind: e.kind }));
  }
  async file(name) {
    const e = (await this.list()).find((x) => x.name === name);
    // A files.json entry may give a url: the file is read from there (e.g. the map data of the
    // DrawMap site, so this site keeps only its own DrawMap_LinesAndPoints.txt).
    const url = e && e.url ? new URL(e.url, this.base).href : this.base + encodeURIComponent(name);
    return { kind: 'http', url, size: e ? e.size : 0, hash: (e && e.hash) || '' };
  }
  async dir(name) {
    return new HttpFolder(this.base + encodeURIComponent(name) + '/', name, this.site);
  }
}

/** The sample data set published with the page in data/<name>/ (letters, digits, - and _ only). */
export function sampleFolder(name) {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(`"${name}" is not a sample data name.`);
  return new HttpFolder(new URL(`data/${name}/`, location.href).href, name, true);
}

export const canPickFolder = typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** Ask the user for a folder (folder handle; remembered for the next visit). */
export async function pickFolder() {
  const handle = await window.showDirectoryPicker({ id: 'drawmap-data', mode: 'read' });
  try { await kvSet('folder', handle); } catch { /* Remembering is optional. */ }
  return new HandleFolder(handle);
}

export function folderFromFileList(fileList) {
  return ListFolder.fromFileList(fileList);
}

/** The folder remembered from the last visit: {name, open()} or null. */
export async function storedFolder() {
  if (!canPickFolder) return null;
  let handle;
  try { handle = await kvGet('folder'); } catch { return null; }
  if (!handle) return null;
  return {
    name: handle.name,
    /** True if the browser still allows reading it without asking. */
    async granted() {
      try { return (await handle.queryPermission({ mode: 'read' })) === 'granted'; } catch { return false; }
    },
    /** Must be called from a click (the browser may ask the user to allow it again). */
    async open() {
      let p = await handle.queryPermission({ mode: 'read' });
      if (p !== 'granted') p = await handle.requestPermission({ mode: 'read' });
      if (p !== 'granted') throw new Error('Permission to read the folder was not given.');
      return new HandleFolder(handle);
    },
  };
}

/** Read a small file descriptor as text (UTF-8, or Windows-1252 if it is not valid UTF-8). */
export async function readText(desc) {
  const buf = desc.kind === 'file' ? await desc.file.arrayBuffer() : await (await fetch(desc.url, { cache: 'no-cache' })).arrayBuffer();   // Always the current copy.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/**
 * Find a Shape file named in the configuration and the files beside it.  Only the file name
 * counts: it is looked for in the folder, then its subfolders (breadth first, MAX_DEPTH levels).
 * Returns {folderPath, shp, shx, dbf, prj, cpg, labels, colors} (descriptors; missing ones are null) or null.
 */
const MAX_DEPTH = 3;
const MAX_FOLDERS = 2000;
export async function findShapeFile(root, shapePath, cache) {
  const fileName = shapePath.split(/[\\/]/).pop();
  const stem = fileName.replace(/\.shp$/i, '').toLowerCase();
  let level = [root], scanned = 0;
  for (let depth = 0; depth <= MAX_DEPTH && level.length > 0; depth++) {
    const next = [];
    for (const folder of level) {
      const entries = await cachedEntries(folder, cache);
      const match = entries.find((e) => e.kind === 'file' && e.name.toLowerCase() === fileName.toLowerCase());
      if (match) {
        const companion = async (ext) => {
          const e = entries.find((x) => x.kind === 'file' && x.name.toLowerCase() === stem + ext);
          return e ? folder.file(e.name) : null;
        };
        return {
          folderPath: folder.path,
          shp: await folder.file(match.name),
          shx: await companion('.shx'),
          dbf: await companion('.dbf'),
          prj: await companion('.prj'),
          cpg: await companion('.cpg'),
          labels: await companion('.labels'),   // Names file for LABEL_FIELDS (written by the Windows DrawMap).
          colors: await companion('.colors'),   // Values file for COLOR_FIELD (written by the Windows DrawMap).
        };
      }
      for (const e of entries) {
        if (e.kind === 'directory' && scanned < MAX_FOLDERS) {
          scanned++;
          next.push({ parent: folder, name: e.name });
        }
      }
    }
    level = [];
    for (const n of next) {
      try { level.push(await n.parent.dir(n.name)); } catch { /* Unreadable folder: skip. */ }
    }
  }
  return null;
}

async function cachedEntries(folder, cache) {
  if (!cache) return folder.entries();
  if (!cache.has(folder.path)) cache.set(folder.path, await folder.entries());
  return cache.get(folder.path);
}

// ---- A tiny key/value store in IndexedDB (folder handles can be stored there). ----
function db() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('drawmap', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kvGet(key) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const r = d.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function kvSet(key, value) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(value, key);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
}
