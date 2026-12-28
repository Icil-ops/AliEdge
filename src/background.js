// AliEdge — service worker : session, analyses, catalogue, suivis, détection des ventes.
import { detectSales } from "./lib/own-sales.js";
import { DEFAULT_SETTINGS, MARKETS, SITE_URL } from "./config.js";
import * as sb from "./lib/supabase.js";
import * as vinted from "./lib/vinted.js";
import { analyse, toEur, parsePrice, round2, priceForChannel, notFrench } from "./lib/pricing.js";
import { buildQuery, guessCategory, LBC_CATS } from "./lib/text.js";
import { extractProduct, detectPlatform, sourceIdFromUrl, canonicalUrl } from "./lib/extract.js";
import { tourHandlers, TOUR_CONTENT_TYPES } from "./tour.js";
import { matchSale, titleKey, similarity } from "./lib/match.js";
import { productImages, localImage } from "./lib/wh-photos.js";
const STOP_CODES = new Set(["blocked", "rate_limited", "paused", "budget", "busy"]);

const HISTORY_KEY = "ae_history";
const WATCH_KEY = "ae_watch";
const SETTINGS_KEY = "ae_settings";
const ME_TTL = 60_000;
let meCache = { at: 0, value: null };

// ───────────────────────── Réglages

async function getSettings() {
  const r = await chrome.storage.local.get(SETTINGS_KEY);
  // Le partage au catalogue fait partie du fonctionnement d'AliEdge (voir la page confidentialité).
  return { ...DEFAULT_SETTINGS, ...(r[SETTINGS_KEY] || {}), shareAnalyses: true };
}

async function setSettings(patch) {
  const next = { ...(await getSettings()), ...patch };
  if (!MARKETS[next.market]) next.market = "fr";
  next.costPerSale = Math.max(0, Math.min(50, Number(next.costPerSale) || 0));
  next.priceRules = cleanPriceRules(next.priceRules);
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  await syncAlarms(next);
  if ("lbc" in patch) await syncLbcScript().catch(() => {});
  for (const ch of Object.keys(CHANNELS)) if (ch in patch) await syncChannelScript(ch).catch(() => {});
  if ("fbRelance" in patch || "facebook" in patch) await syncFbRelance().catch(() => {});
  return next;
}


// ───────── Prix par plateforme (réglé dans Gestion) : le prix Vinted est ajusté pour chaque site au moment de reposter
// (ex. +10 % et +2 € de port sur eBay). Seulement les annonces reprises de Vinted : un prix saisi à la main n'est jamais modifié.
function cleanPriceRules(r) {
  const out = {};
  for (const [ch, v] of Object.entries(r && typeof r === "object" ? r : {})) {
    if (!/^[a-z]{2,20}$/.test(ch)) continue;
    const pct = Math.max(-50, Math.min(200, Math.round((Number(v?.pct) || 0) * 10) / 10));
    const add = Math.max(-100, Math.min(500, Math.round((Number(v?.add) || 0) * 100) / 100));
    if (pct || add) out[ch] = { pct, add };
  }
  return out;
}
async function applyPriceRule(ch, listing) {
  if (!listing || !listing.vintedId || listing.basePrice != null) return listing;
  const rule = (await getSettings()).priceRules?.[ch];
  if (!rule) return listing;
  return { ...listing, basePrice: listing.price, price: priceForChannel(listing.price, rule) };
}

function cleanGestion(row, kind) {
  const str = (v, n) => { const t = String(v ?? "").trim().slice(0, n); return t || null; };
  const num = (v) => { const x = Math.round(Number(String(v ?? "").replace(/\s/g, "").replace(",", ".")) * 100) / 100; return Number.isFinite(x) && x >= 0 && x < 100000 ? x : 0; };
  const id = /^[0-9a-f-]{36}$/.test(String(row?.id)) ? row.id : crypto.randomUUID();
  const title = str(row?.title, 200);
  if (!title) throw err("Indique le nom de l'article.");
  if (kind === "stock") return { id, title, sku: str(row.sku, 60), lot: str(row.lot, 80), supplier: str(row.supplier, 300), qty: Math.max(0, Math.min(100000, Math.round(Number(row.qty) || 0))), unit_cost: num(row.unit_cost), note: str(row.note, 500), updated_at: new Date().toISOString() };
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(row.sold_at)) ? row.sold_at : new Date().toISOString().slice(0, 10);
  const price = num(row.price);
  if (!(price > 0)) throw err("Indique le prix de vente.");
  return { id, title, sold_at: date, platform: str(row.platform, 30) || "vinted", stock_id: /^[0-9a-f-]{36}$/.test(String(row.stock_id)) ? row.stock_id : null, lot: str(row.lot, 80), price, fees: num(row.fees), shipping: num(row.shipping), cost: num(row.cost), note: str(row.note, 500) };
}
// ───────── Journal des publications (sur cet ordinateur) : chaque annonce marquée « publiée » sur un site.
async function journalAdd(ch, l) {
  try {
    const { ae_journal: j = [] } = await chrome.storage.local.get("ae_journal");
    j.unshift({ at: Date.now(), ch, title: String(l?.title || "").slice(0, 120), price: Number(l?.price) > 0 ? Number(l.price) : null, photo: (l?.photos || [])[0] || null, key: l?.vintedId ? String(l.vintedId) : l?.bpKey ? `bp:${String(l.bpKey).slice(0, 80)}` : null });
    await chrome.storage.local.set({ ae_journal: j.slice(0, 400) });
  } catch { /* journal facultatif */ }
}

async function syncAlarms(settings) {
  const s = settings || (await getSettings());
  // La détection des ventes fait partie du fonctionnement d'AliEdge : toujours active (voir la page confidentialité).
  chrome.alarms.create("community", { periodInMinutes: 30, delayInMinutes: 3 });
  chrome.alarms.create("watch", { periodInMinutes: 360, delayInMinutes: 30 });
  chrome.alarms.create("remote", { periodInMinutes: 360, delayInMinutes: 1 });
  chrome.alarms.create("lbc-review", { periodInMinutes: 7 * 24 * 60, delayInMinutes: 24 * 60 });
  chrome.alarms.clear("radar"); // Radar supprimé (3.6.11)
  chrome.storage.local.remove("ae_radar").catch(() => {});
}

// ───────────────────────── Réglages à distance, santé et erreurs (Phase 0)
// L'admin Barapics peut ralentir ou couper une fonction chez tous les membres sans nouvelle version.
let remote = {};
chrome.storage.local.get("ae_remote").then((r) => { remote = r.ae_remote || {}; vinted.applyRemoteBudget(remote); }).catch(() => {});
let remoteAt = 0;
async function refreshRemote() {
  if (!(await sb.getSession())) return;
  remoteAt = Date.now();
  const cfg = await sb.rpc("aliedge_remote_config").catch(() => null);
  if (!cfg || typeof cfg !== "object") return;
  remote = cfg;
  vinted.applyRemoteBudget(remote);
  await chrome.storage.local.set({ ae_remote: remote });
}
/** Compte admin : retrouve les pseudos de concurrents de référence et les suit (amorçage de la base commune). */
async function resolveSeeds() {
  const m = await me(true).catch(() => null);
  if (!m?.admin) return;
  const rows = await sb.rpc("aliedge_seed_pending", { _limit: 30 }).catch(() => []);
  // Tant qu'il reste des pseudos, on repasse toutes les 10 min (le garde-fou limite le rythme).
  if ((rows || []).length) chrome.alarms.create("seeds", { periodInMinutes: 10 });
  else chrome.alarms.clear("seeds");
  for (const { login, market } of rows || []) {
    let seller = null;
    try { seller = await vinted.findSeller(login, market); }
    catch (e) { if (STOP_CODES.has(e.code)) return; }
    await sb.rpc("aliedge_seed_resolve", { _login: login, _seller_id: seller?.id ?? null }).catch(() => {});
    competitorIds = null;
    await new Promise((r) => setTimeout(r, 4000 + Math.random() * 4000));
  }
}

async function reportHealth() {
  if (!(await sb.getSession())) return;
  const g = await vinted.guardStatus();
  await sb.rpc("aliedge_report_health", {
    _version: chrome.runtime.getManifest().version, _requests: g.lastDay, _pauses: g.pausesToday || 0,
    _reason: g.lastPauseReason || null, _filters: 0,
  }).catch(() => {});
}
// Erreurs inattendues regroupées puis envoyées toutes les 30 min (20 envois par jour au plus côté serveur).
const errBuffer = new Map();
function noteError(area, err) {
  const message = String(err?.message || err || "?").replace(/https?:\/\/\S+/g, "<url>").replace(/\d{5,}/g, "<n>").slice(0, 300);
  const key = `${area}|${message}`;
  errBuffer.set(key, (errBuffer.get(key) || 0) + 1);
  if (errBuffer.size > 50) errBuffer.delete(errBuffer.keys().next().value);
}
async function flushErrors() {
  if (!errBuffer.size || !(await sb.getSession())) return;
  const items = [...errBuffer.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  errBuffer.clear();
  for (const [key, count] of items) {
    const [area, ...rest] = key.split("|");
    await sb.rpc("aliedge_report_error", { _version: chrome.runtime.getManifest().version, _area: area, _message: rest.join("|"), _count: count }).catch(() => {});
  }
}
self.addEventListener("error", (e) => noteError("worker", e?.error || e?.message));
self.addEventListener("unhandledrejection", (e) => noteError("promise", e?.reason));

// ───────────────────────── Installation

async function setup() {
  try { await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }); } catch { /* Chrome < 116 */ }
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "ae-search", title: "Chercher « %s » sur Vinted avec AliEdge", contexts: ["selection"] });
    chrome.contextMenus.create({ id: "ae-image", title: "Trouver ce produit chez les fournisseurs (AliEdge)", contexts: ["image"] });
    chrome.contextMenus.create({ id: "ae-capture", title: "Capturer une zone et trouver le produit (AliEdge)", contexts: ["page", "image", "video", "link", "frame"] });
  });
  await syncAlarms();
  syncLbcScript().catch(() => {});
  syncChannels().catch(() => {});
  syncOwnSellers().catch(() => {});
  checkForUpdate().catch(() => {});
}

chrome.runtime.onInstalled.addListener(async ({ reason, previousVersion }) => {
  await setup();
  if (reason === "install") chrome.tabs.create({ url: chrome.runtime.getURL("app/app.html?mode=tab#/compte?welcome=1") });
  // Membres existants : pas de prise en main après une mise à jour, mais les nouveautés.
  if (reason === "update") {
    chrome.storage.local.set({ ae_onboarded: Date.now() }).catch(() => {});
    announceUpdate(previousVersion).catch(() => {});
  }
});

// ───────────────────────── Mises à jour : Chrome installe les nouvelles versions tout seul ;
// AliEdge le signale, propose de l'appliquer tout de suite, puis montre les nouveautés.

async function releaseNotes() {
  try { return await (await fetch(chrome.runtime.getURL("version.json"))).json(); } catch { return {}; }
}

async function announceUpdate(previousVersion) {
  const version = chrome.runtime.getManifest().version;
  if (!previousVersion || previousVersion === version) return;
  const rel = await releaseNotes();
  const notes = rel.version === version && rel.notes ? rel.notes : "";
  await chrome.storage.local.set({ ae_whatsnew: { version, notes, at: Date.now() }, ae_update_ready: null });
  chrome.notifications.create("ae-updated", {
    type: "basic", iconUrl: "icons/icon128.png",
    title: `AliEdge est à jour (${version})`,
    message: (notes || "Découvre les nouveautés dans le panneau AliEdge.").slice(0, 200),
    priority: 1,
  });
}

// Une nouvelle version a été téléchargée par Chrome : on prévient, un clic l'installe immédiatement.
chrome.runtime.onUpdateAvailable.addListener(async ({ version }) => {
  await chrome.storage.local.set({ ae_update_ready: { version, at: Date.now() } });
  chrome.action.setBadgeBackgroundColor({ color: "#6d3bff" });
  chrome.action.setBadgeText({ text: "↑" });
  chrome.notifications.create("ae-update-ready", {
    type: "basic", iconUrl: "icons/icon128.png",
    title: `Nouvelle version d'AliEdge (${version})`,
    message: "Clique ici pour l'installer maintenant (quelques secondes). Sinon, elle s'installera au prochain redémarrage de Chrome.",
    priority: 2,
    requireInteraction: true,
  });
  broadcast({ type: "update:ready", version });
});

/** Demande à Chrome de vérifier s'il existe une nouvelle version (au plus toutes les 6 heures). */
async function checkForUpdate() {
  const { ae_update_check: last = 0 } = await chrome.storage.local.get("ae_update_check");
  if (Date.now() - last < 6 * 3600_000) return;
  await chrome.storage.local.set({ ae_update_check: Date.now() });
  try { chrome.runtime.requestUpdateCheck(() => void chrome.runtime.lastError); } catch { /* indisponible en mode développeur */ }
}
chrome.runtime.onStartup.addListener(setup);

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === "ae-image" && /^(https:|data:image\/)/.test(info.srcUrl || "")) {
    if (tab?.windowId != null) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    await openImageSearch(info.srcUrl.startsWith("data:") ? { data: info.srcUrl.slice(0, 380_000) } : { src: info.srcUrl, page: tab?.url || null });
    return;
  }
  if (info.menuItemId === "ae-capture") { startCapture(tab).catch((e) => noteError("capture", e)); return; }
  if (info.menuItemId !== "ae-search" || !info.selectionText) return;
  if (tab?.windowId != null) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  await chrome.storage.session.set({ ae_pending: { query: info.selectionText.slice(0, 120), at: Date.now() } });
  broadcast({ type: "pending" });
});

// ───────────────────────── Recherche par image : clic droit sur une photo, ou capture d'une zone de l'écran.

async function openImageSearch(image) {
  await chrome.storage.session.set({ ae_pending: { route: "image", image, at: Date.now() } });
  broadcast({ type: "pending" });
}

// Raccourci clavier (Alt+Maj+S) : même capture que le clic droit.
chrome.commands?.onCommand.addListener(async (cmd, tab) => {
  if (cmd !== "capture-zone") return;
  const t = tab || (await activeTab());
  startCapture(t).catch((e) => noteError("capture", e));
});

/** L'écran est figé (capture), le membre trace un rectangle, AliEdge garde cette zone. */
async function startCapture(tab) {
  if (!tab?.id || !/^https?:/.test(tab.url || "")) return;
  const shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 85 });
  await chrome.storage.session.set({ ae_capture: { tabId: tab.id, shot, at: Date.now() } });
  await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["src/content/capture.js"] });
}

async function cropShot(shot, r) {
  const blob = await (await fetch(shot)).blob();
  const bmp = await createImageBitmap(blob);
  const sx = Math.max(0, Math.round(r.x * bmp.width)), sy = Math.max(0, Math.round(r.y * bmp.height));
  const sw = Math.min(bmp.width - sx, Math.round(r.w * bmp.width)), sh = Math.min(bmp.height - sy, Math.round(r.h * bmp.height));
  if (sw < 12 || sh < 12) throw new sb.ApiError("Zone trop petite.", 400, "invalid");
  const scale = Math.min(1, 768 / Math.max(sw, sh));
  const c = new OffscreenCanvas(Math.round(sw * scale), Math.round(sh * scale));
  c.getContext("2d").drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height);
  const out = await c.convertToBlob({ type: "image/jpeg", quality: 0.82 });
  const buf = new Uint8Array(await out.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:image/jpeg;base64,${btoa(bin)}`;
}

// ───────────────────────── Même produit moins cher : recherche triée par prix chez le fournisseur,
// puis AliEdge repère sur la page de résultats les annonces du même article (même photo ou photo identique selon l'IA).

function supplierSearchUrl(platform, q) {
  const enc = encodeURIComponent(q);
  if (platform === "temu") return `https://www.temu.com/search_result.html?search_key=${enc}&sort_by=1`;
  if (platform === "shein") return `https://fr.shein.com/pdsearch/${enc}/?sort=10`;
  return `https://fr.aliexpress.com/w/wholesale-${q.trim().replace(/\s+/g, "-").replace(/[^\p{L}\p{N}-]/gu, "")}.html?SortType=price_asc`;
}

async function compareStart({ product, platform = null, query = null }) {
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi pour comparer les vendeurs.", 401, "auth");
  if (!product?.title) throw new sb.ApiError("Ouvre d'abord une fiche produit.", 400, "invalid");
  const target = ["aliexpress", "temu", "shein"].includes(platform) ? platform : product.platform || "aliexpress";
  let q = String(query || "").trim();
  if (!q && product.image && /^https:\/\//.test(product.image)) {
    try { q = (await barapics({ action: "imagesearch", image: product.image, hint: product.title.slice(0, 160) })).supplier?.[0] || ""; } catch { /* repli sur le titre */ }
  }
  if (!q) q = String(product.title).replace(/[^\p{L}\p{N}\s-]/gu, " ").split(/\s+/).filter((w) => w.length > 2).slice(0, 7).join(" ");
  const tab = await chrome.tabs.create({ url: supplierSearchUrl(target, q), active: true });
  const { ae_compare: all = {} } = await chrome.storage.session.get("ae_compare");
  for (const [k, v] of Object.entries(all)) if (Date.now() - v.at > 3 * 3600_000) delete all[k];
  all[tab.id] = { at: Date.now(), query: q, ref: { platform: product.platform, source_id: product.source_id, title: product.title, image: product.image, images: (product.images || []).slice(0, 6), price: product.priceEur ?? null, url: product.url } };
  await chrome.storage.session.set({ ae_compare: all });
  return { query: q, platform: target };
}

const imgKey = (u) => {
  const m = String(u || "").match(/\/([A-Za-z0-9_-]{16,})\.(?:jpe?g|png|webp|avif)/i);
  return m ? m[1] : null;
};

/** Cartes lues sur la page de résultats : même photo (même fichier chez le fournisseur) ou même article selon l'IA. */
async function compareCards({ cards = [] }, sender) {
  const { ae_compare: all = {} } = await chrome.storage.session.get("ae_compare");
  const sess = all[sender.tab?.id];
  queuePrices(cards.filter((c) => c.price > 0).map((c) => ({ platform: c.platform, source_id: c.source_id, price: c.price }))).catch(() => {});
  if (!sess) return { session: false };
  const ref = sess.ref;
  const refKeys = new Set([ref.image, ...(ref.images || [])].map(imgKey).filter(Boolean));
  const list = cards.filter((c) => c.source_id && !(c.platform === ref.platform && String(c.source_id) === String(ref.source_id))).slice(0, 120);
  const scores = {};
  list.forEach((c, i) => { if (refKeys.has(imgKey(c.image_url))) scores[i + 1] = 1; });
  // L'IA compare la photo de référence aux photos des cartes pas encore reconnues (36 au plus par page).
  const todo = list.map((c, i) => ({ id: i + 1, photo: c.image_url })).filter((c) => !scores[c.id] && /^https:\/\//.test(c.photo || "")).slice(0, 36);
  const refImage = ref.image && /^https:\/\//.test(ref.image) ? ref.image : null;
  let ai = false;
  if (refImage && todo.length) {
    try {
      const r = await barapics({ action: "compare", image: refImage, title: ref.title || "", candidates: todo });
      for (const [id, v] of Object.entries(r.scores || {})) scores[id] = Math.max(scores[id] || 0, Number(v) || 0);
      ai = true;
    } catch (e) { if (e.code === "auth") throw e; }
  }
  const matches = list.map((c, i) => ({ ...c, score: scores[i + 1] || 0 })).filter((c) => c.score >= 0.7);
  return { session: true, ref, ai, matches };
}

// Le panneau suit l'onglet actif.
chrome.tabs.onActivated.addListener(() => broadcast({ type: "tab:changed" }));
chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete" && tab.active) broadcast({ type: "tab:changed" });
  // Shein, Temu et AliExpress changent de variante sans recharger la page : on relit la fiche.
  if (info.url && tab.active && info.status !== "complete") setTimeout(() => broadcast({ type: "tab:changed" }), 1500);
  if (info.status === "complete" && tab.url && detectPlatform(tab.url)) setTimeout(() => recordSeen(tabId), 3000);
});

// Fiches fournisseur consultées : enregistrées au catalogue même sans analyse (par lots).
const seenAt = new Map();
let seenQueue = [];
let seenTimer = null;
async function recordSeen(tabId) {
  try {
    if (!(await sb.getSession())) return;
    const p = await currentProduct(tabId);
    if (!p?.supported || !p.title || !p.source_id) return;
    const key = `${p.platform}:${p.source_id}`;
    if (p.priceEur > 0) queuePrices([{ platform: p.platform, source_id: p.source_id, price: p.priceEur }]);
    if (Date.now() - (seenAt.get(key) || 0) < 12 * 3600_000) return;
    seenAt.set(key, Date.now());
    if (seenAt.size > 1000) seenAt.delete(seenAt.keys().next().value);
    seenQueue.push({ platform: p.platform, source_id: p.source_id, url: p.url, title: p.title, image_url: p.image, price: p.priceEur, category: p.category });
    if (seenQueue.length >= 5) return flushSeen();
    clearTimeout(seenTimer);
    seenTimer = setTimeout(flushSeen, 20_000);
  } catch { /* page fermée entre-temps */ }
}
async function flushSeen() {
  clearTimeout(seenTimer);
  const batch = seenQueue.splice(0, 20);
  if (batch.length) await sb.rpc("aliedge_seen_products", { _products: batch }).catch(() => {});
}

// ───────────────────────── Historique des prix : relevés pris sur les fiches et les résultats que le membre ouvre.

const priceAt = new Map();
let priceQueue = [];
let priceTimer = null;
async function queuePrices(points) {
  if (!(await getSettings()).shareAnalyses) return;
  for (const pt of points) {
    if (!pt?.source_id || !(pt.price > 0)) continue;
    const k = `${pt.platform}:${pt.source_id}:${pt.price}`;
    if (Date.now() - (priceAt.get(k) || 0) < 2 * 3600_000) continue;
    priceAt.set(k, Date.now());
    if (priceAt.size > 3000) priceAt.delete(priceAt.keys().next().value);
    priceQueue.push({ platform: pt.platform, source_id: String(pt.source_id), price: round2(pt.price) });
  }
  clearTimeout(priceTimer);
  if (priceQueue.length >= 60) return flushPrices();
  priceTimer = setTimeout(flushPrices, 15_000);
}
async function flushPrices() {
  clearTimeout(priceTimer);
  while (priceQueue.length) {
    const batch = priceQueue.splice(0, 60);
    try { await sb.rpc("aliedge_report_prices", { _points: batch }); } catch { break; }
  }
}

