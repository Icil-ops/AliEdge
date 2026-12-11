import test from "node:test";
import assert from "node:assert/strict";
import { labelZone, buildLabelPdf, jpegSize } from "../app/labels.js";
import { salesStats, lotStats, saleProfit } from "../app/gestion.js";
import { priceForChannel } from "../src/lib/pricing.js";

// Page A4 simulée : étiquette dense (code-barres) en haut à gauche, texte léger en bas.
function page(W = 600, H = 850) {
  const data = new Uint8ClampedArray(W * H * 4).fill(255);
  const ink = (x0, y0, w, h, every = 1) => { for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x += every) { const i = (y * W + x) * 4; data[i] = data[i + 1] = data[i + 2] = 0; } };
  ink(30, 40, 260, 380, 2);            // étiquette
  for (let y = 560; y < 800; y += 20) ink(40, y, 500, 2); // lignes de texte d'explication
  for (let x = 0; x < W; x += 12) ink(x, 480, 6, 1);      // pointillés de découpe
  return { data, width: W, height: H };
}

test("bordereau : l'étiquette est repérée seule", () => {
  const z = labelZone(page());
  assert.ok(z.x <= 30 && z.x >= 20, `x=${z.x}`);
  assert.ok(z.y <= 40 && z.y >= 30, `y=${z.y}`);
  assert.ok(z.w >= 255 && z.w < 300, `w=${z.w}`);
  assert.ok(z.h >= 375 && z.h < 420, `h=${z.h}`);
});

test("bordereau : zone imposée (bas de page)", () => {
  const z = labelZone(page(), "bottom");
  assert.ok(z.y >= 470 && z.w > 450);
});

test("PDF 10×15 valide", () => {
  const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0x06, 0xec, 0x04, 0x9d, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]);
  assert.deepEqual(jpegSize(jpg), { w: 1181, h: 1772 });
  const blob = buildLabelPdf([jpg, jpg]);
  assert.ok(blob instanceof Blob);
  return blob.arrayBuffer().then((b) => {
    const s = Buffer.from(b).toString("latin1");
    assert.match(s, /\/Count 2/);
    assert.match(s, /\/MediaBox \[0 0 283.46 425.2\]/);
    const xref = Number(s.match(/startxref\n(\d+)/)[1]);
    assert.equal(s.slice(xref, xref + 4), "xref");
    const off = Number(s.match(/xref\n0 \d+\n0000000000 65535 f \n(\d{10})/)[1]);
    assert.equal(s.slice(off, off + 7), "1 0 obj");
  });
});

test("ventes, marges et lots", () => {
  const sales = [
    { price: 20, fees: 1, shipping: 0, cost: 6, lot: "A", platform: "vinted" },
    { price: 30, fees: 0, shipping: 3, cost: 8, lot: "A", platform: "ebay" },
  ];
  assert.equal(saleProfit(sales[0]), 13);
  const s = salesStats(sales);
  assert.deepEqual([s.n, s.ca, s.profit, s.basket, s.margin], [2, 50, 32, 25, 64]);
  const [a] = lotStats([{ lot: "A", qty: 3, unit_cost: 7 }], sales);
  assert.deepEqual([a.invested, a.ca, a.profit, a.roi, a.left], [35, 50, 32, 228.6, 3]);
});

test("prix par site", () => {
  assert.equal(priceForChannel(20, { pct: 8, add: 2 }), 23.6);
  assert.equal(priceForChannel(19.99, null), 19.99);
  assert.equal(priceForChannel(5, { pct: -50, add: -10 }), 1);
});
