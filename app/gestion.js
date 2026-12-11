// Onglet « Gestion » : ventes et marges, stock par lot, dressing sauvegardé, bordereaux 10×15, prix par plateforme,
// journal des publications. Tout ce qui est lu vient du compte du membre (tables protégées) ou de cet ordinateur :
// aucune requête vers Vinted, Leboncoin ou les autres sites.
import { labelZone, buildLabelPdf, LABEL_W, LABEL_H } from "./labels.js";

const PLATFORMS = [["vinted", "Vinted"], ["leboncoin", "Leboncoin"], ["beebs", "Beebs"], ["opla", "Opla"], ["depop", "Depop"], ["facebook", "Facebook"], ["ebay", "eBay"], ["vestiaire", "Vestiaire"], ["grailed", "Grailed"], ["deuxiememain", "2ememain"], ["autre", "Autre"]];
const PLABEL = Object.fromEntries(PLATFORMS);
const PRICE_CH = [["lbc", "Leboncoin"], ["beebs", "Beebs"], ["opla", "Opla"], ["depop", "Depop"], ["facebook", "Facebook"], ["ebay", "eBay"], ["vestiaire", "Vestiaire"], ["grailed", "Grailed"], ["deuxiememain", "2ememain"]];
const TABS = [["ventes", "Ventes et marges"], ["stock", "Stock et lots"], ["dressing", "Dressing"], ["bordereaux", "Bordereaux 10×15"], ["prix", "Prix par site"], ["journal", "Journal"]];

const G = { tab: "ventes", data: null, loading: false, error: "", period: "30", editSale: null, editStock: null, dressing: null, onlyMissing: false, journal: null, labels: [], zone: "auto", busy: false };
let H; // utilitaires du panneau (api, esc, eur, toast, money, safeUrl, saveSettings, state)

const num = (v) => { const x = Number(String(v ?? "").replace(/\s/g, "").replace(",", ".")); return Number.isFinite(x) ? x : 0; };
const r2 = (x) => Math.round(x * 100) / 100;
export const saleProfit = (s) => r2(num(s.price) - num(s.fees) - num(s.shipping) - num(s.cost));
const today = () => new Date().toISOString().slice(0, 10);

/** Chiffres d'une liste de ventes : CA, nombre, panier moyen, bénéfice, marge. */
export function salesStats(list) {
  const ca = r2(list.reduce((a, s) => a + num(s.price), 0));
  const profit = r2(list.reduce((a, s) => a + saleProfit(s), 0));
  const fees = r2(list.reduce((a, s) => a + num(s.fees) + num(s.shipping), 0));
  return { n: list.length, ca, profit, fees, basket: list.length ? r2(ca / list.length) : 0, margin: ca > 0 ? Math.round((profit / ca) * 1000) / 10 : null };
}
/** Bilan par lot : investi (stock restant + articles vendus), chiffre d'affaires, bénéfice, ROI. */
export function lotStats(stock, sales) {
  const lots = new Map();
  const get = (k) => { if (!lots.has(k)) lots.set(k, { lot: k, left: 0, leftValue: 0, sold: 0, soldCost: 0, ca: 0, profit: 0 }); return lots.get(k); };
  for (const s of stock) { if (!s.lot) continue; const l = get(s.lot); l.left += num(s.qty); l.leftValue += num(s.qty) * num(s.unit_cost); }
  for (const s of sales) { if (!s.lot) continue; const l = get(s.lot); l.sold += 1; l.soldCost += num(s.cost); l.ca += num(s.price); l.profit += saleProfit(s); }
  return [...lots.values()].map((l) => ({ ...l, leftValue: r2(l.leftValue), soldCost: r2(l.soldCost), ca: r2(l.ca), profit: r2(l.profit), invested: r2(l.leftValue + l.soldCost), roi: l.soldCost > 0 ? Math.round((l.profit / l.soldCost) * 1000) / 10 : null })).sort((a, b) => b.ca - a.ca);
}
function inPeriod(s) {
  if (G.period === "all") return true;
  if (G.period === "month") return String(s.sold_at).slice(0, 7) === today().slice(0, 7);
  return Date.now() - new Date(s.sold_at).getTime() <= Number(G.period) * 864e5;
}