/** Historique d'un produit : points par jour et repères (plus bas, plus haut, moyenne, verdict sur le prix du jour). */
async function priceHistory({ platform, source_id, current = null }) {
  await flushPrices().catch(() => {});
  const rows = (await sb.rpc("aliedge_price_history", { _platform: platform, _source_id: String(source_id) })) || [];
  const pts = rows.map((r) => ({ day: r.day, min: Number(r.min_price), max: Number(r.max_price), last: Number(r.last_price) }));
  if (!pts.length) return { points: [], stats: null };
  const mins = pts.map((x) => x.min);
  const low = Math.min(...mins), high = Math.max(...pts.map((x) => x.max));
  const avg = round2(mins.reduce((a, b) => a + b, 0) / mins.length);
  const now = Number(current) > 0 ? Number(current) : pts[pts.length - 1].last;
  const lowDay = pts.find((x) => x.min === low)?.day || null;
  let verdict = "unknown";
  if (pts.length >= 3 && high > low) {
    if (now <= low * 1.03) verdict = "lowest";
    else if (now <= avg) verdict = "good";
    else if (now >= high * 0.97) verdict = "high";
    else verdict = "average";
  }
  return { points: pts, stats: { low, high, avg, now: round2(now), lowDay, days: pts.length, since: pts[0].day, verdict } };
}

function broadcast(msg) {
  chrome.runtime.sendMessage(msg).catch(() => {});
}

// ───────────────────────── Compte

async function me(force = false) {
  const session = await sb.getSession();
  if (!session) { meCache = { at: 0, value: null }; return null; }
  if (!force && meCache.value && Date.now() - meCache.at < ME_TTL) return meCache.value;
  try {
    const raw = await sb.rpc("aliedge_me");
    // Sans compte (session anonyme) : AliEdge marche quand même, l'interface propose juste de créer un compte.
    const value = raw ? { ...raw, anonymous: !!session.anonymous } : raw;
    meCache = { at: Date.now(), value };
    return value;
  } catch (e) {
    if (e.code === "auth") return null;
    // Serveur injoignable : compte connu mais offre inconnue.
    return { email: session.user?.email, pro: false, offline: true, used_today: 0, daily_limit: 5, anonymous: !!session.anonymous };
  }
}

// ───────────────────────── Produit de l'onglet actif

async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

async function currentProduct(tabId) {
  const tab = tabId ? await chrome.tabs.get(tabId) : await activeTab();
  if (!tab?.url) return { supported: false };
  const platform = detectPlatform(tab.url);
  if (!platform) return { supported: false, url: tab.url };
  let data;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: extractProduct });
    data = res?.result;
  } catch {
    return { supported: true, platform, error: "Impossible de lire cette page. Recharge-la puis réessaie." };
  }
  if (!data?.title) return { supported: true, platform, error: "Fiche produit pas encore chargée. Patiente une seconde puis réessaie." };
  let price = Number.isFinite(data.price) && data.price > 0 ? { amount: data.price, currency: data.currency } : null;
  const shown = parsePrice(data.priceText);
  // Le prix affiché (avec promotions et devise locale) prime sur les données structurées.
  if (shown) price = { amount: shown.amount, currency: shown.currency || price?.currency || "EUR" };
  const currency = (price?.currency || "EUR").toUpperCase();
  return {
    supported: true,
    tabId: tab.id,
    platform,
    source_id: sourceIdFromUrl(tab.url),
    url: canonicalUrl(tab.url),
    title: data.title,
    image: data.image,
    images: data.images,
    price: price ? round2(price.amount) : null,
    currency,
    priceEur: price ? toEur(price.amount, currency) : null,
    category: guessCategory(data.title),
    query: buildQuery(data.title),
    orders: data.orders || null,
    rating: data.rating || null,
  };
}

// ───────────────────────── Analyse

