// Photos et fiches des articles pour la warehouse (ivanbara.com/warehouse). Shein, Temu et AliExpress refusent souvent
// leurs fiches aux serveurs : AliEdge les lit depuis le navigateur de l'élève quand la page de la warehouse le demande :
// onglet déjà ouvert ou fiche déjà analysée, sinon lecture sans cookies, sinon (article tout juste déposé) onglet en arrière-plan. Lecture de la fiche : copie de api/_lib/snapshot.mjs (dépôt ivanbara-site), à garder identique.

export const CDN_IMG = /^https:\/\/([a-z0-9-]+\.)*(ltwebstatic\.com|sheincdn\.com|kwcdn\.com|alicdn\.com|aliexpress-media\.com)\//i;
const BAD = /\.svg(\?|$)|\.gif(\?|$)|logo|placeholder|sprite|icon|favicon|badge|banner|visa|master-?card|paypal|klarna|amex|apple-?pay|google-?pay|payment|payicon|card_?type|flag/i;

/** Site, n° d'article et adresse durable de la fiche (sans paramètres de partage). */
export function productRef(url) {
  let u; try { u = new URL(url); } catch { return {}; }
  const h = u.hostname.toLowerCase(), path = decodeURIComponent(u.pathname);
  if (/(^|\.)shein\.(com|fr)$/.test(h)) {
    const pid = (path.match(/-p-(\d{5,})/) || [])[1] || u.searchParams.get('goods_id') || '';
    return { site: 'shein', pid, canonical: pid ? `https://fr.shein.com/article-p-${pid}.html` : '' };
  }
  if (/(^|\.)temu\.com$/.test(h)) {
    const pid = (path.match(/-g-(\d{6,})/) || [])[1] || u.searchParams.get('goods_id') || '';
    return { site: 'temu', pid, canonical: pid ? `https://www.temu.com/fr/article-g-${pid}.html` : '' };
  }
  if (/(^|\.)aliexpress\.(com|fr|us)$/.test(h)) {
    const pid = (path.match(/\/item\/(\d{6,})/) || [])[1] || '';
    return { site: 'aliexpress', pid, canonical: pid ? `https://fr.aliexpress.com/item/${pid}.html` : '' };
  }
  return { site: 'autre', pid: '', canonical: '' };
}