async function load(force = false) {
  if (G.loading || (G.data && !force)) return;
  G.loading = true; G.error = "";
  try { G.data = await H.api("gestion:list"); } catch (e) { G.error = e.message; }
  G.loading = false;
  refresh();
}
function refresh() { const b = document.getElementById("gestion"); if (b) { b.outerHTML = gestionHtml(); bind(); } }

const kpi = (label, v) => `<div class="kpi"><span class="small muted">${label}</span><b class="num">${v}</b></div>`;
const pct = (v) => (v == null ? "—" : `${String(v).replace(".", ",")} %`);
const field = (label, html) => `<label class="field"><span>${label}</span>${html}</label>`;
const inp = (name, v = "", extra = "") => `<input class="input" name="${name}" value="${H.esc(v ?? "")}" ${extra}>`;

function ventesHtml() {
  const { esc, eur, money } = H;
  const all = G.data.sales;
  const list = all.filter(inPeriod);
  const st = salesStats(list);
  const byP = {};
  for (const s of list) (byP[s.platform] ||= []).push(s);
  const e = G.editSale || {};
  const stockOpts = G.data.stock.filter((s) => s.qty > 0 || s.id === e.stock_id).map((s) => `<option value="${s.id}" ${s.id === e.stock_id ? "selected" : ""}>${esc(s.title)}${s.lot ? ` · ${esc(s.lot)}` : ""} (${s.qty})</option>`).join("");
  return `
    <div class="row between wrap" style="gap:8px"><h2>Ventes et marges</h2>
      <div class="seg" role="group" aria-label="Période">${[["30", "30 jours"], ["month", "Ce mois"], ["365", "12 mois"], ["all", "Tout"]].map(([v, l]) => `<button type="button" data-period="${v}" aria-pressed="${G.period === v}">${l}</button>`).join("")}</div></div>
    <div class="kpis">${kpi("Chiffre d'affaires", eur(st.ca))}${kpi("Ventes", st.n)}${kpi("Panier moyen", eur(st.basket))}${kpi("Frais et port", eur(st.fees))}${kpi("Bénéfice", eur(st.profit))}${kpi("Marge", pct(st.margin))}</div>
    ${Object.keys(byP).length > 1 ? `<div class="items">${Object.entries(byP).sort((a, b) => b[1].length - a[1].length).map(([p, l]) => { const s = salesStats(l); return `<div class="item" style="grid-template-columns:1fr auto"><div><span class="t">${esc(PLABEL[p] || p)}</span><div class="m">${s.n} vente${s.n > 1 ? "s" : ""} · panier ${eur(s.basket)} · marge ${pct(s.margin)}</div></div><span class="p num">${eur(s.profit)}</span></div>`; }).join("")}</div>` : ""}
    <form class="card pad stack" id="saleform">
      <h3>${e.id ? "Modifier la vente" : "Ajouter une vente"}</h3>
      ${stockOpts ? field("Article du stock (facultatif)", `<select class="input" name="stock_id"><option value="">—</option>${stockOpts}</select>`) : ""}
      ${field("Article", inp("title", e.title, 'required maxlength="200"'))}
      <div class="grid2">${field("Date", inp("sold_at", e.sold_at || today(), 'type="date"'))}${field("Site", `<select class="input" name="platform">${PLATFORMS.map(([v, l]) => `<option value="${v}" ${v === (e.platform || "vinted") ? "selected" : ""}>${l}</option>`).join("")}</select>`)}</div>
      <div class="grid2">${field("Prix de vente", `<span class="input-euro">${inp("price", e.price != null ? money(e.price) : "", 'inputmode="decimal" required')}</span>`)}${field("Prix d'achat", `<span class="input-euro">${inp("cost", e.cost != null ? money(e.cost) : "", 'inputmode="decimal"')}</span>`)}</div>
      <div class="grid2">${field("Frais de la plateforme", `<span class="input-euro">${inp("fees", e.fees != null ? money(e.fees) : "", 'inputmode="decimal"')}</span>`)}${field("Port payé par toi", `<span class="input-euro">${inp("shipping", e.shipping != null ? money(e.shipping) : "", 'inputmode="decimal"')}</span>`)}</div>
      <div class="grid2">${field("Lot", inp("lot", e.lot, 'maxlength="80" list="lots"'))}${field("Note", inp("note", e.note, 'maxlength="500"'))}</div>
      <datalist id="lots">${[...new Set(G.data.stock.map((s) => s.lot).filter(Boolean))].map((l) => `<option value="${esc(l)}">`).join("")}</datalist>
      <p class="small muted" id="saleprev"></p>
      <div class="row" style="gap:6px"><button class="btn primary" type="submit">${e.id ? "Enregistrer" : "Ajouter la vente"}</button>${e.id ? '<button class="btn ghost" type="button" data-cancel="sale">Annuler</button>' : ""}</div>
    </form>
    ${list.length ? `<div class="items">${list.map((s) => { const p = saleProfit(s); return `<div class="item" style="grid-template-columns:1fr auto"><div><div class="row between" style="gap:8px"><span class="t">${esc(s.title)}</span><span class="p num">${eur(s.price)}</span></div><div class="m">${new Date(s.sold_at).toLocaleDateString("fr-FR")} · ${esc(PLABEL[s.platform] || s.platform)}${s.lot ? ` · lot ${esc(s.lot)}` : ""} · bénéfice <b class="${p < 0 ? "neg" : ""}">${eur(p, true)}</b></div></div><span class="row" style="gap:4px"><button class="btn ghost small" type="button" data-editsale="${s.id}">Modifier</button><button class="btn ghost small" type="button" data-del="sale:${s.id}" aria-label="Supprimer">✕</button></span></div>`; }).join("")}</div>
    <button class="btn small" type="button" data-csv="sales">Exporter en CSV</button>` : `<p class="muted small">Aucune vente sur cette période. Ajoute tes ventes au fil de l'eau : AliEdge calcule ton bénéfice, ta marge et ton panier moyen.</p>`}`;
}

