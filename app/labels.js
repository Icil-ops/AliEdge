// Bordereaux 10×15 : repérage de l'étiquette sur une page A4 et fabrication du PDF (pur, testé avec node --test).

/** Étiquette 100 × 150 mm à 300 dpi. */
export const LABEL_W = 1181;
export const LABEL_H = 1772;

/**
 * Zone de la page à garder. img = { data (RGBA), width, height }.
 * « auto » : la page est découpée en blocs séparés par des bandes blanches (lignes puis colonnes) ; on garde le bloc
 * qui porte le plus d'encre (codes-barres de l'étiquette), pas le texte d'explication autour.
 */
export function labelZone(img, zone = "auto") {
  const { data, width: W, height: H } = img;
  const box = { top: [0, 0, W, H / 2], bottom: [0, H / 2, W, H / 2], tl: [0, 0, W / 2, H / 2], tr: [W / 2, 0, W / 2, H / 2], page: [0, 0, W, H] }[zone];
  const [x0, y0, w0, h0] = (box || [0, 0, W, H]).map(Math.round);
  const dark = (x, y) => { const i = (y * W + x) * 4; return data[i + 3] > 40 && data[i] + data[i + 1] + data[i + 2] < 600; };
  const step = Math.max(1, Math.round(Math.max(W, H) / 900)); // échantillonnage : rapide même sur une grande page
  const trim = (x, y, w, h) => {
    let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1, ink = 0;
    for (let yy = y; yy < y + h; yy += step) for (let xx = x; xx < x + w; xx += step) if (dark(xx, yy)) { ink++; if (xx < minX) minX = xx; if (xx > maxX) maxX = xx; if (yy < minY) minY = yy; if (yy > maxY) maxY = yy; }
    return maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + step, h: maxY - minY + step, ink };
  };
  const pad = (b) => { const m = Math.round(Math.max(W, H) * 0.006); const x = Math.max(0, b.x - m), y = Math.max(0, b.y - m); return { x, y, w: Math.min(W - x, b.w + 2 * m), h: Math.min(H - y, b.h + 2 * m) }; };
  if (zone !== "auto") return pad(trim(x0, y0, w0, h0) || { x: x0, y: y0, w: w0, h: h0 });
  // Bandes séparées par du blanc (au moins 1,5 % de la page).
  const runs = (len, isInk, gapMin) => {
    const out = []; let start = -1, gap = 0;
    for (let i = 0; i < len; i += step) {
      if (isInk(i)) { if (start < 0) start = i; gap = 0; }
      else if (start >= 0) { gap += step; if (gap >= gapMin) { out.push([start, i - gap + step]); start = -1; gap = 0; } }
    }
    if (start >= 0) out.push([start, len - gap]);
    return out;
  };
  const rowInk = (y) => { for (let x = 0; x < W; x += step) if (dark(x, y)) return true; return false; };
  let best = null;
  for (const [ya, yb] of runs(H, rowInk, Math.round(H * 0.015))) {
    const colInk = (x) => { for (let y = ya; y < yb; y += step) if (dark(x, y)) return true; return false; };
    for (const [xa, xb] of runs(W, colInk, Math.round(W * 0.015))) {
      const b = trim(xa, ya, xb - xa, yb - ya);
      // Une ligne pointillée de découpe ou un petit logo ne sont jamais l'étiquette.
      if (!b || b.w < W * 0.12 || b.h < H * 0.06) continue;
      if (!best || b.ink > best.ink) best = b;
    }
  }
  return pad(best || trim(0, 0, W, H) || { x: 0, y: 0, w: W, h: H });
}

/** PDF d'étiquettes 100 × 150 mm, une image JPEG pleine page par étiquette. Rend un Blob (ou les octets sans Blob). */
export function buildLabelPdf(jpegs) {
  const enc = new TextEncoder();
  const parts = [], offsets = [];
  let len = 0;
  const push = (x) => { const b = typeof x === "string" ? enc.encode(x) : x; parts.push(b); len += b.length; };
  const PW = 283.46, PH = 425.2; // 100 × 150 mm en points
  const n = jpegs.length;
  // Objets : 1 catalogue, 2 pages, puis pour chaque étiquette : page, image, contenu.
  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
  const obj = (id, body) => { offsets[id] = len; push(`${id} 0 obj\n`); for (const b of [].concat(body)) push(b); push("\nendobj\n"); };
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${n} /Kids [${jpegs.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`);
  jpegs.forEach((jpg, i) => {
    const p = 3 + i * 3;
    const { w, h } = jpegSize(jpg);
    obj(p, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /XObject << /Im0 ${p + 1} 0 R >> >> /Contents ${p + 2} 0 R >>`);
    obj(p + 1, [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, "\nendstream"]);
    const content = `q ${PW} 0 0 ${PH} 0 0 cm /Im0 Do Q`;
    obj(p + 2, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  });
  const total = 3 + n * 3;
  const xref = len;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len);
  let o = 0;
  for (const b of parts) { out.set(b, o); o += b.length; }
  return typeof Blob === "function" ? new Blob([out], { type: "application/pdf" }) : out;
}

/** Largeur et hauteur d'un JPEG (segment SOF). */
export function jpegSize(b) {
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + ((b[i + 2] << 8) | b[i + 3]);
  }
  return { w: LABEL_W, h: LABEL_H };
}
