// Photos et fiches demandées par la warehouse (wh:productImages) : disparu une première fois entre la 3.8.40 et la 3.8.42.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { productImages, needsCheck, PAUSE_MS, snapFromProduct } from "../src/lib/wh-photos.js";

const SHEIN = "https://fr.shein.com/Robe-longue-p-12345678.html";
const page = `<title>Robe longue | SHEIN</title><script>{"goods_name":"Robe longue","goods_sn":"sw2401","store_name":"Boutique","salePrice":{"amount":"12.49"},"goods_img":"//img.ltwebstatic.com/images3_spmp/2024/01/01/aa/robe.jpg"}</script>`;
const res = (status, body, url) => ({ status, url, text: async () => body });

test("le service worker répond à wh:productImages", () => {
  assert.match(readFileSync(new URL("../src/background.js", import.meta.url), "utf8"), /"wh:productImages"/);
});

test("photo et fiche lues sans cookies", async () => {
  let opts;
  const r = await productImages([SHEIN], { fetchFn: async (u, o) => { opts = o; return res(200, page, u); } });
  assert.equal(opts.credentials, "omit");
  assert.equal(r.items[0].link, SHEIN);
  assert.equal(r.items[0].img, "https://img.ltwebstatic.com/images3_spmp/2024/01/01/aa/robe.jpg");
  assert.equal(r.items[0].snap.price, 12.49);
  assert.equal(r.items[0].snap.pid, "12345678");
});

test("vérification demandée : le site est laissé tranquille une heure", async () => {
  let n = 0;
  const fetchFn = async (u) => { n++; return res(200, "<html>geetest</html>", "https://fr.shein.com/risk/challenge?x=1"); };
  const urls = [1, 2, 3, 4, 5, 6].map((i) => `https://fr.shein.com/a-p-1234567${i}.html`);
  const r = await productImages(urls, { fetchFn, now: 1000 });
  assert.ok(n <= 3, `${n} lectures`);
  assert.equal(r.pauses.shein, 1000 + PAUSE_MS);
  await productImages(urls, { fetchFn, pauses: r.pauses, now: 2000 });
  assert.ok(n <= 3);
  assert.ok(r.items.every((x) => !x.img));
});

test("seuls les sites des fournisseurs sont lus, 10 liens au plus", async () => {
  let n = 0;
  await productImages(["https://www.vinted.fr/items/1", "http://fr.shein.com/x", "https://evil.com/shein.com/", ...Array.from({ length: 20 }, (_, i) => `https://www.temu.com/fr/a-g-60109951${100 + i}.html`)],
    { fetchFn: async (u) => { n++; assert.match(u, /temu\.com/); return res(404, "", u); } });
  assert.equal(n, 10);
  assert.equal(needsCheck(200, "https://fr.shein.com/Risque-p-1234567.html", "x".repeat(70000)), false);
});

test("fiche déjà ouverte ou analysée : aucune requête ; photo jointe", async () => {
  const p = { title: "Robe", price: 12, currency: "EUR", image: "https://img.ltwebstatic.com/images3_pi/2024/a.jpg", url: SHEIN };
  const r = await productImages([SHEIN], { fetchFn: async () => { throw new Error("interdit"); }, local: async () => p, image: async () => "QUJD" });
  assert.equal(r.items[0].img, p.image);
  assert.equal(r.items[0].b64, "QUJD");
  assert.equal(r.items[0].snap.pid, "12345678");
});

test("article déposé : onglet en arrière-plan seulement si la lecture simple échoue", async () => {
  let opened = 0;
  const open = async () => { opened++; return { title: "Robe", images: ["https://img.ltwebstatic.com/images3_pi/2024/b.jpg"], url: SHEIN }; };
  await productImages([SHEIN], { fetchFn: async (u) => res(200, page, u), open });
  assert.equal(opened, 0);
  const r = await productImages([SHEIN], { fetchFn: async () => res(403, "", SHEIN), open });
  assert.equal(opened, 1);
  assert.match(r.items[0].img, /b\.jpg$/);
  assert.equal(snapFromProduct({ images: ["https://evil.com/x.jpg"] }, SHEIN), null);
});

test("lien de partage : la vraie fiche est reconnue, onglet déjà ouvert utilisé", async () => {
  const real = "https://www.temu.com/fr/article-g-601099512345678.html", share = "https://share.temu.com/AbCdEf";
  const asked = [];
  const local = async (u) => { asked.push(u); return u === real ? { title: "Lampe", image: "https://img.kwcdn.com/product/a.jpg", url: real } : null; };
  const r = await productImages([share], { fetchFn: async () => res(200, "<html></html>", real), local });
  assert.deepEqual(asked, [share, real]);
  assert.equal(r.items[0].link, share);
  assert.equal(r.items[0].img, "https://img.kwcdn.com/product/a.jpg");
});