function stockHtml() {
  const { esc, eur, money } = H;
  const lots = lotStats(G.data.stock, G.data.sales);
  const e = G.editStock || {};
  const value = r2(G.data.stock.reduce((a, s) => a + num(s.qty) * num(s.unit_cost), 0));
  const pieces = G.data.stock.reduce((a, s) => a + num(s.qty), 0);
  return `
    <h2>Stock et lots</h2>
    <div class="kpis">${kpi("Pièces en stock", pieces)}${kpi("Valeur d'achat", eur(value))}${kpi("Lots", lots.length)}</div>
    ${lots.length ? `<h3>Bilan par lot</h3><div class="items">${lots.map((l) => `<div class="item" style="grid-template-columns:1fr auto"><div><span class="t">${esc(l.lot)}</span><div class="m">investi ${eur(l.invested)} · ${l.sold} vendu${l.sold > 1 ? "s" : ""} (${eur(l.ca)}) · ${l.left} en stock</div></div><span class="p num" title="Bénéfice et ROI des articles vendus">${eur(l.profit, true)}<br><span class="small muted">ROI ${pct(l.roi)}</span></span></div>`).join("")}</div>` : ""}
    <form class="card pad stack" id="stockform">
      <h3>${e.id ? "Modifier l'article" : "Ajouter au stock"}</h3>
      ${field("Article", inp("title", e.title, 'required maxlength="200"'))}
      <div class="grid2">${field("Lot (ex. commande Temu du 3 déc.)", inp("lot", e.lot, 'maxlength="80" list="lots2"'))}${field("SKU (référence)", inp("sku", e.sku, 'maxlength="60"'))}</div>
      <div class="grid2">${field("Quantité", inp("qty", e.qty ?? 1, 'type="number" min="0" max="100000"'))}${field("Prix d'achat unitaire", `<span class="input-euro">${inp("unit_cost", e.unit_cost != null ? money(e.unit_cost) : "", 'inputmode="decimal"')}</span>`)}</div>
      ${field("Lien fournisseur ou note", inp("supplier", e.supplier, 'maxlength="300"'))}
      <datalist id="lots2">${[...new Set(G.data.stock.map((s) => s.lot).filter(Boolean))].map((l) => `<option value="${esc(l)}">`).join("")}</datalist>
      <div class="row" style="gap:6px"><button class="btn primary" type="submit">${e.id ? "Enregistrer" : "Ajouter"}</button>${e.id ? '<button class="btn ghost" type="button" data-cancel="stock">Annuler</button>' : ""}</div>
    </form>
    ${G.data.stock.length ? `<div class="items">${G.data.stock.map((s) => `<div class="item" style="grid-template-columns:1fr auto"><div><div class="row between" style="gap:8px"><span class="t">${esc(s.title)}</span><span class="p num">${s.qty} × ${eur(s.unit_cost)}</span></div><div class="m">${[s.lot ? `lot ${esc(s.lot)}` : "", s.sku ? `SKU ${esc(s.sku)}` : "", s.qty === 0 ? "épuisé" : ""].filter(Boolean).join(" · ") || "&nbsp;"}</div></div><span class="row" style="gap:4px"><button class="btn ghost small" type="button" data-editstock="${s.id}">Modifier</button><button class="btn ghost small" type="button" data-del="stock:${s.id}" aria-label="Supprimer">✕</button></span></div>`).join("")}</div>
    <button class="btn small" type="button" data-csv="stock">Exporter en CSV</button>` : `<p class="muted small">Note ce que tu achètes, par lot : AliEdge te donne la valeur de ton stock et le bénéfice de chaque lot quand tu enregistres une vente.</p>`}`;
}

