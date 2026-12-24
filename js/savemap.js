// savemap.js - Tools > Save or Print Map...: the paper sizes, the layout of the page and the PDF file.
// The page itself is drawn by composePage in app.js (the same rules as MainForm.SaveMap.vb in DrawMapPC2).

export const PAGE_DPI = 300;                 // Of the saved and printed page.
export const PAGE_MARGIN_IN = 0.5;
export const SMALLEST_SYMBOLS = 0.7;         // Symbols and labels on the page: at least this much of their full size.
export const PAPERS = [
  { name: 'Letter  8.5 x 11', wide: 8.5, tall: 11 },
  { name: 'Legal  8.5 x 14', wide: 8.5, tall: 14 },
  { name: 'Tabloid  11 x 17', wide: 11, tall: 17 },
];

/** The page's size in inches: o = {paper (index in PAPERS), landscape, ...}. */
export function pageInches(o) {
  const p = PAPERS[o.paper];
  return o.landscape ? { w: p.tall, h: p.wide } : { w: p.wide, h: p.tall };
}

/** The map's frame on the page, in inches {x, y, w, h}: room above for a title and below for the date. */
export function pageMapArea(o) {
  const size = pageInches(o);
  const top = PAGE_MARGIN_IN + (o.title.trim() ? 0.45 : 0);
  const bottom = size.h - PAGE_MARGIN_IN - (o.date ? 0.2 : 0);
  return { x: PAGE_MARGIN_IN, y: top, w: size.w - 2 * PAGE_MARGIN_IN, h: bottom - top };
}

/** The title as a file name; Map when it is blank. */
export function pageFileName(title) {
  const name = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^[ .]+|[ .]+$/g, '');
  return name || 'Map';
}

export function canvasBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The browser could not make the picture.'))), type, quality);
  });
}

/** A one-page PDF file (Blob) with the picture of the page, size inches {w, h}.  No loss: 24-bit color, Flate (a
 *  browser without CompressionStream: JPEG). */
export async function pagePdf(canvas, size) {
  const w = canvas.width, h = canvas.height;
  let packed, filter;
  if (typeof CompressionStream === 'function') {
    const rgba = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const rgb = new Uint8Array(w * h * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
    packed = new Uint8Array(await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
    filter = '/FlateDecode';
  } else {
    packed = new Uint8Array(await (await canvasBlob(canvas, 'image/jpeg', 0.95)).arrayBuffer());
    filter = '/DCTDecode';
  }
  const pts = (inches) => String(Math.round(inches * 7200) / 100);
  const pw = pts(size.w), ph = pts(size.h);
  const draw = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  const parts = [], starts = [];
  let at = 0;
  const put = (x) => { parts.push(x); at += x.length; };          // Text is ASCII: one byte a character.
  const begin = (s) => { starts.push(at); put(`${starts.length} 0 obj\n${s}`); };
  put('%PDF-1.4\n');
  begin('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  begin('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');
  begin(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>\nendobj\n`);
  begin(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream\nendobj\n`);
  begin(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter ${filter} /Length ${packed.length} >>\nstream\n`);
  put(packed);
  put('\nendstream\nendobj\n');
  const xref = at;
  put('xref\n0 6\n0000000000 65535 f \n' + starts.map((p) => `${String(p).padStart(10, '0')} 00000 n \n`).join(''));
  put(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

/** The page printed by the browser: a hidden frame that holds only the picture, at its true size on its own paper size. */
export function printHtml(url, size) {
  return `<!DOCTYPE html><html><head><title>Map</title><style>@page { size: ${size.w}in ${size.h}in; margin: 0; } ` +
    `html, body { margin: 0; padding: 0; } img { display: block; width: ${size.w}in; height: ${size.h - 0.01}in; }</style></head>` +
    `<body><img src="${url}" alt=""></body></html>`;
}