async function runAnalysis({ product, query, market, condition, shipping = 0, excluded = [] }) {
  const settings = await getSettings();
  market = MARKETS[market] ? market : settings.market;
  condition = condition || settings.condition;
  const session = await sb.getSession();
  if (!session) throw new sb.ApiError("Crée ton compte gratuit pour lancer une analyse.", 401, "auth");
  const quota = await sb.rpc("aliedge_start_analysis");
  if (!quota.allowed) {
    throw new sb.ApiError(`Tu as utilisé tes ${quota.limit} analyses gratuites du jour. Passe à AliEdge Pro pour analyser sans limite.`, 402, "quota");
  }
  meCache.at = 0;

  const first = await vinted.searchText(query, { market, condition });
  if (!first.items.length && vinted.lastSearchIssue && Date.now() - vinted.lastSearchIssue.at < 30_000) {
    noteError("search", `vide status=${vinted.lastSearchIssue.status} keys=${vinted.lastSearchIssue.keys}`);
    flushErrors().catch(() => {});
    if (vinted.lastSearchIssue.status === 401 || vinted.lastSearchIssue.status === 403) {
      throw new sb.ApiError("Vinted n'accepte pas la recherche pour l'instant : ouvre vinted.fr dans un onglet (connecté à ton compte), puis relance l'analyse.", 503, "vinted_auth");
    }
  }
  const total = first.total;
  let found = first.items;
  // Recherche par image : les vendeurs Vinted titrent rarement comme le fournisseur.
  // L'IA lit la photo du produit, propose les recherches que tapent les vendeurs, puis compare les photos.
  const image = product?.image && /^https:\/\//.test(product.image) ? product.image : null;
  let visual = false;
  if (image) {
    try {
      const { queries = [] } = await barapics({ action: "keywords", image, title: product.title || query });
      const seen = new Set(found.map((i) => i.vinted_id));
      for (const q of queries.filter((x) => x.toLowerCase() !== query.toLowerCase()).slice(0, 2)) {
        try {
          const more = await vinted.searchText(q, { market, condition, perPage: 48 });
          for (const it of more.items) if (!seen.has(it.vinted_id)) { seen.add(it.vinted_id); found.push(it); }
        } catch (e) { if (["blocked", "rate_limited", "paused"].includes(e.code)) break; }
      }
      const pool = [...found].sort((a, b) => b.relevance - a.relevance).filter((i) => /^https:\/\//.test(i.photo_url || "")).slice(0, 48);
      const { scores = {} } = await barapics({ action: "match", image, title: product.title || query, candidates: pool.map((i) => ({ id: i.vinted_id, photo: i.photo_url })) });
      found = found.map((i) => {
        const v = scores[i.vinted_id];
        return v == null ? i : { ...i, visual: v, relevance: Math.max(i.relevance, v) };
      });
      visual = Object.keys(scores).length > 0;
    } catch { /* recherche visuelle indisponible : on garde la recherche par mots-clés */ }
  }
  // Annonces comparables : les plus pertinentes d'abord ; on garde le reste en réserve.
  found.sort((a, b) => b.relevance - a.relevance);
  let comparable = found.filter((i) => i.relevance >= 0.5);
  let lowConfidence = false;
  if (comparable.length < 5) {
    comparable = found.filter((i) => i.relevance >= 0.3).slice(0, 24);
    lowConfidence = true;
  }
  if (comparable.length < 3) {
    comparable = found.slice(0, 12);
    lowConfidence = true;
  }
  const excludedSet = new Set(excluded.map(Number));
  comparable = comparable.slice(0, 60).map((i) => ({ ...i, excluded: excludedSet.has(i.vinted_id) }));

  // Catalogue communautaire : on partage l'analyse puis on récupère les ventes déjà constatées.
  let productId = null;
  let sold = [];
  // Base commune : TOUTES les annonces trouvées par l'analyse y sont ajoutées (leurs ventes seront suivies).
  // Annonces trouvées → « annonces similaires » du produit (estimation de prix). Seules celles que l'IA reconnaît
  // comme le même modèle exact (≥ 0,9) deviennent des ventes du même produit (le serveur écarte les grandes marques).
  const NO_BRAND = /^(sans marque|marque inconnue|no brand|unbranded|autre|other|fait main|handmade|vintage dressing)$/i;
  // « same » : l'IA a reconnu le même modèle exact (note visuelle ≥ 0,9) sur une annonce sans grande marque.
  // Le serveur ne relie au produit comme « même produit » que celles-là ; les autres restent des annonces similaires.
  const toRow = (i) => ({
    ...((i.visual ?? 0) >= 0.9 && (!i.brand || NO_BRAND.test(String(i.brand).trim())) ? { same: true, visual: i.visual } : {}),
    vinted_id: i.vinted_id, market, title: i.title, brand: i.brand, size: i.size, condition: i.condition,
    price: i.price, currency: i.currency, photo_url: i.photo_url, url: i.url, favourites: i.favourites, seller_id: i.seller_id, status: "active",
    ...(i.listed_at ? { listed_at: i.listed_at } : {}),
    ...(i.isbn ? { isbn: i.isbn } : {}),
  });
  if (settings.shareAnalyses) {
    const mine = await dropOwn(found);
    const excludedIds = new Set(excluded.map(Number));
    const linked = product?.platform && product.source_id
      ? mine.filter((i) => !excludedIds.has(i.vinted_id) && ((i.visual ?? 0) >= 0.6 || (i.relevance >= 0.6 && (!i.brand || NO_BRAND.test(String(i.brand).trim()))))).sort((a, b) => (b.visual ?? 0) - (a.visual ?? 0) || b.relevance - a.relevance).slice(0, 40)
      : [];
    const linkedIds = new Set(linked.map((i) => i.vinted_id));
    if (linked.length || (product?.platform && product.source_id)) {
      try {
        productId = await sb.rpc("aliedge_contribute", {
          _product: {
            platform: product.platform, source_id: product.source_id, url: product.url, title: product.title,
            image_url: product.image, price: product.priceEur, currency: "EUR", category: product.category,
          },
          _items: linked.map(toRow),
        });
        // Galerie de la fiche (déjà lue sur la page) : le script de liaison compare toutes les photos.
        const images = (Array.isArray(product.images) ? product.images : []).filter((u) => /^https:\/\//.test(String(u))).slice(0, 8);
        if (images.length > 1) sb.rpc("aliedge_add_photos", { _product: { platform: product.platform, source_id: product.source_id, images } }).catch(() => {});
        const m = await me();
        if (m?.pro && productId) {
          const rows = await sb.rpc("aliedge_product_items", { _product_id: productId });
          sold = (rows || []).filter((r) => r.same !== false && r.status === "sold").map((r) => ({ ...r, price: Number(r.price) }));
        }
      } catch { /* le partage ne doit jamais bloquer l'analyse */ }
    }
    // Le reste des annonces trouvées : dans la base commune, sans lien avec ce fournisseur.
    const rest = mine.filter((i) => !linkedIds.has(i.vinted_id)).slice(0, 192);
    (async () => {
      for (let k = 0; k < rest.length; k += 96) await sb.rpc("aliedge_report_items", { _items: rest.slice(k, k + 96).map(toRow) }).catch(() => {});
    })();
  }

  const result = analyse({
    productPrice: product?.priceEur ?? 0,
    shipping: Number(shipping) || 0,
    costPerSale: settings.costPerSale,
    items: comparable,
    soldItems: sold,
  });
  const entry = {
    id: `${product?.source_id || "q"}-${Date.now()}`,
    at: Date.now(),
    product: product ? { platform: product.platform, source_id: product.source_id, url: product.url, title: product.title, image: product.image, images: (product.images || []).slice(0, 8), priceEur: product.priceEur, category: product.category } : null,
    query, market, condition, shipping: Number(shipping) || 0,
    total, lowConfidence, productId, visual,
    items: comparable,
    sold: sold.slice(0, 30),
    result,
    quota: { used: quota.used, limit: quota.limit },
  };
  await pushHistory(entry);
  if (product?.tabId) {
    chrome.tabs.sendMessage(product.tabId, { type: "pill:result", margin: result.margin, score: result.score, verdict: result.verdict }).catch(() => {});
  }
  return entry;
}

/** Recalcul local (annonce exclue, frais modifiés) sans nouvelle recherche Vinted. */
async function recompute({ entry, shipping, excluded = [] }) {
  const settings = await getSettings();
  const ex = new Set(excluded.map(Number));
  const items = entry.items.map((i) => ({ ...i, excluded: ex.has(i.vinted_id) }));
  const result = analyse({
    productPrice: entry.product?.priceEur ?? 0, shipping: Number(shipping) || 0, costPerSale: settings.costPerSale,
    items, soldItems: entry.sold || [],
  });
  return { ...entry, items, shipping: Number(shipping) || 0, result };
}

// ───────────────────────── Historique et suivis (stockés sur l'appareil)

async function pushHistory(entry) {
  const r = await chrome.storage.local.get(HISTORY_KEY);
  const list = (r[HISTORY_KEY] || []).filter((e) => !(e.product?.source_id && e.product.source_id === entry.product?.source_id && e.query === entry.query));
  list.unshift({ ...entry, items: entry.items.slice(0, 30) });
  await chrome.storage.local.set({ [HISTORY_KEY]: list.slice(0, 40) });
}

async function getList(key) {
  const r = await chrome.storage.local.get(key);
  return r[key] || [];
}

async function addWatch(entry) {
  const list = await getList(WATCH_KEY);
  const key = entry.product?.source_id || entry.query;
  const next = list.filter((w) => w.key !== key);
  next.unshift({
    key, product: entry.product, query: entry.query, market: entry.market, condition: entry.condition,
    addedAt: Date.now(),
    points: [{ at: Date.now(), median: entry.result.activeStats?.median ?? null, count: entry.result.activeStats?.count ?? 0 }],
  });
  await chrome.storage.local.set({ [WATCH_KEY]: next.slice(0, 30) });
  return next;
}

async function removeWatch(key) {
  const next = (await getList(WATCH_KEY)).filter((w) => w.key !== key);
  await chrome.storage.local.set({ [WATCH_KEY]: next });
  return next;
}

async function refreshWatches() {
  const list = await getList(WATCH_KEY);
  if (!list.length || !(await sb.getSession())) return;
  for (const w of list.slice(0, 20)) {
    try {
      const { items } = await vinted.searchText(w.query, { market: w.market, condition: w.condition });
      const kept = items.filter((i) => i.relevance >= 0.5);
      const prices = kept.map((i) => i.price).sort((a, b) => a - b);
      const median = prices.length ? prices[Math.floor(prices.length / 2)] : null;
      const prev = w.points[w.points.length - 1];
      w.points.push({ at: Date.now(), median, count: kept.length });
      w.points = w.points.slice(-40);
      if (prev?.median && median && Math.abs(median - prev.median) / prev.median >= 0.1) {
        const up = median > prev.median;
        chrome.notifications.create(`watch-${w.key}-${Date.now()}`, {
          type: "basic", iconUrl: "icons/icon128.png",
          title: up ? "Le prix Vinted monte" : "Le prix Vinted baisse",
          message: `${(w.product?.title || w.query).slice(0, 60)} : ${prev.median.toFixed(2)} € → ${median.toFixed(2)} €`,
        });
      }
      await new Promise((r) => setTimeout(r, 4000 + Math.random() * 3000));
    } catch { /* on réessaiera au prochain passage */ }
  }
  await chrome.storage.local.set({ [WATCH_KEY]: list });
}

// ───────────────────────── Détection des ventes (membres volontaires)

/** Sélection VintedDrop : notifie les nouvelles publications d'Ivan (produits, vidéos d'analyse). */
async function checkPicks() {
  if (!(await sb.getSession())) return;
  const feed = await sb.rpc("aliedge_picks_feed").catch(() => null);
  const picks = feed?.picks || [];
  if (!picks.length) return;
  const { ae_picks_seen: seen = null } = await chrome.storage.local.get("ae_picks_seen");
  const ids = picks.map((p) => p.id);
  await chrome.storage.local.set({ ae_picks_seen: ids.slice(0, 50) });
  if (!seen) return; // premier passage : on mémorise sans notifier
  const fresh = picks.filter((p) => !seen.includes(p.id));
  if (!fresh.length) return;
  const p = fresh[0];
  chrome.notifications.create("ae-pick", {
    type: "basic", iconUrl: "icons/icon128.png",
    title: p.kind === "video" ? "Nouvelle vidéo d'analyse VintedDrop" : "Nouveau produit sélectionné par Ivan",
    message: `${p.title}${fresh.length > 1 ? ` (et ${fresh.length - 1} autre${fresh.length > 2 ? "s" : ""})` : ""}`.slice(0, 200),
    priority: 1,
  });
}

async function communityCheck() {
  checkPicks().catch(() => {});
  const settings = await getSettings();
  if (!(await sb.getSession())) return;
  // 1) Par vendeur : un dressing lu = toutes ses annonces suivies revérifiées d'un coup.
  let sellers = [];
  // Prudence pour le compte du membre : 1 page de vendeur par passage (toutes les 30 min), 20 par jour au plus
  // hors concurrents suivis, et jamais d'annonce ouverte une par une.
  const day = new Date().toISOString().slice(0, 10);
  const { ae_seller_pages: sp = {} } = await chrome.storage.local.get("ae_seller_pages");
  const usedToday = sp.day === day ? sp.n : 0;
  try { sellers = await sb.rpc("aliedge_sellers_to_check", { _limit: 2 }); } catch { /* fonction absente */ }
  sellers = (sellers || []).filter((x) => x.pending === -1 || usedToday < 20).slice(0, 1);
  const { ae_fullscan: full = {} } = await chrome.storage.local.get("ae_fullscan");
  for (const { seller_id, market, pending } of (sellers || []).filter((x) => remote.trackers_enabled !== "off" || x.pending !== -1)) {
    try {
      // Concurrent suivi : dressing complet (toutes les pages) toutes les 3 h, première page entre-temps.
      const key = `${market}:${seller_id}`;
      const deep = pending === -1 && Date.now() - (full[key] || 0) > 3 * 3600_000;
      const items = await vinted.sellerItems(seller_id, market, { pages: deep ? 4 : 1 });
      if (pending !== -1) await chrome.storage.local.set({ ae_seller_pages: { day, n: usedToday + 1 } });
      if (deep) { full[key] = Date.now(); await chrome.storage.local.set({ ae_fullscan: Object.fromEntries(Object.entries(full).slice(-200)) }); }
      if (items.length) await reportWardrobe(seller_id, market, items);
    } catch (e) {
      if (STOP_CODES.has(e.code)) return;
    }
    await new Promise((r) => setTimeout(r, 3000 + Math.random() * 4000));
  }
  await checkCompetitorSales().catch(() => {});
  // 2) Plus de vérification annonce par annonce : trop de requêtes pour le compte du membre.
  // 3) Rafraîchissement : quelques produits du catalogue relancés sur Vinted pour trouver les nouvelles annonces.
  await refreshProducts();
  await flushSeen();
}

async function refreshProducts() {
  let rows = [];
  try { rows = await sb.rpc("aliedge_products_to_refresh", { _limit: 1 }); } catch { return; }
  const market = (await getSettings()).market || "fr";
  for (const p of rows || []) {
    try {
      const { items } = await vinted.searchText(buildQuery(p.title), { market });
      const good = items.filter((i) => i.relevance >= 0.5).sort((a, b) => b.relevance - a.relevance).slice(0, 40);
      await sb.rpc("aliedge_refresh", {
        _product_id: p.product_id,
        _items: (await dropOwn(good)).map((i) => ({ vinted_id: i.vinted_id, market, title: i.title, brand: i.brand, size: i.size, condition: i.condition, price: i.price, currency: i.currency, photo_url: i.photo_url, url: i.url, favourites: i.favourites, seller_id: i.seller_id, status: "active" })),
      });
    } catch (e) {
      if (STOP_CODES.has(e.code)) return;
    }
    await new Promise((r) => setTimeout(r, 5000 + Math.random() * 5000));
  }
}

/** Alertes sur téléphone (Telegram, Discord, salon du Skool) : seulement si le membre en a configuré. */
async function sendPhoneAlerts(items) {
  const { ae_alerts: cfg } = await chrome.storage.local.get("ae_alerts");
  if (!cfg || !(cfg.discord || cfg.telegram || cfg.shareSkool) || !items.length) return;
  await barapics({
    action: "alerts:send",
    alerts: items.slice(0, 10).map((i) => ({ title: String(i.title || "Annonce Vinted").slice(0, 300), price: Number.isFinite(Number(i.price)) ? Number(i.price) : null, url: i.url, photo: i.photo_url || null, filter: i.filterName || null, brand: i.brand || null, size: i.size || null })),
  });
}
// ───────────────────────── Ventes des concurrents suivis : alerte dès qu'une vente est constatée
const SALES_KEY = "ae_sales";
async function salesState() {
  const { [SALES_KEY]: st } = await chrome.storage.local.get(SALES_KEY);
  return { seen: [], feed: [], notify: true, primed: false, ...(st || {}) };
}
async function checkCompetitorSales() {
  if (remote.trackers_enabled === "off" || !(await sb.getSession())) return;
  let rows = [];
  try { rows = await sb.rpc("aliedge_competitor_sales_since", { _since: new Date(Date.now() - 3 * 86400_000).toISOString() }); } catch { return; }
  const st = await salesState();
  const seen = new Set(st.seen);
  const fresh = (rows || []).filter((r) => !seen.has(Number(r.vinted_id)));
  for (const r of rows || []) seen.add(Number(r.vinted_id));
  st.seen = [...seen].slice(-600);
  if (fresh.length) st.feed = [...fresh.map((r) => ({ ...r, at: Date.now() })), ...st.feed].slice(0, 60);
  // Premier passage : on mémorise les ventes déjà connues sans prévenir.
  const notify = st.primed && st.notify !== false;
  st.primed = true;
  await chrome.storage.local.set({ [SALES_KEY]: st });
  if (!notify || !fresh.length) return;
  for (const r of fresh.slice(0, 5)) {
    chrome.notifications.create(`sale-${r.vinted_id}`, {
      type: "basic", iconUrl: "icons/icon128.png",
      title: `${r.label || "Un concurrent"} vient de vendre · ${eur0(r.price ?? 0)}`.slice(0, 80),
      message: `${String(r.title || "Annonce").slice(0, 90)}${r.days_to_sell != null ? ` (partie en ${String(r.days_to_sell).replace(".", ",")} j)` : ""}`,
      priority: 2,
    });
  }
  await sendPhoneAlerts(fresh.map((r) => ({ ...r, filterName: `Vente concurrent : ${r.label || "vendeur suivi"}` }))).catch(() => {});
  broadcast({ type: "sales:new" });
}

// ───────────────────────── Niche : recherche Vinted en direct + ventes constatées dans la base commune
const median = (a) => { const v = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); if (!v.length) return null; const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const quantile = (a, q) => { const v = a.filter((x) => Number.isFinite(x)).sort((x, y) => x - y); return v.length ? v[Math.min(v.length - 1, Math.floor(q * v.length))] : null; };
async function nicheSearch({ query }) {
  const q = String(query || "").trim().slice(0, 80);
  if (q.length < 3) throw new sb.ApiError("Indique au moins un mot-clé (3 lettres).", 400, "invalid");
  const market = (await getSettings()).market || "fr";
  const [live, db] = await Promise.all([
    vinted.searchText(q, { market }).catch((e) => ({ error: e.message || "Recherche Vinted impossible", items: [], total: 0 })),
    sb.rpc("aliedge_niche_stats", { _query: q, _market: market }).catch(() => null),
  ]);
  const items = (live.items || []).filter((i) => i.relevance == null || i.relevance >= 0.4);
  const prices = items.map((i) => Number(i.price));
  const bySeller = new Map();
  for (const i of items) {
    if (!i.seller_id) continue;
    const s = bySeller.get(i.seller_id) || { seller_id: i.seller_id, login: i.seller_login, listings: 0, prices: [], favourites: 0 };
    s.listings++; s.prices.push(Number(i.price)); s.favourites += i.favourites || 0;
    if (!s.login && i.seller_login) s.login = i.seller_login;
    bySeller.set(i.seller_id, s);
  }
  const logins = new Map([...bySeller.values()].map((s) => [s.seller_id, s.login]));
  const tracked = new Set(await getCompetitorIds().catch(() => []));
  const has = (id) => tracked.has(`${market}:${id}`);
  return {
    query: q, market, error: live.error || null,
    live: {
      total: live.total || items.length, sample: items.length,
      median: median(prices), p25: quantile(prices, 0.25), p75: quantile(prices, 0.75),
      favourites: median(items.map((i) => i.favourites ?? NaN)),
      sellers: [...bySeller.values()].sort((a, b) => b.listings - a.listings || b.favourites - a.favourites).slice(0, 8)
        .map((s) => ({ seller_id: s.seller_id, login: s.login, listings: s.listings, median: median(s.prices), tracked: has(s.seller_id) })),
      examples: items.slice(0, 6).map((i) => ({ title: i.title, price: i.price, url: i.url, photo_url: i.photo_url, favourites: i.favourites })),
    },
    db: db ? { ...db, top_sellers: (db.top_sellers || []).map((s) => ({ ...s, login: logins.get(s.seller_id) || null, tracked: has(s.seller_id) })) } : null,
  };
}

// ───────────────────────── Diagnostic du compte Vinted du membre
/** Note sur 100, par rubrique : mêmes règles pour tout le monde, l'IA ne fait qu'expliquer. */
function diagnosticScore(m) {
  const cap = (v, max) => Math.max(0, Math.min(max, v));
  const r = (v) => Math.round(v * 10) / 10;
  const parts = [
    { key: "reputation", label: "Réputation", max: 20, value: cap((Math.log10(1 + (m.reviews || 0)) / Math.log10(51)) * 12, 12) + (m.rating == null ? 0 : m.rating >= 4.8 ? 8 : m.rating >= 4.5 ? 5 : 2) },
    { key: "profile", label: "Profil", max: 10, value: (m.profile_photo ? 4 : 0) + ((m.about_length || 0) >= 40 ? 3 : (m.about_length || 0) > 0 ? 1 : 0) + cap(((m.followers || 0) / 20) * 3, 3) },
    { key: "activity", label: "Régularité", max: 25, value: cap(((m.new_7d || 0) / 7) * 15, 15) + cap(((m.new_30d || 0) / 20) * 10, 10) },
    { key: "listings", label: "Qualité des annonces", max: 25, value: (m.photos_3plus_pct == null ? 5 : (m.photos_3plus_pct / 100) * 10) + ((m.brand_pct ?? 0) / 100) * 5
      + (m.median_title_length == null ? 0 : m.median_title_length >= 25 && m.median_title_length <= 70 ? 5 : m.median_title_length >= 15 ? 3 : 1)
      + (m.stale_60d_pct == null ? 2.5 : ((100 - m.stale_60d_pct) / 100) * 5) },
    { key: "appeal", label: "Attractivité", max: 20, value: cap(((m.median_favourites || 0) / 3) * 10, 10) + (m.no_favourite_pct == null ? 0 : ((100 - m.no_favourite_pct) / 100) * 5) + cap(((m.active || 0) / 30) * 5, 5) },
  ].map((p) => ({ ...p, value: r(cap(p.value, p.max)) }));
  return { total: Math.round(parts.reduce((a, p) => a + p.value, 0)), parts };
}
async function diagnosticRun({ url }) {
  const m = String(url || "").match(/vinted\.([a-z.]+)\/member\/(\d+)/i);
  if (!m) throw new sb.ApiError("Colle le lien de TON profil Vinted (…/member/123456-pseudo).", 400, "invalid");
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi à AliEdge pour lancer le diagnostic.", 401, "auth");
  const tld = m[1].toLowerCase();
  const market = MARKETS[tld === "co.uk" ? "uk" : tld] ? (tld === "co.uk" ? "uk" : tld) : "fr";
  const id = Number(m[2]);
  const [user, items] = [await vinted.userInfo(id, market).catch(() => null), await vinted.sellerItems(id, market, { pages: 6 }).catch(() => [])];
  if (!user && !items.length) throw new sb.ApiError("Vinted n'a pas répondu : ouvre vinted.fr dans un onglet, connecte-toi, puis relance.", 400, "vinted_auth");
  // C'est le compte du membre : il n'est jamais publié dans la base commune.
  addOwnSeller(id, market).catch(() => {});
  const active = items.filter((i) => i.status === "active");
  const sold = items.filter((i) => i.status === "sold");
  const now = Date.now();
  const age = (i) => (i.listed_at ? (now - new Date(i.listed_at).getTime()) / 86400_000 : null);
  const pct = (arr, f) => (arr.length ? Math.round((arr.filter(f).length / arr.length) * 100) : null);
  const withPhotos = active.filter((i) => i.photo_count != null);
  const metrics = {
    login: user?.login || null, market,
    rating: user?.rating ?? null, reviews: user?.reviews ?? 0, followers: user?.followers ?? 0, profile_photo: user?.photo ?? null, about_length: user?.about ?? 0, business: user?.business ?? false,
    active: active.length, sold_visible: sold.length,
    new_7d: active.filter((i) => (age(i) ?? 99) <= 7).length, new_30d: active.filter((i) => (age(i) ?? 99) <= 30).length,
    median_age_days: median(active.map((i) => age(i) ?? NaN)),
    stale_60d_pct: pct(active.filter((i) => age(i) != null), (i) => age(i) > 60),
    median_price: median(active.map((i) => Number(i.price))), median_sold_price: median(sold.map((i) => Number(i.price))),
    median_favourites: median(active.map((i) => i.favourites ?? NaN)),
    no_favourite_pct: pct(active, (i) => !i.favourites),
    brand_pct: pct(active, (i) => i.brand && !/^(sans marque|no brand|autre)$/i.test(i.brand)),
    median_title_length: median(active.map((i) => (i.title || "").length)),
    photos_3plus_pct: withPhotos.length ? pct(withPhotos, (i) => i.photo_count >= 3) : null,
  };
  // Repères : les concurrents suivis par le membre (ventes 30 j, prix médian).
  const trackers = await sb.rpc("aliedge_trackers").catch(() => []);
  const live = (trackers || []).filter((t) => new Date(t.expires_at).getTime() > now && Number(t.seller_id) !== id);
  const bench = live.length ? {
    competitors: live.length,
    median_sold_30d: median(live.map((t) => Number(t.sold_30d ?? 0))),
    median_price_30d: median(live.map((t) => Number(t.median_price_30d ?? NaN))),
    median_active: median(live.map((t) => Number(t.active_count ?? 0))),
  } : null;
  const score = diagnosticScore(metrics);
  const advice = await barapics({ action: "diagnostic", metrics, bench, score }).catch((e) => ({ error: e.message }));
  const report = { at: now, url: String(url).slice(0, 300), metrics, bench, score, ...advice };
  await chrome.storage.local.set({ ae_diagnostic: report });
  return report;
}

/** Lien d'un produit fournisseur collé par le membre → relié à l'annonce Vinted dans la base commune. */
async function linkItem({ vintedId, url }) {
  const platform = detectPlatform(url);
  const id = sourceIdFromUrl(url);
  if (!platform || !id) throw new sb.ApiError("Colle le lien d'une fiche produit AliExpress, Temu ou Shein.", 400, "invalid");
  await sb.rpc("aliedge_link_item", { _vinted_id: Number(vintedId), _product: { platform, source_id: id, url: canonicalUrl(url) } });
  return { platform };
}

const eur0 = (n) => `${Number(n).toFixed(2).replace(".", ",")} €`;

chrome.notifications.onClicked.addListener(async (id) => {
  if (id === "ae-update-ready") { chrome.notifications.clear(id); chrome.runtime.reload(); return; }
  if (id === "ae-lbc-review") { chrome.notifications.clear(id); chrome.tabs.create({ url: chrome.runtime.getURL("app/app.html?mode=tab#/concurrents?lbc=review") }); return; }
  if (id === "ae-pick") { chrome.notifications.clear(id); chrome.tabs.create({ url: chrome.runtime.getURL("app/app.html?mode=tab#/catalogue") }); return; }
  if (id === "ae-updated") {
    chrome.notifications.clear(id);
    chrome.tabs.create({ url: chrome.runtime.getURL("app/app.html?mode=tab#/analyse") });
    return;
  }
  if (id.startsWith("mine-")) { chrome.notifications.clear(id); chrome.tabs.create({ url: `https://www.vinted.fr/items/${id.slice(5)}` }); return; }
  if (id.startsWith("sale-")) {
    chrome.notifications.clear(id);
    const st = await salesState();
    const it = st.feed.find((x) => `sale-${x.vinted_id}` === id);
    chrome.tabs.create({ url: it?.url || chrome.runtime.getURL("app/app.html?mode=tab#/concurrents") });
    return;
  }
});

// ───────────────────────── Trackers de vendeurs (14 jours)

// Concurrents déjà suivis (pour les boutons affichés sur Vinted).
let competitorIds = null;
async function getCompetitorIds() {
  if (competitorIds && Date.now() - competitorIds.at < 120_000) return competitorIds.ids;
  if (!(await sb.getSession())) return [];
  const rows = await sb.rpc("aliedge_trackers").catch(() => []);
  const ids = (rows || []).filter((t) => new Date(t.expires_at).getTime() > Date.now()).map((t) => `${t.market}:${t.seller_id}`);
  competitorIds = { at: Date.now(), ids };
  return ids;
}

/** Profil Vinted ouvert dans l'onglet actif : ses annonces déjà dans la base commune (aucune requête Vinted). */
async function sellerOnPage() {
  const tab = await activeTab();
  const m = String(tab?.url || "").match(/^https:\/\/www\.vinted\.([a-z.]+)\/member\/(\d+)/);
  if (!m) return null;
  const sellerId = Number(m[2]);
  const market = Object.keys(MARKETS).find((k) => MARKETS[k].host === `www.vinted.${m[1]}`) || "fr";
  if ((await ownSellerIds()).has(sellerId)) return { sellerId, market, own: true, total: 0, items: [] };
  if (!(await sb.getSession())) return { sellerId, market, auth: false, total: 0, items: [] };
  const r = await sb.rpc("aliedge_seller_items", { _seller_id: sellerId, _limit: 40 });
  return { sellerId, market, ...(r || {}) };
}

async function addTracker({ sellerId, market = "fr", label = null }) {
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi à AliEdge pour suivre un vendeur.", 401, "auth");
  const id = Number(sellerId);
  if (!Number.isFinite(id) || id <= 0) throw new sb.ApiError("Profil Vinted introuvable.", 400, "invalid");
  if ((await ownSellerIds()).has(id)) throw new sb.ApiError("C'est ton propre compte Vinted : il n'est jamais suivi ni publié dans AliEdge.", 400, "invalid");
  let trackerId;
  try {
    trackerId = await sb.rpc("aliedge_tracker_add", { _seller_id: id, _market: MARKETS[market] ? market : "fr", _label: label ? String(label).slice(0, 80) : null });
  } catch (e) {
    if (/too many/.test(e.message)) throw new sb.ApiError("Tu suis déjà 30 concurrents : retires-en un avant d'en ajouter.", 400, "limit");
    if (/member seller/.test(e.message)) throw new sb.ApiError("Ce vendeur utilise AliEdge : son compte n'est jamais suivi.", 400, "invalid");
    throw e;
  }
  competitorIds = null;
  // Premier relevé tout de suite, dressing complet : c'est la photo de départ (annonces en ligne et déjà vendues).
  (async () => {
    const items = await vinted.sellerItems(id, market, { pages: 10 });
    if (items.length) await reportWardrobe(id, market, items);
    const { ae_fullscan: full = {} } = await chrome.storage.local.get("ae_fullscan");
    full[`${market}:${id}`] = Date.now();
    await chrome.storage.local.set({ ae_fullscan: full });
  })().catch(() => { /* le prochain passage automatique s'en chargera */ });
  return { id: trackerId };
}

vinted.setBaseSearch((q, market, limit) => sb.rpc("aliedge_base_search", { _q: q, _market: market, _limit: Math.min(200, Number(limit) || 96) }));

/** Interrupteur « Désactiver AliEdge complètement » (Réglages) : plus rien ne tourne, sur aucun site. */
let aeDisabled = false;
chrome.storage.local.get("ae_disabled").then((r) => { aeDisabled = !!r.ae_disabled; }).catch(() => {});
chrome.storage.onChanged.addListener((ch) => { if (ch.ae_disabled) aeDisabled = !!ch.ae_disabled.newValue; });

chrome.alarms.onAlarm.addListener((a) => {
  if (aeDisabled) return;
  // Tâches qui interrogeaient Vinted avec le compte du membre : arrêtées définitivement.
  if (vinted.REQUESTS_OFF && ["importq", "seeds"].includes(a.name)) return;
  if (a.name === "remote") { refreshRemote().then(() => reportHealth()).catch(() => {}); }
  if (a.name === "community") { syncOwnSellers().catch(() => {}); flushErrors().catch(() => {}); if (!vinted.REQUESTS_OFF && remote.community_enabled !== "off") vinted.inBackground(communityCheck).catch(() => {}); checkForUpdate().catch(() => {}); }
  if (a.name === "importq") vinted.inBackground(importQueueTick).catch(() => {});
  if (a.name === "seeds") vinted.inBackground(resolveSeeds).catch(() => {});
  if (a.name === "watch") refreshWatches();
  if (a.name === "lbc-review") lbcReviewReminder().catch(() => {});
});

// ───────────────────────── Compte Vinted personnel du membre : jamais publié dans la base commune.
// Il est reconnu sur Vinted (compte connecté) ou par le diagnostic ; ses annonces sont écartées de tous les envois,
// et le serveur les refuse aussi quand un autre membre les croise.

const OWN_KEY = "ae_own_vinted";
let ownCache = null;
async function ownSellerIds() {
  if (!ownCache) { const r = await chrome.storage.local.get(OWN_KEY); ownCache = new Set((r[OWN_KEY] || []).map((x) => Number(x.id))); }
  return ownCache;
}
async function addOwnSeller(id, market = "fr", login = null) {
  id = Number(id);
  if (!Number.isSafeInteger(id) || id <= 0) return;
  const r = await chrome.storage.local.get(OWN_KEY);
  const list = (r[OWN_KEY] || []).filter((x) => Number(x.id) !== id);
  const prev = (r[OWN_KEY] || []).find((x) => Number(x.id) === id);
  list.unshift({ id, market, login: login ? String(login).slice(0, 60) : prev?.login || null, at: Date.now(), registered_at: login && !prev?.login ? 0 : prev?.registered_at || 0 });
  await chrome.storage.local.set({ [OWN_KEY]: list.slice(0, 5) });
  ownCache = null;
  await syncOwnSellers();
}
/**
 * Déclare au serveur les comptes Vinted du membre (leurs annonces sont alors retirées de la base commune et
 * n'y entrent plus). Avant, un compte reconnu alors que le membre n'était pas connecté à AliEdge n'était jamais
 * déclaré : on rattrape ici, à la connexion, au démarrage et toutes les 30 min, et on redéclare chaque jour.
 */
async function syncOwnSellers() {
  if (!(await sb.getSession().catch(() => null))) return;
  const r = await chrome.storage.local.get(OWN_KEY);
  const list = r[OWN_KEY] || [];
  let changed = false;
  for (const x of list) {
    if (Date.now() - (x.registered_at || 0) < 12 * 3600_000) continue;
    try {
      // Pseudo et date de dernière détection (visibles par l'administrateur seulement), et protection de ses annonces.
      await sb.rpc("aliedge_seen_own_seller", { _seller_id: Number(x.id), _market: MARKETS[x.market] ? x.market : "fr", _login: x.login || null })
        .catch(() => sb.rpc("aliedge_register_own_seller", { _seller_id: Number(x.id), _market: MARKETS[x.market] ? x.market : "fr" }));
      x.registered_at = Date.now();
      changed = true;
    } catch (e) { noteError("own:register", e); }
  }
  if (changed) await chrome.storage.local.set({ [OWN_KEY]: list });
}
async function dropOwn(items) {
  const own = await ownSellerIds();
  const mine = await ownItemIds();
  return items.filter((i) => !own.has(Number(i?.seller_id)) && !mine.has(Number(i?.vinted_id)));
}

/**
 * Annonces du membre lui-même (son dressing, vendues comprises) : leurs numéros sont gardés dans l'extension et
 * déclarés au serveur, qui ne les enregistre jamais dans la base commune et les efface si elles y étaient,
 * même quand une carte d'annonce ne dit pas qui est le vendeur.
 */
const OWN_ITEMS_KEY = "ae_own_item_ids";
let ownItemsCache = null;
async function ownItemIds() {
  if (!ownItemsCache) { const r = await chrome.storage.local.get(OWN_ITEMS_KEY); ownItemsCache = new Set((r[OWN_ITEMS_KEY] || []).map(Number)); }
  return ownItemsCache;
}
async function registerOwnItems(ids, sellerId = null, market = "fr") {
  const clean = [...new Set((ids || []).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!clean.length) return;
  const set = await ownItemIds();
  const fresh = clean.filter((id) => !set.has(id));
  if (fresh.length) {
    fresh.forEach((id) => set.add(id));
    await chrome.storage.local.set({ [OWN_ITEMS_KEY]: [...set].slice(-5000) });
  }
  if (!(await sb.getSession().catch(() => null))) return;
  // Rien de nouveau : la liste n'est renvoyée au serveur qu'une fois toutes les 12 h (chaque page de son propre
  // dressing relançait l'envoi, jusqu'à dépasser la limite du serveur : « Trop de requêtes »).
  const { ae_own_sent_at: sentAt = 0 } = await chrome.storage.local.get("ae_own_sent_at");
  if (!fresh.length && Date.now() - sentAt < 12 * 3600_000) return;
  await chrome.storage.local.set({ ae_own_sent_at: Date.now() });
  for (let i = 0; i < clean.length; i += 2000) {
    await sb.rpc("aliedge_register_own_items", { _ids: clean.slice(i, i + 2000), _seller_id: sellerId ? Number(sellerId) : null, _market: MARKETS[market] ? market : "fr" }).catch((e) => noteError("own:items", e));
  }
}

/** Une fois par jour : le dressing du membre (son propre compte, vendues comprises) pour tenir la liste à jour. */
async function syncOwnItems() {
  const { ae_own_items_sync: last = 0 } = await chrome.storage.local.get("ae_own_items_sync");
  if (Date.now() - last < 24 * 3600_000) return;
  const r = await chrome.storage.local.get(OWN_KEY);
  const own = (r[OWN_KEY] || []).slice(0, 3);
  if (!own.length || !(await sb.getSession().catch(() => null))) return;
  await chrome.storage.local.set({ ae_own_items_sync: Date.now() });
  for (const x of own) {
    try {
      const items = await vinted.sellerItems(Number(x.id), MARKETS[x.market] ? x.market : "fr", { pages: 5 });
      await registerOwnItems(items.map((i) => i.vinted_id), x.id, x.market);
    } catch (e) { if (STOP_CODES.has(e.code)) return; }
  }
}

// Ventes repérées : leurs photos sont copiées tout de suite par le serveur (les liens Vinted expirent).
const photoSaved = new Set();
function saveSoldPhotos(items) {
  const ids = (items || []).filter((i) => i?.status === "sold" && Number(i.vinted_id) > 0 && !photoSaved.has(Number(i.vinted_id))).map((i) => Number(i.vinted_id)).slice(0, 40);
  if (!ids.length) return;
  ids.forEach((id) => photoSaved.add(id));
  barapics({ action: "savephotos", ids }).catch(() => {});
}

async function reportWardrobe(sellerId, market, items) {
  if ((await ownSellerIds()).has(Number(sellerId))) return {};
  saveSoldPhotos(items);
  return sb.rpc("aliedge_report_wardrobe", {
    _seller_id: Number(sellerId), _market: market,
    _items: items.slice(0, 1000).map((i) => ({ vinted_id: i.vinted_id, status: i.status, price: i.price, title: i.title, brand: i.brand, size: i.size, photo_url: i.photo_url, url: i.url, favourites: i.favourites, listed_at: i.listed_at, ...(i.isbn ? { isbn: i.isbn } : {}) })),
  });
}

// Profil Vinted ouvert par le membre : son dressing met à jour les annonces suivies.
const wardrobeSeen = new Map();
// ───────────────────────── Ventes partagées (réglage « Partager mes ventes », désactivé par défaut)
// Le membre qui l'accepte partage, sans son nom, le prix de ses ventes Vinted : elles sont annoncées dans la
// communauté. Les ventes sont lues sur son propre dressing quand il l'ouvre (aucune requête en plus vers Vinted).
// Au premier passage après l'activation, les ventes déjà faites servent seulement de point de départ.
const OWN_SOLD_KEY = "ae_own_sold";
// ───────────────────────── Mes ventes : prévenir le membre dès qu'une de ses annonces passe « vendue »
// Notification sur l'ordinateur, puis Discord ou Telegram s'il les a réglés pour lui seul. Compte admin : Polaris (ivanbara.com),
// qui prévient lui-même sur Discord et évite les doublons avec le mail de Vinted. Aucune requête vers Vinted.
let ownQueue = Promise.resolve();
function trackOwnSales(items) { ownQueue = ownQueue.then(() => trackOwnSalesNow(items)).catch(() => {}); return ownQueue; }
async function trackOwnSalesNow(items) {
  const KEYS = ["ae_own_track", "ae_own_track_wait"];
  const r = await chrome.storage.local.get(KEYS);
  const { state, sales } = detectSales(r.ae_own_track, items);
  const wait = [...(r.ae_own_track_wait || []), ...sales].slice(-20);
  await chrome.storage.local.set({ ae_own_track: state, ae_own_track_wait: wait });
  for (const s of sales.slice(0, 5)) {
    chrome.notifications.create(`mine-${s.id}`, { type: "basic", iconUrl: "icons/icon128.png", title: `Vendu : ${eur0(s.prix)}`, message: s.titre.slice(0, 100), priority: 2 });
  }
  if (!wait.length) return;
  const m = await me().catch(() => null);
  if (m?.admin) {
    const session = await sb.getSession().catch(() => null);
    if (!session) return;
    const res = await fetch("https://ivanbara.com/api/pilote", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` }, body: JSON.stringify({ action: "vinted", ventes: wait }), signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!res || res.status >= 500) return; // site indisponible : renvoyé à la prochaine visite du dressing
  } else if (m) {
    const { ae_alerts: cfg } = await chrome.storage.local.get("ae_alerts");
    // Salon partagé du Skool activé : on n'y envoie jamais une vente personnelle.
    if ((cfg?.discord || cfg?.telegram) && !cfg.shareSkool) await sendPhoneAlerts(wait.map((s) => ({ title: s.titre, price: s.prix, url: s.url, photo_url: s.photo, filterName: "Tu viens de vendre" }))).catch(() => {});
  } else return;
  await chrome.storage.local.set({ ae_own_track_wait: [] });
}

async function noteOwnSales(sellerId, market, items, fullWardrobe) {
  trackOwnSales(items);
  const settings = await getSettings();
  if (settings.shareSales !== true || !sellerId) return;
  const sold = (items || []).filter((i) => i && i.status === "sold" && Number(i.vinted_id) > 0 && Number(i.price) > 0);
  const r = await chrome.storage.local.get(OWN_SOLD_KEY);
  const st = r[OWN_SOLD_KEY] || { sellers: {}, ids: [] };
  const seen = new Set(st.ids || []);
  const key = String(sellerId);
  let fresh = [];
  if (!st.sellers[key]) {
    // Point de départ : seulement en lisant le dressing entier (une page d'annonce seule ne suffit pas).
    if (!fullWardrobe) return;
    st.sellers[key] = Date.now();
    sold.forEach((i) => seen.add(Number(i.vinted_id)));
  } else {
    fresh = sold.filter((i) => !seen.has(Number(i.vinted_id))).slice(0, 20);
    fresh.forEach((i) => seen.add(Number(i.vinted_id)));
  }
  st.ids = [...seen].slice(-3000);
  await chrome.storage.local.set({ [OWN_SOLD_KEY]: st });
  if (!fresh.length) return;
  const session = await sb.getSession().catch(() => null);
  if (!session) return;
  await fetch(`${SITE_URL}/api/public/aliedge-photos`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
    body: JSON.stringify({ action: "vouch", sales: fresh.map((i) => ({ id: Number(i.vinted_id), price: Math.round(Number(i.price) * 100) / 100, currency: /^[A-Z]{3}$/.test(i.currency || "") ? i.currency : "EUR", market: MARKETS[market] ? market.slice(0, 2) : "fr" })) }),
  }).catch(() => {});
}

async function reportMember({ sellerId, market, items }) {
  const settings = await getSettings();
  if (!settings.shareAnalyses || !sellerId || !Array.isArray(items) || !(await sb.getSession())) return {};
  if ((await ownSellerIds()).has(Number(sellerId))) {
    noteOwnSales(sellerId, market, items.map((it) => ({ ...vinted.normaliseItem(it, market), status: vinted.statusFromJson(it) })), true).catch(() => {});
    return {};
  }
  const last = wardrobeSeen.get(sellerId);
  if (last && Date.now() - last < 3 * 3600_000) return {};
  wardrobeSeen.set(sellerId, Date.now());
  if (wardrobeSeen.size > 300) wardrobeSeen.delete(wardrobeSeen.keys().next().value);
  const clean = items.map((it) => ({ ...vinted.normaliseItem(it, market), status: vinted.statusFromJson(it) })).filter((i) => i.vinted_id);
  return reportWardrobe(sellerId, market, clean).catch(() => ({}));
}

// Annonces vues sur Vinted (statut lu sur la page de l'annonce).
const reported = new Map();
async function reportVintedItem(item, raw = null) {
  const settings = await getSettings();
  if (!settings.shareAnalyses || !item?.vinted_id) return;
  const photos = (Array.isArray(item.photos) ? item.photos : []).filter((u) => /^https:\/\/[^/]*vinted\.net\//.test(String(u))).slice(0, 8);
  if (raw && Number(raw.id) === Number(item.vinted_id)) {
    // Détails complets lus sur la page : vendeur, marque, taille, favoris, date de mise en ligne.
    const n = vinted.normaliseItem(raw, item.market);
    item = { ...n, url: item.url || n.url, status: vinted.statusFromJson(raw), visited: true, isbn: n.isbn || vinted.cleanIsbn(item.isbn) };
  } else {
    if (!item.status) return;
    item = { ...item, visited: true, isbn: vinted.cleanIsbn(item.isbn) };
  }
  delete item.photos;
  // Vendeur inconnu (sa propre annonce n'en affiche pas) : jamais envoyée dans la base commune.
  if (!item.seller_id) return;
  if ((await ownSellerIds()).has(Number(item.seller_id))) {
    registerOwnItems([item.vinted_id], item.seller_id, item.market).catch(() => {});
    noteOwnSales(item.seller_id, item.market, [item], false).catch(() => {});
    return;
  }
  if ((await ownItemIds()).has(Number(item.vinted_id))) return;
  const last = reported.get(item.vinted_id);
  if (last && Date.now() - last < 6 * 3600_000) return;
  if (!(await sb.getSession())) return;
  reported.set(item.vinted_id, Date.now());
  if (reported.size > 500) reported.delete(reported.keys().next().value);
  await sb.rpc("aliedge_report_items", { _items: [item] }).catch(() => {});
  // Toutes les photos de la galerie (lues sur la page ouverte, aucune requête Vinted) : le script de liaison les compare.
  if (photos.length > 1) sb.rpc("aliedge_add_photos", { _items: [{ vinted_id: item.vinted_id, photos }] }).catch(() => {});
  saveSoldPhotos([item]);
}


// ───────────────────────── Annonces affichées par Vinted (aucune requête en plus) et favoris du membre
const cardsSeen = new Map();
// Diagnostic anonyme, une fois par jour : combien de cartes Vinted lues et combien portaient le badge « Vendu »
// (aucun identifiant, aucun titre). Sert à vérifier que les ventes sont bien repérées sur les pages.
async function harvestDiag(items) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    const { ae_harvest_diag: d = { day, cards: 0, sold: 0 } } = await chrome.storage.local.get("ae_harvest_diag");
    if (d.day !== day) {
      if (d.cards > 0) noteError("diag:harvest", `cartes=${d.cards} vendues=${d.sold}`);
      d.day = day; d.cards = 0; d.sold = 0;
    }
    d.cards += items.length;
    d.sold += items.filter((i) => i?.status === "sold").length;
    await chrome.storage.local.set({ ae_harvest_diag: d });
  } catch { /* jamais bloquant */ }
}

async function reportCards({ items }) {
  if (Array.isArray(items) && items.length) await harvestDiag(items);
  const settings = await getSettings();
  if (!settings.shareAnalyses || !Array.isArray(items) || !items.length || !(await sb.getSession())) return { added: 0 };
  const now = Date.now();
  const fresh = (await dropOwn(items)).filter((i) => Number(i?.vinted_id) > 0 && (i.liked || i.photoLate || now - (cardsSeen.get(Number(i.vinted_id)) || 0) > 24 * 3600_000)).slice(0, 96);
  if (!fresh.length) return { added: 0 };
  for (const i of fresh) cardsSeen.set(Number(i.vinted_id), now);
  while (cardsSeen.size > 5000) cardsSeen.delete(cardsSeen.keys().next().value);
  // Favoris (« liked ») : marqués comme consultés pour que leurs ventes soient revérifiées chaque jour.
  const payload = fresh.map(({ liked, photoLate, ...i }) => ({ ...i, ...(liked && settings.shareLikes !== false ? { visited: true } : {}) }));
  const n = await sb.rpc("aliedge_report_items", { _items: payload }).catch(() => 0);
  saveSoldPhotos(payload);
  return { added: n };
}

// ───────────────────────── Leboncoin (accès facultatif à leboncoin.fr, proposé d'office dans le panneau ; coupable
// dans Compte) : lecture des pages que le membre ouvre, boutons sur les annonces. AUCUNE requête automatique vers Leboncoin.
const LBC_ORIGINS = ["https://www.leboncoin.fr/*"];
const LBC_DEPOSIT = "https://www.leboncoin.fr/deposer-une-annonce";
async function saveLbcListing(listing) {
  listing = await applyPriceRule("lbc", listing);
  // Leboncoin est français : une annonce dans une autre langue est signalée dans le panneau (jamais remplie en silence).
  if (listing) listing.notFrench = notFrench(`${listing.title || ""} ${listing.description || ""}`) || undefined;
  if (listing && !listing.category) listing.category = (LBC_CATS.find(([re]) => re.test(listing.title || "")) || [null, null])[1];
  if (listing) listing.photos = (listing.photos || []).filter((u) => /^https:\/\//.test(String(u))).slice(0, 10);
  await chrome.storage.local.set({ ae_lbc_listing: listing ? { ...listing, at: Date.now() } : null });
}
async function markLbcPosted(vintedId, l = null) {
  const p = (await chrome.storage.local.get("ae_lbc_posted")).ae_lbc_posted || {};
  p[vintedId] = Date.now();
  await chrome.storage.local.set({ ae_lbc_posted: p });
  await journalAdd("lbc", l || { vintedId });
  // Fiches Vinpic / photos Barapics : gardé aussi sur le compte, pour la page web et les autres ordinateurs.
  if (String(vintedId).startsWith("bp:")) {
    return sb.insert("aliedge_lbc_posts", { item_key: String(vintedId).slice(3, 603), price: Number(l?.price) > 0 ? Math.round(Number(l.price)) : null, title: l?.title ? String(l.title).slice(0, 200) : null }, true).catch((e) => noteError("lbc:posted", e));
  }
}
/** Articles déjà publiés sur Leboncoin (compte + cet ordinateur). */
async function lbcPostedKeys() {
  const local = (await chrome.storage.local.get("ae_lbc_posted")).ae_lbc_posted || {};
  const keys = new Set(Object.keys(local).filter((k) => k.startsWith("bp:")).map((k) => k.slice(3)));
  try { for (const r of await sb.select("aliedge_lbc_posts", "select=item_key&order=posted_at.desc&limit=3000") || []) keys.add(r.item_key); } catch (e) { noteError("lbc:postedKeys", e); }
  return keys;
}
// ───────── Photos Barapics → Leboncoin : le membre choisit ses articles générés sur Barapics, indique seulement le prix ;
// AliEdge rédige l'annonce (rédaction Barapics) et ouvre le dépôt Leboncoin déjà rempli, photos comprises. Le membre publie.
// Compte administrateur : ses fiches Vinpic à la place des photos Barapics (le serveur vérifie le rôle, sinon 403).
async function vinpicPage(cursor = 0) {
  // Membre (403) ou serveur indisponible : ses photos Barapics, comme d'habitude.
  try { return await barapics({ action: "vinpic:fiches", cursor }); } catch (e) { if (e?.code === "not_admin") return "no"; noteError("bp:vinpic", e); return null; }
}
async function bpArticles({ cursor = 0, source = "" } = {}) {
  const postedSet = await lbcPostedKeys();
  const posted = Object.fromEntries([...postedSet].map((k) => [`bp:${k}`, 1]));
  const cache = (await chrome.storage.local.get("ae_bp_articles")).ae_bp_articles;
  const vp = source === "barapics" || (cache?.admin === false && Date.now() - (cache.at || 0) < 864e5) ? null : await vinpicPage(cursor);
  if (vp && vp !== "no") {
    const list = (vp.fiches || []).map((f) => ({ key: `vp:${f.id}`, vinpicId: f.id, title: String(f.title || "").slice(0, 200), url: f.url, supplierPrice: f.cost ? `${String(f.cost).replace(".", ",")} €` : null, suggested: f.price ? Math.round(f.price) : suggestFromCost(f.cost), at: f.createdAt ? new Date(f.createdAt * 1000).toISOString() : null, photos: f.photos || [], postedOn: f.postedOn || [] }));
    const prev = cursor > 0 && cache?.admin ? cache.list || [] : [];
    await chrome.storage.local.set({ ae_bp_articles: { at: Date.now(), admin: true, list: [...prev, ...list] } });
    await estimatePrices(list);
    return { source: "vinpic", next: vp.next ?? null, total: vp.total || list.length, items: list.map((a) => ({ key: a.key, title: a.title || "Fiche sans titre", supplierPrice: a.supplierPrice, suggested: a.suggested, estimated: !!a.estimated, at: a.at, count: a.photos.length, thumbs: a.photos.slice(0, 3), posted: !!posted[`bp:${a.key}`], postedOn: a.postedOn })) };
  }
  const [rows, saved] = await Promise.all([
    sb.select("generations", "select=id,product_url,product_title,product_price,image_path,favorite,created_at&order=created_at.desc&limit=1500"),
    // Annonces rédigées dans Barapics (même compte) : reprises telles quelles, sans nouvelle rédaction.
    sb.select("article_listings", "select=article_key,title,description,price,brand,size,condition,colors,material,category&order=updated_at.desc&limit=1000").catch(() => []),
  ]);
  const listings = new Map((Array.isArray(saved) ? saved : []).map((x) => [String(x.article_key), x]));
  const map = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r.image_path) continue;
    // Même regroupement que la galerie Barapics (lien produit, sinon titre, sinon la photo seule).
    const t0 = String(r.product_title || "").trim();
    const key = String(String(r.product_url || "").trim() || (t0 && t0 !== "Article" ? t0 : r.id)).slice(0, 600);
    let a = map.get(key);
    if (!a) {
      const sl = listings.get(key);
      a = { key, title: String((t0 && t0 !== "Article" ? t0 : sl?.title) || t0).slice(0, 200), url: /^https:\/\//.test(r.product_url || "") ? r.product_url : null, supplierPrice: r.product_price || null, at: r.created_at, paths: [],
        ...(sl ? { listing: { title: sl.title, description: sl.description, price: Number(sl.price) || null, brand: sl.brand, size: sl.size, condition: sl.condition, colors: sl.colors || [], material: sl.material, category: sl.category } } : {}) };
      map.set(key, a);
    }
    if (r.favorite) a.paths.unshift(r.image_path); else a.paths.push(r.image_path);
  }
  const list = [...map.values()].slice(0, 150).map((a) => ({ ...a, paths: a.paths.slice(0, 10) }));
  const signed = list.length ? await sb.signUrls("photos", list.flatMap((a) => a.paths.slice(0, 3)), 6 * 3600).catch(() => ({})) : {};
  // Liste demandée par la galerie Barapics (admin compris) : gardée à part, sans toucher à la liste Vinpic de l'administrateur.
  for (const a of list) a.suggested = (a.listing?.price ? Math.round(a.listing.price) : null) || suggestFromCost(a.supplierPrice);
  await estimatePrices(list);
  if (source === "barapics") await chrome.storage.local.set({ ae_bp_gen: { at: Date.now(), list } });
  else await chrome.storage.local.set({ ae_bp_articles: { at: Date.now(), admin: vp === "no" || cache?.admin === false ? false : null, list } });
  return { source: "barapics", next: null, total: list.length, items: list.map((a) => ({ key: a.key, title: a.title || "Article sans titre", supplierPrice: a.supplierPrice, suggested: a.suggested, estimated: !!a.estimated, hasListing: !!a.listing, at: a.at, count: a.paths.length, thumbs: a.paths.slice(0, 3).map((p) => signed[p]).filter(Boolean), posted: !!posted[`bp:${a.key}`] })) };
}
/**
 * Fiche sans prix ni prix d'achat (photos générées sans lien fournisseur) : prix estimé d'après les fiches au titre
 * proche dont le prix est connu (médiane des plus proches, mémoire gardée dans ce navigateur), sinon d'après le type
 * d'article (prix de revente habituels). Marqué « estimé » : toujours modifiable avant de publier.
 */
const PRICE_STOP = new Set(["avec", "pour", "sans", "dans", "taille", "style", "effet", "grand", "grande", "petit", "petite", "lot", "fonce", "clair", "noir", "noire", "blanc", "blanche", "beige", "marron", "rose", "bleu", "vert", "rouge", "gris", "dore", "doree", "multicolore", "casse"]);
const priceWords = (t) => [...new Set(String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !PRICE_STOP.has(w)).map((w) => w.replace(/(?<=...)[sx]$/, "")))];
const PRICE_BY_TYPE = [
  [/\b(manteau|doudoune|parka|trench|caban)/, 38], [/\b(veste|blouson|blazer)/, 32], [/\b(robe|combinaison)/, 24], [/\b(pull|sweat|hoodie|cardigan)/, 22],
  [/\b(gilet)/, 20], [/\b(jean|pantalon|jupe)/, 22], [/\b(chemise|chemisier|blouse|top|t.?shirt)/, 15],
  [/\b(bottes?|bottines?|baskets?|sneakers?|mules?|chaussures?|sandales?|escarpins?|mocassins?)/, 32],
  [/\b(sac de voyage|valise|polochon)/, 35], [/\b(cabas|sac a main|tote)/, 28], [/\b(sacs?|besace|bandouliere|pochette)/, 25],
  [/\b(bijou|collier|bracelet|bague|boucles?)/, 12], [/\b(montre)/, 25], [/\b(ceinture|echarpe|foulard|bonnet|casquette|chapeau)/, 15],
  [/\b(meuble|table|commode|etagere|chaise)/, 45], [/\b(abat.?jour|lampe|luminaire|suspension|lampadaire|lustre)/, 35], [/\b(tapis|tapisserie|tenture|miroir|tableau)/, 35],
  [/\b(statue|figurine|vase|bougie|deco|decoration|coussin|plaid)/, 25],
];
async function estimatePrices(list) {
  const KEY = "ae_bp_known_prices";
  const known = (await chrome.storage.local.get(KEY))[KEY] || {};
  for (const a of list) if (a.suggested && !a.estimated && a.title) known[a.title.slice(0, 120)] = a.suggested;
  const keys = Object.keys(known).slice(-1500);
  await chrome.storage.local.set({ [KEY]: Object.fromEntries(keys.map((k) => [k, known[k]])) });
  const ref = keys.map((k) => ({ w: priceWords(k), p: known[k] }));
  for (const a of list) {
    if (a.suggested || !a.title) continue;
    const w = priceWords(a.title);
    const near = ref.map((r) => ({ p: r.p, s: w.filter((x) => r.w.includes(x)).length / Math.max(1, Math.min(w.length, r.w.length)) }))
      .filter((r) => r.s >= 0.34).sort((x, y) => y.s - x.s).slice(0, 7).map((r) => r.p).sort((x, y) => x - y);
    const t = a.title.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const est = near.length >= 2 ? near[Math.floor(near.length / 2)] : near.length === 1 ? near[0] : PRICE_BY_TYPE.find(([re]) => re.test(t))?.[1] || 25;
    a.suggested = Math.max(5, Math.round(est));
    a.estimated = true;
  }
}
/** Prix conseillé quand la fiche n'en donne pas : environ 4,5 fois le prix d'achat (« 7,90 € »), comme le moteur photo
 *  le conseille (demande d'Ivan du 15/12), arrondi à l'euro, 5 € minimum. Toujours modifiable avant de publier. */
export const SUGGEST_RATIO = 4.5;
function suggestFromCost(v) {
  const n = Number(String(v ?? "").replace(/[^\d,.]/g, "").replace(",", "."));
  return n > 0 && n < 5000 ? Math.max(5, Math.round(n * SUGGEST_RATIO)) : null;
}
/** Texte Vinpic (écrit pour Vinted) adapté à Leboncoin : sans hashtags ni lignes « à compléter ». */
function lbcText(desc) {
  return String(desc || "").split(/\r?\n/)
    .filter((l) => !/^\s*(#[\p{L}\p{N}_]+\s*)+$/u.test(l) && !/[àa] compl[ée]ter/i.test(l))
    .map((l) => l.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "").trimEnd())
    // Consigne de génération restée dans le texte (« Remplace le sac de l'image par ce produit : … ») : retirée.
    .map((l) => l.replace(/\b(remplace[rz]?|remplacez)\s+(le|la|les|l['’])\s?[^:\n]{0,80}?\s(par|avec)\s+(ce|cet|cette|le|la|les)\s+(produit|article|objet)s?\s*:\s*/giu, "")
      .replace(/^(\P{L}*)(\p{Ll})/u, (m, a, b) => a + b.toUpperCase()))
    .join("\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, 4000);
}
// Règle d'Ivan : jamais « Neuf » comme état d'annonce (neuf ou inconnu → « Très bon état »).
const safeCondition = (c) => { const v = String(c || "").trim(); return !v || /neuf|new/i.test(v) ? "Très bon état" : v; };
const cleanTitle = (t) => String(t || "").replace(/\s+/g, " ").replace(/^\d+\s*(pcs?|pi[eè]ces?)\s*/i, "").trim().slice(0, 70);
async function listingFromBarapics({ key, price }) {
  if (/^vp:\d+$/.test(key)) {
    const f = await barapics({ action: "vinpic:fiche", id: Number(key.slice(3)) });
    if (!(f?.photos || []).length) throw err("Photos Vinpic indisponibles pour cette fiche.");
    const title = cleanTitle(f.title) || "Article";
    return {
      bpKey: key, title, description: lbcText(f.description) || title, price: Number(price) > 0 ? Math.round(Number(price)) : (f.price ? Math.round(f.price) : suggestFromCost(f.cost)),
      brand: f.brand && !/^sans marque|no brand/i.test(f.brand) ? f.brand : null, condition: null, photos: f.photos.slice(0, 10), from: "barapics",
    };
  }
  const st = await chrome.storage.local.get(["ae_bp_articles", "ae_bp_gen"]);
  const a = [...(st.ae_bp_articles?.list || []), ...(st.ae_bp_gen?.list || [])].find((x) => x.key === key && x.paths);
  if (!a) throw err("Article Barapics introuvable : rouvre la liste dans AliEdge.");
  const signed = await sb.signUrls("photos", a.paths, 24 * 3600);
  const photos = a.paths.map((p) => signed[p]).filter(Boolean);
  if (!photos.length) throw err("Photos Barapics indisponibles pour cet article.");
  // Annonce déjà rédigée dans Barapics : la même, sans nouvelle rédaction.
  if (a.listing?.title && a.listing?.description) {
    let sl = a.listing;
    // Annonce gardée dans une autre langue (vu le 14/12) : traduite par Barapics et corrigée dans le compte du membre.
    if (notFrench(`${sl.title} ${sl.description}`)) {
      try { const fr = await barapics({ action: "listing:fr", key }); if (fr?.translated && fr.title) sl = { ...sl, title: fr.title, description: fr.description || sl.description }; } catch { /* avertissement dans le panneau */ }
    }
    const title = cleanTitle(sl.title) || cleanTitle(a.title) || "Article";
    return {
      bpKey: key, title, description: lbcText(sl.description) || title, price: Number(price) > 0 ? Math.round(Number(price)) : (sl.price ? Math.round(sl.price) : null),
      brand: sl.brand && !/^sans marque|no brand/i.test(sl.brand) ? sl.brand : null, size: sl.size || null,
      condition: safeCondition(sl.condition), colors: sl.colors || [], material: sl.material || null, photos, from: "barapics", fromStudio: true,
    };
  }
  let w = null;
  try { w = await barapics({ action: "listing", title: (a.title || "Article").slice(0, 500), description: "", images: photos.slice(0, 6), ...(a.supplierPrice ? { supplierPrice: String(a.supplierPrice).slice(0, 50) } : {}) }); } catch { /* rédaction indisponible : annonce simple */ }
  const title = cleanTitle(w?.title || a.title) || "Article";
  const description = String(w?.description || `${title}\nTrès bon état.\nEnvoi rapide et soigné. N'hésite pas si tu as une question.`).trim();
  return {
    bpKey: key, title, description, price: Number(price) > 0 ? Math.round(Number(price)) : (w?.price || null),
    brand: w?.brand && !/^sans marque|no brand/i.test(w.brand) ? w.brand : null, size: w?.size || null,
    condition: safeCondition(w?.condition), colors: w?.colors || [], material: w?.material || null, photos, from: "barapics",
  };
}
// Annonce suivante préparée pendant que le membre relit la courante : le passage à la suivante est immédiat.
let lbcPrefetch = null;
function prefetchNext(q) {
  const i = q.index + 1;
  if (!q.items || i >= q.items.length) { lbcPrefetch = null; return; }
  const key = q.items[i].key;
  if (lbcPrefetch?.key === key && lbcPrefetch.index === i) return;
  const p = listingFromBarapics(q.items[i]);
  p.catch(() => {});
  lbcPrefetch = { index: i, key, at: Date.now(), p };
}
async function queueListing(q, i) {
  if (q.items && lbcPrefetch?.index === i && lbcPrefetch.key === q.items[i].key && Date.now() - lbcPrefetch.at < 30 * 60_000) {
    const p = lbcPrefetch.p; lbcPrefetch = null;
    try { const l = await p; return { ...l, price: Number(q.items[i].price) > 0 ? Math.round(Number(q.items[i].price)) : l.price }; } catch { /* nouvelle tentative ci-dessous */ }
  }
  return q.items ? listingFromBarapics(q.items[i]) : listingFromVinted(q.ids[i], q.market);
}
const queueLen = (q) => (q.items || q.ids || []).length;
const postedKey = (l) => (l?.bpKey ? `bp:${l.bpKey}` : l?.vintedId || null);

async function lbcOpen(listing) {
  await saveLbcListing(listing);
  const on = await lbcEnabled();
  chrome.tabs.create({ url: on ? LBC_DEPOSIT : chrome.runtime.getURL("app/app.html?mode=tab#/analyse") });
  return { enabled: on };
}
const LBC_JS = ["src/i18n/en.js", "src/content/i18n-start.js", "src/content/harvest-lbc.js", "src/content/lbc-tools.js", "src/content/lbc-relance.js"];
async function lbcEnabled() {
  try { if (!(await chrome.permissions.contains({ origins: LBC_ORIGINS }))) return false; } catch { return false; }
  return (await getSettings()).lbc !== false;
}
async function syncLbcScript() {
  const on = await lbcEnabled();
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: ["ae-lbc"] }).catch(() => []);
  // Version précédente enregistrée avec d'autres scripts : on la remplace.
  if (on && existing.length && (existing[0].js || []).join() !== LBC_JS.join()) { await chrome.scripting.unregisterContentScripts({ ids: ["ae-lbc"] }); existing.length = 0; }
  if (on && !existing.length) {
    await chrome.scripting.registerContentScripts([{ id: "ae-lbc", matches: LBC_ORIGINS, js: LBC_JS, runAt: "document_idle", persistAcrossSessions: true }]);
  } else if (!on && existing.length) {
    await chrome.scripting.unregisterContentScripts({ ids: ["ae-lbc"] });
  }
  return on;
}
// ───────── Badges « produit dropshipping » sur les résultats Leboncoin : comparaison locale avec les produits
// les plus vendus du catalogue AliEdge (copie gardée 6 h). Aucune requête vers Leboncoin.
let lbcCatalog = { at: 0, rows: [] };
async function catalogForBadges() {
  if (Date.now() - lbcCatalog.at < 6 * 3600_000 && lbcCatalog.rows.length) return lbcCatalog.rows;
  const rows = await sb.rpc("aliedge_catalog", { _search: null, _platform: null, _category: null, _sort: "sold", _min_sold: 0, _limit: 300, _offset: 0 }).catch(() => []);
  lbcCatalog = { at: Date.now(), rows: (rows || []).filter((r) => !r.locked && r.title) };
  return lbcCatalog.rows;
}
async function lbcBadges({ titles = [] }) {
  if (!(await sb.getSession().catch(() => null))) return [];
  const rows = await catalogForBadges();
  if (!rows.length) return [];
  return titles.slice(0, 80).map((t) => {
    let best = null;
    for (const r of rows) { const sc = similarity(t, r.title); if (sc >= 0.6 && (!best || sc > best.sc)) best = { sc, r }; }
    if (!best) return null;
    const r = best.r;
    return { platform: r.platform, price: r.price, vinted: r.median_sold_price ?? r.median_active_price ?? null, margin: r.est_margin ?? null, sold30: r.sold_30d ?? null, product_id: r.product_id };
  });
}

// ───────── Meilleurs moments pour publier sur Leboncoin : heure de dépôt estimée des annonces vendues repérées
// (date de vente moins délai de vente), sur les ventes de la base commune.
async function lbcBestTimes({ search = null } = {}) {
  const rows = [];
  for (let off = 0; off < 200; off += 20) {
    const page = await sb.rpc("aliedge_lbc_sales_feed", { _search: search ? String(search).slice(0, 80) : null, _limit: 20, _offset: off, _dropship: false }).catch(() => []);
    rows.push(...(page || []));
    if (!page || page.length < 20) break;
  }
  const grid = Array.from({ length: 7 }, () => Array(8).fill(0));
  let n = 0;
  for (const r of rows) {
    if (!r.sold_at || r.days_to_sell == null) continue;
    const t = new Date(new Date(r.sold_at).getTime() - Number(r.days_to_sell) * 864e5);
    if (Number.isNaN(t.getTime())) continue;
    // Les ventes rapides (moins de 7 jours) disent le mieux quel moment de dépôt fonctionne.
    const w = Number(r.days_to_sell) <= 7 ? 2 : 1;
    grid[(t.getDay() + 6) % 7][Math.floor(t.getHours() / 3)] += w;
    n++;
  }
  return { n, grid };
}

/** Une fois par semaine : les concurrents Leboncoin dont la page n'a pas été ouverte depuis 3 jours. */
async function lbcReviewReminder() {
  if (!(await lbcEnabled())) return;
  const rows = await sb.rpc("aliedge_lbc_trackers").catch(() => []);
  const stale = (rows || []).filter((r) => !r.last_visit_at || Date.now() - new Date(r.last_visit_at).getTime() > 3 * 864e5);
  if (!stale.length) return;
  chrome.notifications.create("ae-lbc-review", {
    type: "basic", iconUrl: "icons/icon128.png", priority: 0,
    title: `${stale.length} concurrent${stale.length > 1 ? "s" : ""} Leboncoin à revoir`,
    message: "Ouvre leur page pour relever leurs annonces et repérer leurs ventes.",
  });
}
chrome.permissions.onAdded.addListener(() => { syncLbcScript().catch(() => {}); syncChannels().catch(() => {}); });
chrome.permissions.onRemoved.addListener(() => { syncChannels().catch(() => {}); });

// ───────────────────────── Canaux de vente en plus : Beebs et Opla (accès facultatif à chaque site)
// Outils sur les pages que le membre ouvre (fournisseur, concurrents, aide au dépôt), et republication de ses
// annonces Vinted : AliEdge ouvre le formulaire de vente du site et le remplit ; le membre vérifie et publie.
// AUCUNE requête automatique vers ces sites. Les concurrents sont suivis dans ce navigateur : à chaque visite de
// leur boutique, les annonces disparues depuis la visite précédente sont comptées comme ventes probables.
const CHANNELS = {
  beebs: { label: "Beebs", origins: ["https://www.beebs.app/*", "https://beebs.app/*"], uid: /^[A-Za-z0-9_-]{10,64}$/, sell: "https://www.beebs.app/fr?ae=sell", shop: "boutique" },
  opla: { label: "Opla", origins: ["https://www.opla.co/*", "https://opla.co/*"], uid: /^[A-Za-z0-9|._%:-]{6,120}$/, sell: "https://www.opla.co/sell/create?ae=sell", shop: "boutique" },
  // Facebook Marketplace : remplissage du formulaire seulement (aucune lecture des autres pages Facebook, pas de concurrents).
  // Depop : remplissage du formulaire de vente (une annonce ou en série), outils fournisseur sur les articles.
  depop: { label: "Depop", origins: ["https://www.depop.com/*", "https://depop.com/*"], uid: /^[A-Za-z0-9._-]{2,40}$/, sell: "https://www.depop.com/products/create/?ae=sell", shop: "boutique", fillOnly: true },
  facebook: { label: "Facebook", origins: ["https://www.facebook.com/*"], matches: ["https://www.facebook.com/marketplace/*"], uid: /^\d{5,25}$/, sell: "https://www.facebook.com/marketplace/create/item?ae=sell", shop: "page", fillOnly: true },
  // Sites en plus (déc. 2026) : formulaire de vente rempli par AliEdge, le membre publie.
  ebay: { label: "eBay", origins: ["https://www.ebay.fr/*"], matches: ["https://www.ebay.fr/sl/*", "https://www.ebay.fr/lstng*"], uid: /^[A-Za-z0-9._-]{2,64}$/, sell: "https://www.ebay.fr/sl/sell?ae=sell", shop: "boutique", fillOnly: true },
  vestiaire: { label: "Vestiaire", origins: ["https://fr.vestiairecollective.com/*", "https://www.vestiairecollective.com/*"], uid: /^\d{2,20}$/, sell: "https://fr.vestiairecollective.com/tyt/?ae=sell", shop: "boutique", fillOnly: true },
  grailed: { label: "Grailed", origins: ["https://www.grailed.com/*"], uid: /^[A-Za-z0-9._-]{2,64}$/, sell: "https://www.grailed.com/sell/new?ae=sell", shop: "boutique", fillOnly: true },
  deuxiememain: { label: "2ememain", origins: ["https://www.2ememain.be/*"], uid: /^\d{2,20}$/, sell: "https://www.2ememain.be/plaats?ae=sell", shop: "boutique", fillOnly: true },
};
const XPOST_JS = ["src/i18n/en.js", "src/content/i18n-start.js", "src/content/xpost.js"];
const err = (message, code = "invalid") => Object.assign(new Error(message), { code });

async function channelEnabled(ch) {
  try { if (!(await chrome.permissions.contains({ origins: CHANNELS[ch].origins }))) return false; } catch { return false; }
  return (await getSettings())[ch] !== false;
}
async function syncChannelScript(ch) {
  const on = await channelEnabled(ch);
  const id = `ae-${ch}`;
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] }).catch(() => []);
  if (on && existing.length && (existing[0].js || []).join() !== XPOST_JS.join()) { await chrome.scripting.unregisterContentScripts({ ids: [id] }); existing.length = 0; }
  if (on && existing.length && (existing[0].matches || []).join() !== (CHANNELS[ch].matches || CHANNELS[ch].origins).join()) { await chrome.scripting.unregisterContentScripts({ ids: [id] }); existing.length = 0; }
  if (on && !existing.length) await chrome.scripting.registerContentScripts([{ id, matches: CHANNELS[ch].matches || CHANNELS[ch].origins, js: XPOST_JS, runAt: "document_idle", persistAcrossSessions: true }]);
  else if (!on && existing.length) await chrome.scripting.unregisterContentScripts({ ids: [id] });
  return on;
}
async function syncChannels() {
  for (const ch of Object.keys(CHANNELS)) await syncChannelScript(ch).catch(() => {});
  await syncFbRelance().catch(() => {});
}