function dressingHtml() {
  const { esc, eur, safeUrl } = H;
  const d = G.dressing;
  if (!d) return `<h2>Dressing</h2><div class="skel" style="height:90px"></div>`;
  const total = d.channels.length;
  const items = d.items.filter((i) => !i.sold && (!G.onlyMissing || i.on.length < total));
  return `
    <div class="row between wrap" style="gap:8px"><h2>Dressing</h2><label class="row small"><input type="checkbox" id="onlymissing" ${G.onlyMissing ? "checked" : ""}> Seulement ce qui n'est pas partout</label></div>
    <p class="small muted">Tes annonces Vinted, relevées quand tu ouvres ton profil Vinted${d.at ? ` (dernière fois ${new Date(d.at).toLocaleDateString("fr-FR")})` : ""}, avec les sites où tu les as déjà publiées. Clique sur un site grisé pour y reposter l'annonce.</p>
    ${!d.items.length ? `<div class="notice info">Ouvre ton profil Vinted (la page de tes annonces) une fois : AliEdge relève tes annonces et ton dressing apparaît ici.</div>` : items.length ? `<div class="items">${items.map((i) => `<div class="item" style="grid-template-columns:56px 1fr">${i.photo ? `<img src="${safeUrl(i.photo)}" alt="" referrerpolicy="no-referrer">` : '<div class="ph"></div>'}<div><div class="row between" style="gap:8px"><a class="t" href="${safeUrl(i.url)}" target="_blank" rel="noopener">${esc(i.title)}</a><span class="p num">${i.price ? eur(i.price) : ""}</span></div><div class="row wrap" style="gap:4px;margin-top:4px">${d.channels.map((c) => i.on.includes(c.ch) ? `<span class="chip" style="background:rgba(46,204,113,.16);color:#7be3a6">✓ ${esc(c.label)}</span>` : `<button class="chip" type="button" style="border:0;cursor:pointer;opacity:.7" data-repost="${c.ch}:${i.id}" title="Reposter sur ${esc(c.label)}">${esc(c.label)}</button>`).join("")}</div></div></div>`).join("")}</div>` : `<p class="muted small">Tout ton dressing est déjà publié partout.</p>`}`;
}