const unesc = (s) => String(s || '').replace(/\\u002F/gi, '/').replace(/\\u0026/gi, '&').replace(/\\\//g, '/').replace(/&amp;/g, '&')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\\"/g, '"').trim();
export function cleanImg(raw) {
  let s = unesc(raw);
  if (s.startsWith('//')) s = 'https:' + s;
  if (!CDN_IMG.test(s) || BAD.test(s)) return '';
  if (/ltwebstatic|sheincdn/.test(s) && !/(^|[\/_])(pi|spmp)([\/_]|$)|goods/i.test(s)) return '';
  return s.split('#')[0];
}
const first = (html, res) => { for (const re of res) { const m = html.match(re); if (m && m[1]) return unesc(m[1]); } return ''; };

/** Tout ce qu'on peut garder d'une fiche : titre, prix, boutique, référence, photos (8 max). */
export function snapFromHtml(html, finalUrl) {
  const ref = productRef(finalUrl);
  const images = [];
  const add = (u) => { const c = cleanImg(u); if (c && !images.includes(c) && images.length < 8) images.push(c); };
  try { const p = new URL(finalUrl).searchParams; add(p.get('thumb_url')); add(p.get('top_gallery_url')); } catch {}
  const imgRes = [/"(?:origin_image|original_img|goods_img|main_image|hdThumbUrl|thumbUrl|imgUrl)"\s*:\s*"([^"]+)"/gi,
    /"imagePathList"\s*:\s*\[([^\]]+)\]/gi, /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/gi];
  for (const re of imgRes) for (const m of html.matchAll(re)) {
    if (m[1].includes('","') || m[1].startsWith('"')) for (const x of m[1].matchAll(/"([^"]+)"/g)) add(x[1]); else add(m[1]);
  }
  let title = first(html, [/"goods_name"\s*:\s*"([^"]{3,400})"/i, /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{3,400})["']/i,
    /"subject"\s*:\s*"([^"]{3,400})"/i, /<title>([^<]{3,400})<\/title>/i]);
  title = title.replace(/\s*[|\-–]\s*(SHEIN|Temu|AliExpress).*$/i, '').trim();
  const priceRaw = first(html, [/"salePrice"\s*:\s*\{[^}]*?"amount"\s*:\s*"?([\d.]+)/i, /<meta[^>]+property=["']product:price:amount["'][^>]+content=["']([\d.,]+)["']/i,
    /"price"\s*:\s*"?([\d]+[.,]\d{2})"?/i]);
  const price = priceRaw ? Number(priceRaw.replace(',', '.')) : null;
  const currency = first(html, [/"currency"\s*:\s*"([A-Z]{3})"/, /product:price:currency["'][^>]+content=["']([A-Z]{3})/]) || (price ? 'EUR' : '');
  const store = first(html, [/"store_name"\s*:\s*"([^"]{1,120})"/i, /"storeName"\s*:\s*"([^"]{1,120})"/i, /"mallName"\s*:\s*"([^"]{1,120})"/i]);
  const sku = first(html, [/"goods_sn"\s*:\s*"([A-Za-z0-9-]{3,60})"/i]);
  return { ...ref, sku, title: title || '', price: Number.isFinite(price) && price > 0 && price < 10000 ? price : null, currency, store, images };
}

// ───────────────────────── Lecture depuis le navigateur

const SUPPLIER = /^https:\/\/([a-z0-9-]+\.)*(shein\.(com|fr)|temu\.com|aliexpress\.(com|fr|us))\//i;
const CHECK_URL = /\/(risk|challenge|captcha|punish|verify|verification)([\/?.]|$)|bgn_verification|_____tmd_____/i;
const CHECK_HTML = /geetest|x5secdata|punish-component|"captchaType"|bgn_verification|risk\/challenge/i;
export const PAUSE_MS = 3600_000;

/** Le site demande-t-il une vérification ? (page courte ou adresse de contrôle) On s'arrête, on ne la contourne jamais. */
export function needsCheck(status, finalUrl, html) {
  if (status === 403 || status === 429) return true;
  let path = ""; try { const u = new URL(finalUrl); path = u.pathname + u.search; } catch { /* adresse illisible */ }
  return CHECK_URL.test(path) || (String(html || "").length < 60_000 && CHECK_HTML.test(String(html || "")));
}

/** Photo choisie par la fiche ouverte ou l'historique : seulement les sites d'images des fournisseurs. */
export function snapFromProduct(p, link) {
  const images = [...new Set((p?.images || []).concat(p?.image || []).map(cleanImg).filter(Boolean))].slice(0, 8);
  if (!images.length) return null;
  const price = Number(p.price);
  return { ...productRef(p.url || link), title: String(p.title || "").slice(0, 300), price: Number.isFinite(price) && price > 0 && price < 10000 ? price : null, currency: p.currency || (price ? "EUR" : ""), store: "", images };
}

async function readOne(link, fetchFn, local, open) {
  // 1. Fiche déjà ouverte dans un onglet, ou déjà analysée avec AliEdge : aucune requête.
  const known = local ? snapFromProduct(await local(link).catch(() => null), link) : null;
  if (known) return { link, img: known.images[0], snap: known };
  // 2. Lecture simple, sans cookies.
  const { final, ...r } = await readPage(link, fetchFn).catch(() => ({ link }));
  if (r.img) return r;
  // Lien de partage (share.temu.com…) : on connaît maintenant la vraie fiche, peut-être déjà ouverte.
  const real = final && final !== link && productRef(final).pid ? final : link;
  const seen = (local && real !== link && snapFromProduct(await local(real).catch(() => null), real))
    // 3. Article qui vient d'être déposé : la fiche s'ouvre dans un onglet en arrière-plan, puis se referme.
    || (open ? snapFromProduct(await open(real).catch(() => null), real) : null);
  return seen ? { link, img: seen.images[0], snap: seen } : r;
}

async function readPage(link, fetchFn) {
  const r = await fetchFn(link, { credentials: "omit", redirect: "follow", headers: { Accept: "text/html,application/xhtml+xml" }, signal: AbortSignal.timeout(6_000) });
  const finalUrl = r.url || link;
  if (!SUPPLIER.test(finalUrl)) return { link };
  const html = r.status === 200 ? (await r.text()).slice(0, 4_000_000) : "";
  if (needsCheck(r.status, finalUrl, html)) return { link, final: finalUrl, check: productRef(link).site };
  if (!html) return { link, final: finalUrl };
  const snap = snapFromHtml(html, finalUrl);
  // Sans photo ni n° d'article, ce n'est pas une fiche (accueil, article supprimé) : rien à garder.
  if (!snap.images.length && !snap.pid) return { link, final: finalUrl };
  return { link, final: finalUrl, img: snap.images[0] || "", ...(snap.images.length ? { snap } : {}) };
}

/**
 * 10 liens au plus par appel, trois à la fois. Un site qui demande une vérification est laissé tranquille 1 h
 * (pauses : { site: heure de reprise }, gardées par l'appelant).
 */
export async function productImages(urls, { pauses = {}, fetchFn = fetch, now = Date.now(), local = null, open = null, image = null } = {}) {
  const list = [...new Set((Array.isArray(urls) ? urls : []).map((u) => String(u || "").trim()).filter((u) => u.length <= 2000 && SUPPLIER.test(u)))].slice(0, 10);
  const next = Object.fromEntries(Object.entries(pauses || {}).filter(([, t]) => t > now));
  const out = [];
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const link = list[i++];
      const paused = !!next[productRef(link).site];
      const r = await readOne(link, paused ? async () => { throw new Error("pause"); } : fetchFn, local, open).catch(() => ({ link }));
      if (r.check) next[r.check] = now + PAUSE_MS;
      const { check: _c, ...item } = r;
      // La photo elle-même est téléchargée ici, dans le navigateur (si le site d'images l'autorise) ; sinon la warehouse la prend à son adresse.
      if (item.img && image) { const b64 = await image(item.img).catch(() => ""); if (b64) item.b64 = b64; }
      out.push(item);
    }
  };
  await Promise.all([worker(), worker(), worker()]); // la page attend 25 s au plus
  return { items: out, pauses: next };
}

/** Photo réduite à 900 px (JPEG), en base64, pour la warehouse. "" si le site d'images refuse. */
export async function localImage(url, fetchFn = fetch) {
  const r = await fetchFn(url, { credentials: "omit", signal: AbortSignal.timeout(6_000) });
  if (!r.ok) return "";
  const blob = await r.blob();
  if (!/^image\//.test(blob.type) || blob.size > 12_000_000) return "";
  const bmp = await createImageBitmap(blob);
  if (Math.min(bmp.width, bmp.height) < 200) { bmp.close(); return ""; }
  const k = Math.min(1, 900 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); // fond blanc pour les PNG transparents
  g.drawImage(bmp, 0, 0, c.width, c.height); bmp.close();
  const bytes = new Uint8Array(await (await c.convertToBlob({ type: "image/jpeg", quality: 0.82 })).arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}
