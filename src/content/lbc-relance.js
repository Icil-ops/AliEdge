// Relances Leboncoin — conversations avec une offre (envoyée ou reçue) restées sans suite : AliEdge les repère dans
// la liste de la messagerie (texte affiché à l'écran), ouvre chacune et y écrit une relance « Toujours intéressé ? ».
// C'est TOUJOURS le membre qui clique sur « Envoyer » : aucun message n'est envoyé par l'extension, aucune requête
// vers Leboncoin. L'historique des relances reste dans ce navigateur (chrome.storage.local).
// Limites : 3 relances au plus par conversation, 3 jours d'écart, 25 par séance, rien avant 24 h.
// Après 3 relances restées sans réponse (3 jours après la dernière), la conversation est proposée à la suppression :
// AliEdge l'ouvre et ouvre le menu « Supprimer » de Leboncoin, le membre confirme lui-même.
(async () => {
  try { if ((await chrome.storage.local.get("ae_disabled")).ae_disabled) return; } catch { return; }
  try { const s = (await chrome.storage.local.get("ae_settings")).ae_settings || {}; if (s.lbcRelance === false) return; } catch { /* défaut : actif */ }
  if (window.__aliedgeLbcRelance) return;
  window.__aliedgeLbcRelance = true;

  const KEY = "ae_lbc_relances";       // { idConversation: [horodatages des relances] }
  const SNIP_KEY = "ae_lbc_relance_snip"; // { idConversation: début de la dernière relance (pour savoir si l'acheteur a répondu) }
  const TPL_KEY = "ae_lbc_relance_tpl";
  const MIN_AGE_H = 24, GAP_DAYS = 3, MAX_PER_THREAD = 3, MAX_SESSION = 25;
  const DEFAULT_TPL = "Bonjour {prenom}, toujours intéressé(e) ? L'article est encore disponible, je peux vous l'envoyer rapidement. Bonne journée !";
  // Une offre dans l'aperçu (« Vous avez fait une offre », « Offre de 25 € », « X vous a fait une offre »…).
  const OFFER = /\boffres?\b|contre.?proposition|propos[ée] \d/i;
  // Offre déjà conclue ou close : on ne relance pas.
  const CLOSED = /accept[ée]|pay[ée]|paiement (effectu|re[çc]u)|vendu|achat (confirm|effectu)|refus[ée]|d[ée]clin[ée]|annul[ée]|exp[ée]di[ée]|livr[ée]|colis/i;
  const onPage = () => /^\/messages\b/.test(location.pathname);
  const clean = (t) => String(t || "").replace(/\s+/g, " ").trim();
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVis = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const store = {
    get: async (k, d) => { try { return (await chrome.storage.local.get(k))[k] ?? d; } catch { return d; } },
    set: async (k, v) => { try { await chrome.storage.local.set({ [k]: v }); } catch { /* ignoré */ } },
  };

  // Âge du dernier message de la liste (« 14:32 » = aujourd'hui, « Hier », « lun. », « 12 déc. », « il y a 3 jours »), en heures.
  function ageHours(text) {
    const t = text.toLowerCase();
    const rel = /il y a (\d{1,3})\s?(min|minutes?|h|heures?|j|jours?|sem|semaines?|mois)/.exec(t);
    if (rel) { const n = Number(rel[1]), u = rel[2]; return n * (/^min/.test(u) ? 1 / 60 : /^h/.test(u) ? 1 : /^j/.test(u) ? 24 : /^sem/.test(u) ? 168 : 720); }
    if (/\bhier\b/.test(t)) return 24;
    if (/\b\d{1,2}\s?(janv|févr|fevr|mars|avr|mai|juin|juil|août|aout|sept|oct|nov|déc|dec)\b/.test(t) || /\b\d{1,2}\/\d{1,2}(\/\d{2,4})?\b/.test(t)) return 48;
    if (/\b(lun|mar|mer|jeu|ven|sam|dim)(\.|di|credi|edi|anche)?\b/.test(t.slice(-40))) return 48;
    if (/\b\d{1,2}[:h]\d{2}\b/.test(t)) return 0; // heure seule : aujourd'hui
    return null;
  }

  // Conversations visibles dans la liste de la messagerie (liens vers /messages/…), avec le texte de la ligne.
  function readThreads() {
    const seen = new Map();
    for (const a of document.querySelectorAll('a[href*="/messages/"]')) {
      if (a.closest("#aliedge-lbc-relance") || !isVis(a)) continue;
      const href = a.getAttribute("href") || "";
      const id = href.match(/\/messages\/(?:id\/|conversation\/)?([A-Za-z0-9-]{6,})/)?.[1];
      if (!id || seen.has(id)) continue;
      const text = clean(a.innerText || a.textContent);
      if (!text || text.length > 400) continue;
      const lines = String(a.innerText || "").split("\n").map(clean).filter(Boolean);
      const name = lines.find((l) => l.length >= 2 && !/^\d/.test(l) && !OFFER.test(l) && !/^(vous|hier|aujourd)/i.test(l)) || "";
      seen.set(id, { id, href, a, name: name.slice(0, 60), text, offer: OFFER.test(text), closed: CLOSED.test(text), age: ageHours(text) });
    }
    return [...seen.values()];
  }

  const norm = (t) => clean(t).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  // Notre relance est toujours le dernier message de la ligne : l'acheteur n'a pas répondu.
  const stillOurs = (t, snips) => { const sn = snips[t.id]; return !!sn && norm(t.text).includes(norm(sn).slice(0, 24)); };
  /** { relancer: [...], supprimer: [...] } — conversations visibles dans la liste. */
  async function buckets() {
    const hist = await store.get(KEY, {}), snips = await store.get(SNIP_KEY, {});
    const now = Date.now(), relancer = [], supprimer = [];
    for (const t of readThreads()) {
      const h = hist[t.id] || [];
      const waited = !h.length || now - h[h.length - 1] >= GAP_DAYS * 86400e3;
      if (h.length) {
        // Déjà relancée : on continue seulement si l'acheteur n'a toujours pas répondu.
        if (!stillOurs(t, snips) || !waited) continue;
        (h.length >= MAX_PER_THREAD ? supprimer : relancer).push(t);
        continue;
      }
      if (!t.offer || t.closed) continue;                          // pas d'offre, ou offre conclue / close
      if (t.age == null || t.age < MIN_AGE_H) continue;            // trop récent (ou date illisible)
      relancer.push(t);
    }
    return { relancer, supprimer };
  }
  async function candidates() { return (await buckets()).relancer; }

  // ───────── Interface : bouton en bas à gauche (le panneau « Annonce AliEdge » est à droite) + panneau
  const host = document.createElement("div");
  host.id = "aliedge-lbc-relance";
  host.style.cssText = "position:fixed;left:20px;bottom:20px;z-index:2147483000";
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = `<style>
    :host{font:500 14px/1.35 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b1530}
    .fab{all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;padding:10px 16px 10px 10px;border-radius:999px;background:#1b1530;color:#fff;font-weight:600;box-shadow:0 10px 30px -8px rgba(27,21,48,.55)}
    .fab:focus-visible,button:focus-visible{outline:2px solid #6d3bff;outline-offset:2px}
    .mark{min-width:28px;height:28px;padding:0 6px;box-sizing:border-box;border-radius:999px;background:#6d3bff;display:grid;place-items:center;font-variant-numeric:tabular-nums}
    .panel{position:absolute;left:0;bottom:58px;width:340px;max-height:70vh;overflow:auto;background:#fff;border-radius:16px;padding:14px;box-shadow:0 18px 50px -12px rgba(27,21,48,.45);border:1px solid #ecebf1}
    .panel[hidden]{display:none}
    h3{margin:0 0 4px;font-size:15px}
    p{margin:0 0 10px;font-size:12.5px;color:#74708a}
    textarea{width:100%;box-sizing:border-box;min-height:74px;padding:9px 10px;border:1px solid #ecebf1;border-radius:10px;font:inherit;font-size:13px;resize:vertical}
    ul{list-style:none;margin:10px 0;padding:0;display:grid;gap:4px}
    li{display:flex;justify-content:space-between;gap:8px;padding:7px 9px;border-radius:10px;background:#f7f6fb;font-size:13px}
    li.on{background:#efe9ff;outline:1.5px solid #6d3bff}
    li.done{opacity:.5}
    li span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    li small{color:#74708a;white-space:nowrap}
    .row{display:flex;gap:8px}
    button.b{all:unset;cursor:pointer;flex:1;padding:9px 12px;border-radius:10px;background:#f4f3f8;font-weight:650;font-size:13px;text-align:center}
    button.p{background:#6d3bff;color:#fff}
    button[disabled]{opacity:.45;cursor:default}
    .tip{margin:10px 0 0;padding:9px 10px;border-radius:10px;background:#fff7e6;color:#7a4b00;font-size:12.5px}
    .tip[hidden]{display:none}
  </style>
  <div class="panel" hidden role="dialog" aria-label="Relancer les offres sans suite"></div>
  <button class="fab" type="button" aria-expanded="false"><span class="mark">0</span><span class="lbl">Relancer les offres</span></button>`;
  const fab = root.querySelector(".fab"), panel = root.querySelector(".panel"), mark = root.querySelector(".mark");
  let list = [], dels = [], idx = -1, mode = "relance", sentThisSession = 0, watching = null, diagSent = false;

  async function refreshCount() {
    if (!onPage()) { host.remove(); return; }
    if (!host.isConnected) document.documentElement.appendChild(host);
    if (idx >= 0) return; // séance en cours : la liste ne bouge pas
    const all = readThreads();
    ({ relancer: list, supprimer: dels } = await buckets());
    mark.textContent = String(list.length + dels.length);
    fab.title = list.length ? `${list.length} conversation(s) avec une offre sans suite depuis plus de 24 h` : "Aucune offre à relancer pour le moment";
    // Messagerie affichée mais aucune conversation lue : Leboncoin a changé sa page, on le signale (sans contenu des messages).
    if (!diagSent && !all.length && document.readyState === "complete" && performance.now() > 8000) {
      diagSent = true;
      const links = [...document.querySelectorAll("a[href]")].map((a) => (a.getAttribute("href") || "").replace(/[0-9a-f-]{8,}/gi, ":id")).filter((h) => /messag|conversation/i.test(h)).slice(0, 8);
      chrome.runtime.sendMessage({ type: "lbc:fillDiag", info: `relance : aucune conversation lue sur ${location.pathname.replace(/[0-9a-f-]{8,}/gi, ":id")} · liens ${links.join(" | ") || "aucun"}` }).catch(() => {});
    }
  }

  const ageLabel = (t) => t.age == null ? "" : t.age >= 48 ? "+2 j" : "hier";
  async function drawPanel() {
    const tpl = await store.get(TPL_KEY, DEFAULT_TPL);
    if (idx < 0) {
      panel.innerHTML = `<h3>Relancer les offres sans suite</h3>
        <p>${list.length ? `${list.length} conversation(s) où une offre a été faite (par toi ou par l'acheteur) sans suite depuis plus de 24 h.` : "Aucune offre à relancer : fais défiler la liste des conversations pour en charger d'autres."} AliEdge ouvre chacune et écrit la relance, <b>tu cliques toi-même sur Envoyer</b>.</p>
        <textarea aria-label="Message de relance">${esc(tpl)}</textarea>
        <p style="margin-top:4px">{prenom} est remplacé par le prénom de l'acheteur. Au plus 2 relances par conversation, à 3 jours d'écart.</p>
        <ul>${list.slice(0, MAX_SESSION).map((t) => `<li><span>${esc(t.name || "Conversation")}</span><small>${ageLabel(t)}</small></li>`).join("")}</ul>
        <div class="row"><button class="b" type="button" data-a="close">Fermer</button><button class="b p" type="button" data-a="start" ${list.length ? "" : "disabled"}>Tout relancer (${Math.min(list.length, MAX_SESSION)})</button></div>
        ${dels.length ? `<h3 style="margin-top:14px">Sans réponse après 3 relances</h3>
        <p>${dels.length} conversation(s) à supprimer pour garder seulement les acheteurs intéressés. AliEdge ouvre chacune et le menu « Supprimer » de Leboncoin, <b>tu confirmes toi-même</b>.</p>
        <ul>${dels.slice(0, MAX_SESSION).map((t) => `<li><span>${esc(t.name || "Conversation")}</span><small>3 relances</small></li>`).join("")}</ul>
        <div class="row"><button class="b p" type="button" data-a="startdel">Supprimer une par une (${Math.min(dels.length, MAX_SESSION)})</button></div>` : ""}`;
      panel.querySelector("textarea").addEventListener("input", (e) => store.set(TPL_KEY, e.target.value.slice(0, 1000)));
    } else {
      const L = mode === "delete" ? dels : list;
      const total = Math.min(L.length, MAX_SESSION), cur = L[idx];
      panel.innerHTML = `<h3>${mode === "delete" ? "Suppression" : "Relance"} ${idx + 1} sur ${total}</h3>
        <p>${!cur ? "" : mode === "delete" ? `Conversation avec <b>${esc(cur.name || "l'acheteur")}</b> : 3 relances sans réponse. Confirme la suppression dans Leboncoin, ou passe.` : `Conversation avec <b>${esc(cur.name || "l'acheteur")}</b> : vérifie le message puis clique sur <b>Envoyer</b>.`}</p>
        <ul>${L.slice(0, total).map((t, i) => `<li class="${i === idx ? "on" : i < idx ? "done" : ""}"><span>${esc(t.name || "Conversation")}</span><small>${i < idx ? "✓" : ""}</small></li>`).join("")}</ul>
        <div class="row"><button class="b" type="button" data-a="stop">Arrêter</button><button class="b" type="button" data-a="skip">Passer</button></div>
        <div class="tip" hidden></div>`;
    }
    panel.querySelectorAll("[data-a]").forEach((b) => b.addEventListener("click", () => act(b.dataset.a)));
  }

  // Zone de saisie de la conversation ouverte (textarea, sinon champ éditable), jamais un champ de recherche.
  function composer() {
    const boxes = [...document.querySelectorAll('textarea, div[contenteditable="true"], [role="textbox"][contenteditable="true"]')]
      .filter((b) => isVis(b) && !b.closest("#aliedge-lbc-relance, #aliedge-lbc-deposit") && !/recherch|search/i.test(`${b.getAttribute("placeholder") || ""} ${b.getAttribute("aria-label") || ""}`));
    return boxes.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0] || null;
  }
  const boxText = (b) => clean(b ? ("value" in b && b.tagName === "TEXTAREA" ? b.value : b.textContent) : "");
  function writeIn(box, text) {
    box.focus();
    if (box.tagName === "TEXTAREA") {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      document.execCommand("selectAll", false);
      document.execCommand("insertText", false, text);
      if (!clean(box.textContent)) { box.textContent = text; box.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" })); }
    }
  }

  function tip(text) { const t = panel.querySelector(".tip"); if (t) { t.textContent = text; t.hidden = !text; } }

  // Menu de la conversation ouverte (« ⋮ », « Plus d'options »…) puis « Supprimer » : la confirmation reste au membre.
  async function openDelete(cur) {
    const opts = [...document.querySelectorAll('button, [role="button"]')].filter((b) => isVis(b) && !b.closest("#aliedge-lbc-relance, nav, header")
      && /option|plus d|menu|actions?|g[ée]rer/i.test(`${b.getAttribute("aria-label") || ""} ${b.getAttribute("title") || ""} ${b.textContent || ""}`) && clean(b.textContent).length < 30);
    const find = () => [...document.querySelectorAll('button, [role="menuitem"], [role="button"], li, a')].find((x) => isVis(x) && !x.closest("#aliedge-lbc-relance") && /^supprimer( la conversation)?$/i.test(clean(x.textContent)));
    let del = find();
    for (const o of opts) { if (del) break; o.click(); await sleep(500); del = find(); if (!del) document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); }
    if (!del) { tip("Bouton « Supprimer » introuvable : supprime la conversation toi-même (menu de la conversation), AliEdge passera à la suivante."); chrome.runtime.sendMessage({ type: "lbc:fillDiag", info: `relance : « Supprimer » introuvable · boutons ${opts.map((o) => clean(o.getAttribute("aria-label") || o.textContent).slice(0, 25)).join(" | ") || "aucun"}` }).catch(() => {}); }
    else { del.click(); tip("Confirme la suppression dans la fenêtre de Leboncoin. AliEdge passera ensuite à la suivante."); }
    // Conversation disparue de la liste = supprimée : on oublie son historique et on passe à la suivante.
    clearInterval(watching);
    watching = setInterval(async () => {
      if (document.querySelector(`a[href*="${CSS.escape(cur.id)}"]`)) return;
      clearInterval(watching); watching = null;
      const hist = await store.get(KEY, {}), snips = await store.get(SNIP_KEY, {});
      delete hist[cur.id]; delete snips[cur.id];
      await store.set(KEY, hist); await store.set(SNIP_KEY, snips);
      sentThisSession++;
      await sleep(800);
      next();
    }, 500);
  }

  async function openCurrent() {
    const cur = (mode === "delete" ? dels : list)[idx];
    if (!cur) return finish();
    await drawPanel();
    const link = document.querySelector(`a[href*="${CSS.escape(cur.id)}"]`) || cur.a;
    if (!link?.isConnected) { tip("Conversation introuvable dans la liste : passe à la suivante."); return; }
    const before = composer();
    link.click();
    let box = null;
    for (let i = 0; i < 40 && !box; i++) {
      await sleep(250);
      const b = composer();
      if (b && (location.href.includes(cur.id) || b !== before)) box = b;
    }
    if (mode === "delete") return openDelete(cur);
    if (!box) { tip("La zone de message n'apparaît pas : clique dans la conversation, ou passe à la suivante."); return; }
    const first = clean(cur.name).split(" ")[0] || "";
    const tpl = await store.get(TPL_KEY, DEFAULT_TPL);
    const msg = tpl.replace(/(\s?)\{prenom\}/gi, (m, sp) => (first ? sp + first : "")).trim();
    writeIn(box, msg);
    tip("Clique sur Envoyer. AliEdge passera ensuite à la suivante.");
    // Envoi par le membre : la zone de saisie se vide. On note la relance puis on passe à la suivante.
    clearInterval(watching);
    let hadText = !!boxText(box);
    watching = setInterval(async () => {
      const now = boxText(composer());
      if (now) { hadText = true; return; }
      if (!hadText) return;
      clearInterval(watching); watching = null;
      const hist = await store.get(KEY, {});
      hist[cur.id] = [...(hist[cur.id] || []), Date.now()].slice(-MAX_PER_THREAD);
      await store.set(KEY, hist);
      const snips = await store.get(SNIP_KEY, {}); snips[cur.id] = msg.slice(0, 60); await store.set(SNIP_KEY, snips);
      sentThisSession++;
      await sleep(1200);
      next();
    }, 400);
  }

  function next() {
    clearInterval(watching); watching = null;
    idx++;
    if (idx >= Math.min((mode === "delete" ? dels : list).length, MAX_SESSION)) return finish();
    openCurrent();
  }
  async function finish() {
    clearInterval(watching); watching = null;
    const n = sentThisSession;
    idx = -1; sentThisSession = 0;
    await refreshCount();
    await drawPanel();
    const p = panel.querySelector("p");
    if (p) p.insertAdjacentHTML("afterbegin", `<b style="color:#1b7a3a">${n} ${mode === "delete" ? "conversation(s) supprimée(s)" : "relance(s) envoyée(s)"}.</b> `);
    mode = "relance";
  }
  async function act(a) {
    if (a === "close") { panel.hidden = true; fab.setAttribute("aria-expanded", "false"); }
    else if (a === "start") { mode = "relance"; idx = 0; sentThisSession = 0; openCurrent(); }
    else if (a === "startdel") { mode = "delete"; idx = 0; sentThisSession = 0; openCurrent(); }
    else if (a === "skip") next();
    else if (a === "stop") finish();
  }

  fab.addEventListener("click", async () => {
    const open = panel.hidden;
    panel.hidden = !open;
    fab.setAttribute("aria-expanded", String(open));
    if (open) { if (idx < 0) await refreshCount(); await drawPanel(); }
  });

  // Leboncoin change de page sans recharger : on suit l'adresse et la liste.
  let lastPath = "";
  setInterval(() => {
    if (location.pathname !== lastPath) { lastPath = location.pathname; refreshCount(); }
  }, 800);
  setInterval(refreshCount, 10000);
  refreshCount();
})();