function bordereauxHtml() {
  return `
    <h2>Bordereaux au format 10×15</h2>
    <p class="small muted">Dépose tes bordereaux A4 (Vinted, Mondial Relay, Colissimo, Relais Colis… en PDF ou en image) : AliEdge garde l'étiquette, la tourne si besoin et la met au format 10×15 cm pour une imprimante thermique. Tout se fait sur cet ordinateur, rien n'est envoyé.</p>
    <label class="card pad" style="display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center;cursor:pointer;border:1px dashed var(--line, rgba(127,127,127,.4))" id="labeldrop">
      <b>Choisir ou glisser des bordereaux</b><span class="small muted">PDF, PNG ou JPG · plusieurs à la fois</span>
      <input type="file" id="labelfiles" accept="application/pdf,image/png,image/jpeg" multiple hidden>
    </label>
    <div class="row wrap" style="gap:6px;align-items:center"><span class="small muted">Zone gardée :</span><div class="seg" role="group" aria-label="Zone">${[["auto", "Automatique"], ["top", "Haut"], ["bottom", "Bas"], ["tl", "Haut gauche"], ["tr", "Haut droite"], ["page", "Page entière"]].map(([v, l]) => `<button type="button" data-zone="${v}" aria-pressed="${G.zone === v}">${l}</button>`).join("")}</div></div>
    ${G.busy ? `<div class="skel" style="height:90px"></div>` : ""}
    ${G.labels.length ? `<div class="row wrap" style="gap:8px" id="labelprev">${G.labels.map((l, i) => `<figure style="margin:0;text-align:center"><img src="${l.url}" alt="Étiquette ${i + 1}" style="width:120px;height:180px;object-fit:contain;background:#fff;border-radius:6px;border:1px solid rgba(127,127,127,.3)"><figcaption class="small muted">${H.esc(l.name)}</figcaption></figure>`).join("")}</div>
    <div class="row" style="gap:6px"><button class="btn primary" type="button" id="labelpdf">Télécharger le PDF 10×15 (${G.labels.length})</button><button class="btn" type="button" id="labelprint">Imprimer</button><button class="btn ghost" type="button" id="labelclear">Vider</button></div>
    <p class="small muted">À l'impression : format de papier 100 × 150 mm, échelle 100 %, sans marges.</p>` : ""}`;
}

function prixHtml() {
  const rules = H.state.settings?.priceRules || {};
  return `
    <h2>Prix par site</h2>
    <p class="small muted">Quand tu reposes une annonce Vinted sur un autre site, AliEdge ajuste son prix : un pourcentage (frais du site) et un montant fixe (port). Exemple : +8 % et +2 € → un article à 20 € sur Vinted est proposé à 23,60 €. Un prix que tu saisis toi-même n'est jamais modifié.</p>
    <form class="card pad stack" id="prixform">
      ${PRICE_CH.map(([ch, l]) => `<div class="row between wrap" style="gap:8px"><b style="min-width:90px">${l}</b><span class="row" style="gap:6px"><label class="field" style="width:96px"><span>%</span><input class="input" name="pct_${ch}" inputmode="decimal" value="${rules[ch]?.pct ? String(rules[ch].pct).replace(".", ",") : ""}" placeholder="0"></label><label class="field" style="width:96px"><span>€ en plus</span><input class="input" name="add_${ch}" inputmode="decimal" value="${rules[ch]?.add ? String(rules[ch].add).replace(".", ",") : ""}" placeholder="0"></label></span></div>`).join("")}
      <button class="btn primary" type="submit">Enregistrer</button>
    </form>`;
}