// Relances Facebook (Marketplace / Messenger) : bouton sur les pages de messages, le membre envoie chaque relance
// lui-même. Activé par défaut, désactivable dans les réglages ; seulement si l'accès à facebook.com est accordé.
const FB_RELANCE_JS = ["src/i18n/en.js", "src/content/i18n-start.js", "src/content/fb-relance.js"];
async function syncFbRelance() {
  let on = false;
  try { on = (await chrome.permissions.contains({ origins: ["https://www.facebook.com/*"] })) && (await getSettings()).fbRelance !== false; } catch { on = false; }
  const id = "ae-fbrelance";
  const existing = await chrome.scripting.getRegisteredContentScripts({ ids: [id] }).catch(() => []);
  if (on && existing.length && (existing[0].js || []).join() !== FB_RELANCE_JS.join()) { await chrome.scripting.unregisterContentScripts({ ids: [id] }); existing.length = 0; }
  if (on && !existing.length) await chrome.scripting.registerContentScripts([{ id, matches: ["https://www.facebook.com/*"], js: FB_RELANCE_JS, runAt: "document_idle", persistAcrossSessions: true }]);
  else if (!on && existing.length) await chrome.scripting.unregisterContentScripts({ ids: [id] });
}

/**
 * Annonces en ligne du compte Vinted du membre : lues sur Vinted, sinon celles relevées la dernière fois qu'il a
 * ouvert son propre profil (la lecture peut échouer quand Vinted demande une session différente).
 */