function journalHtml() {
  const { esc, eur } = H;
  const j = G.journal;
  if (!j) return `<h2>Journal</h2><div class="skel" style="height:90px"></div>`;
  const label = Object.fromEntries(PRICE_CH);
  return `
    <div class="row between"><h2>Journal des publications</h2>${j.length ? '<button class="btn ghost small" type="button" id="journalclear">Vider</button>' : ""}</div>
    ${j.length ? `<div class="items">${j.map((x) => `<div class="item" style="grid-template-columns:1fr auto"><div><span class="t">${esc(x.title || "Annonce")}</span><div class="m">${new Date(x.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })} · publiée sur ${esc(label[x.ch] || x.ch)}</div></div><span class="p num">${x.price ? eur(x.price) : ""}</span></div>`).join("")}</div>` : `<p class="muted small">Chaque annonce que tu marques « publiée » sur Leboncoin, Beebs, Opla, Depop, Facebook, eBay, Vestiaire, Grailed ou 2ememain apparaît ici.</p>`}`;
}

function gestionHtml() {
  const head = `<div class="seg" role="tablist" aria-label="Gestion" style="margin-bottom:12px">${TABS.map(([v, l]) => `<button type="button" role="tab" data-gtab="${v}" aria-selected="${G.tab === v}">${l}</button>`).join("")}</div>`;
  let body;
  const needData = G.tab === "ventes" || G.tab === "stock";
  if (needData && !H.state.me) body = `<div class="notice info">Connecte-toi à ton compte AliEdge pour garder tes ventes et ton stock.</div>`;
  else if (needData && G.error) body = `<div class="notice warn">${H.esc(G.error)}</div><button class="btn" type="button" id="greload">Réessayer</button>`;
  else if (needData && !G.data) body = `<div class="skel" style="height:120px"></div>`;
  else body = { ventes: ventesHtml, stock: stockHtml, dressing: dressingHtml, bordereaux: bordereauxHtml, prix: prixHtml, journal: journalHtml }[G.tab]();
  return `<section class="stack" id="gestion">${head}${body}</section>`;
}

export function viewGestion(helpers, params) {
  H = helpers;
  const t = params?.get("t");
  if (TABS.some(([v]) => v === t)) G.tab = t;
  return gestionHtml();
}
export function bindGestion(helpers) { H = helpers; bind(); }

function csv(rows, cols) {
  const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  return "﻿" + [cols.map(q).join(";"), ...rows.map((r) => cols.map((c) => q(typeof r[c] === "number" ? String(r[c]).replace(".", ",") : r[c])).join(";"))].join("\r\n");
}
function download(blob, name) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000); }

function bind() {
  const box = document.getElementById("gestion");
  if (!box) return;
  const { api, toast } = H;
  box.querySelectorAll("[data-gtab]").forEach((b) => b.addEventListener("click", () => { G.tab = b.dataset.gtab; history.replaceState(null, "", `#/gestion?t=${G.tab}`); refresh(); }));
  if ((G.tab === "ventes" || G.tab === "stock") && H.state.me && !G.data && !G.error) load();
  if (G.tab === "dressing" && !G.dressing) api("dressing:list").then((d) => { G.dressing = d; refresh(); }).catch((e) => toast(e.message));
  if (G.tab === "journal" && !G.journal) api("journal:list").then((j) => { G.journal = j; refresh(); }).catch((e) => toast(e.message));
  box.querySelector("#greload")?.addEventListener("click", () => load(true));
  box.querySelectorAll("[data-period]").forEach((b) => b.addEventListener("click", () => { G.period = b.dataset.period; refresh(); }));
  box.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", () => { if (b.dataset.cancel === "sale") G.editSale = null; else G.editStock = null; refresh(); }));
  box.querySelectorAll("[data-editsale]").forEach((b) => b.addEventListener("click", () => { G.editSale = G.data.sales.find((s) => s.id === b.dataset.editsale) || null; refresh(); document.getElementById("saleform")?.scrollIntoView({ behavior: "smooth" }); }));
  box.querySelectorAll("[data-editstock]").forEach((b) => b.addEventListener("click", () => { G.editStock = G.data.stock.find((s) => s.id === b.dataset.editstock) || null; refresh(); document.getElementById("stockform")?.scrollIntoView({ behavior: "smooth" }); }));
  box.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
    const [kind, id] = b.dataset.del.split(":");
    if (b.dataset.armed !== "1") { b.dataset.armed = "1"; b.textContent = "Supprimer ?"; setTimeout(() => { if (b.isConnected) { b.dataset.armed = ""; b.textContent = "✕"; } }, 4000); return; }
    try { await api("gestion:delete", { kind, id }); await load(true); toast("Supprimé"); } catch (e) { toast(e.message); }
  }));
  // Formulaire de vente : un article du stock remplit le nom, le prix d'achat et le lot ; aperçu du bénéfice.
  const sf = box.querySelector("#saleform");
  if (sf) {
    const prev = () => { const p = saleProfit({ price: sf.price.value, fees: sf.fees.value, shipping: sf.shipping.value, cost: sf.cost.value }); const el = sf.querySelector("#saleprev"); if (el) el.textContent = num(sf.price.value) > 0 ? `Bénéfice : ${H.eur(p, true)}${num(sf.price.value) ? ` · marge ${pct(Math.round((p / num(sf.price.value)) * 1000) / 10)}` : ""}` : ""; };
    sf.addEventListener("input", prev); prev();
    sf.stock_id?.addEventListener("change", () => { const s = G.data.stock.find((x) => x.id === sf.stock_id.value); if (!s) return; sf.title.value = s.title; sf.cost.value = H.money(s.unit_cost); sf.lot.value = s.lot || ""; prev(); });
    sf.addEventListener("submit", async (e) => {
      e.preventDefault();
      const row = Object.fromEntries(new FormData(sf));
      if (G.editSale?.id) row.id = G.editSale.id;
      try { await api("gestion:saveSale", { row }); G.editSale = null; await load(true); toast("Vente enregistrée"); } catch (x) { toast(x.message); }
    });
  }
  const kf = box.querySelector("#stockform");
  kf?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const row = Object.fromEntries(new FormData(kf));
    if (G.editStock?.id) row.id = G.editStock.id;
    try { await api("gestion:saveStock", { row }); G.editStock = null; await load(true); toast("Stock enregistré"); } catch (x) { toast(x.message); }
  });
  box.querySelectorAll("[data-csv]").forEach((b) => b.addEventListener("click", () => {
    if (b.dataset.csv === "sales") download(new Blob([csv(G.data.sales.map((s) => ({ ...s, benefice: saleProfit(s) })), ["sold_at", "platform", "title", "lot", "price", "fees", "shipping", "cost", "benefice", "note"])], { type: "text/csv" }), "aliedge-ventes.csv");
    else download(new Blob([csv(G.data.stock, ["title", "lot", "sku", "qty", "unit_cost", "supplier", "note"])], { type: "text/csv" }), "aliedge-stock.csv");
  }));
  // Dressing
  box.querySelector("#onlymissing")?.addEventListener("change", (e) => { G.onlyMissing = e.target.checked; refresh(); });
  box.querySelectorAll("[data-repost]").forEach((b) => b.addEventListener("click", async () => {
    const [ch, id] = b.dataset.repost.split(":");
    try { const r = await api(`${ch}:queue`, { ids: [Number(id)], market: G.dressing?.market || "fr" }); toast(r?.enabled === false ? "Active ce site dans Compte, puis réessaie." : "Le formulaire s'ouvre avec ton annonce"); } catch (e) { toast(e.message); }
  }));
  // Prix par site
  box.querySelector("#prixform")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.currentTarget, rules = {};
    for (const [ch] of PRICE_CH) { const pct2 = num(f[`pct_${ch}`].value), add = num(f[`add_${ch}`].value); if (pct2 || add) rules[ch] = { pct: pct2, add }; }
    await H.saveSettings({ priceRules: rules });
    toast("Prix par site enregistrés");
    refresh();
  });
  // Journal
  box.querySelector("#journalclear")?.addEventListener("click", async () => { await api("journal:clear"); G.journal = []; refresh(); });
  // Bordereaux
  const files = box.querySelector("#labelfiles");
  const drop = box.querySelector("#labeldrop");
  files?.addEventListener("change", () => addLabels([...files.files]));
  drop?.addEventListener("dragover", (e) => { e.preventDefault(); });
  drop?.addEventListener("drop", (e) => { e.preventDefault(); addLabels([...(e.dataTransfer?.files || [])]); });
  box.querySelectorAll("[data-zone]").forEach((b) => b.addEventListener("click", async () => { G.zone = b.dataset.zone; if (G.sources?.length) await renderLabels(); else refresh(); }));
  box.querySelector("#labelclear")?.addEventListener("click", () => { G.sources = []; G.labels = []; refresh(); });
  box.querySelector("#labelpdf")?.addEventListener("click", () => download(buildLabelPdf(G.labels.map((l) => l.jpeg)), "bordereaux-10x15.pdf"));
  box.querySelector("#labelprint")?.addEventListener("click", () => { const u = URL.createObjectURL(buildLabelPdf(G.labels.map((l) => l.jpeg))); window.open(u, "_blank"); });
}