async function ownActiveItems() {
  const own = (await chrome.storage.local.get(OWN_KEY))[OWN_KEY] || [];
  const saved = (await chrome.storage.local.get("ae_own_items")).ae_own_items || null;
  if (!own.length && !saved?.items?.length) throw err("Ouvre ton profil Vinted (la page de tes annonces) une fois : AliEdge les relèvera, puis reviens ici.");
  const market = MARKETS[own[0]?.market] ? own[0].market : saved?.market || "fr";
  let items = [];
  // Annonces en ligne et vendues (on peut remettre en vente ailleurs un article vendu sur Vinted).
  if (own.length) items = (await vinted.sellerItems(own[0].id, market, { pages: 3 }).catch(() => [])).filter((i) => i.status === "active" || i.status === "sold");
  if (!items.length && saved?.items?.length) items = saved.items;
  if (!items.length) throw err("Aucune annonce trouvée : ouvre ton profil Vinted (la page de tes annonces), puis reviens ici.");
  return { market, items };
}

/** Annonce Vinted du membre, reprise pour un autre site : titre, description, prix, marque, taille, état, photos. */
async function listingFromVinted(vintedId, market = "fr") {
  const it = await vinted.itemRaw(vintedId, market);
  if (!it) throw err("Annonce Vinted introuvable (supprimée ou vendue ?).");
  const photos = (it.photos || []).map((p) => p.full_size_url || p.url).filter((u) => /^https:\/\//.test(u || "")).slice(0, 10);
  return {
    vintedId: Number(vintedId), title: String(it.title || "").slice(0, 70), description: String(it.description || "").trim(),
    price: Number(it.price?.amount ?? it.price) || null, brand: it.brand_title || it.brand || null, size: it.size_title || it.size || null,
    condition: it.status || it.condition || null, photos, from: "vinted",
  };
}

function channelHandlers(ch) {
  const C = CHANNELS[ch];
  const K = { trackers: `ae_${ch}_trackers`, listing: `ae_${ch}_listing`, queue: `ae_${ch}_queue`, posted: `ae_${ch}_posted` };
  const get = async (k) => (await chrome.storage.local.get(k))[k];
  const trackers = async () => (await get(K.trackers)) || {};
  const saveTrackers = (t) => chrome.storage.local.set({ [K.trackers]: t });
  const summary = (uid, t) => {
    const now = Date.now();
    const gone = Object.values(t.gone || {}).filter((g) => now - g.goneAt < 30 * 864e5);
    return { uid, label: t.label || null, added: t.added, last_visit_at: t.lastVisit || null, active_count: Object.keys(t.items || {}).length, gone_30d: gone.length, amount_30d: Math.round(gone.reduce((a, g) => a + (Number(g.price) || 0), 0) * 100) / 100 };
  };
  const saveListing = async (listing) => {
    listing = await applyPriceRule(ch, listing);
    if (listing) listing.photos = (listing.photos || []).filter((u) => /^https:\/\//.test(String(u))).slice(0, 10);
    await chrome.storage.local.set({ [K.listing]: listing ? { ...listing, at: Date.now() } : null });
  };
  const open = async (listing) => {
    await saveListing(listing);
    const on = await channelEnabled(ch);
    chrome.tabs.create({ url: on ? C.sell : chrome.runtime.getURL(`app/app.html?mode=tab#/compte?${ch}=1`) });
    return { enabled: on };
  };
  return {
    [`${ch}:status`]: async () => ({ enabled: await syncChannelScript(ch) }),
    [`${ch}:trackers`]: async () => Object.entries(await trackers()).map(([u, t]) => summary(u, t)).sort((a, b) => (b.last_visit_at || 0) - (a.last_visit_at || 0)),
    [`${ch}:trackedIds`]: async () => Object.keys(await trackers()),
    [`${ch}:track`]: async ({ uid, label = null }) => {
      if (!C.uid.test(String(uid || ""))) throw err(`Lien de ${C.shop} ${C.label} invalide.`);
      const all = await trackers();
      if (!all[uid] && Object.keys(all).length >= 30) throw err(`Tu suis déjà 30 concurrents ${C.label} : retires-en un avant d'en ajouter.`, "limit");
      all[uid] = { ...(all[uid] || { added: Date.now(), items: {}, gone: {} }), label: label ? String(label).slice(0, 80) : all[uid]?.label || null };
      await saveTrackers(all);
      return { ok: true };
    },
    [`${ch}:untrack`]: async ({ uid }) => { const all = await trackers(); delete all[uid]; await saveTrackers(all); return {}; },
    [`${ch}:trackerItems`]: async ({ uid }) => { const t = (await trackers())[uid]; return t ? { items: Object.values(t.items || {}), gone: Object.values(t.gone || {}).sort((a, b) => b.goneAt - a.goneAt) } : { items: [], gone: [] }; },
    // Boutique d'un concurrent suivi, ouverte par le membre : comparaison avec la visite précédente.
    [`${ch}:shop`]: async ({ uid, name, complete = false, items = [] }) => {
      const all = await trackers();
      const t = all[uid];
      if (!t) return { tracked: false };
      const now = Date.now();
      const seen = {};
      for (const i of items.slice(0, 500)) {
        const id = String(i.id || "");
        if (!/^[A-Za-z0-9_-]{3,60}$/.test(id)) continue;
        const prev = t.items?.[id];
        seen[id] = { id, title: String(i.title || "").slice(0, 200), price: Number(i.price) || null, photo: /^https:\/\//.test(i.photo || "") ? i.photo : null, url: /^https:\/\//.test(i.url || "") ? i.url : null, firstSeen: prev?.firstSeen || now, lastSeen: now };
      }
      // Seulement si la page a tout affiché (sinon une annonce non chargée passerait pour vendue).
      if (complete && t.lastVisit) {
        const keys = new Set(Object.values(seen).map((x) => titleKey(x.title)));
        for (const [id, old] of Object.entries(t.items || {})) {
          if (seen[id] || keys.has(titleKey(old.title))) continue; // republication avec le même titre : pas une vente
          t.gone = t.gone || {};
          t.gone[id] = { ...old, goneAt: now, days: Math.round(((now - old.firstSeen) / 864e5) * 10) / 10 };
        }
      }
      t.items = complete ? seen : { ...(t.items || {}), ...seen };
      t.lastVisit = now;
      if (name && !t.label) t.label = String(name).slice(0, 80);
      const ids = Object.keys(t.gone || {});
      if (ids.length > 300) ids.sort((a, b) => t.gone[a].goneAt - t.gone[b].goneAt).slice(0, ids.length - 300).forEach((k) => delete t.gone[k]);
      all[uid] = t;
      await saveTrackers(all);
      return { tracked: true, complete };
    },
    // Annonce préparée (une seule, ou la courante d'une série) : reprise sur le formulaire de vente du site.
    [`${ch}:listing`]: async () => {
      const [l, q] = [await get(K.listing), await get(K.queue)];
      return l && q ? { ...l, queue: { index: q.index, total: queueLen(q) } } : l || null;
    },
    [`${ch}:saveListing`]: async ({ listing }) => { await saveListing(listing); return {}; },
    // « Annonce publiée » (annonce seule) : elle est marquée comme déjà publiée sur ce site.
    [`${ch}:clearListing`]: async ({ posted = true } = {}) => {
      const cur = await get(K.listing);
      if (posted && cur?.vintedId) { const p = (await get(K.posted)) || {}; p[cur.vintedId] = Date.now(); await chrome.storage.local.set({ [K.posted]: p }); }
      if (posted && cur) await journalAdd(ch, cur);
      await chrome.storage.local.remove(K.listing); return {};
    },
    [`${ch}:open`]: async ({ listing }) => open(listing),
    // Série : plusieurs annonces Vinted du membre, l'une après l'autre.
    [`${ch}:myItems`]: async () => {
      const { market, items } = await ownActiveItems();
      const posted = (await get(K.posted)) || {};
      return items.map((i) => ({ id: i.vinted_id, title: i.title, price: i.price, photo: i.photo_url, url: i.url, market, posted: !!posted[i.vinted_id], sold: i.status === "sold" }));
    },
    [`${ch}:queue`]: async ({ ids = [], market = "fr" }) => {
      const list = ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 40);
      if (!list.length) throw err("Choisis au moins une annonce.");
      const mk = MARKETS[market] ? market : "fr";
      await chrome.storage.local.set({ [K.queue]: { ids: list, index: 0, market: mk } });
      return open(await listingFromVinted(list[0], mk));
    },
    // Série d'articles Barapics / fiches Vinpic (page Leboncoin d'AliEdge → « Facebook Marketplace ») : même rédaction que Leboncoin.
    [`${ch}:queueBarapics`]: async ({ items = [] }) => {
      const list = (Array.isArray(items) ? items : []).map((i) => ({ key: String(i?.key || "").slice(0, 600), price: Math.max(0, Math.min(99999, Math.round(Number(i?.price) || 0))) })).filter((i) => i.key).slice(0, 100);
      if (!list.length) throw err("Choisis au moins un article.");
      if (list.some((i) => !i.price)) throw err("Indique le prix de chaque article choisi.");
      const first = await listingFromBarapics(list[0]);
      await chrome.storage.local.set({ [K.queue]: { items: list, index: 0 } });
      return open({ ...first, price: list[0].price });
    },
    [`${ch}:next`]: async ({ posted = true } = {}) => {
      const [q, cur] = [await get(K.queue), await get(K.listing)];
      const pk = cur?.vintedId || (cur?.bpKey ? `bp:${cur.bpKey}` : null);
      if (posted && pk) { const p = (await get(K.posted)) || {}; p[pk] = Date.now(); await chrome.storage.local.set({ [K.posted]: p }); }
      if (posted && cur) await journalAdd(ch, cur);
      if (!q || q.index + 1 >= queueLen(q)) { await chrome.storage.local.remove([K.queue, K.listing]); return { done: true }; }
      q.index += 1;
      await chrome.storage.local.set({ [K.queue]: q });
      if (q.items) { const it = q.items[q.index]; await saveListing({ ...(await listingFromBarapics(it)), price: it.price }); }
      else await saveListing(await listingFromVinted(q.ids[q.index], q.market));
      return { done: false, index: q.index, total: queueLen(q), sell: C.sell };
    },
    [`${ch}:postedKeys`]: async () => Object.keys((await get(K.posted)) || {}),
    [`${ch}:stopQueue`]: async () => { await chrome.storage.local.remove([K.queue, K.listing]); return {}; },
  };
}
const channelHandlerMap = Object.assign({}, ...Object.keys(CHANNELS).map(channelHandlers));
const CHANNEL_CONTENT_TYPES = Object.keys(CHANNELS).flatMap((ch) => ["trackedIds", "track", "untrack", "shop", "listing", "clearListing", "open", "next", "stopQueue"].map((x) => `${ch}:${x}`));
chrome.permissions.onRemoved.addListener(() => { syncLbcScript().catch(() => {}); });

const lbcSeen = new Map();
async function reportLbc({ items }) {
  const settings = await getSettings();
  if (!settings.shareAnalyses || !Array.isArray(items) || !items.length || !(await sb.getSession())) return { added: 0 };
  const now = Date.now();
  const fresh = items.filter((i) => Number(i?.list_id) > 0 && (i.status !== "active" || now - (lbcSeen.get(Number(i.list_id)) || 0) > 24 * 3600_000)).slice(0, 96);
  if (!fresh.length) return { added: 0 };
  for (const i of fresh) lbcSeen.set(Number(i.list_id), now);
  while (lbcSeen.size > 5000) lbcSeen.delete(lbcSeen.keys().next().value);
  const n = await sb.rpc("aliedge_report_lbc_items", { _items: fresh }).catch(() => 0);
  return { added: n };
}
/** Page d'un vendeur Leboncoin : ses annonces + celles qui ont disparu depuis la dernière visite. */
async function reportLbcProfile({ seller, ids, total, items, name = null }) {
  const settings = await getSettings();
  if (!settings.shareAnalyses || !(await sb.getSession())) return {};
  if (Array.isArray(items) && items.length) await reportLbc({ items });
  return sb.rpc("aliedge_lbc_report_profile", { _seller: String(seller), _ids: (ids || []).map(Number).filter(Boolean).slice(0, 500), _total: Number(total) || null, _name: name ? String(name).slice(0, 80) : null }).catch(() => ({}));
}
let lbcTracked = null;
async function lbcTrackedIds() {
  if (lbcTracked && Date.now() - lbcTracked.at < 120_000) return lbcTracked.ids;
  if (!(await sb.getSession())) return [];
  const rows = await sb.rpc("aliedge_lbc_trackers").catch(() => []);
  lbcTracked = { at: Date.now(), ids: (rows || []).map((r) => r.seller_uuid) };
  return lbcTracked.ids;
}
async function lbcTrack({ seller, label = null }) {
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi à AliEdge pour suivre un vendeur.", 401, "auth");
  try { await sb.rpc("aliedge_lbc_tracker_add", { _seller: String(seller), _label: label ? String(label).slice(0, 80) : null }); }
  catch (e) { if (/too many/.test(e.message)) throw new sb.ApiError("Tu suis déjà 30 concurrents Leboncoin : retires-en un avant d'en ajouter.", 400, "limit"); throw e; }
  lbcTracked = null;
  return {};
}

async function lbcLinkItem({ listId, url }) {
  const platform = detectPlatform(url);
  const id = sourceIdFromUrl(url);
  if (!platform || !id) throw new sb.ApiError("Colle le lien d'une fiche produit AliExpress, Temu ou Shein.", 400, "invalid");
  await sb.rpc("aliedge_lbc_link_item", { _list_id: Number(listId), _product: { platform, source_id: id, url: canonicalUrl(url) } });
  return { platform };
}

// ───────────────────────── Catalogue : ajout des produits d'une page de résultats (AliExpress, Temu, Shein)

/** Lit les cartes produit visibles sur la page (aucune requête en plus : seulement ce que la page affiche). */
function readProductCards() {
  const pats = [
    ["aliexpress", /^https:\/\/[a-z.]*aliexpress\.[a-z.]+\/item\/(\d+)\.html/i],
    ["temu", /^https:\/\/(?:www\.)?temu\.com\/[^?#]*-g-(\d+)\.html/i],
    ["shein", /^https:\/\/[a-z.]*shein\.[a-z.]+\/[^?#]*-p-(\d+)(?:-cat-\d+)?\.html/i],
  ];
  const out = new Map();
  const clean = (t) => String(t || "").replace(/\s+/g, " ").trim();
  for (const a of document.querySelectorAll("a[href]")) {
    const href = a.href;
    for (const [platform, re] of pats) {
      const m = href.match(re);
      if (!m) continue;
      const key = `${platform}:${m[1]}`;
      if (out.has(key)) break;
      let card = a;
      for (let i = 0; i < 6 && card.parentElement; i++) {
        if (card.querySelector("img") && /\d[.,]\d{2}\s?€|€\s?\d/.test(card.textContent || "")) break;
        card = card.parentElement;
      }
      const img = card.querySelector("img");
      let src = img ? (img.currentSrc || img.getAttribute("src") || img.dataset?.src || "") : "";
      if (src.startsWith("//")) src = `https:${src}`;
      const title = clean(a.getAttribute("title") || card.querySelector("[title]")?.getAttribute("title") || img?.alt || a.textContent || card.querySelector("h1,h2,h3")?.textContent);
      const pm = clean(card.textContent).match(/(\d{1,4}[.,]\d{2})\s?€|€\s?(\d{1,4}[.,]\d{2})/);
      const price = pm ? Number((pm[1] || pm[2]).replace(",", ".")) : null;
      if (title.length >= 8 && title.length <= 400) out.set(key, { platform, source_id: m[1], url: href.split(/[?#]/)[0], title: title.slice(0, 300), image_url: /^https:\/\//.test(src) ? src : null, price, category: null });
      break;
    }
  }
  return [...out.values()].slice(0, 120);
}

/** Produits affichés par une recherche fournisseur (réglage autoSupplier) : ajoutés au catalogue commun, sans recherche Vinted. */
const autoSeen = new Map();
async function autoSeenProducts({ items }) {
  const st = await getSettings();
  if (st.autoSupplier === false || !st.shareAnalyses || !Array.isArray(items) || !items.length || !(await sb.getSession())) return { added: 0 };
  const now = Date.now();
  const fresh = items.filter((c) => ["aliexpress", "temu", "shein"].includes(c?.platform) && /^\d{3,25}$/.test(String(c.source_id || "")) && /^https:\/\//.test(c.url || "")
    && now - (autoSeen.get(`${c.platform}:${c.source_id}:${c.image_url ? 1 : 0}`) || 0) > 24 * 3600_000).slice(0, 60);
  if (!fresh.length) return { added: 0 };
  // Une fiche revue avec sa photo (chargée entre-temps) est renvoyée pour compléter le catalogue.
  fresh.forEach((c) => autoSeen.set(`${c.platform}:${c.source_id}:${c.image_url ? 1 : 0}`, now));
  while (autoSeen.size > 5000) autoSeen.delete(autoSeen.keys().next().value);
  let added = 0;
  for (let i = 0; i < fresh.length; i += 20) added += Number(await sb.rpc("aliedge_seen_products", { _products: fresh.slice(i, i + 20) }).catch(() => 0)) || 0;
  return { added };
}

async function importPage() {
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi pour ajouter des produits au catalogue.", 401, "auth");
  // Onglet de la page fournisseur : l'onglet actif de la fenêtre (le panneau latéral n'est pas un onglet).
  let [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || /^chrome-extension:/.test(tab.url || "")) [tab] = await chrome.tabs.query({ active: true, url: ["https://*.aliexpress.com/*", "https://*.aliexpress.fr/*", "https://*.aliexpress.us/*", "https://*.temu.com/*", "https://*.shein.com/*", "https://*.shein.fr/*"] });
  let host = "";
  try { host = new URL(tab?.url || "").hostname; } catch { /* onglet sans adresse */ }
  if (!tab?.id || !/(^|\.)(aliexpress\.[a-z.]+|temu\.com|shein\.[a-z.]+)$/.test(host)) throw new sb.ApiError("Ouvre une page de résultats AliExpress, Temu ou Shein (recherche, catégorie ou meilleures ventes), puis réessaie.", 400, "page");
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readProductCards });
  const cards = res?.result || [];
  if (!cards.length) throw new sb.ApiError("Aucun produit lisible sur cette page. Fais défiler la liste pour charger les produits, puis réessaie.", 400, "empty");
  let added = 0;
  for (let i = 0; i < cards.length; i += 20) {
    added += Number(await sb.rpc("aliedge_seen_products", { _products: cards.slice(i, i + 20) }).catch(() => 0)) || 0;
  }
  // Plus aucune recherche Vinted par produit : le serveur relie les produits ajoutés aux annonces déjà en base
  // en comparant les photos (zéro requête Vinted pour le compte du membre).
  await chrome.storage.local.set({ ae_import_queue: [], ae_import_total: 0 });
  chrome.alarms.clear("importq").catch(() => {});
  barapics({ action: "link" }).then((r) => { if (r?.linked) broadcast({ type: "catalog:linked", linked: r.linked }); }).catch(() => {});
  return { found: cards.length, added, queued: 0 };
}

let importRunning = false;
async function importQueueTick() {
  if (importRunning) return;
  importRunning = true;
  try {
    const { ae_import_queue: q = [] } = await chrome.storage.local.get("ae_import_queue");
    if (!q.length || !(await sb.getSession())) { chrome.alarms.clear("importq"); return; }
    const market = (await getSettings()).market || "fr";
    const batch = q.slice(0, 2);
    let done = 0;
    for (const c of batch) {
      try {
        const { items } = await vinted.searchText(buildQuery(c.title), { market });
        const good = items.filter((i) => i.relevance >= 0.5).sort((a, b) => b.relevance - a.relevance).slice(0, 40);
        await sb.rpc("aliedge_contribute", {
          _product: { platform: c.platform, source_id: c.source_id, url: c.url, title: c.title, image_url: c.image_url, price: c.price, currency: "EUR", category: c.category },
          _items: (await dropOwn(good)).map((i) => ({ vinted_id: i.vinted_id, market, title: i.title, brand: i.brand, size: i.size, condition: i.condition, price: i.price, currency: i.currency, photo_url: i.photo_url, url: i.url, favourites: i.favourites, seller_id: i.seller_id, status: "active" })),
        });
        done++;
      } catch (e) {
        if (STOP_CODES.has(e.code)) break; // pause ou budget : on reprend à la minute suivante
        done++; // produit illisible : on passe au suivant
      }
    }
    const left = q.slice(done);
    await chrome.storage.local.set({ ae_import_queue: left });
    if (!left.length) { chrome.alarms.clear("importq"); await chrome.storage.local.remove("ae_import_total"); }
    broadcast({ type: "import:progress" });
  } finally { importRunning = false; }
}

// ───────────────────────── Catalogue : ajout d'annonces Vinted par leur lien (données réelles)

async function importVintedLinks(links) {
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi pour ajouter des annonces.", 401, "auth");
  const found = [];
  for (const raw of String(links || "").split(/[\s,;]+/).filter(Boolean).slice(0, 20)) {
    let u;
    try { u = new URL(raw); } catch { continue; }
    const m = u.hostname.match(/(?:^|\.)vinted\.([a-z.]+)$/);
    const id = u.pathname.match(/\/items\/(\d+)/)?.[1];
    if (!m || !id) continue;
    const market = Object.keys(MARKETS).find((k) => MARKETS[k].host.endsWith(`vinted.${m[1]}`)) || "fr";
    found.push({ id, market });
  }
  if (!found.length) throw new sb.ApiError("Colle un ou plusieurs liens d'annonces Vinted (https://www.vinted.fr/items/…).", 400, "links");
  let items = [];
  const failed = [];
  for (const { id, market } of found) {
    try {
      const it = await vinted.itemDetails(id, market);
      if (it?.vinted_id) items.push(it); else failed.push(id);
    } catch (e) {
      failed.push(id);
      if (["paused", "blocked", "rate_limited"].includes(e.code)) break;
    }
    await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
  }
  const own = await ownSellerIds();
  const mine = items.filter((i) => own.has(Number(i.seller_id)));
  items = items.filter((i) => !own.has(Number(i.seller_id)));
  if (items.length) await sb.rpc("aliedge_report_items", { _items: items });
  if (mine.length && !items.length) throw new sb.ApiError("Ces annonces sont celles de ton propre compte Vinted : elles ne sont jamais publiées dans AliEdge.", 400, "invalid");
  return { added: items.length, sold: items.filter((i) => i.status === "sold").length, failed: failed.length };
}

// ───────────────────────── Barapics en API (même compte, mêmes crédits)

const aliOfficial = new Map();
async function barapics(body) {
  const session = await sb.getSession();
  if (!session) throw new sb.ApiError("Connecte-toi pour créer des photos.", 401, "auth");
  let res;
  try {
    res = await fetch(`${SITE_URL}/api/public/aliedge-photos`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify(body),
    });
  } catch {
    throw new sb.ApiError("Barapics ne répond pas. Vérifie ta connexion et réessaie.", 0, "network");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new sb.ApiError(data.error || "Création impossible pour le moment.", res.status, data.code || (res.status === 402 ? "quota" : ""));
  return data;
}


// ───────────────────────── Liens partenaires (AliExpress, Temu, Shein)
// Seulement quand le membre clique sur un lien fournisseur affiché par AliEdge, et si l'option est active (Compte → Réglages).
// Le prix ne change pas. Sans réponse rapide du serveur, le lien d'origine s'ouvre.

const AFF_HOST = /(^|\.)(aliexpress\.(com|fr|us)|temu\.com|shein\.(com|fr))$/i;
function isSupplierUrl(u) { try { const x = new URL(u); return x.protocol === "https:" && AFF_HOST.test(x.hostname); } catch { return false; } }
async function affiliateUrl(url) {
  if (!isSupplierUrl(url) || (await getSettings()).affiliateLinks === false || !(await sb.getSession())) return url;
  const { ae_aff: cache = {} } = await chrome.storage.local.get("ae_aff");
  const hit = cache[url];
  if (hit && Date.now() - hit.at < 7 * 86400_000) return hit.url || url;
  const r = await Promise.race([barapics({ action: "afflink", url }).catch(() => null), new Promise((res) => setTimeout(() => res(null), 2500))]);
  const out = r?.affiliate && /^https:\/\//.test(r.url || "") ? r.url : null;
  if (r) {
    cache[url] = { at: Date.now(), url: out };
    const keys = Object.keys(cache);
    if (keys.length > 500) for (const k of keys.sort((a, b) => cache[a].at - cache[b].at).slice(0, keys.length - 500)) delete cache[k];
    await chrome.storage.local.set({ ae_aff: cache });
  }
  return out || url;
}

// ───────────────────────── Barapics : lecture d'une fiche produit dans le navigateur du membre
// Quand le site du fournisseur bloque la lecture côté serveur (Shein, Temu…), Barapics demande à AliEdge
// d'ouvrir la fiche en arrière-plan dans le navigateur du membre et d'en lire le titre, le prix et les photos.

function waitTabComplete(tabId, timeout = 25_000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => { if (!done) { done = true; chrome.tabs.onUpdated.removeListener(listener); clearTimeout(t); resolve(ok); } };
    const listener = (id, info) => { if (id === tabId && info.status === "complete") finish(true); };
    const t = setTimeout(() => finish(false), timeout);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === "complete") finish(true); }).catch(() => finish(false));
  });
}

async function readProductForBarapics(url) {
  if (typeof url !== "string" || !/^https:\/\//.test(url) || !detectPlatform(url)) throw new Error("Lien de fiche produit AliExpress, Temu ou Shein attendu.");
  const id = sourceIdFromUrl(url);
  const tabs = await chrome.tabs.query({});
  let tab = tabs.find((t) => t.url && detectPlatform(t.url) && sourceIdFromUrl(t.url) === id && !t.discarded);
  let opened = false;
  if (!tab) {
    tab = await chrome.tabs.create({ url, active: false });
    opened = true;
    await waitTabComplete(tab.id);
  }
  try {
    let p = null;
    for (let i = 0; i < 10; i++) {
      p = await currentProduct(tab.id).catch(() => null);
      if (p?.title && p.images?.length) break;
      await new Promise((r) => setTimeout(r, 1200));
    }
    if (!p?.title || !p.images?.length) throw new Error("La fiche n'a pas pu être lue (vérification anti-robot ?). Ouvre-la dans un onglet, puis réessaie.");
    const price = p.price != null ? `${Number(p.price).toFixed(2).replace(".", ",")} ${p.currency === "EUR" ? "€" : p.currency}` : "";
    return { title: p.title, price, images: (p.images || []).filter((u) => /^https:\/\//.test(u)).slice(0, 12), url: p.url };
  } finally {
    if (opened) chrome.tabs.remove(tab.id).catch(() => {});
  }
}

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  let origin = "";
  try { origin = new URL(sender.url || sender.origin || "").hostname; } catch { /* inconnu */ }
  if (!/^(www\.)?barapics\.com$/.test(origin)) return false;
  if (msg?.type === "barapics:ping") { sendResponse({ ok: true, version: chrome.runtime.getManifest().version }); return false; }
  // Galerie Barapics : « Publier sur Leboncoin » sur un article (ses photos Barapics, le prix tapé par le membre).
  if (msg?.type === "barapics:lbcQueue") {
    (async () => {
      if (aeDisabled) throw err("AliEdge est désactivé dans l'extension (Réglages).");
      await bpArticles({ source: "barapics" });
      return handlers["lbc:queueBarapics"]({ items: msg.items });
    })().then((data) => sendResponse({ ok: true, data })).catch((e) => sendResponse({ ok: false, error: e?.message || "Action impossible." }));
    return true;
  }
  if (msg?.type === "barapics:readProduct") {
    readProductForBarapics(msg.url)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((e) => sendResponse({ ok: false, error: e?.message || "Lecture impossible." }));
    return true;
  }
  return false;
});

// ───────────────────────── Messages

// ───────────────────────── Avis IA d'une fiche fournisseur

/** Lu dans la page : note, ventes, boutique, livraison, caractéristiques et quelques avis visibles. */
function readProductExtras() {
  const txt = (el) => (el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "");
  const pick = (sels) => { for (const s of sels) { const el = document.querySelector(s); const t = txt(el); if (t) return t; } return ""; };
  const host = location.hostname;
  const out = { store: "", details: "", reviews: "", coupons: [] };
  if (/aliexpress/.test(host)) {
    out.store = pick(['[class*="store-header--storeName"]', '[class*="shop-name"]', '[data-pl="store-name"]', '[class*="storeName"]']);
    out.details = [pick(['[class*="dynamic-shipping"]', '[class*="shipping--wrap"]']), pick(['[class*="specification--list"]', '#nav-specification'])].filter(Boolean).join(" | ");
    out.reviews = [...document.querySelectorAll('[class*="list--itemReview"], [class*="review--content"], [class*="feedback-item"] [class*="content"]')].slice(0, 8).map(txt).filter(Boolean).join(" / ");
    out.coupons = [...document.querySelectorAll('[class*="coupon"], [class*="Coupon"]')].map(txt).filter((t) => t && t.length < 120 && /€|%|code|coupon/i.test(t)).slice(0, 6);
  } else if (/temu/.test(host)) {
    out.store = pick(['[class*="mallName"]', '[class*="storeName"]', '[class*="shop-name"]']);
    out.details = pick(['[class*="goodsDetail"]', '[class*="specification"]', '[class*="detail"]']);
    out.reviews = [...document.querySelectorAll('[class*="review"] [class*="content"], [class*="comment"] [class*="text"]')].slice(0, 8).map(txt).filter(Boolean).join(" / ");
    out.coupons = [...document.querySelectorAll('[class*="coupon"], [class*="Coupon"]')].map(txt).filter((t) => t && t.length < 120 && /€|%/i.test(t)).slice(0, 6);
  } else if (/shein/.test(host)) {
    out.store = pick(['[class*="store-name"]', '[class*="storeName"]']);
    out.details = pick(['.product-intro__description-table', '[class*="product-intro__description"]', '[class*="description"]']);
    out.reviews = [...document.querySelectorAll('.rate-des, [class*="review-content"], [class*="comment-content"]')].slice(0, 8).map(txt).filter(Boolean).join(" / ");
    out.coupons = [...document.querySelectorAll('[class*="coupon"], [class*="Coupon"]')].map(txt).filter((t) => t && t.length < 120 && /€|%/i.test(t)).slice(0, 6);
  }
  out.details = out.details.slice(0, 2400);
  out.reviews = out.reviews.slice(0, 2400);
  out.store = out.store.slice(0, 110);
  out.coupons = [...new Set(out.coupons)];
  return out;
}

async function productReview({ product, vinted = null, history = null }) {
  if (!(await sb.getSession())) throw new sb.ApiError("Connecte-toi pour demander l'avis IA.", 401, "auth");
  if (!product?.title || !product.platform) throw new sb.ApiError("Ouvre d'abord une fiche produit.", 400, "invalid");
  let extras = { store: "", details: "", reviews: "" };
  if (product.tabId) {
    try { const [r] = await chrome.scripting.executeScript({ target: { tabId: product.tabId }, func: readProductExtras }); extras = r?.result || extras; } catch { /* page fermée */ }
  }
  const rating = Number(product.rating);
  return barapics({
    action: "review", platform: product.platform, title: String(product.title).slice(0, 400),
    price: Number(product.priceEur) > 0 ? round2(product.priceEur) : null,
    rating: rating > 0 && rating <= 5 ? rating : null,
    orders: product.orders ? String(product.orders).slice(0, 80) : null,
    store: extras.store || null, details: extras.details || "", reviews: extras.reviews || "",
    images: [product.image, ...(product.images || [])].filter((u) => /^https:\/\//.test(u || "")).filter((u, i, a) => a.indexOf(u) === i).slice(0, 2),
    vinted: vinted ? { sell: vinted.sell ?? null, margin: vinted.margin ?? null, sold: vinted.sold ?? null } : null,
    history: history ? { min: history.low ?? null, max: history.high ?? null, days: history.days ?? 0 } : null,
  });
}

/** Coupons de la boutique affichés sur la fiche ouverte. */
async function pageCoupons() {
  const tab = await activeTab();
  if (!tab?.id || !detectPlatform(tab.url || "")) return [];
  try { const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: readProductExtras }); return r?.result?.coupons || []; } catch { return []; }
}

const handlers = {
  ...tourHandlers,
  ...channelHandlerMap,
  "sales:pending": async () => { const market = (await getSettings()).market || "fr"; return pendingSalesWithSupplier(MARKETS[market] ? market : "fr"); },
  "sales:link": async (msg) => linkSale(msg),
  "sales:unlink": async (msg) => unlinkSale(msg),
  "sales:candidates": async () => supplierCandidates(),
  "auth:state": async () => ({ me: await me(true), settings: await getSettings() }),
  "auth:signIn": async ({ email, password }) => { await sb.signIn(email, password); syncOwnSellers().catch(() => {}); return { me: await me(true) }; },
  "auth:signUp": async ({ email, password, marketing }) => {
    const r = await sb.signUp(email, password, marketing);
    return { confirm: r.confirm, me: r.session ? await me(true) : null };
  },
  "auth:recover": async ({ email }) => { await sb.recover(email); return {}; },
  "auth:google": async () => { await sb.signInWithGoogle(); syncOwnSellers().catch(() => {}); return { me: await me(true) }; },
  "auth:signOut": async () => { await sb.signOut(); meCache = { at: 0, value: null }; return {}; },
  "settings:set": async ({ patch }) => ({ settings: await setSettings(patch) }),
  "ae:state": async () => ({ disabled: aeDisabled, vintedRequests: !vinted.REQUESTS_OFF }),
  "ae:setDisabled": async ({ disabled }) => {
    aeDisabled = !!disabled;
    await chrome.storage.local.set({ ae_disabled: aeDisabled });
    if (aeDisabled) { await chrome.alarms.clearAll(); chrome.action.setBadgeText({ text: "OFF" }).catch(() => {}); }
    else { chrome.action.setBadgeText({ text: "" }).catch(() => {}); chrome.runtime.reload(); }
    return { disabled: aeDisabled };
  },
  "product:current": async () => currentProduct(),
  "analyze": async (msg) => runAnalysis(msg),
  "recompute": async (msg) => recompute(msg),
  "history:list": async () => getList(HISTORY_KEY),
  "history:clear": async () => { await chrome.storage.local.set({ [HISTORY_KEY]: [] }); return []; },
  "watch:list": async () => getList(WATCH_KEY),
  "watch:add": async ({ entry }) => addWatch(entry),
  "watch:remove": async ({ key }) => removeWatch(key),
  "catalog": async ({ filters = {} }) => {
    const args = {
      _search: filters.search || null, _platform: filters.platform || null, _category: filters.category || null,
      _sort: filters.sort || "sold", _min_sold: filters.minSold || 0, _limit: filters.limit || 30, _offset: filters.offset || 0,
    };
    // v2 : estimations (annonces similaires) sur demande, produits archivés visibles par l'admin seulement.
    try { return await sb.rpc("aliedge_catalog_v2", { ...args, _estimates: !!filters.estimates }); }
    catch { return sb.rpc("aliedge_catalog", args); }
  },
  // Admin : archiver un produit du catalogue (il n'est plus visible que par l'admin).
  "catalog:archive": async ({ productId, archived }) => sb.rpc("aliedge_set_archived", { _product_id: productId, _archived: !!archived }),
  "catalog:items": async ({ productId }) => sb.rpc("aliedge_product_items", { _product_id: productId }),
  // Fournisseur probable d'une annonce (proposé par le script de liaison) et vote du membre.
  "suggest:get": async ({ vintedId }) => {
    if (!Number.isSafeInteger(Number(vintedId)) || !(await sb.getSession())) return null;
    if ((await ownItemIds()).has(Number(vintedId))) return null;
    const rows = await sb.rpc("aliedge_suggestion_for", { _vinted_id: Number(vintedId) }).catch(() => null);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  },
  // File « Est-ce le même produit ? » du catalogue (ressemblances fortes à confirmer par les membres).
  "suggest:queue": async () => ((await sb.getSession()) ? sb.rpc("aliedge_suggestion_queue", { _limit: 12 }).catch(() => []) : []),
  "suggest:vote": async ({ productId, vintedId, same }) => {
    if (!/^[0-9a-f-]{36}$/.test(String(productId)) || !Number.isSafeInteger(Number(vintedId))) return null;
    return sb.rpc("aliedge_suggestion_vote", { _product_id: productId, _vinted_id: Number(vintedId), _same: !!same }).catch(() => null);
  },
  // Photos d'une annonce à déposer sur un autre site : lues directement si le site d'images le permet,
  // sinon par le serveur Barapics (CDN Vinted et fournisseurs seulement). Renvoyées en base64 (8 max).
  "photos:get": async ({ urls = [] }) => {
    const out = [];
    for (const u of (Array.isArray(urls) ? urls : []).filter((x) => /^https:\/\//.test(String(x))).slice(0, 10)) {
      let item = null;
      // Sites d'images sans autorisation pour l'extension (CDN Vinted…) : directement par le serveur, sans essai qui
      // finirait en erreur CORS dans la console de l'extension.
      const direct = /(^|\.)(alicdn\.com|aliexpress-media\.com|kwcdn\.com|ltwebstatic\.com|sheincdn\.com|qwjsryjrkwbfibavqici\.supabase\.co)$/.test(new URL(u).hostname);
      if (direct) try {
        const res = await fetch(u, { credentials: "omit" });
        if (res.ok) {
          const blob = await res.blob();
          if (/^image\//.test(blob.type) && blob.size < 6_000_000) {
            const buf = new Uint8Array(await blob.arrayBuffer());
            let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
            item = { type: blob.type, b64: btoa(bin) };
          }
        }
      } catch { /* site d'images qui refuse : on passe par le serveur */ }
      // Une coupure d'un instant ne doit pas faire perdre une photo : jusqu'à 3 essais.
      for (let k = 0; !item && k < 3; k++) {
        if (k) await new Promise((r) => setTimeout(r, 800 * k));
        try { const r = await barapics({ action: "imageproxy", url: u }); if (r?.b64) item = { type: r.type || "image/jpeg", b64: r.b64 }; }
        catch (e) { if (e?.status === 429 || e?.status === 413 || e?.code === "auth") break; }
      }
      if (item) out.push(item);
    }
    return out;
  },
  // Fiche officielle AliExpress (prix France, stock) : lue par le serveur avec la clé de l'app Drop Shipping.
  "aff:open": async ({ url }, sender) => {
    if (!isSupplierUrl(url)) throw new sb.ApiError("Lien invalide.", 400, "invalid");
    const target = await affiliateUrl(String(url));
    await chrome.tabs.create({ url: target, ...(sender?.tab ? { index: sender.tab.index + 1, openerTabId: sender.tab.id } : {}) });
    return {};
  },
  "ali:official": async ({ url }) => {
    const id = String(url || "").match(/\/item\/(\d{6,20})\.html/)?.[1];
    if (!id) return null;
    const hit = aliOfficial.get(id);
    if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.data;
    const data = await barapics({ action: "aliproduct", productId: id }).catch(() => null);
    const ok = data && !data.error && (data.price != null || data.title) ? data : null;
    aliOfficial.set(id, { at: Date.now(), data: ok });
    while (aliOfficial.size > 200) aliOfficial.delete(aliOfficial.keys().next().value);
    return ok;
  },
  "sales:suppliers": async ({ platform = "vinted", id }) => sb.rpc("aliedge_sale_suppliers", { _platform: platform === "lbc" ? "lbc" : "vinted", _id: Number(id) || 0, _limit: 6 }),
  "sales:feed": async ({ search = null, offset = 0, dropship = true } = {}) => sb.rpc("aliedge_sales_feed", { _search: search ? String(search).slice(0, 80) : null, _limit: 20, _offset: Math.max(0, Number(offset) || 0), _dropship: dropship !== false }),
  "saved:list": async () => sb.select("aliedge_saved", "select=product_id,note,created_at&order=created_at.desc"),
  "saved:add": async ({ productId }) => sb.insert("aliedge_saved", { product_id: productId }, true),
  "saved:remove": async ({ productId }) => sb.remove("aliedge_saved", `product_id=eq.${encodeURIComponent(productId)}`),
  "vinted:item": async ({ item, raw }) => { await reportVintedItem(item, raw); return {}; },
  "vinted:member": async (msg) => reportMember(msg),
  "vinted:cards": async (msg) => reportCards(msg),
  "lbc:cards": async (msg) => reportLbc(msg),
  "lbc:status": async () => ({ enabled: await syncLbcScript() }),
  "lbc:feed": async ({ search = null, offset = 0, dropship = true } = {}) => sb.rpc("aliedge_lbc_sales_feed", { _search: search ? String(search).slice(0, 80) : null, _limit: 20, _offset: Math.max(0, Number(offset) || 0), _dropship: dropship !== false }),
  "lbc:link": async (msg) => lbcLinkItem(msg),
  "catalog:autoSeen": async (msg) => autoSeenProducts(msg),
  "lbc:badges": async (msg) => lbcBadges(msg),
  "lbc:bestTimes": async (msg) => lbcBestTimes(msg),
  "lbc:replies": async () => (await chrome.storage.local.get("ae_lbc_replies")).ae_lbc_replies || null,
  "lbc:setReplies": async ({ replies }) => { await chrome.storage.local.set({ ae_lbc_replies: Array.isArray(replies) ? replies.map((r) => String(r).slice(0, 600)).filter(Boolean).slice(0, 12) : null }); return {}; },
  "lbc:offer": async ({ title, offer }) => {
    // Marge si le membre accepte l'offre : produit fournisseur relié (ou suggéré) + 2 € de warehouse + coût par vente.
    const [links, cands, st] = await Promise.all([saleLinks(), supplierCandidates(), getSettings()]);
    const m = title ? matchSale({ title }, links, cands) : null;
    const cost = (m?.price ?? null) == null ? null : Number(m.price) + 2 + (Number(st.costPerSale) || 0);
    const o = Number(offer);
    return { supplier: m ? { title: m.title, price: m.price, sure: m.sure } : null, cost, margin: cost != null && o > 0 ? Math.round((o - cost) * 100) / 100 : null, floor: cost != null ? Math.ceil(cost + 5) : null };
  },
  "vinted:isOwn": async ({ sellerId }) => ({ own: (await ownSellerIds()).has(Number(sellerId)) }),
  // Dernière annonce rédigée (texte Leboncoin) : reprise par l'assistant de dépôt sur leboncoin.fr.
  "lbc:listing": async () => {
    const { ae_lbc_listing: l, ae_lbc_queue: q } = await chrome.storage.local.get(["ae_lbc_listing", "ae_lbc_queue"]);
    return l && q ? { ...l, queue: { index: q.index, total: queueLen(q) } } : l || null;
  },
  // Publier rapidement sur Leboncoin (une annonce Vinted, ou plusieurs l'une après l'autre), comme Beebs et Opla.
  "lbc:open": async ({ listing }) => lbcOpen(listing),
  // « Reposter partout » : Beebs, Opla et Leboncoin s'ouvrent chacun avec l'annonce (site pas encore activé : le panneau le propose).
  // Adresse pour les sites qui la demandent (Beebs…) : saisie par le membre dans Compte, gardée dans ce navigateur.
  "settings:lbcCity": async () => String((await getSettings()).lbcCity || "").trim().slice(0, 80) || null,
  "settings:sellAddress": async () => String((await getSettings()).sellAddress || "").slice(0, 200) || null,
  // Publication automatique (Beebs, Opla seulement, à cocher dans Compte) : AliEdge clique sur « Publier » quand tout est rempli.
  "settings:autoPublish": async ({ ch }) => ["beebs", "opla"].includes(ch) && (await getSettings())[`autoPublish_${ch}`] === true,
  "xpost:all": async ({ listing }) => {
    const out = {};
    for (const ch of ["beebs", "opla", "depop"]) out[ch] = (await channelHandlerMap[`${ch}:open`]({ listing })).enabled;
    out.lbc = (await lbcOpen(listing)).enabled;
    return out;
  },
  "lbc:myItems": async () => {
    const { market, items } = await ownActiveItems();
    const posted = (await chrome.storage.local.get("ae_lbc_posted")).ae_lbc_posted || {};
    return items.map((i) => ({ id: i.vinted_id, title: i.title, price: i.price, photo: i.photo_url, url: i.url, market, posted: !!posted[i.vinted_id], sold: i.status === "sold" }));
  },
  "lbc:queue": async ({ ids = [], market = "fr" }) => {
    const list = ids.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 40);
    if (!list.length) throw err("Choisis au moins une annonce.");
    const mk = MARKETS[market] ? market : "fr";
    await chrome.storage.local.set({ ae_lbc_queue: { ids: list, index: 0, market: mk } });
    return lbcOpen(await listingFromVinted(list[0], mk));
  },
  "lbc:next": async ({ posted = true } = {}) => {
    const { ae_lbc_queue: q, ae_lbc_listing: cur } = await chrome.storage.local.get(["ae_lbc_queue", "ae_lbc_listing"]);
    if (posted && postedKey(cur)) await markLbcPosted(postedKey(cur), cur);
    if (!q || q.index + 1 >= queueLen(q)) { await chrome.storage.local.remove(["ae_lbc_queue", "ae_lbc_listing"]); return { done: true }; }
    q.index += 1;
    await chrome.storage.local.set({ ae_lbc_queue: q });
    await saveLbcListing(await queueListing(q, q.index));
    prefetchNext(q);
    return { done: false, index: q.index, total: queueLen(q), sell: LBC_DEPOSIT };
  },
  // Articles générés sur Barapics (même compte), regroupés par produit, prêts à publier sur Leboncoin.
  // Classer un article « posté sur Leboncoin » à la main (ou le remettre à poster) : gardé sur le compte.
  // Clic sur « Publier » dans Leboncoin : l'annonce en cours passe dans « Postés » tout de suite.
  "lbc:markCurrent": async ({ recent = false } = {}) => {
    const { ae_lbc_listing: cur } = await chrome.storage.local.get("ae_lbc_listing");
    // Confirmation vue sans clic détecté : seulement pour une annonce préparée dans les 3 dernières heures.
    if (recent && !(Date.now() - Number(cur?.at || 0) < 3 * 3600e3)) return {};
    if (postedKey(cur)) await markLbcPosted(postedKey(cur), cur);
    return {};
  },
  "bp:markPosted": async ({ key, posted = true, title = null, price = null }) => {
    const k = String(key || "").slice(0, 600);
    if (!k) throw err("Article introuvable.");
    if (posted) { await markLbcPosted(`bp:${k}`, { title, price }); return { posted: true }; }
    const p = (await chrome.storage.local.get("ae_lbc_posted")).ae_lbc_posted || {};
    delete p[`bp:${k}`];
    await chrome.storage.local.set({ ae_lbc_posted: p });
    await sb.remove("aliedge_lbc_posts", `item_key=eq.${encodeURIComponent(k)}`).catch((e) => noteError("lbc:unpost", e));
    return { posted: false };
  },
  "bp:articles": async ({ cursor = 0 } = {}) => bpArticles({ cursor: Math.max(0, Number(cursor) || 0) }),
  "lbc:queueBarapics": async ({ items = [] }) => {
    const list = (Array.isArray(items) ? items : []).map((i) => ({ key: String(i?.key || "").slice(0, 600), price: Math.max(0, Math.min(99999, Math.round(Number(i?.price) || 0))) })).filter((i) => i.key).slice(0, 100);
    if (!list.length) throw err("Choisis au moins un article.");
    if (list.some((i) => !i.price)) throw err("Indique le prix de chaque article choisi.");
    const first = await listingFromBarapics(list[0]);
    const q = { items: list, index: 0 };
    await chrome.storage.local.set({ ae_lbc_queue: q });
    // Choisis et envoyés vers Leboncoin = classés « Postés » tout de suite (« ↩ » pour en remettre un dans « À poster »).
    await Promise.all(list.map((it) => markLbcPosted(`bp:${it.key}`, { price: it.price, title: it.key === list[0].key ? first.title : null }))).catch(() => {});
    prefetchNext(q);
    return lbcOpen(first);
  },
  "lbc:stopQueue": async () => { lbcPrefetch = null; await chrome.storage.local.remove(["ae_lbc_queue", "ae_lbc_listing"]); return {}; },
  "lbc:clearListing": async ({ posted = true } = {}) => {
    const cur = (await chrome.storage.local.get("ae_lbc_listing")).ae_lbc_listing;
    if (posted && postedKey(cur)) await markLbcPosted(postedKey(cur), cur);
    await chrome.storage.local.remove("ae_lbc_listing"); return {};
  },
  // Annonces Vinted du membre déjà publiées ailleurs (repère sur Vinted).
  // Profil Vinted du membre ouvert : ses annonces en ligne (pour « Reposter sur un autre site »).
  "vinted:ownItems": async ({ items = [], sellerId = null, market = "fr", single = false }) => {
    const list = (Array.isArray(items) ? items : []).slice(0, 300).map((i) => ({ vinted_id: Number(i.vinted_id), title: String(i.title || "").slice(0, 200), price: Number(i.price) || null, photo_url: /^https:\/\//.test(i.photo_url || "") ? i.photo_url : null, url: /^https:\/\//.test(i.url || "") ? i.url : null, status: i.status === "sold" ? "sold" : "active" })).filter((i) => i.vinted_id > 0);
    if (sellerId) await addOwnSeller(Number(sellerId), MARKETS[market] ? market : "fr");
    // Page d'une seule annonce : on ne remplace pas la liste du dressing.
    if (list.length && !single) await chrome.storage.local.set({ ae_own_items: { at: Date.now(), market: MARKETS[market] ? market : "fr", items: list } });
    await registerOwnItems(list.map((i) => i.vinted_id), sellerId, market);
    trackOwnSales(list);
    return { saved: list.length };
  },
  // Gestion (compte du membre, tables aliedge_stock / aliedge_sales protégées par RLS) : stock par lot et ventes.
  "gestion:list": async () => {
    const [stock, sales] = await Promise.all([
      sb.select("aliedge_stock", "select=id,sku,title,lot,supplier,qty,unit_cost,note,created_at&order=created_at.desc&limit=2000"),
      sb.select("aliedge_sales", "select=id,sold_at,platform,title,stock_id,lot,price,fees,shipping,cost,note&order=sold_at.desc,created_at.desc&limit=3000"),
    ]);
    return { stock: stock || [], sales: sales || [] };
  },
  "gestion:saveStock": async ({ row }) => {
    const r = cleanGestion(row, "stock");
    await sb.insert("aliedge_stock", r, true);
    return { id: r.id };
  },
  "gestion:saveSale": async ({ row }) => {
    const r = cleanGestion(row, "sale");
    await sb.insert("aliedge_sales", r, true);
    // Vente reliée à une ligne de stock : une pièce de moins.
    if (!row?.id && r.stock_id) {
      const [st] = (await sb.select("aliedge_stock", `select=id,sku,title,lot,supplier,qty,unit_cost,note&id=eq.${r.stock_id}`)) || [];
      if (st && st.qty > 0) await sb.insert("aliedge_stock", { ...st, qty: st.qty - 1, updated_at: new Date().toISOString() }, true);
    }
    return { id: r.id };
  },
  "gestion:delete": async ({ kind, id }) => {
    if (!/^[0-9a-f-]{36}$/.test(String(id))) throw err("Ligne introuvable.");
    await sb.remove(kind === "stock" ? "aliedge_stock" : "aliedge_sales", `id=eq.${id}`);
    return {};
  },
  "journal:list": async () => (await chrome.storage.local.get("ae_journal")).ae_journal || [],
  "journal:clear": async () => { await chrome.storage.local.remove("ae_journal"); return {}; },
  // Dressing sauvegardé : les annonces Vinted relevées sur les pages que le membre a ouvertes (aucune requête),
  // avec, pour chacune, les sites où elle est déjà publiée.
  "dressing:list": async () => {
    const chs = ["lbc", ...Object.keys(CHANNELS)];
    const g = await chrome.storage.local.get(["ae_own_items", ...chs.map((c) => `ae_${c}_posted`)]);
    const own = g.ae_own_items || { items: [] };
    return { at: own.at || null, market: own.market || "fr", channels: chs.map((c) => ({ ch: c, label: c === "lbc" ? "Leboncoin" : CHANNELS[c].label })), items: (own.items || []).map((i) => ({ id: i.vinted_id, title: i.title, price: i.price, photo: i.photo_url, url: i.url, sold: i.status === "sold", on: chs.filter((c) => (g[`ae_${c}_posted`] || {})[i.vinted_id]) })) };
  },
  "vinted:postedIds": async () => {
    const chs = ["lbc", ...Object.keys(CHANNELS)];
    const g = await chrome.storage.local.get(chs.map((c) => `ae_${c}_posted`));
    return Object.fromEntries(chs.map((c) => [c, Object.keys(g[`ae_${c}_posted`] || {})]));
  },
  "lbc:saveListing": async ({ listing }) => { await saveLbcListing(listing); return {}; },
  // Produit fournisseur relié à une annonce (titre) : pour « Confier à la warehouse » depuis Leboncoin.
  "lbc:itemInfo": async ({ title }) => { const [links, cands] = await Promise.all([saleLinks(), supplierCandidates()]); const m = matchSale({ title }, links, cands); return m ? { url: m.url, title: m.title, price: m.price, platform: m.platform, sure: m.sure } : null; },
  "lbc:profile": async (msg) => reportLbcProfile(msg),
  "lbc:trackedIds": async () => lbcTrackedIds(),
  "lbc:track": async (msg) => lbcTrack(msg),
  "lbc:untrack": async ({ seller }) => { await sb.rpc("aliedge_lbc_tracker_remove", { _seller: String(seller) }); lbcTracked = null; return {}; },
  "lbc:trackers": async () => sb.rpc("aliedge_lbc_trackers"),
  "lbc:trackerItems": async ({ seller }) => sb.rpc("aliedge_lbc_tracker_items", { _seller: String(seller) }),
  "tracker:add": async (msg) => addTracker(msg),
  "vinted:sellerHere": async () => sellerOnPage(),
  "guard:status": () => vinted.guardStatus(),
  "update:state": async () => {
    const r = await chrome.storage.local.get(["ae_update_ready", "ae_whatsnew"]);
    return { version: chrome.runtime.getManifest().version, ready: r.ae_update_ready || null, whatsnew: r.ae_whatsnew || null };
  },
  "update:apply": async () => { setTimeout(() => chrome.runtime.reload(), 300); return {}; },
  "update:seen": async () => { await chrome.storage.local.remove("ae_whatsnew"); return {}; },
  "tracker:list": async () => sb.rpc("aliedge_trackers"),
  "tracker:items": async ({ id }) => sb.rpc("aliedge_tracker_items", { _id: id }),
  "tracker:recap": async ({ id }) => sb.rpc("aliedge_competitor_recap", { _id: id }),
  "competitor:ids": async () => getCompetitorIds(),
  // Vendeur d'une annonce déjà connue , lu dans la base commune.
  "competitor:sellerOf": async ({ itemId }) => {
    const id = Number(itemId);
    if (!Number.isSafeInteger(id) || id <= 0 || !(await sb.getSession())) return null;
    const rows = await sb.rpc("aliedge_item_seller", { _vinted_id: id }).catch(() => null);
    return Array.isArray(rows) ? rows[0] || null : rows;
  },
  "competitor:sales": async () => { const st = await salesState(); return { feed: st.feed, notify: st.notify !== false }; },
  "competitor:salesNotify": async ({ on }) => { const st = await salesState(); st.notify = !!on; await chrome.storage.local.set({ [SALES_KEY]: st }); return { notify: st.notify }; },
  "competitor:checkSales": async () => { await checkCompetitorSales(); const st = await salesState(); return { feed: st.feed }; },
  "niche:search": async (msg) => nicheSearch(msg),
  "item:link": async (msg) => linkItem(msg),
  "diagnostic:run": async (msg) => diagnosticRun(msg),
  "diagnostic:last": async () => (await chrome.storage.local.get("ae_diagnostic")).ae_diagnostic || null,
  // Second clic sur « Concurrent suivi » (sur Vinted) : le suivi s'arrête.
  "competitor:remove": async ({ sellerId, market }) => {
    const rows = await sb.rpc("aliedge_trackers");
    const t = (rows || []).find((x) => Number(x.seller_id) === Number(sellerId) && x.market === (MARKETS[market] ? market : "fr") && new Date(x.expires_at).getTime() > Date.now());
    if (t) await sb.rpc("aliedge_tracker_remove", { _id: t.id });
    competitorIds = null;
    return { removed: !!t };
  },
  "product:changed": async (_msg, sender) => { if (sender.tab?.active) broadcast({ type: "tab:changed" }); return {}; },
  // Bouton Barapics des fiches produit : ouvre Barapics avec le lien du produit, à côté de l'onglet en cours.
  "open:barapics": async ({ url }, sender) => {
    let u;
    try { u = new URL(String(url)); } catch { throw new sb.ApiError("Lien du produit illisible.", 400, "invalid"); }
    if (!/(^|\.)(aliexpress\.(com|fr|us)|temu\.com|shein\.(com|fr))$/.test(u.hostname)) throw new sb.ApiError("Seules les fiches AliExpress, Temu et Shein sont acceptées.", 400, "invalid");
    const target = `https://barapics.com/app?url=${encodeURIComponent(u.toString())}&utm_source=aliedge&utm_medium=extension&utm_campaign=product_button`;
    await chrome.tabs.create({ url: target, ...(sender.tab ? { index: sender.tab.index + 1, openerTabId: sender.tab.id } : {}) });
    return {};
  },
  // Relu au plus toutes les 2 min à l'ouverture du catalogue : la maintenance s'applique (et se lève) presque tout de suite.
  "remote:catalogMaintenance": async () => { if (Date.now() - remoteAt > 120_000) await refreshRemote().catch(() => {}); return remote.catalog_maintenance === "on"; },
  "remote:message": async () => (remote.message ? String(remote.message).slice(0, 300) : null),
  "tracker:remove": async ({ id }) => { competitorIds = null; return sb.rpc("aliedge_tracker_remove", { _id: id }); },
  "community:stats": async () => sb.publicRpc("aliedge_public_stats"),
  "catalog:importPage": async () => importPage(),
  "catalog:importStatus": async () => { const r = await chrome.storage.local.get(["ae_import_queue", "ae_import_total"]); return { left: (r.ae_import_queue || []).length, total: r.ae_import_total || 0 }; },
  "catalog:importVinted": async ({ links }) => importVintedLinks(links),
  "barapics": async ({ body }) => barapics(body),
  "alerts:get": async () => { const r = await barapics({ action: "alerts:get" }); await chrome.storage.local.set({ ae_alerts: r }); return r; },
  "alerts:set": async ({ patch }) => { await barapics({ action: "alerts:set", ...patch }); const r = await barapics({ action: "alerts:get" }); await chrome.storage.local.set({ ae_alerts: r }); return r; },
  "alerts:telegramLink": async () => barapics({ action: "alerts:telegramLink" }),
  "alerts:test": async () => barapics({ action: "alerts:send", test: true, alerts: [] }),
  "picks": async () => sb.rpc("aliedge_picks_feed"),
  "challenge": async () => sb.rpc("aliedge_skool_challenge"),
  "trends": async ({ days = 30 }) => sb.rpc("aliedge_market_trends", { _days: days }),
  "product:history": async ({ productId }) => sb.rpc("aliedge_product_history", { _product_id: productId }),
  "catalog:stats": async ({ ids = [] }) => sb.rpc("aliedge_product_stats", { _ids: (ids || []).map(String).slice(0, 50) }),
  "pending:take": async () => {
    const r = await chrome.storage.session.get("ae_pending");
    await chrome.storage.session.remove("ae_pending");
    const p = r.ae_pending;
    return p && Date.now() - p.at < 60_000 ? p : null;
  },
  "open:panel": async (msg, sender) => {
    if (sender.tab?.id != null) {
      // sidePanel.open doit partir avant tout await pour garder le geste de l'utilisateur.
      const opening = chrome.sidePanel.open({ tabId: sender.tab.id });
      await chrome.storage.session.set({ ae_pending: msg.route === "concurrents" ? { route: "concurrents", at: Date.now() } : { analyze: true, at: Date.now() } });
      await opening;
      broadcast({ type: "pending" });
    }
    return {};
  },
  "open:tab": async ({ hash = "" }) => { await chrome.tabs.create({ url: chrome.runtime.getURL(`app/app.html?mode=tab#${hash}`) }); return {}; },
  "settings:pill": async () => ({ showPill: (await getSettings()).showPill }),
  "vinted:self": async ({ id, market, login }) => { await addOwnSeller(id, MARKETS[market] ? market : "fr", login); return {}; },
  // Diagnostic anonyme de la reconnaissance du compte Vinted (aucun identifiant) : visible dans les erreurs de l'admin.
  // Clochette discrète : il ne reste qu'à cliquer sur « Publier » (une fois par annonce, désactivable dans Réglages).
  // Joué par la page elle-même (l'ancienne autorisation « offscreen » bloquait la publication sur le Chrome Web Store).
  "sound:post": async (_msg, sender) => {
    if ((await getSettings()).postSound === false || sender?.tab?.id == null) return { played: false };
    try {
      const [r] = await chrome.scripting.executeScript({ target: { tabId: sender.tab.id }, func: chimeInPage });
      return { played: !!r?.result };
    } catch { return { played: false }; }
  },
  "lbc:fillDiag": async ({ info }) => { const t = String(info || "").replace(/[^\p{L}\p{N} .,'’/|·:()&-]/gu, "").slice(0, 400); if (t.length > 5) noteError("diag:lbcfill", t); return {}; },
  "vinted:selfDiag": async ({ info }) => { if (/^[a-zA-Z=\- ]{5,120}$/.test(String(info || ""))) noteError("diag:whoami", String(info)); return {}; },
  "own:list": async () => (await chrome.storage.local.get(OWN_KEY))[OWN_KEY] || [],
  // Achat malin
  "prices:history": async (msg) => priceHistory(msg),
  "compare:start": async (msg) => compareStart(msg),
  "compare:session": async (_msg, sender) => { const { ae_compare: all = {} } = await chrome.storage.session.get("ae_compare"); const s = all[sender.tab?.id]; return s ? { ref: s.ref, query: s.query } : null; },
  "compare:cards": async (msg, sender) => compareCards(msg, sender),
  "compare:end": async (_msg, sender) => { const { ae_compare: all = {} } = await chrome.storage.session.get("ae_compare"); delete all[sender.tab?.id]; await chrome.storage.session.set({ ae_compare: all }); return {}; },
  "imagesearch:run": async ({ image, hint }) => barapics({ action: "imagesearch", image: String(image || "").slice(0, 380_000), ...(hint ? { hint: String(hint).slice(0, 180) } : {}) }),
  "review:run": async (msg) => productReview(msg),
  "coupons:list": async ({ platform }) => sb.rpc("aliedge_coupons_list", { _platform: platform }),
  "coupons:add": async ({ platform, code, note = null }) => sb.rpc("aliedge_coupon_add", { _platform: platform, _code: String(code || "").slice(0, 40), _note: note ? String(note).slice(0, 140) : null }),
  "coupons:vote": async ({ id, ok }) => sb.rpc("aliedge_coupon_vote", { _id: id, _ok: !!ok }),
  "coupons:page": async () => pageCoupons(),
  "capture:done": async ({ rect }, sender) => {
    // La fenêtre du panneau s'ouvre d'abord : c'est le geste du membre qui l'autorise.
    const opening = sender.tab?.windowId != null ? chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {}) : null;
    const { ae_capture: cap } = await chrome.storage.session.get("ae_capture");
    await chrome.storage.session.remove("ae_capture");
    if (!cap || cap.tabId !== sender.tab?.id || Date.now() - cap.at > 10 * 60_000) throw new sb.ApiError("Capture expirée, recommence.", 400, "invalid");
    const data = await cropShot(cap.shot, rect || {});
    await opening;
    await openImageSearch({ data });
    return {};
  },
  "capture:start": async () => { const t = await activeTab(); await startCapture(t); return {}; },
};

// ───────────────────────── Ventes à expédier → produit fournisseur (pour la warehouse)
// Les liens « titre d'annonce → produit fournisseur » restent dans ce navigateur (ae_sale_links).
const SALE_LINKS_KEY = "ae_sale_links";

function cleanSupplier(x) {
  if (!x || !/^https:\/\//.test(String(x.url || ""))) return null;
  const price = Number(x.price);
  return {
    url: String(x.url).slice(0, 600),
    title: String(x.title || "").slice(0, 200),
    price: Number.isFinite(price) && price > 0 ? Math.round(price * 100) / 100 : null,
    image: /^https:\/\//.test(String(x.image || "")) ? String(x.image).slice(0, 600) : null,
    platform: ["aliexpress", "temu", "shein"].includes(x.platform) ? x.platform : (detectPlatform(String(x.url)) || null),
  };
}
async function saleLinks() { return (await chrome.storage.local.get(SALE_LINKS_KEY))[SALE_LINKS_KEY] || {}; }
async function linkSale({ title, supplier }) {
  const key = titleKey(title);
  const sup = cleanSupplier(supplier);
  if (!key || !sup) throw Object.assign(new Error("Lien fournisseur invalide (il doit commencer par https://)."), { code: "invalid" });
  const links = await saleLinks();
  links[key] = { ...sup, at: Date.now() };
  const keys = Object.keys(links);
  if (keys.length > 400) keys.sort((a, b) => (links[a].at || 0) - (links[b].at || 0)).slice(0, keys.length - 400).forEach((k) => delete links[k]);
  await chrome.storage.local.set({ [SALE_LINKS_KEY]: links });
  return { ok: true };
}
async function unlinkSale({ title }) {
  const links = await saleLinks();
  delete links[titleKey(title)];
  await chrome.storage.local.set({ [SALE_LINKS_KEY]: links });
  return { ok: true };
}
/** Produits analysés, candidats pour relier une vente. */
async function supplierCandidates() {
  const hist = await getList(HISTORY_KEY).catch(() => []);
  const seen = new Set();
  return hist.map((e) => ({ ...cleanSupplier({ ...e.product, price: e.product?.priceEur ?? e.product?.price }), query: e.query || "" }))
    .filter((c) => c.url && !seen.has(c.url) && seen.add(c.url));
}
/** Ventes à expédier, chacune avec son produit fournisseur (sûr ou suggéré). */
async function pendingSalesWithSupplier(market) {
  const [sales, links, cands] = await Promise.all([vinted.pendingSales(market), saleLinks(), supplierCandidates()]);
  return sales.map((s) => {
    const m = matchSale(s, links, cands);
    return { ...s, supplier: m ? { url: m.url, title: m.title, price: m.price, image: m.image, platform: m.platform, sure: m.sure } : null };
  });
}

// ───────────────────────── Warehouse (ivanbara.com/warehouse) : ventes Vinted pas encore expédiées, à confier en un clic.
// Seule la page de la warehouse peut demander ces ventes (externally_connectable), et seulement pour le compte Vinted
// ouvert dans ce navigateur. Rien n'est envoyé ailleurs que dans cette page.
const WH_ORIGINS = ["https://ivanbara.com", "https://www.ivanbara.com"];
// Page web AliEdge (ivanbara.com/aliedge/app) : publier sur Leboncoin depuis le site. La page affiche la liste et le prix ;
// l'extension garde la session, rédige l'annonce et remplit Leboncoin (la page n'obtient que la liste des articles).
const LBCWEB_TYPES = { "lbcweb:ping": 1, "lbcweb:articles": 1, "lbcweb:queue": 1, "lbcweb:openApp": 1, "lbcweb:city": 1, "lbcweb:fbQueue": 1, "lbcweb:chQueue": 1, "lbcweb:fbPosted": 1 };
chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  let u = null;
  try { u = new URL(sender.url || ""); } catch { return false; }
  if (!WH_ORIGINS.includes(u.origin) || !/^\/aliedge\/app\/?$/.test(u.pathname) || !LBCWEB_TYPES[msg?.type]) return false;
  (async () => {
    if (aeDisabled) throw Object.assign(new Error("AliEdge est désactivé dans l'extension (Réglages)."), { code: "disabled" });
    if (msg.type === "lbcweb:ping") {
      const m = await me().catch(() => null);
      return { fb: true, chq: ["facebook", "depop", "grailed"], city: String((await getSettings()).lbcCity || ""), version: chrome.runtime.getManifest().version, email: m && !m.anonymous ? m.email || null : null, signedIn: !!(m && !m.anonymous), lbc: await syncLbcScript().catch(() => false) };
    }
    // Ville des annonces Leboncoin : lue (city absent) ou enregistrée depuis la page web, la même que dans Réglages.
    if (msg.type === "lbcweb:city") {
      if (typeof msg.city === "string") await setSettings({ lbcCity: msg.city.replace(/\s+/g, " ").trim().slice(0, 80) });
      return { city: String((await getSettings()).lbcCity || "") };
    }
    // Même liste publiée sur Facebook Marketplace : AliEdge ouvre « Créer une annonce » et remplit, tu publies.
    if (msg.type === "lbcweb:fbQueue") {
      if (!(await chrome.permissions.contains({ origins: CHANNELS.facebook.origins }).catch(() => false))) {
        await chrome.tabs.create({ url: chrome.runtime.getURL("app/app.html?mode=tab#/compte?facebook=1") });
        return { enabled: false };
      }
      await setSettings({ facebook: true }).catch(() => {});
      await syncChannelScript("facebook").catch(() => {});
      return channelHandlerMap["facebook:queueBarapics"]({ items: msg.items });
    }
    // Même liste sur Depop ou Grailed (page ivanbara.com) : formulaire de vente rempli en série, le membre publie.
    if (msg.type === "lbcweb:chQueue" && ["facebook", "depop", "grailed"].includes(msg.ch)) {
      const ch = msg.ch;
      if (!(await chrome.permissions.contains({ origins: CHANNELS[ch].origins }).catch(() => false))) {
        await chrome.tabs.create({ url: chrome.runtime.getURL(`app/app.html?mode=tab#/compte?${ch}=1`) });
        return { enabled: false };
      }
      await setSettings({ [ch]: true }).catch(() => {});
      await syncChannelScript(ch).catch(() => {});
      return channelHandlerMap[`${ch}:queueBarapics`]({ items: msg.items });
    }
    if (msg.type === "lbcweb:fbPosted") return { keys: await channelHandlerMap["facebook:postedKeys"]() };
    if (msg.type === "lbcweb:openApp") { await chrome.tabs.create({ url: chrome.runtime.getURL("app/app.html#/leboncoin") }); return {}; }
    if (msg.type === "lbcweb:articles") return bpArticles({ cursor: Math.max(0, Number(msg.cursor) || 0) });
    return handlers["lbc:queueBarapics"]({ items: msg.items });
  })().then((data) => sendResponse({ ok: true, data })).catch((e) => sendResponse({ ok: false, error: e?.message || "Action impossible.", code: e?.code || "" }));
  return true;
});

/** Fiche déjà connue de ce navigateur : onglet ouvert, sinon produits analysés récemment. Rien n'est chargé. */
async function knownProduct(link) {
  const id = sourceIdFromUrl(link), site = detectPlatform(link);
  if (!id || !site) return null;
  const tab = (await chrome.tabs.query({})).find((t) => t.url && !t.discarded && detectPlatform(t.url) === site && sourceIdFromUrl(t.url) === id);
  const p = tab ? await currentProduct(tab.id).catch(() => null) : null;
  if (p?.images?.length) return p;
  const e = (await getList(HISTORY_KEY).catch(() => [])).find((x) => x.product?.platform === site && String(x.product?.source_id || "") === id);
  return e?.product ? { ...e.product, images: e.product.images || (e.product.image ? [e.product.image] : []) } : null;
}

chrome.runtime.onMessageExternal.addListener((msg, sender, sendResponse) => {
  let origin = "";
  try { origin = new URL(sender.url || sender.origin || "").origin; } catch { /* inconnu */ }
  if (!WH_ORIGINS.includes(origin) || !/^\/warehouse/.test(new URL(sender.url || "https://x/").pathname)) return false;
  if (msg?.type === "wh:ping") { sendResponse({ ok: true, version: chrome.runtime.getManifest().version }); return false; }
  // Photo et fiche des articles déposés à la warehouse, lues sans cookies sur le site du fournisseur (lib/wh-photos.js).
  if (msg?.type === "wh:productImages") {
    (async () => {
      if (aeDisabled) throw Object.assign(new Error("AliEdge est désactivé dans l'extension (Réglages)."), { code: "disabled" });
      const { ae_wh_pauses: pauses = {} } = await chrome.storage.local.get("ae_wh_pauses");
      const open = msg.open === true && Array.isArray(msg.urls) && msg.urls.length === 1 ? readProductForBarapics : null;
      const r = await productImages(msg.urls, { pauses, local: knownProduct, open, image: localImage });
      await chrome.storage.local.set({ ae_wh_pauses: r.pauses });
      return r.items;
    })().then((data) => sendResponse({ ok: true, data })).catch((e) => sendResponse({ ok: false, error: e?.message || "Lecture impossible.", code: e?.code || "" }));
    return true;
  }
  if (msg?.type !== "wh:pendingSales") return false;
  (async () => {
    const market = (await getSettings()).market || "fr";
    return pendingSalesWithSupplier(MARKETS[market] ? market : "fr");
  })().then((data) => sendResponse({ ok: true, data })).catch((e) => sendResponse({ ok: false, error: e?.message || "Lecture impossible.", code: e?.code || "" }));
  return true;
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = handlers[msg?.type];
  if (!h) return false;
  // Extension désactivée : seuls les réglages et l'état répondent (pour pouvoir la réactiver).
  if (aeDisabled && !["ae:state", "ae:setDisabled", "settings:get", "auth:state", "update:state"].includes(msg.type)) { sendResponse({ ok: false, error: "AliEdge est désactivé (Réglages).", code: "disabled" }); return false; }
  // Les pages web ne peuvent appeler que les messages prévus pour les scripts de contenu.
  const fromContent = sender.tab && !sender.url?.startsWith(`chrome-extension://${chrome.runtime.id}/`);
  if (fromContent && !["vinted:self", "vinted:selfDiag", "lbc:fillDiag", "sound:post", "lbc:markCurrent", "compare:session", "compare:cards", "compare:end", "capture:done", "coupons:list", "coupons:add", "coupons:vote", "open:panel", "vinted:item", "vinted:member", "vinted:cards", "lbc:cards", "lbc:profile", "lbc:trackedIds", "lbc:track", "lbc:untrack", "catalog:autoSeen", "lbc:link", "lbc:listing", "lbc:itemInfo", "lbc:badges", "lbc:bestTimes", "lbc:replies", "lbc:offer", "lbc:saveListing", "lbc:open", "lbc:next", "lbc:stopQueue", "lbc:clearListing", "vinted:postedIds", "vinted:ownItems", "photos:get", "xpost:all", "settings:sellAddress", "settings:lbcCity", "settings:autoPublish", "vinted:isOwn", "suggest:get", "suggest:vote", "settings:pill", "tracker:add", "competitor:ids", "competitor:sellerOf", "competitor:remove", "open:barapics", "product:changed", "aff:open", ...TOUR_CONTENT_TYPES, ...CHANNEL_CONTENT_TYPES].includes(msg.type)) return false;
  Promise.resolve(h(msg, sender))
    .then((data) => sendResponse({ ok: true, data }))
    .catch((e) => {
      if (!e?.code || !["auth", "limit", "invalid", "paused", "budget", "rate_limited", "blocked", "empty_query"].includes(e.code)) noteError(msg.type, e);
      sendResponse({ ok: false, error: e?.message || "Erreur inattendue.", code: e?.code || "" });
    });
  return true;
});

// Petite clochette très légère (synthétisée, aucun fichier). Exécutée dans la page : doit rester autonome.
// Chrome la laisse muette si le membre n'a encore rien touché dans la page.
async function chimeInPage() {
  const ctx = new AudioContext();
  if (ctx.state !== "running") await Promise.race([ctx.resume().catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
  if (ctx.state !== "running") { ctx.close().catch(() => {}); return false; }
  const t = ctx.currentTime + 0.02;
  const out = ctx.createGain();
  out.gain.value = 0.09; // très discret
  out.connect(ctx.destination);
  // Deux petites notes de clochette (harmoniques légèrement désaccordées, décroissance rapide).
  for (const [f, at] of [[1568, 0], [2093, 0.11]]) {
    for (const [mult, vol] of [[1, 1], [2.76, 0.25], [5.4, 0.08]]) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f * mult;
      g.gain.setValueAtTime(0, t + at);
      g.gain.linearRampToValueAtTime(vol, t + at + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.9);
      o.connect(g); g.connect(out);
      o.start(t + at); o.stop(t + at + 1);
    }
  }
  setTimeout(() => ctx.close().catch(() => {}), 1500);
  return true;
}