// ───────── Bordereaux : chaque page de PDF (ou image) devient une étiquette 10×15.
async function pagesOf(file) {
  if (file.type === "application/pdf" || /\.pdf$/i.test(file.name)) {
    const pdfjs = await import("./vendor/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("./vendor/pdf.worker.min.mjs", import.meta.url).href;
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false }).promise;
    const out = [];
    for (let i = 1; i <= Math.min(doc.numPages, 20); i++) {
      const page = await doc.getPage(i);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: Math.min(4, 2200 / Math.max(vp1.width, vp1.height)) });
      const c = document.createElement("canvas");
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      out.push({ canvas: c, name: doc.numPages > 1 ? `${file.name} (${i})` : file.name });
    }
    return out;
  }
  const img = await createImageBitmap(file);
  const c = document.createElement("canvas");
  c.width = img.width; c.height = img.height;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0);
  return [{ canvas: c, name: file.name }];
}
async function addLabels(list) {
  const ok = list.filter((f) => /pdf|png|jpe?g/i.test(f.type || f.name)).slice(0, 20);
  if (!ok.length) { H.toast("Choisis un PDF, un PNG ou un JPG."); return; }
  G.busy = true; refresh();
  try {
    G.sources = G.sources || [];
    for (const f of ok) G.sources.push(...(await pagesOf(f)));
    await renderLabels();
  } catch (e) { H.toast(`Bordereau illisible : ${e.message}`); }
  G.busy = false; refresh();
}
async function renderLabels() {
  G.labels = [];
  for (const s of G.sources || []) {
    const ctx = s.canvas.getContext("2d");
    const { width: w, height: h } = s.canvas;
    const z = labelZone(ctx.getImageData(0, 0, w, h), G.zone);
    const rot = z.w > z.h * 1.05;
    const out = document.createElement("canvas");
    out.width = LABEL_W; out.height = LABEL_H;
    const o = out.getContext("2d");
    o.fillStyle = "#fff"; o.fillRect(0, 0, LABEL_W, LABEL_H);
    const pad = 24, bw = rot ? z.h : z.w, bh = rot ? z.w : z.h;
    const k = Math.min((LABEL_W - 2 * pad) / bw, (LABEL_H - 2 * pad) / bh);
    o.save();
    o.translate(LABEL_W / 2, LABEL_H / 2);
    if (rot) o.rotate(-Math.PI / 2);
    o.imageSmoothingQuality = "high";
    o.drawImage(s.canvas, z.x, z.y, z.w, z.h, (-z.w * k) / 2, (-z.h * k) / 2, z.w * k, z.h * k);
    o.restore();
    const url = out.toDataURL("image/jpeg", 0.92);
    const bin = atob(url.split(",")[1]);
    const jpeg = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) jpeg[i] = bin.charCodeAt(i);
    G.labels.push({ name: s.name, url, jpeg });
  }
  refresh();
}
