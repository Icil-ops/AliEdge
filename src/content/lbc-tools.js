// Sur Leboncoin (si activé) : outils AliEdge sur les pages que le membre ouvre. Aucune requête vers Leboncoin.
// - Annonce : « Trouver le fournisseur » (Google Lens, AliExpress, Temu, Shein), relier le produit fournisseur,
//   « Confier à la warehouse » (la warehouse achète, emballe et expédie à la place du membre).
// - Dépôt d'annonce : l'annonce rédigée dans AliEdge (version Leboncoin, ou reprise d'une annonce Vinted du membre)
//   prête à copier, ou à remplir d'un clic, photos comprises. Le membre relit et publie lui-même.
// - Messagerie : réponses toutes prêtes à insérer (jamais envoyées par AliEdge) et aide à la négociation.
// - Résultats de recherche : badge sur les produits déjà repérés dans le catalogue AliEdge (fournisseur, prix Vinted).
// Liens fournisseur (AliExpress, Temu, Shein) ouverts par AliEdge : lien partenaire si l'option est active (même prix).
// Clic normal seulement ; Ctrl/Cmd/clic molette ouvrent le lien tel quel.
globalThis.__aeAffClicks ||= (root) => root.addEventListener("click", (e) => {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  const a = (e.composedPath?.() || []).find((n) => n?.tagName === "A") || e.target?.closest?.("a");
  if (!a?.href || !/^https:\/\/([a-z0-9-]+\.)*(aliexpress\.(com|fr|us)|temu\.com|shein\.(com|fr))\//i.test(a.href)) return;
  e.preventDefault();
  const href = a.href;
  chrome.runtime.sendMessage({ type: "aff:open", url: href }).then((r) => { if (!r?.ok) window.open(href, "_blank", "noopener"); }).catch(() => window.open(href, "_blank", "noopener"));
}, true);
(async () => {
  try { if ((await chrome.storage.local.get("ae_disabled")).ae_disabled) return; } catch { /* stockage indisponible */ }
  if (window.__aliedgeLbcTools) return;
  window.__aliedgeLbcTools = true;
  const WAREHOUSE = "https://ivanbara.com/warehouse/";
  const send = async (msg) => { try { return await chrome.runtime.sendMessage(msg); } catch { return null; } };
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const idFromUrl = (u) => Number(String(u || "").match(/\/(?:ad\/[^/]+|vi)\/(\d{6,15})/)?.[1]) || null;

  const CSS = `
    :host{font:500 14px/1.35 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:#1b1530}
    .fab{all:unset;cursor:pointer;display:flex;align-items:center;gap:10px;padding:10px 16px 10px 10px;border-radius:999px;background:#1b1530;color:#fff;font-weight:600;box-shadow:0 10px 30px -8px rgba(27,21,48,.55)}
    .mark{width:28px;height:28px;border-radius:50%;background:#6d3bff;display:grid;place-items:center}
    .panel{position:absolute;right:0;bottom:56px;width:300px;background:#fff;border-radius:16px;padding:12px;box-shadow:0 18px 50px -12px rgba(27,21,48,.45);border:1px solid #ecebf1}
    .panel[hidden]{display:none}
    h4{margin:4px 4px 6px;font-size:12px;color:#74708a;font-weight:650;text-transform:uppercase;letter-spacing:.04em}
    a.row{display:flex;justify-content:space-between;padding:9px 10px;border-radius:10px;color:inherit;text-decoration:none}
    a.row:hover{background:#f4f3f8}
    hr{border:0;border-top:1px solid #ecebf1;margin:8px 0}
    form{display:flex;gap:6px;padding:0 4px}
    input{flex:1;min-width:0;padding:8px 10px;border:1px solid #ecebf1;border-radius:10px;font:inherit;font-size:13px}
    button.b{all:unset;cursor:pointer;padding:8px 12px;border-radius:10px;background:#f4f3f8;font-weight:600;font-size:13px;text-align:center}
    button.p{background:#6d3bff;color:#fff}
    .wide{display:block;margin:4px}
    p.msg{margin:6px 6px 0;font-size:12px;color:#74708a}
    .f{margin:8px 4px}.f b{display:block;font-size:12px;color:#74708a;margin-bottom:3px}
    .f div{background:#f4f3f8;border-radius:10px;padding:8px 10px;font-size:13px;white-space:pre-wrap;max-height:120px;overflow:auto}
    .f button{margin-top:4px}
    .thumbs{display:flex;gap:4px;flex-wrap:wrap;background:none!important;padding:0!important}.thumbs img{width:44px;height:56px;object-fit:cover;border-radius:6px}
    .bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
    .chip{all:unset;cursor:pointer;padding:6px 10px;border-radius:999px;background:#f4f3f8;font-size:12.5px;font-weight:600;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .chip:hover{background:#ebe6fb}
    .neg{display:flex;gap:6px;align-items:center;margin-top:8px;flex-wrap:wrap}.neg input{max-width:90px}
    .good{color:#0b8f62;font-weight:700}.bad{color:#cf3346;font-weight:700}
    a:focus-visible,button:focus-visible{outline:3px solid #8f6bff;outline-offset:2px}`;

  function shell(id, label) {
    if (document.getElementById(id)) return null;
    const host = document.createElement("div");
    host.id = id;
    host.style.cssText = "position:fixed;right:18px;bottom:18px;z-index:2147483646;";
    const root = host.attachShadow({ mode: "closed" });
    globalThis.__aeAffClicks(root);
    root.innerHTML = `<style>${CSS}</style><div class="panel" hidden></div>
      <button class="fab" type="button" aria-expanded="false"><span class="mark" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/></svg></span>${esc(label)}</button>`;
    const fab = root.querySelector(".fab"), panel = root.querySelector(".panel");
    fab.addEventListener("click", () => { panel.hidden = !panel.hidden; fab.setAttribute("aria-expanded", String(!panel.hidden)); });
    // Échap ne ferme le panneau que si on est dedans (pas en fermant la fenêtre de choix de fichiers ou une liste du site).
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && e.composedPath().includes(host)) panel.hidden = true; });
    document.documentElement.appendChild(host);
    return { host, root, panel };
  }

  // ───────── Page d'une annonce
  function readAd() {
    const id = idFromUrl(location.pathname);
    if (!id) return null;
    let ld = null;
    for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
      try { const j = JSON.parse(s.textContent || "null"); if (j && (j["@type"] === "Product" || j.offers)) { ld = j; break; } } catch { /* autre bloc */ }
    }
    const title = String(ld?.name || document.querySelector('[data-qa-id="adview_title"] h1, [data-qa-id="adview_title"]')?.textContent || "").trim();
    if (!title) return null;
    const img = Array.isArray(ld?.image) ? ld.image[0] : ld?.image;
    const price = Number(ld?.offers?.price) || Number(String(document.querySelector('[data-qa-id="adview_price"]')?.textContent || "").replace(/[^\d,]/g, "").replace(",", ".")) || null;
    return { id, title: title.slice(0, 200), price, photo: /^https:\/\//.test(String(img || "")) ? String(img) : null };
  }

  function supplierLinks(ad) {
    const q = encodeURIComponent(ad.title.replace(/\b(neuf|neuve|new|jamais porté|taille \w+|tbe|très bon état)\b/gi, "").trim().split(/\s+/).slice(0, 6).join(" "));
    const links = [
      ["AliExpress", `https://fr.aliexpress.com/w/wholesale-${q.replace(/%20/g, "-")}.html`],
      ["Temu", `https://www.temu.com/search_result.html?search_key=${q}`],
      ["Shein", `https://fr.shein.com/pdsearch/${q}/`],
    ];
    if (ad.photo) links.unshift(["Google Lens (photo)", `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(ad.photo)}`]);
    return links;
  }

  const b64 = (o) => btoa(unescape(encodeURIComponent(JSON.stringify(o)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

  function mountAd(ad) {
    const ui = shell("aliedge-lbc-tools", "AliEdge");
    if (!ui) return;
    const { panel } = ui;
    panel.innerHTML = `
      <h4>Trouver le fournisseur</h4>
      ${supplierLinks(ad).map(([n, u]) => `<a class="row" href="${u}" target="_blank" rel="noopener noreferrer">${esc(n)}<span aria-hidden="true">↗</span></a>`).join("")}
      <hr>
      <h4>Lien du produit fournisseur</h4>
      <form data-link><input type="url" placeholder="Colle ici le lien du produit trouvé" aria-label="Lien du produit fournisseur"><button class="b" type="submit">Relier</button></form>
      <p class="msg" data-linkmsg></p>
      <hr>
      <button class="b p wide" type="button" data-wh>Confier à la warehouse</button>
      <p class="msg">Tu as vendu cet article ? La warehouse l'achète, l'emballe et l'expédie à ta place.</p>`;
    panel.querySelector("[data-link]").addEventListener("submit", async (e) => {
      e.preventDefault();
      const url = e.currentTarget.querySelector("input").value.trim();
      const msg = panel.querySelector("[data-linkmsg]");
      const r = await send({ type: "lbc:link", listId: ad.id, url });
      msg.textContent = r?.ok ? "Produit relié : il rejoint le catalogue commun." : (r?.error || "Ouvre AliEdge et connecte-toi");
    });
    panel.querySelector("[data-wh]").addEventListener("click", async () => {
      const r = await send({ type: "lbc:itemInfo", title: ad.title });
      const sup = r?.ok ? r.data : null;
      const payload = { src: "Leboncoin", ref: String(ad.id), title: ad.title, price: ad.price, supplier: sup ? { url: sup.url, price: sup.price, sure: !!sup.sure } : null };
      window.open(`${WAREHOUSE}?ae=${b64(payload)}`, "_blank", "noopener");
    });
  }

  // ───────── Dépôt d'une annonce : l'annonce rédigée dans AliEdge, prête à copier ou à remplir
  function setValue(el, v) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  const visible = (el) => !!el && el.offsetParent !== null && !el.disabled && !el.readOnly;
  function findField(kind) {
    const sel = {
      title: 'input[name*="subject" i], input[name*="title" i], input[id*="subject" i], input[id*="title" i]',
      body: 'textarea[name*="body" i], textarea[name*="description" i], textarea[id*="body" i], textarea[id*="description" i], textarea',
      price: 'input[name*="price" i], input[id*="price" i]',
    }[kind];
    return [...document.querySelectorAll(sel)].find(visible) || null;
  }

  const DAYS = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."];
  function bestSlot(grid) {
    let b = null;
    grid.forEach((row, d) => row.forEach((v, h) => { if (!b || v > b.v) b = { v, d, h }; }));
    return b && b.v > 0 ? `${DAYS[b.d]} entre ${b.h * 3} h et ${b.h * 3 + 3} h` : null;
  }
  // Photos : lues par AliEdge (directement, ou par le serveur quand le site d'images refuse), converties en JPEG
  // si besoin, puis déposées dans le champ photos de la page (ou glissées sur la zone de dépôt).
  async function photoFiles(urls) {
    const r = await send({ type: "photos:get", urls: (urls || []).slice(0, 10) });
    const list = r?.ok && Array.isArray(r.data) ? r.data : [];
    const files = [];
    for (const [i, p] of list.entries()) {
      try {
        const bin = atob(p.b64); const buf = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) buf[k] = bin.charCodeAt(k);
        let blob = new Blob([buf], { type: p.type || "image/jpeg" });
        if (!/^image\/(jpeg|png)$/.test(blob.type)) {
          const bmp = await createImageBitmap(blob);
          const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
          c.getContext("2d").drawImage(bmp, 0, 0);
          blob = await new Promise((ok) => c.toBlob(ok, "image/jpeg", 0.92));
        }
        if (blob) files.push(new File([blob], `photo-${i + 1}.${blob.type === "image/png" ? "png" : "jpg"}`, { type: blob.type }));
      } catch { /* photo illisible */ }
    }
    return files;
  }
  /** Photo « mosaïque » (4 photos en une, ajoutée par Vinpic) : coupure franche, droite, au milieu, dans les deux sens. */
  async function isCollage(file) {
    try {
      const bmp = await createImageBitmap(file);
      const W = 160, H = Math.max(40, Math.round(160 * bmp.height / bmp.width));
      const c = document.createElement("canvas"); c.width = W; c.height = H;
      const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(bmp, 0, 0, W, H); bmp.close?.();
      const d = g.getImageData(0, 0, W, H).data, L = (x, y) => { const i = (y * W + x) * 4; return 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]; };
      const prof = (n, m, at) => Array.from({ length: n - 1 }, (_, k) => { let s = 0; for (let j = 0; j < m; j++) s += Math.abs(at(k, j) - at(k + 1, j)); return s / m; });
      const cut = (p) => {
        const med = [...p].sort((a, b) => a - b)[Math.floor(p.length / 2)] || 1;
        const a = Math.floor(p.length * 0.42), b = Math.ceil(p.length * 0.58);
        const top = Math.max(...p.slice(a, b));
        return top < 9 ? 0 : top / Math.max(med, 1.5);
      };
      // La coupure doit traverser toute l'image : forte en haut ET en bas (verticale), à gauche ET à droite (horizontale).
      const hh = Math.floor(H / 2), hw = Math.floor(W / 2);
      const vTop = cut(prof(W, hh, (x, y) => L(x, y))), vBot = cut(prof(W, H - hh, (x, y) => L(x, y + hh)));
      const hLeft = cut(prof(H, hw, (y, x) => L(x, y))), hRight = cut(prof(H, W - hw, (y, x) => L(x + hw, y)));
      return Math.min(vTop, vBot, hLeft, hRight) > 2.8;
    } catch { return false; }
  }
  // Photos déjà dans l'annonce : aperçus locaux (blob/data) ou vignettes hébergées par Leboncoin (repère « Couverture »).
  function adPhotoCount() {
    const local = document.querySelectorAll('img[src^="blob:"], img[src^="data:image"]').length;
    if (local) return local;
    const cover = [...document.querySelectorAll("span, div, p")].find((e) => e.children.length === 0 && /^couverture$/i.test((e.textContent || "").trim()) && e.offsetParent !== null);
    if (!cover) return 0;
    let box = cover.parentElement;
    for (let i = 0; i < 6 && box && box.querySelectorAll("img").length < 2; i++) box = box.parentElement;
    return box ? Math.max(1, box.querySelectorAll("img").length) : 1;
  }
  // Mosaïque retirée seulement à partir de la 5e photo : c'est toujours là que Vinpic la met. Avant le 27/12, une horloge,
  // une console ou un cadre bien droits passaient pour des mosaïques et 3 vraies photos sur 4 étaient jetées.
  let photosWanted = 0; // nombre de photos que l'annonce doit recevoir (pour prévenir s'il en manque)
  const photoInput = () => {
    const all = [...document.querySelectorAll('input[type="file"]')].filter((i) => !i.disabled && /image|jpe?g|png|webp|^$/i.test(i.accept || ""));
    return all.find((i) => i.multiple) || all[0] || null;
  };
  const giveFiles = (input, list) => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(f);
    input.files = dt.files;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  };
  /** Attend que l'annonce affiche n photos (15 s au plus) : on ne quitte jamais l'étape pendant l'envoi. */
  async function waitPhotos(n, ms = 15_000) {
    const end = Date.now() + ms;
    while (Date.now() < end && adPhotoCount() < n) await new Promise((r) => setTimeout(r, 400));
    return adPhotoCount();
  }
  async function addPhotos(urls, { dropCollage = false } = {}) {
    photosWanted = 0;
    if (!urls?.length) return 0;
    const input = photoInput();
    const zone = input ? null : [...document.querySelectorAll("div, label, section, button")]
      .filter((el) => /glissez|d[ée]posez|ajouter des photos|importer|parcourir|add photos/i.test(el.textContent || "") && el.offsetParent !== null)
      .sort((a, b) => (a.textContent || "").length - (b.textContent || "").length)[0];
    if (!input && !zone) return 0;
    let files = await photoFiles(urls);
    const unread = Math.min(urls.length, 10) - files.length;
    if (dropCollage && files.length > 4) {
      const keep = files.slice(0, 4);
      for (const f of files.slice(4)) if (!(await isCollage(f))) keep.push(f);
      files = keep;
    }
    if (!files.length) return 0;
    photosWanted = files.length + unread;
    if (input && !input.multiple) {
      // Champ qui ne prend qu'une photo à la fois : une par une, en attendant que chacune soit affichée.
      let n = 0;
      for (const f of files) {
        const el = photoInput();
        if (!el) break;
        const before = adPhotoCount();
        giveFiles(el, [f]); n++;
        await waitPhotos(before + 1, 6000);
      }
      return n;
    }
    if (input) giveFiles(input, files);
    else {
      const dt = new DataTransfer();
      for (const f of files) dt.items.add(f);
      for (const type of ["dragenter", "dragover", "drop"]) zone.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    }
    await waitPhotos(files.length);
    return files.length;
  }
  const photosMsg = (n) => n < photosWanted
    ? `Attention : ${n} photo${n > 1 ? "s" : ""} sur ${photosWanted} seulement. Ajoute celles qui manquent avant de publier.`
    : `${n} photo${n > 1 ? "s" : ""} ajoutée${n > 1 ? "s" : ""}. Relis tout avant de publier : c'est toi qui publies l'annonce.`;

  // ───────── Listes déroulantes du site (catégorie, marque, état, taille) : on ouvre la ligne, on repère les choix
  // apparus après le clic (différence avant / après), on tape la recherche s'il y a un champ, on clique le bon choix.
  const pnorm = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const psleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const isVis = (el) => !!el && (el.offsetParent !== null || el.getClientRects().length > 0);
  const psing = (w) => w.replace(/(?<=..)s$/, "");
  const LEAVES = 'li, button, [role="option"], label, a, div, span, p';
  const leaves = () => [...document.querySelectorAll(LEAVES)].filter((x) => isVis(x) && (x.textContent || "").length < 120 && !x.closest("#aliedge-beebs-sell, #aliedge-lbc-deposit"));
  function press(el) {
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup"]) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
    el.click();
  }
  const HEADS = /^(titre|description|prix|marque|adresse|taille|etat|categorie|couleur|matiere|type de vetement|format du colis|produit|univers|type|ages?)s?\b/;
  function rowTrigger(re) {
    for (const h of document.querySelectorAll("label, p, span, div, h2, h3, h4, legend, dt")) {
      if (h.children.length > 2 || !isVis(h)) continue;
      const t = pnorm(h.textContent);
      if (!t || t.length > 40 || !re.test(t)) continue;
      // Un bloc qui contient déjà la liste (« État * Choisissez ») n'est pas un libellé : on remonterait trop haut.
      if (h.querySelector('[role="combobox"], [aria-haspopup], button, [role="button"], input, select')) continue;
      let row = h.parentElement;
      for (let d = 0; row && d < 4; d++, row = row.parentElement) {
        // Le bloc de CE champ seulement (un seul titre de champ dedans).
        const heads = [...row.querySelectorAll("label, p, span, h2, h3, h4, legend, dt")].filter((x) => x.children.length === 0 && HEADS.test(pnorm(x.textContent)) && pnorm(x.textContent).length < 40);
        if (heads.length > 1) break;
        const trig = [...row.querySelectorAll('[role="combobox"], [aria-haspopup], button, [role="button"], input:not([type=file]):not([type=hidden]), select')].find(isVis);
        if (trig) return trig;
        if (/s[ée]lectionner|choisi(r|ssez)/i.test(row.textContent || "") && (row.textContent || "").length < 200 && d > 0) return row;
      }
    }
    return labelOrderTrigger(re);
  }
  // Repli : chaque liste du formulaire et le texte qui la précède dans la page (« État * » juste au-dessus de « Choisissez »),
  // quelle que soit l'imbrication des blocs de Leboncoin.
  function labelOrderTrigger(re) {
    const trigs = [...document.querySelectorAll('[role="combobox"], [aria-haspopup], select, button, [role="button"]')]
      .filter((t) => isVis(t) && !t.closest("#aliedge-lbc-deposit, #aliedge-beebs-sell") && pnorm(t.textContent || t.value || "").length < 60);
    for (const t of trigs) {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      w.currentNode = t;
      let label = "", n = 0;
      while (n++ < 25 && w.previousNode()) {
        if (t.contains(w.currentNode)) continue;
        const txt = pnorm(w.currentNode.textContent);
        if (!txt || txt === "*" || /^(choisi(r|ssez)|s.lectionne[rz]?)/.test(txt)) continue;
        if (!w.currentNode.parentElement || !isVis(w.currentNode.parentElement)) continue;
        label = txt; break;
      }
      if (label && label.length < 40 && re.test(label.replace(/\s*\*$/, ""))) return t;
    }
    return null;
  }
  function bestOption(cands, words, loose) {
    for (const w of words) {
      const exact = cands.filter((x) => { const t = pnorm(x.textContent); return t === w || psing(t) === psing(w); });
      const hit = exact.sort((a, b) => a.querySelectorAll("*").length - b.querySelectorAll("*").length)[0]
        || (loose && cands.filter((x) => pnorm(x.textContent).startsWith(w)).sort((a, b) => (a.textContent || "").length - (b.textContent || "").length)[0]);
      if (hit) return hit.matches('button, a, [role="option"], label') ? hit : hit.querySelector('button, a, [role="option"], label, input[type="radio"]') || hit.closest('button, a, [role="option"], label, li') || hit;
    }
    return null;
  }
  async function closeOpen(trig) {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
    await psleep(200);
    const x = [...document.querySelectorAll('[role="dialog"] button, [aria-modal="true"] button')].find((b) => isVis(b) && /fermer|close|×|✕/i.test(`${b.getAttribute("aria-label") || ""} ${b.textContent || ""}`));
    if (x) x.click();
    await psleep(200);
  }
  /** Ouvre la liste du champ (re) et choisit une des valeurs (words, déjà normalisées). search : tape d'abord words[0]. */
  // Listes obligatoires propres à une catégorie (« Produit * », « Type * »…) : on choisit le choix le plus proche du titre
  // et de la description (mots en commun, synonymes), sinon « Autre(s) » ; sinon on laisse le membre choisir.
  const OPT_SYNONYMS = {
    tapis: ["tapis", "tenture", "tapisserie", "paillasson", "descente de lit"],
    rideau: ["rideau", "voilage", "store", "voile"],
    coussin: ["coussin", "oreiller", "housse de coussin"],
    "linge de lit": ["drap", "couette", "parure", "taie"],
    plaid: ["plaid", "couverture", "jete de", "jete canape"],
    lampe: ["lampe", "abat jour", "suspension lumineuse", "lustre", "luminaire", "applique", "lampadaire", "plafonnier"],
    sac: ["sac", "cabas", "pochette", "besace", "bandouliere"],
    bijou: ["bijou", "collier", "bracelet", "bague", "boucle"],
    decoration: ["decoration", "deco", "couronne", "guirlande", "boule de noel", "bougie", "vase", "cadre", "photophore", "bougeoir"],
    bougie: ["bougie", "photophore", "bougeoir", "chandelle"],
    mural: ["mural", "murale", "tenture", "macrame", "suspension murale", "miroir", "tableau", "affiche", "cadre", "deco murale"],
    decoratif: ["decoration", "deco", "tenture", "macrame", "suspension murale", "statue", "figurine", "vase", "cadre", "bougeoir", "couronne", "attrape reve", "plante artificielle", "fleurs artificielles"],
    objet: ["tenture", "macrame", "statue", "figurine", "vase", "bougeoir", "attrape reve", "boite", "panier"],
    miroir: ["miroir"],
    tableau: ["tableau", "toile", "tenture", "macrame", "tapisserie murale"],
    toile: ["toile", "tenture", "macrame", "tapisserie murale", "suspension murale"],
    poster: ["poster", "affiche", "estampe"],
    "cadre photo": ["cadre photo", "porte photo", "cadre"],
    "pele mele": ["pele mele", "porte photos", "pele-mele"],
    panier: ["panier", "corbeille", "rangement en osier", "paniere"],
    plante: ["plante artificielle", "fleurs artificielles", "fleur sechee", "bouquet"],
    luminaire: ["lampe", "abat jour", "luminaire", "suspension lumineuse", "plafonnier", "lustre", "applique", "lampadaire", "guirlande lumineuse", "veilleuse", " led"],
    eclairage: ["lampe", "abat jour", "luminaire", "suspension lumineuse", "plafonnier", "lustre", "applique", "lampadaire", "guirlande lumineuse", "veilleuse", " led"],
    table: ["table d appoint", "table basse", "table de chevet", "boutde", "gueridon", "console", "table a manger", "table pliante"],
    appoint: ["table d appoint", "boutde", "gueridon"],
    chevet: ["tablechevet", "boutdelit"],
    vaisselle: ["vaisselle", "assiette", "tasse", "mug", "bol", "couverts", "verres a ", "verre a ", "carafe", "theiere", "plat de service"],
  };
  // Mots trop courants pour choisir une liste à eux seuls (« sur une table », « pour la maison »…).
  const WEAK_OPT = new Set(["table", "maison", "interieur", "exterieur", "style", "ensemble", "autre", "autres", "divers", "accessoire", "accessoires", "objet", "objets", "article", "articles"]);
  /**
   * Score d'un choix d'une liste obligatoire (« Univers », « Produit »…). Le titre compte bien plus que la description
   * (« bougies LED… posées sur une table » ne doit jamais donner « Vaisselle de table ») ; la catégorie déjà choisie aide.
   */
  function optionScore(opt, title, desc = "", cat = "") {
    const o = pnorm(opt);
    let sc = 0;
    const words = o.split(/[^a-z0-9]+/).filter((x) => x.length >= 4);
    for (const w of words) {
      const re = new RegExp(`\\b${psing(w)}`);
      const weak = WEAK_OPT.has(w);
      if (re.test(title)) sc += weak ? 1 : 4;
      else if (!weak && re.test(desc)) sc += 1;
      if (!weak && cat && re.test(cat)) sc += 2;
    }
    for (const [k, syns] of Object.entries(OPT_SYNONYMS)) {
      if (!(k === "table" ? /\btables?\b/ : new RegExp(`\\b${k}`)).test(o)) continue;
      if (syns.some((x) => title.includes(x))) sc += 5;
      else if (syns.some((x) => desc.includes(x))) sc += 1;
    }
    return sc;
  }
  // Expressions qui trompent le choix par mots : « bout de canapé » est une table, pas un canapé.
  const PHRASES = [[/\bbouts? de (canape|lit)\b/g, "table d appoint boutde$1"], [/\btables? de chevet\b/g, "table de chevet tablechevet"], [/\btables? d.appoint\b/g, "table d appoint"],
    [/\bsuspensions?\b(?! (murale|lumineuse|macrame|decorative))/g, "suspension lumineuse"]];
  const phrased = (t) => PHRASES.reduce((x, [re, to]) => x.replace(re, to), t);
  /** La liste ouverte par ce bouton : celle qu'il pilote (aria-controls), sinon la liste visible la plus proche. */
  function openList(trig) {
    const id = trig.getAttribute("aria-controls") || trig.getAttribute("aria-owns");
    const ctl = id && document.getElementById(id);
    if (ctl && isVis(ctl)) return ctl;
    const r = trig.getBoundingClientRect();
    const boxes = [...document.querySelectorAll('[role="listbox"], [role="menu"]')].filter((b) => isVis(b) && !b.closest("#aliedge-lbc-deposit, #aliedge-beebs-sell"));
    return boxes.sort((a, b) => Math.abs(a.getBoundingClientRect().top - r.bottom) - Math.abs(b.getBoundingClientRect().top - r.bottom))[0] || null;
  }
  const shownText = (trig) => pnorm(trig.tagName === "SELECT" ? trig.selectedOptions?.[0]?.textContent : trig.tagName === "INPUT" ? trig.value : trig.textContent);
  async function pickByText(trig, title, desc = "", cat = "") {
    title = phrased(title).replace(/\babat-jour/g, "abat jour"); desc = phrased(desc).replace(/\babat-jour/g, "abat jour");
    const before = new Set(leaves());
    press(trig);
    if (trig.tagName === "INPUT") { trig.focus(); trig.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true })); }
    await psleep(800);
    // Choix de LA liste ouverte par ce champ (Leboncoin réutilise les mêmes éléments d'une liste à l'autre : la
    // différence avant / après ne suffit pas, on prenait les choix de « Type » pour « Produit », capture du 19/12).
    const box = openList(trig);
    let cands = box ? [...box.querySelectorAll('[role="option"]')].filter(isVis) : [];
    if (box && !cands.length) cands = [...box.querySelectorAll(LEAVES)].filter((x) => isVis(x) && x.children.length === 0 && (x.textContent || "").trim().length > 1);
    if (!cands.length) cands = leaves().filter((x) => !before.has(x) && x.children.length === 0 && (x.textContent || "").trim().length > 1 && (x.textContent || "").length < 60);
    if (!cands.length) cands = leaves().filter((x) => x.closest('[role="listbox"], [role="menu"], ul') && x.children.length === 0 && (x.textContent || "").length < 60);
    cands = cands.filter((x) => !trig.contains(x));
    let best = null, bestSc = 0;
    for (const c of cands) { const sc = optionScore(c.textContent, title, desc, cat); if (sc > bestSc) { best = c; bestSc = sc; } }
    // Rien ne colle (nouveau produit, liste inconnue) : on ne bloque jamais sur une liste obligatoire.
    // Ordre : « Autre(s) », un choix de la catégorie déjà retenue (« Objets de décoration » pour Décoration…),
    // un choix générique (« décoration », « divers »), sinon le premier de la liste. Le membre peut le changer.
    if (!best && cands.length) {
      const txt = (c) => pnorm(c.textContent);
      const catWords = pnorm(cat).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !WEAK_OPT.has(w)).map(psing);
      best = cands.find((c) => /^autres?\b/.test(txt(c)))
        || (catWords.length ? cands.find((c) => catWords.some((w) => txt(c).includes(w))) : null)
        || cands.find((c) => /\b(deco|decoration|decoratifs?|divers)\b/.test(txt(c)))
        || cands[0];
      send({ type: "lbc:fillDiag", info: `liste obligatoire : aucun choix sûr pour « ${title.slice(0, 60)} » → « ${(best.textContent || "").trim()} » · vu ${cands.slice(0, 14).map((c) => (c.textContent || "").trim()).join(" | ")}` }).catch(() => {});
    }
    if (!best) { await closeOpen(trig); return null; }
    const label = (best.textContent || "").trim();
    press(best.closest('[role="option"], li, button, label') || best);
    await psleep(600);
    // Vérifié : le champ affiche bien le choix (sinon on n'annonce rien et on réessaie).
    const now = shownText(trig);
    if (trig.tagName !== "INPUT" && (!now || /^(choisi(r|ssez)|s.lectionne[rz]?)/.test(now))) { await closeOpen(trig); return null; }
    return label;
  }

  let lastMiss = null;
  async function pickValue(re, words, { search = false, loose = false } = {}) {
    words = words.map(pnorm).filter(Boolean);
    const trig = rowTrigger(re);
    if (!trig || !words.length) return false;
    if (trig.tagName === "SELECT") {
      const o = [...trig.options].find((x) => words.some((w) => pnorm(x.textContent) === w || pnorm(x.textContent).startsWith(w)));
      if (!o) return false;
      trig.value = o.value; trig.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    const before = new Set(leaves());
    const inputsBefore = new Set([...document.querySelectorAll("input")].filter(isVis));
    press(trig);
    if (trig.tagName === "INPUT") { trig.focus(); trig.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", keyCode: 40, bubbles: true })); }
    await psleep(800);
    if (search) {
      const q = (trig.tagName === "INPUT" ? trig : null) || trig.querySelector?.("input")
        || [...document.querySelectorAll("input")].find((i) => isVis(i) && !inputsBefore.has(i) && !/file|checkbox|radio|hidden/.test(i.type));
      if (q) { q.focus(); setValue(q, words[0]); await psleep(1100); }
    }
    const cands = leaves().filter((x) => search || !before.has(x));
    // Liste déjà présente dans la page (choix rendus d'avance) : on cherche aussi dans les listes ouvertes.
    const opt = bestOption(cands, words, loose)
      || bestOption(leaves().filter((x) => x.closest('[role="listbox"], [role="dialog"], [role="menu"], [aria-modal="true"], ul')), words, loose);
    if (!opt) {
      lastMiss = { field: String(re).slice(1, 20), trig: `${trig.tagName.toLowerCase()}${trig.getAttribute("role") ? `/${trig.getAttribute("role")}` : ""}`, opts: [...new Set(cands.map((x) => (x.textContent || "").replace(/\s+/g, " ").trim()).filter((t) => t && t.length < 60))].slice(0, 25) };
      // Rien de bon dans la liste : on efface ce qu'on a tapé (le champ reste vide pour le membre) et on passe à la suite.
      if (search) { const q = (trig.tagName === "INPUT" ? trig : null) || trig.querySelector?.("input"); if (q && q.value) setValue(q, ""); }
      await closeOpen(trig);
      return false;
    }
    press(opt);
    await psleep(600);
    return true;
  }
  /** Catégorie : avec un champ de recherche, on tape les mots du fil d'Ariane Vinted (du plus précis au plus large) ;
   *  sinon on descend l'arbre niveau par niveau (Homme › Vêtements › …). */
  async function pickCategory(path) {
    const crumbs = (path || []).map(pnorm).filter(Boolean);
    if (!crumbs.length) return false;
    const gender = /^(homme|femme|enfant|fille|garcon|bebe)/.exec(crumbs[0])?.[1] || "";
    const trig = rowTrigger(/^(categorie|type de vetement)\b/);
    if (!trig) return false;
    const inputsBefore = new Set([...document.querySelectorAll("input")].filter(isVis));
    let before = new Set(leaves());
    press(trig);
    await psleep(900);
    const q = (trig.tagName === "INPUT" ? trig : null) || [...document.querySelectorAll("input")].find((i) => isVis(i) && !inputsBefore.has(i) && !/file|checkbox|radio|hidden/.test(i.type));
    if (q) {
      // Le plus précis d'abord, sans le dernier niveau quand il porte la marque (« CHAPS Chemises… »).
      const terms = crumbs.slice(1).reverse().map((c) => c.split(/\s+/).filter((w) => w.length > 3).slice(-2).join(" ")).filter(Boolean);
      for (const term of terms) {
        setValue(q, term.split(" ")[0]);
        await psleep(1100);
        const cands = leaves().filter((x) => pnorm(x.textContent).includes(psing(term.split(" ")[0])) && pnorm(x.textContent).length < 60);
        const pick = cands.find((x) => gender && pnorm(x.textContent).includes(gender)) || cands.sort((a, b) => (a.textContent || "").length - (b.textContent || "").length)[0];
        if (pick) { press(pick.closest('button, a, [role="option"], li, label') || pick); await psleep(600); return true; }
      }
      await closeOpen(trig);
      return false;
    }
    let words = crumbs.slice(), picked = 0;
    for (let level = 0; level < 5 && words.length; level++) {
      const cands = leaves().filter((x) => !before.has(x));
      const opt = bestOption(cands, words, false);
      if (!opt) break;
      const t = pnorm(opt.textContent);
      before = new Set(leaves());
      press(opt);
      picked++;
      const i = words.findIndex((w) => psing(w) === psing(t) || w === t);
      words = i >= 0 ? words.slice(i + 1) : words.slice(1);
      await psleep(800);
    }
    if (!picked) await closeOpen(trig);
    return picked > 0;
  }
  // État Vinted → libellés des autres sites (Beebs, Opla, Leboncoin).
  // Règle d'Ivan (09/12/2026) : jamais « Neuf » (ni « comme neuf »). Neuf ou très bon état → « Très bon état »,
  // sinon « Bon état » ; Facebook n'a pas de « très bon état » : « D'occasion - bon état ».
  const GOOD = ["tres bon etat", "excellent etat", "d'occasion - bon etat", "bon etat"];
  const COND_WORDS = [
    [/neuf|new|tres bon etat|very good|excellent/, GOOD],
    [/bon etat|good/, ["bon etat", "d'occasion - bon etat"]],
    [/satisfaisant|satisfactory/, ["satisfaisant", "etat satisfaisant", "correct", "etat correct", "etat moyen", "d'occasion - assez bon etat"]],
  ];
  const condWords = (v) => (COND_WORDS.find(([re]) => re.test(pnorm(v)))?.[1] || GOOD).filter((w) => !/neuf/.test(w));
  /** État de l'annonce : celui de Vinted, sinon celui écrit dans le titre ou la description (« Très bon état »),
   *  sinon « très bon état » pour une annonce faite depuis un produit fournisseur (jamais « neuf »). */
  function conditionOf(l) {
    if (l.condition) return l.condition;
    const txt = pnorm(`${l.title || ""} ${l.description || ""}`);
    // Jamais « Neuf » : un article neuf ou en très bon état est annoncé « Très bon état ».
    const hit = [["tres bon etat", /neuf|tres bon etat|excellent etat/], ["bon etat", /\bbon etat\b/], ["satisfaisant", /etat (satisfaisant|correct|moyen)/]].find(([, re]) => re.test(txt));
    if (hit) return hit[0];
    return l.from === "vinted" ? null : "tres bon etat";
  }
  /** Couleur citée dans le titre (« Sac croissant tissu noir ») : la première reconnue, sinon rien. */
  const TITLE_COLORS = ["noir", "blanc", "gris", "beige", "creme", "camel", "marron", "bordeaux", "rouge", "rose", "orange", "jaune", "moutarde", "kaki", "vert", "turquoise", "bleu marine", "bleu", "violet", "lila", "dore", "argente", "multicolore"];
  function colorInText(t) {
    const txt = ` ${pnorm(t).replace(/[^a-z0-9]+/g, " ")} `;
    return TITLE_COLORS.find((c) => new RegExp(`\\s${c}(e|s|es)?\\s`).test(txt)) || "";
  }
  /** Couleurs Vinted (« Rouge, Blanc ») → liste de Leboncoin (la première ; « Multicolore » s'il y en a plusieurs). */
  function colorWords(v) {
    const list = String(v || "").split(/[,/&]| et /).map((x) => pnorm(x)).filter(Boolean);
    if (!list.length) return [];
    const alias = { "bordeaux": ["bordeaux", "rouge"], "kaki": ["kaki", "vert"], "creme": ["creme", "beige", "blanc"], "camel": ["camel", "marron"], "corail": ["corail", "orange"], "turquoise": ["turquoise", "bleu"], "marine": ["bleu marine", "bleu"], "bleu marine": ["bleu marine", "bleu"], "argente": ["argente", "argent", "gris"], "dore": ["dore", "or", "jaune"], "lila": ["lila", "violet"], "menthe": ["menthe", "vert"], "moutarde": ["moutarde", "jaune"], "abricot": ["abricot", "orange"], "kaki fonce": ["kaki", "vert"] };
    return [...(list.length > 1 ? ["multicolore"] : []), ...(alias[list[0]] || [list[0]])];
  }
  /** Étape « Localisation » de Leboncoin : la ville choisie dans AliEdge (Paris par défaut) remplace celle du compte.
   *  Renvoie "ok" (ville en place), "retry" (suggestion pas trouvée), "busy" (en cours) ou "" (pas sur cette étape). */
  const CITY_FIELD = /adresse|address|ville|city|localisation|location|code postal|zipcode|postal/i;
  async function fillCity(city) {
    const want = pnorm(city);
    if (!want) return "";
    if (!/localisation|o[uù] se (trouve|situe)|votre adresse|adresse de l.annonce|ville ou code postal/i.test(document.body?.innerText || "")) return "";
    const el = [...document.querySelectorAll('input[type="text"], input[type="search"], input:not([type])')].find((i) => isVis(i) && !i.closest("#aliedge-lbc-deposit") && CITY_FIELD.test(`${i.name} ${i.id} ${i.placeholder} ${i.getAttribute("aria-label") || ""} ${i.closest("label, [role=group], fieldset, div")?.querySelector("label")?.textContent || ""}`));
    if (!el) {
      // Adresse du compte affichée en texte (« Nîmes 30000 » + « Modifier ») : on ouvre la modification, essai suivant.
      const mod = [...document.querySelectorAll('button, a, [role="button"]')].find((b) => isVis(b) && !b.closest("#aliedge-lbc-deposit") && /^(modifier|changer)( l.adresse| la localisation)?$/i.test((b.textContent || "").trim()) && /\d{5}/.test(b.closest("section, fieldset, form, div")?.textContent || ""));
      if (mod && !pnorm(mod.closest("section, fieldset, form, div")?.textContent || "").includes(want)) { press(mod); return "busy"; }
      return "";
    }
    // Déjà la bonne ville (champ ou ligne choisie affichée à côté) : rien à faire.
    const shown = pnorm(`${el.value} ${el.closest("fieldset, form, main")?.querySelector('[aria-selected="true"], [data-selected="true"]')?.textContent || ""}`);
    if (shown && new RegExp(`(^|\\s)${want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$|\\d)`).test(shown)) return "ok";
    el.focus();
    setValue(el, "");
    setValue(el, city);
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: city.slice(-1) }));
    await psleep(1500);
    // Suggestion : la plus courte qui commence par la ville (« Paris » plutôt que « Paris 15e Arrondissement »).
    const sug = [...document.querySelectorAll('[role="option"], li, button')].filter((x) => isVis(x) && !x.closest("#aliedge-lbc-deposit") && (x.textContent || "").length < 90 && pnorm(x.textContent).startsWith(want))
      .sort((a, b) => (a.textContent || "").length - (b.textContent || "").length)[0];
    if (!sug) return "retry";
    press(sug);
    await psleep(500);
    return "ok";
  }
  /** Adresse (Beebs…) : celle enregistrée dans AliEdge (Compte), puis la première suggestion du site. */
  async function fillAddress(addr) {
    if (!addr) return false;
    const el = [...document.querySelectorAll("input")].find((i) => isVis(i) && /adresse|address/i.test(`${i.name} ${i.id} ${i.placeholder} ${i.getAttribute("aria-label") || ""}`));
    if (!el || (el.value && !/^\s*$/.test(el.value))) return false;
    const before = new Set(leaves());
    el.focus(); setValue(el, addr);
    await psleep(1300);
    const first = pnorm(addr).split(/\s+/).find((w) => w.length > 2) || "";
    const sug = leaves().filter((x) => !before.has(x) && first && pnorm(x.textContent).includes(first)).sort((a, b) => (a.textContent || "").length - (b.textContent || "").length)[0];
    if (sug) { press(sug.closest('[role="option"], li, button') || sug); await psleep(400); }
    return true;
  }

  // Étape « Choisissez une catégorie suggérée » : AliEdge coche la suggestion qui correspond à la catégorie Vinted
  // de l'annonce (Vêtements, Chaussures, Accessoires…), sinon la première suggestion de Leboncoin. Modifiable ensuite.
  const LBC_FROM_VINTED = [
    [/chaussure|basket|botte|sandale|escarpin|sneaker/i, /chaussures/i],
    [/sac|bagage|valise|portefeuille|ceinture|chapeau|casquette|lunettes|[ée]charpe|accessoire/i, /accessoires|bagagerie/i],
    [/montre|bijou|bracelet|collier|bague|boucle/i, /montres|bijoux/i],
    [/b[ée]b[ée]|pu[ée]riculture|poussette/i, /b[ée]b[ée]|pu[ée]riculture/i],
    [/jouet|jeux|peluche|figurine/i, /jeux|jouets/i],
    [/maison|d[ée]co|linge|cuisine|tapis|lampe/i, /d[ée]coration|ameublement|linge|maison/i],
    [/sport|v[ée]lo|fitness|camping/i, /sport/i],
    [/v[êe]tement|maillot|t-shirt|robe|pull|sweat|veste|manteau|jean|pantalon|jupe|chemise|short|top|gilet/i, /v[êe]tements/i],
  ];
  function pickSuggestedCategory(l) {
    const radios = [...document.querySelectorAll('input[type="radio"]')].filter((r) => r.offsetParent !== null || r.closest("label")?.offsetParent !== null);
    if (radios.length < 2 || !/cat[ée]gorie/i.test(document.body.innerText || "")) return false;
    if (radios.some((r) => r.checked)) return true;
    const labelOf = (r) => (r.closest("label")?.textContent || document.querySelector(`label[for="${r.id}"]`)?.textContent || r.parentElement?.textContent || "").replace(/\s+/g, " ");
    const source = `${(l.categoryPath || []).join(" ")} ${l.title || ""}`;
    let pick = null;
    for (const [from, to] of LBC_FROM_VINTED) {
      if (!from.test(source)) continue;
      pick = radios.find((r) => to.test(labelOf(r)));
      if (pick) break;
    }
    pick = pick || radios[0];
    (pick.closest("label") || document.querySelector(`label[for="${pick.id}"]`) || pick).click();
    if (!pick.checked) pick.click();
    return true;
  }

  // Étape « Commençons par l'essentiel » (déc. 2026) : menu des catégories en deux colonnes (Immobilier, Véhicules…
  // à gauche, sous-catégories à droite). AliEdge choisit la catégorie d'après le titre et la catégorie Vinted.
  const LBC_TOPS = ["immobilier", "vehicules", "materiel professionnel", "electronique", "maison & jardin", "famille", "mode", "loisirs", "animaux", "locations de vacances", "emploi", "services", "divers"];
  // [mots de l'annonce, catégorie, sous-catégories possibles (la première trouvée dans la colonne de droite)]
  const LBC_MENU = [
    [/\b(bebe|poussette|landau|biberon|baignoire bebe|transat|cosy|siege auto|mobilier enfant|lit parapluie)/, "famille", [/^equipement bebe/, /^mobilier enfant/, /^vetements bebe/]],
    // Linge de maison avant les vêtements : « ensemble housse de couette » n'est pas un vêtement.
    [/\b(couette|plaid|draps?|housse de couette|parures? de (lit|draps?|couette)|linge de lit|taies?( d.oreiller)?|edredon|edredao|serviettes?|nappe|linge de maison|couvre.lits?|jete de (lit|canape)|jogo de cama|juego de cama|funda nordica|colcha|lencol|manta|sabanas?)\b/, "maison & jardin", [/^linge de maison/]],
    [/\b(montre|bijou|bijoux|bague|collier|bracelet|boucles? d.oreilles?|pendentif|broche)/, "mode", [/^montres/, /bijoux/]],
    [/\b(chaussures?|baskets?|bottes?|bottines?|sandales?|escarpins?|sneakers?|santiags?|mocassins?|derbies|chaussons?|tongs?)\b/, "mode", [/^chaussures/]],
    [/\b(sacs?|sacoche|valise|bagage|portefeuille|porte.monnaie|ceinture|echarpe|foulard|bandana|bonnet|cagoule|casquette|beret|chapeau|lunettes|gants|cravate|parapluie)\b/, "mode", [/^accessoires/, /bagagerie/]],
    [/\b(robe|jupe|pull|sweat|hoodie|veste|manteau|doudoune|parka|blouson|trench|cardigan|gilet|chemise|chemisier|blouse|t.shirt|tee.shirt|top|debardeur|bustier|corset|jean|pantalon|jogging|legging|short|combinaison|ensemble (?:pull|short|pantalon|jogging|survetement|veste)|pyjama|maillot|lingerie|soutien.gorge|poncho|cape|blazer|costume|vetements?)\b/, "mode", [/^vetements/]],
    // Meuble avant la console de jeux : « Console industrielle bois et métal ».
    [/\b(tables? consoles?|consoles? (d.entree|industrielles?|murales?|de couloir|en bois|en metal|bois|metal|extensibles?)|consoles?(?=.*\b(tiroirs?|etageres?|entree|couloir|bois)\b))/, "maison & jardin", [/^ameublement/]],
    [/\b(telephone|iphone|smartphone|coque|chargeur|ecouteurs?|airpods|montre connectee)\b/, "electronique", [/^accessoires telephone/, /^telephones/]],
    [/\b(console|playstation|ps[45]|xbox|nintendo|switch|manette)\b/, "electronique", [/^consoles/]],
    [/\b(jeux? video)\b/, "electronique", [/^jeux video/]],
    [/\b(ordinateur|pc portable|laptop|clavier|souris|ecran|imprimante|disque dur|cle usb)\b/, "electronique", [/^ordinateurs/, /^accessoires informatique/]],
    [/\b(tablette|liseuse|ipad|kindle)\b/, "electronique", [/^tablettes/]],
    [/\b(appareil photo|camera|enceinte|casque audio|barre de son|projecteur|videoprojecteur|platine|radio)\b/, "electronique", [/^photo/, /audio/]],
    [/\b(vaisselle|tasses?|mugs?|assiettes?|verres? a (?:vin|eau|pied|cocktail|biere|whisky)|service de verres|couverts|theiere|carafe|plateau)\b/, "maison & jardin", [/^arts de la table/]],
    [/\b(tableau|peinture|toile|cadre|poster|affiche|deco|decoration|abat.?jours?|lampes?|lampadaires?|lustres?|plafonniers?|veilleuses?|luminaires?|vases?|bougie|bougeoir|miroir|sculptures?|statues?|statuettes?|buste|plaque|rideaux?|voilage|coussin|horloge|guirlande|tapis|sapin|photophore|attrape.reves|murale?|arbre de vie|suspensions?|appliques?|decors?|paravent|mural)\b/, "maison & jardin", [/^decoration/]],
    [/\b(meuble|chaise|fauteuil|canape|table basse|table|etagere|commode|armoire|bureau|tabouret|pouf|lit|banc|buffet|bibliotheque|portant|porte.manteau|coiffeuse|gueridon|chevet|console)\b/, "maison & jardin", [/^ameublement/]],
    [/\b(aspirateur|robot cuiseur|cafetiere|machine a cafe|bouilloire|grille.pain|friteuse|mixeur|micro.ondes|electromenager)\b/, "maison & jardin", [/electromenager/]],
    [/\b(plantes?|jardin|jardinage|serre|jardiniere|pots? de fleurs?|arrosoir|barbecue)\b/, "maison & jardin", [/^plantes/, /jardin/]],
    [/\b(perceuse|visseuse|outils?|bricolage)\b/, "maison & jardin", [/^bricolage/]],
    [/\b(figurines?|jouets?|peluches?|lego|puzzle|jeux? de societe|echiquier|echecs|poupees?|miniatures?|playmobil|carte pokemon|jeu)\b/, "loisirs", [/^jeux & jouets/, /^jeux et jouets/, /^jouets/, /^collection/]],
    [/\b(guitare|piano|clavier midi|tambour|drum|ukulele|violon|batterie|flute|instrument)/, "loisirs", [/^instruments/]],
    [/\b(livres?|roman|bd|manga|bande dessinee)\b/, "loisirs", [/^livres/]],
    [/\b(velo|vtt|trottinette)\b/, "loisirs", [/^velos/, /^sport/]],
    [/\b(sport|fitness|yoga|camping|ski|randonnee|musculation|halteres?|tapis de yoga|tente)\b/, "loisirs", [/^sport/]],
    [/\b(laine|pelotes?|tricot|crochet|mohair|perles|loisirs creatifs|couture|broderie|scrapbooking)\b/, "loisirs", [/^loisirs creatifs/, /^collection/]],
    [/\b(vinyle|cd|dvd|blu.ray)\b/, "loisirs", [/^cd/, /^dvd/]],
  ];
  const cleanCat = (t) => pnorm(t).replace(/[›>].*$/, "").trim();
  // L'élément vraiment cliquable : le bouton dans la ligne (un clic sur le <li> autour ne fait rien), sinon celui qui l'entoure.
  const clickable = (el) => el.querySelector('button, a, [role="option"], [role="button"], [role="tab"]') || el.closest('button, a, [role="option"], [role="button"], [role="tab"], li') || el;
  async function pickCategoryMenu(l) {
    const all = leaves();
    const tops = new Map();
    for (const x of all) { const t = cleanCat(x.textContent); if (LBC_TOPS.includes(t) && !tops.has(t)) tops.set(t, x); }
    if (tops.size < 8) return false;
    // D'abord le titre (et la catégorie d'origine), sinon la description.
    const source = pnorm(`${l.title || ""} ${(l.categoryPath || []).join(" ")} ${l.category || ""}`);
    // Pluriels (« statues », « bijoux ») comptent comme le singulier ; la description ne sert qu'en dernier recours,
    // sans les mots trop vagues (« un bel ensemble harmonieux » ≠ vêtement : statues classées en Vêtements le 19/12).
    const sing = (t) => t.replace(/\b([a-z]{3,}?)[sx]\b/g, "$1");
    const hit = (t) => LBC_MENU.find(([re]) => re.test(t) || re.test(sing(t)));
    const descSrc = pnorm(String(l.description || "").slice(0, 400)).replace(/\b(ensembles?|tops?|cape|maillot|jeu)\b/g, " ");
    const rule = hit(source) || hit(descSrc);
    if (!rule) { send({ type: "lbc:fillDiag", info: `catégorie : aucune règle pour « ${(l.title || "").slice(0, 60)} »` }).catch(() => {}); return "none"; }
    const [, top, subs] = rule;
    const topEl = tops.get(top);
    if (!topEl) return false;
    const before = new Set(leaves().map((x) => cleanCat(x.textContent)));
    press(clickable(topEl));
    await psleep(700);
    // Sous-catégories : la colonne de droite (textes apparus ou toujours là, jamais une catégorie de gauche).
    const cands = leaves().filter((x) => { const t = cleanCat(x.textContent); return t && t.length < 50 && !LBC_TOPS.includes(t) && x.children.length <= 1; });
    for (const re of subs) {
      const hit = cands.filter((x) => re.test(cleanCat(x.textContent))).sort((a, b) => (before.has(cleanCat(a.textContent)) ? 1 : 0) - (before.has(cleanCat(b.textContent)) ? 1 : 0))[0];
      if (hit) {
        press(clickable(hit));
        await psleep(500);
        return `${topEl.textContent.trim()} › ${hit.textContent.trim()}`;
      }
    }
    send({ type: "lbc:fillDiag", info: `catégorie : ${top} ouverte, sous-catégorie introuvable · vu ${cands.slice(0, 12).map((x) => cleanCat(x.textContent)).join(" | ")}` }).catch(() => {});
    return "none";
  }

  // ───────── Livraison : on active l'envoi (interrupteur, case à cocher ou choix « Livraison ») dès que l'étape s'affiche.
  const SHIP_RE = /livraison|envoi (postal|par la poste)|exp[ée]dier/i;
  const shipCtrls = () => [...document.querySelectorAll('[role="switch"], input[type="checkbox"], input[type="radio"], [role="checkbox"], [role="radio"]')]
    .filter((c) => !c.closest("#aliedge-lbc-deposit, #aliedge-beebs-sell"))
    .map((c) => {
      // Texte du plus petit bloc autour de l'interrupteur qui en a un (jamais toute l'étape).
      let box = c.closest("label") || (c.id && document.querySelector(`label[for="${c.id}"]`)) || null;
      for (let e = c.parentElement, d = 0; !box && e && d < 4; e = e.parentElement, d++) if ((e.textContent || "").trim()) box = e;
      const t = (box?.textContent || "").replace(/\s+/g, " ");
      return { c, text: `${c.getAttribute("aria-label") || ""} ${t.length <= 200 ? t : ""}` };
    })
    .filter(({ c, text }) => (isVis(c) || isVis(c.closest("label") || c.parentElement)) && SHIP_RE.test(text) && !/main propre|retrait|sans livraison|d[ée]sactiver/i.test(text));
  const isOn = (c) => c.matches("input") ? c.checked : c.getAttribute("aria-checked") === "true" || c.getAttribute("aria-pressed") === "true";
  const shipSeen = () => [...document.querySelectorAll('[role="switch"], input[type="checkbox"], [role="checkbox"]')].slice(0, 8).map((c) => (c.closest("label")?.textContent || c.parentElement?.textContent || c.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 50)).join(" | ");
  /** "on" (activée), "miss" (étape livraison affichée mais rien de cliquable), "" (pas sur cette étape). */
  function enableShipping() {
    const page = document.body.innerText || "";
    if (!/livraison|envoi postal|mode de remise/i.test(page)) return "";
    const ctrls = shipCtrls();
    if (!ctrls.length) return /mode de remise|activer la livraison|proposer la livraison|livraison\s*$/im.test(page) ? "miss" : "";
    const { c } = ctrls.find((x) => /activer|propos|livraison/i.test(x.text)) || ctrls[0];
    if (!isOn(c)) {
      const target = c.matches("input") ? (c.closest("label") || c) : c;
      press(target);
      if (c.matches("input") && !c.checked) c.click();
    }
    return isOn(c) ? "on" : "miss";
  }

  async function mountDeposit() {
    const r = await send({ type: "lbc:listing" });
    const l = r?.ok ? r.data : null;
    const ui = shell("aliedge-lbc-deposit", "Annonce AliEdge");
    if (!ui) return;
    const { panel } = ui;
    if (!l) {
      panel.innerHTML = `<h4>Annonce AliEdge</h4><p class="msg">Dans AliEdge, analyse un produit puis clique sur « Annonce » et choisis « Leboncoin » : l'annonce apparaîtra ici, prête à copier.</p>`;
      return;
    }
    const field = (k, label, v) => v ? `<div class="f"><b>${esc(label)}</b><div>${esc(v)}</div><button class="b" type="button" data-copy="${k}">Copier</button></div>` : "";
    const q = l.queue;
    panel.innerHTML = `<h4>Annonce AliEdge${q ? ` · ${q.index + 1} / ${q.total}` : ""}</h4>
      ${field("title", "Titre", l.title)}${field("body", "Description", l.description)}${field("price", "Prix conseillé", l.price ? String(l.price) : "")}
      ${l.notFrench ? `<p class="msg" style="color:#e5484d;font-weight:600">⚠ Cette annonce n'est pas écrite en français (traduction indisponible pour l'instant). Corrige le titre et la description avant de publier.</p>` : ""}
      ${l.category ? `<p class="msg">Catégorie : ${esc(l.category)}</p>` : ""}
      ${(l.photos || []).length ? `<div class="f"><b>Photos (${l.photos.length})</b><div class="thumbs">${l.photos.slice(0, 10).map((u) => `<img src="${esc(u)}" alt="" referrerpolicy="no-referrer">`).join("")}</div><button class="b" type="button" data-photos>Ajouter les photos à l'annonce</button></div>` : ""}
      <button class="b p wide" type="button" data-fill>Remplir les champs de la page</button>
      <p class="msg" data-best></p>
      <p class="msg" data-fillmsg>Relis tout avant de publier : c'est toi qui publies l'annonce.</p>
      ${q ? `<button class="b p wide" type="button" data-next>Publiée : annonce suivante</button><div class="bar" style="margin:4px"><button class="chip" type="button" data-skip>Passer celle-ci</button><button class="chip" type="button" data-stop>Arrêter</button></div>`
        : l.vintedId ? `<button class="b wide" type="button" data-done>Annonce publiée : effacer de l'aide</button>` : ""}`;
    panel.hidden = false;
    const goNext = async (posted) => {
      const r = await send({ type: "lbc:next", posted });
      const d = r?.ok ? r.data : null;
      ui.host.remove();
      if (d && !d.done) location.href = d.sell || "https://www.leboncoin.fr/deposer-une-annonce";
    };
    panel.querySelector("[data-next]")?.addEventListener("click", () => goNext(true));
    panel.querySelector("[data-skip]")?.addEventListener("click", () => goNext(false));
    panel.querySelector("[data-stop]")?.addEventListener("click", async () => { await send({ type: "lbc:stopQueue" }); ui.host.remove(); });
    panel.querySelector("[data-done]")?.addEventListener("click", async () => { await send({ type: "lbc:clearListing" }); ui.host.remove(); });
    const vals = { title: l.title, body: l.description, price: l.price ? String(Math.round(l.price)) : "" };
    panel.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(vals[b.dataset.copy]); b.textContent = "Copié"; } catch { b.textContent = "Copie impossible"; }
      setTimeout(() => { b.textContent = "Copier"; }, 1500);
    }));
    panel.querySelector("[data-photos]")?.addEventListener("click", async (e) => {
      const b = e.currentTarget, msg = panel.querySelector("[data-fillmsg]");
      b.textContent = "Ajout des photos…";
      const n = await addPhotos(l.photos || [], { dropCollage: l.from === "barapics" });
      if (n > 0) { b.textContent = `${n} photo${n > 1 ? "s" : ""} ajoutée${n > 1 ? "s" : ""}`; msg.textContent = photosMsg(n); return; }
      b.textContent = "Ajouter les photos à l'annonce";
      msg.innerHTML = `Ajout automatique impossible sur cette étape : ouvre les photos et enregistre-les, puis glisse-les dans l'annonce. ${(l.photos || []).slice(0, 10).map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener">photo ${i + 1}</a>`).join(" · ")}`;
    });
    send({ type: "lbc:bestTimes", search: null }).then((r) => {
      const d = r?.ok ? r.data : null;
      const best = d && d.n >= 20 ? bestSlot(d.grid) : null;
      if (best) panel.querySelector("[data-best]").textContent = `Meilleur moment pour publier : ${best} (d'après ${d.n} ventes repérées, estimation).`;
    });
    panel.querySelector("[data-fill]").addEventListener("click", () => {
      let n = 0;
      for (const k of ["title", "body", "price"]) { const el = vals[k] && findField(k); if (el) { setValue(el, vals[k]); n++; } }
      panel.querySelector("[data-fillmsg]").textContent = n
        ? `${n} champ${n > 1 ? "s" : ""} rempli${n > 1 ? "s" : ""}. Relis tout avant de publier : c'est toi qui publies l'annonce.`
        : "Champs pas encore affichés sur cette étape : utilise les boutons « Copier ».";
    });
    // Publication rapide (annonce reprise de Vinted) : le dépôt Leboncoin se fait en plusieurs étapes, chaque champ
    // est rempli dès qu'il apparaît (seulement s'il est vide), les photos dès que le champ photos est là.
    // Remplissage automatique (annonce reprise de Vinted ou faite depuis un produit fournisseur).
    if (l.from === "vinted" || l.title) {
      const filled = new Set(), fieldState = {};
      let photoFails = 0;
      // Une seule fois par annonce, même si Leboncoin recharge ses étapes (sinon les photos repartiraient à chaque étape).
      const key = `ae_lbc_done_${l.vintedId || l.at || ""}`;
      const doneSet = new Set((() => { try { return JSON.parse(sessionStorage.getItem(key) || "[]"); } catch { return []; } })());
      const mark = (k) => { doneSet.add(k); try { sessionStorage.setItem(key, JSON.stringify([...doneSet])); } catch { /* rien */ } };
      let photosDone = doneSet.has("photos"), photosBusy = false, catDone = doneSet.has("cat"), catBusy = false;
      // Listes de choix (état, couleur, matière, marque) : jusqu'à 3 essais chacune, Leboncoin met parfois du temps
      // à ouvrir sa liste. Une valeur déjà choisie par le membre n'est jamais remplacée.
      const tries = { etat: 0, couleur: 0, matiere: 0, marque: 0, ville: 0 }, done = new Set(), reqTries = {};
      const picked = [];
      // Ville choisie dans AliEdge (Réglages, ou page web « Leboncoin ») : mise à l'étape « Localisation ».
      let city = null, cityTries = 0, cityDone = doneSet.has("ville");
      send({ type: "settings:lbcCity" }).then((r) => { city = (r?.ok && r.data) || ""; }).catch(() => { city = ""; });
      const note = (what) => { picked.push(what); const m = panel.querySelector("[data-fillmsg]"); if (m) m.textContent = `Choisi automatiquement : ${picked.join(", ")}. Relis tout avant de publier : c'est toi qui publies l'annonce.`; };
      const emptyChoice = (re) => {
        const trig = rowTrigger(re);
        if (!trig) return null;
        const v = pnorm(trig.tagName === "SELECT" ? trig.selectedOptions?.[0]?.textContent : trig.tagName === "INPUT" ? trig.value : trig.textContent);
        return !v || /^(choisi(r|ssez)|selectionner|s.lectionnez)/.test(v) ? trig : null;
      };
      const choose = async (k, re, words, opts, label) => {
        if (done.has(k) || tries[k] >= 3 || !words?.length) return;
        if (!rowTrigger(re)) return;
        if (!emptyChoice(re)) { done.add(k); return; }
        tries[k]++;
        if (await pickValue(re, words, opts)) { done.add(k); note(label); return; }
        // 3e échec : on note les choix que Leboncoin proposait (libellés du formulaire seulement) pour corriger AliEdge.
        if (tries[k] >= 3 && lastMiss) send({ type: "lbc:fillDiag", info: `${k} · ${lastMiss.trig} · cherché ${words.slice(0, 3).join("/")} · vu ${lastMiss.opts.join(" | ")}` }).catch(() => {});
      };
      const cond = conditionOf(l);
      let shipDone = false, shipTries = 0, shipPath = "";
      let ticking = false;
      const tick = async () => {
        if (!document.getElementById("aliedge-lbc-deposit")) return clearInterval(auto);
        if (ticking) return;
        ticking = true;
        try { await step(); autoContinue(); } finally { ticking = false; }
      };
      const step = async () => {
        // Titre, description, prix : les nôtres, même si Leboncoin a déjà mis les siens (description « Rédigée par IA »,
        // prix recommandé). Pendant 25 s, si Leboncoin les remplace encore, on remet les nôtres ; dès que tu tapes dans
        // un champ, il est à toi et AliEdge n'y touche plus.
        for (const k of ["title", "body", "price"]) {
          if (!vals[k]) continue;
          const el = findField(k);
          if (!el) continue;
          const f = fieldState[k];
          if (!f || f.el !== el) {
            if (f?.user) continue;
            fieldState[k] = { el, until: Date.now() + 25_000, user: false };
            for (const ev of ["keydown", "paste", "drop"]) el.addEventListener(ev, (e) => { if (e.isTrusted && fieldState[k]?.el === el) fieldState[k].user = true; }, true);
            if (pnorm(el.value) !== pnorm(vals[k])) setValue(el, vals[k]);
            filled.add(k);
          } else if (!f.user && Date.now() < f.until && pnorm(el.value) !== pnorm(vals[k])) setValue(el, vals[k]);
        }
        // Livraison : TOUJOURS activée (dernière étape, demande d'Ivan du 19/12). Interrupteur ou case « Livraison »,
        // « Envoi postal », « Proposer la livraison »… jamais décoché s'il l'est déjà.
        if (shipPath !== location.pathname) { shipPath = location.pathname; shipTries = 0; }
        if (!shipDone && shipTries < 4) {
          const r = enableShipping();
          if (r === "on") { shipDone = true; note("livraison activée"); }
          else if (r === "miss") { shipTries++; if (shipTries >= 4) send({ type: "lbc:fillDiag", info: `livraison : interrupteur introuvable · vu ${shipSeen()}` }).catch(() => {}); }
        }
        if (!catDone && pickSuggestedCategory(l)) { catDone = true; mark("cat"); }
        if (!catDone && !catBusy) {
          catBusy = true;
          const c = await pickCategoryMenu(l).catch(() => false);
          catBusy = false;
          if (c === "none") { catDone = true; const m = panel.querySelector("[data-fillmsg]"); if (m) m.textContent = "Choisis la catégorie de l'annonce dans la liste de Leboncoin, le reste se remplit tout seul."; }
          else if (c) { catDone = true; mark("cat"); note(`catégorie (${c})`); }
        }
        if (city && !cityDone && cityTries < 3) {
          const r = await fillCity(city);
          if (r === "ok") { cityDone = true; done.add("ville"); mark("ville"); note(`ville (${city})`); }
          else if (r === "retry") { cityTries++; tries.ville = cityTries >= 3 ? 3 : cityTries; if (cityTries >= 3) send({ type: "lbc:fillDiag", info: `ville ${city} · aucune suggestion choisie · vu ${leaves().filter((x) => /\d{5}/.test(x.textContent || "")).slice(0, 6).map((x) => (x.textContent || "").trim().slice(0, 40)).join(" | ")}` }).catch(() => {}); }
          else if (r === "busy") { cityTries++; tries.ville = cityTries >= 3 ? 3 : Math.max(1, cityTries); }
        }
        // Étape « Dites-nous en plus » : état (obligatoire) puis marque (ignorée si Leboncoin ne la connaît pas).
        // État (libellés Leboncoin parfois suivis d'une explication : « État neuf · Jamais utilisé… »), puis couleur si elle
        // est vide (celle de l'annonce, sinon une couleur citée dans le titre). La marque n'est remplie que pour un repost
        // Vinted (vraie marque) : pour une fiche Vinpic / Barapics on la laisse au membre.
        if (cond) await choose("etat", /^etat\b/, condWords(cond), { loose: true }, "état");
        const col = l.color || (Array.isArray(l.colors) && l.colors.length ? l.colors.join(", ") : "") || colorInText(l.title);
        if (col) await choose("couleur", /^couleurs?\b/, colorWords(col), { loose: true }, "couleur");
        if (l.material) await choose("matiere", /^matieres?\b/, [pnorm(l.material).split(/[,/]/)[0].trim()], { loose: true }, "matière");
        if (l.brand && l.from === "vinted") await choose("marque", /^marque\b/, [l.brand], { search: true }, "marque");
        // Autres listes obligatoires encore vides (« Produit * », « Type * »…) : 2 essais chacune.
        for (const h of [...document.querySelectorAll("label, p, span")].filter((x) => x.children.length <= 1 && isVis(x) && /\*\s*$/.test(x.textContent || "") && pnorm(x.textContent).length < 40)) {
          const name = pnorm(h.textContent).replace(/\s*\*\s*$/, "");
          if (!name || /^(titre|description|prix|adresse|categorie|etat|couleur|marque|matiere|vos photos|photos)/.test(name) || (reqTries[name] || 0) >= 2) continue;
          const re = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
          const trig = emptyChoice(re);
          if (!trig || trig.tagName === "TEXTAREA") continue;
          // Champ à taper (« Quantité * », « Poids »…) : ce n'est pas une liste. Quantité vide = 1 ; le reste au membre.
          if (trig.tagName === "INPUT" && !trig.matches('[role="combobox"], [aria-haspopup], [aria-autocomplete]')) {
            if (/^(quantite|nombre)/.test(name) && !trig.value) { setValue(trig, "1"); trig.dispatchEvent(new Event("change", { bubbles: true })); done.add(`req:${name}`); note(`${name} (1)`); }
            reqTries[name] = 9;
            continue;
          }
          reqTries[name] = (reqTries[name] || 0) + 1;
          tries[`req:${name}`] = reqTries[name];
          const got = await pickByText(trig, pnorm(l.title || ""), pnorm(l.description || ""), pnorm(l.category || ""));
          if (got) { done.add(`req:${name}`); note(`${name} (${got})`); }
          else if (reqTries[name] >= 2) { tries[`req:${name}`] = 3; send({ type: "lbc:fillDiag", info: `obligatoire ${name} · aucun choix proche du titre` }).catch(() => {}); }
        }
        // Photos : une seule fois par annonce, même si l'aide est relancée par une nouvelle étape (verrou posé AVANT
        // le téléchargement, qui prend quelques secondes) ; jamais si des photos sont déjà dans l'annonce ou une fois publiée.
        if (!photosDone && !photosBusy && !published && (l.photos || []).length && /d[ée]posez jusqu|cliquez et d[ée]posez|importer|ajoute[rz]? des photos/i.test(document.body.innerText || "")) {
          // Déjà fait pour cette annonce (même si Leboncoin garde un champ fichier caché sur les étapes suivantes) : jamais deux fois.
          try { if (sessionStorage.getItem(`${key}_photos_done`)) { photosDone = true; mark("photos"); return; } } catch { /* rien */ }
          let lock = 0;
          try { lock = Number(sessionStorage.getItem(`${key}_photos_lock`) || 0); } catch { /* rien */ }
          if (Date.now() - lock < 120_000 || adPhotoCount()) { photosDone = true; mark("photos"); try { if (adPhotoCount()) sessionStorage.setItem(`${key}_photos_done`, "1"); } catch { /* rien */ } return; }
          try { sessionStorage.setItem(`${key}_photos_lock`, String(Date.now())); } catch { /* rien */ }
          photosBusy = true;
          let n = 0;
          try { n = await addPhotos(l.photos, { dropCollage: l.from === "barapics" }); } catch { n = 0; }
          photosBusy = false;
          const msg = panel.querySelector("[data-fillmsg]");
          if (!n && adPhotoCount()) n = adPhotoCount(); // ajoutées malgré tout (Leboncoin les a déjà mises en ligne)
          if (n) { photosDone = true; mark("photos"); try { sessionStorage.setItem(`${key}_photos_done`, "1"); } catch { /* rien */ } if (msg) msg.textContent = photosMsg(n); if (n < photosWanted) send({ type: "lbc:fillDiag", info: `photos incomplètes · ${n} sur ${photosWanted}` }).catch(() => {}); }
          else {
            // Échec (photos pas encore téléchargées, zone pas prête) : on réessaie, 3 fois au plus, et on le dit.
            photoFails += 1;
            try { sessionStorage.removeItem(`${key}_photos_lock`); } catch { /* rien */ }
            if (photoFails >= 3) { photosDone = true; send({ type: "lbc:fillDiag", info: `photos non ajoutées · ${(l.photos || []).length} photos · ${document.querySelector('input[type="file"]') ? "champ fichier présent" : "pas de champ fichier"}` }).catch(() => {}); }
            if (msg) msg.textContent = photoFails >= 3 ? "Les photos n'ont pas pu être ajoutées toutes seules : clique sur « Ajouter les photos à l'annonce »." : "Ajout des photos… nouvel essai dans un instant.";
          }
        }
      };
      // Étape remplie → « Continuer » cliqué tout seul (jamais « Publier » : la publication reste ton geste). Une seule fois
      // par étape ; on s'arrête si un champ obligatoire (*) est encore vide ou si Leboncoin reste sur la même étape.
      const stepsClicked = new Set(), diagSent = new Set();
      let contAt = 0, blockedSince = 0;
      const autoContinue = () => {
        if (published || photosBusy) return;
        // Étape des photos : on ne passe pas tant qu'aucune photo n'est dans l'annonce.
        if ((l.photos || []).length && /d[ée]posez jusqu|cliquez et d[ée]posez/i.test(document.body?.innerText || "") && !adPhotoCount()) return;
        const btn = [...document.querySelectorAll('button, [role="button"]')].find((b) => isVis(b) && !b.disabled && !panel.contains(b) && /^(continuer|suivant)$/i.test((b.textContent || "").replace(/\s+/g, " ").trim()));
        if (!btn) { blockedSince = 0; return; }
        // Choix encore en cours (état, couleur…) : on attend, 12 s au plus sur une même étape (un choix facultatif
        // introuvable ne doit jamais bloquer la suite).
        const pendingKeys = Object.keys(tries).filter((k) => !done.has(k) && tries[k] > 0 && tries[k] < 3);
        if (!blockedSince) blockedSince = Date.now();
        if (pendingKeys.length && Date.now() - blockedSince < 12_000) { contAt = 0; return; }
        // Dernière page (aperçu, « En cliquant sur Continuer, je confirme l'exactitude… ») : c'est ta validation, on ne
        // clique pas ; on amène le bouton sous tes yeux et on le met en évidence, il ne reste qu'un clic.
        if (/je confirme l.exactitude|dernier aper[cç]u avant de publier/i.test(document.body?.innerText || "")) {
          if (btn.dataset.aeHint !== "1") {
            btn.dataset.aeHint = "1";
            // Petite clochette (une fois par annonce) : c'est à toi de cliquer.
            try { if (!sessionStorage.getItem(`${key}_chime`)) { sessionStorage.setItem(`${key}_chime`, "1"); send({ type: "sound:post" }).catch(() => {}); } } catch { /* rien */ }
            btn.style.outline = "3px solid #7c5cff"; btn.style.outlineOffset = "3px"; btn.style.boxShadow = "0 0 0 8px rgba(124,92,255,.25)";
            setTimeout(() => btn.scrollIntoView({ behavior: "smooth", block: "center" }), 400);
            const m = panel.querySelector("[data-fillmsg]");
            if (m) m.textContent = `Tout est rempli. Dernière vérification : clique sur « ${(btn.textContent || "Continuer").trim()} » (en surbrillance), puis sur « Déposer sans booster ». Ces deux clics restent les tiens : AliEdge ne publie jamais à ta place.`;
          }
          return;
        }
        const stars = [...document.querySelectorAll("label, p, span")].filter((h) => h.children.length <= 1 && isVis(h) && !panel.contains(h) && /\*\s*$/.test(h.textContent || "") && pnorm(h.textContent).length < 40)
          .map((h) => pnorm(h.textContent).replace(/\s*\*\s*$/, "")).filter(Boolean);
        // Une étape = l'adresse + le titre + les champs obligatoires affichés (Leboncoin garde parfois la même adresse).
        const stepKey = `${location.pathname}|${pnorm(document.querySelector("h1, h2")?.textContent || "").slice(0, 60)}|${[...new Set(stars)].sort().join(",")}`;
        if (stepsClicked.has(stepKey)) return;
        // Champ obligatoire encore vide ? Photos, titre, description et prix sont vérifiés à part ; un bouton sans texte
        // (crayon d'une photo, croix) n'est jamais une liste de choix.
        const missingName = [...new Set(stars)].find((name) => {
          if (/^(vos photos|photos?|titre|description|prix)/.test(name)) return false;
          const t = rowTrigger(new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
          if (!t) return false;
          const isText = t.tagName === "INPUT" || t.tagName === "TEXTAREA";
          const v = pnorm(isText ? t.value : t.tagName === "SELECT" ? t.selectedOptions?.[0]?.textContent : t.textContent);
          if (!v && !isText && t.tagName !== "SELECT" && !t.matches('[role="combobox"], [aria-haspopup]')) return false;
          return !v || /^(choisi(r|ssez)|selectionner|s.lectionnez)/.test(v);
        });
        if (missingName) {
          // Bloqué depuis 15 s : on le dit (et on le note pour corriger AliEdge), une fois par étape.
          if (Date.now() - blockedSince > 15_000 && !diagSent.has(stepKey)) {
            diagSent.add(stepKey);
            send({ type: "lbc:fillDiag", info: `continuer bloqué · obligatoire vide : ${missingName}` }).catch(() => {});
            const m = panel.querySelector("[data-fillmsg]"); if (m) m.textContent = `Il reste « ${missingName} » à choisir, puis clique sur « Continuer ».`;
          }
          return;
        }
        if (!contAt) { contAt = Date.now(); return; }
        if (Date.now() - contAt < 1800) return;
        contAt = 0; blockedSince = 0; stepsClicked.add(stepKey);
        const m = panel.querySelector("[data-fillmsg]"); if (m) m.textContent = "Étape remplie : je passe à la suivante. Relis tout avant de publier : c'est toi qui publies l'annonce.";
        press(btn);
      };
      // Dès que tu publies (ou valides une étape de publication), plus rien n'est rempli ni ajouté.
      let published = false;
      document.addEventListener("click", (e) => {
        const btn = e.target.closest?.('button, [role="button"], input[type="submit"]');
        if (btn && /^(publier|d[ée]poser|valider)( l.annonce| mon annonce| sans booster( mon annonce)?)?$/i.test((btn.textContent || btn.value || "").replace(/\s+/g, " ").trim()) && !panel.contains(btn)) {
          published = true; clearInterval(auto);
          // Classé « Posté » dans AliEdge dès le clic sur « Publier » (onglet Postés, jamais reproposé) ; « ↩ » dans AliEdge si besoin.
          send({ type: "lbc:markCurrent" }).catch(() => {});
          // File d'annonces : dès que Leboncoin confirme la publication, la suivante s'ouvre toute seule (voir watchPublished).
          if (q) { try { sessionStorage.setItem("ae_lbc_pub", String(Date.now())); } catch { /* rien */ } }
        }
      }, true);
      const auto = setInterval(tick, 1500);
      setTimeout(tick, 900);
    }
  }

  // ───────── Messagerie : réponses toutes prêtes + aide à la négociation (rien n'est envoyé par AliEdge)
  const DEFAULT_REPLIES = [
    "Bonjour, oui l'article est toujours disponible 😊",
    "Bonjour, je peux l'envoyer avec la livraison Leboncoin : tu peux faire la demande d'achat directement depuis l'annonce.",
    "Merci pour ta proposition ! Je peux descendre à {prix} €, c'est mon dernier prix.",
    "Merci pour ton achat ! L'envoi est en préparation, je te tiens au courant.",
    "Bonjour, désolé, l'article n'est plus disponible.",
  ];
  function messageBox() {
    return [...document.querySelectorAll("textarea, [contenteditable='true']")].filter(visible).pop() || null;
  }
  function insertText(el, text) {
    if (el instanceof HTMLTextAreaElement) {
      const cur = el.value;
      setValue(el, cur ? `${cur.replace(/\s+$/, "")} ${text}` : text);
    } else {
      el.focus();
      document.execCommand("insertText", false, text);
    }
    el.focus();
  }
  function convTitle() {
    const a = [...document.querySelectorAll('a[href*="/ad/"], a[href*="/vi/"]')].find((x) => (x.textContent || "").trim().length > 3);
    return (a?.textContent || "").trim().slice(0, 200);
  }
  async function mountMessages() {
    if (document.getElementById("aliedge-lbc-replies")) return;
    const box = messageBox();
    if (!box) return;
    const r = await send({ type: "lbc:replies" });
    const replies = (r?.ok && Array.isArray(r.data) && r.data.length ? r.data : DEFAULT_REPLIES);
    const host = document.createElement("div");
    host.id = "aliedge-lbc-replies";
    host.style.cssText = "display:block;width:100%;box-sizing:border-box;margin:6px 0;flex:0 0 100%;";
    const root = host.attachShadow({ mode: "closed" });
    globalThis.__aeAffClicks(root);
    // Une seule ligne de réponses, défilable, au-dessus de la zone de saisie (sans la déformer).
    root.innerHTML = `<style>${CSS}
      .row{display:flex;gap:6px;overflow-x:auto;padding:2px 2px 6px;scrollbar-width:thin}
      .row .chip{flex:0 0 auto;max-width:260px}</style>
      <div class="row" role="group" aria-label="Réponses toutes prêtes AliEdge">${replies.map((t, i) => `<button class="chip" type="button" data-r="${i}" title="${esc(t)}">${esc(t.replace(/\{prix\}/g, "…"))}</button>`).join("")}</div>`;
    root.querySelectorAll("[data-r]").forEach((b) => b.addEventListener("click", () => {
      const el = messageBox(); if (!el) return;
      insertText(el, replies[Number(b.dataset.r)].replace(/\{prix\}/g, "…"));
    }));
    // Placé avant le bloc de saisie entier (pas à l'intérieur de sa ligne bouton + / texte / envoyer).
    let anchor = box.closest("form");
    if (!anchor) {
      anchor = box.parentElement;
      const rowFlex = (el) => { const cs = el && getComputedStyle(el); return !!cs && /flex/.test(cs.display) && !/column/.test(cs.flexDirection); };
      while (anchor?.parentElement && rowFlex(anchor.parentElement)) anchor = anchor.parentElement;
      if (rowFlex(anchor) && anchor.parentElement) anchor = anchor;
    }
    (anchor || box.parentElement).insertAdjacentElement("beforebegin", host);
  }

  // ───────── Résultats de recherche : badge sur les produits déjà repérés dans le catalogue AliEdge
  const badged = new WeakSet();
  let badgeTimer = null;
  async function badgeCards() {
    badgeTimer = null;
    const cards = [...document.querySelectorAll("article")].filter((a) => !badged.has(a) && a.querySelector('a[href*="/ad/"]'));
    if (!cards.length) return;
    cards.forEach((a) => badged.add(a));
    const titles = cards.map((a) => (a.getAttribute("aria-label") || a.querySelector("p")?.textContent || "").trim());
    const r = await send({ type: "lbc:badges", titles });
    const res = r?.ok ? r.data : [];
    res.forEach((m, i) => {
      if (!m) return;
      const host = document.createElement("span");
      host.className = "aliedge-lbc-badge";
      host.style.cssText = "position:absolute;top:8px;left:8px;z-index:3;";
      const root = host.attachShadow({ mode: "closed" });
      globalThis.__aeAffClicks(root);
      const name = { aliexpress: "AliExpress", temu: "Temu", shein: "Shein" }[m.platform] || "Fournisseur";
      const eur = (n) => (n == null ? "?" : `${Number(n).toFixed(2).replace(".", ",")} €`);
      root.innerHTML = `<style>span{all:initial;display:inline-block;font:600 11.5px/1.25 ui-sans-serif,system-ui,sans-serif;background:#1b1530;color:#fff;padding:5px 8px;border-radius:8px;box-shadow:0 4px 14px -6px rgba(0,0,0,.5)} b{color:#c4b5fd}</style><span title="Produit repéré dans le catalogue AliEdge">${name} ${eur(m.price)} · Vinted <b>${eur(m.vinted)}</b></span>`;
      const card = cards[i];
      const ph = card.querySelector("img")?.parentElement || card;
      if (getComputedStyle(ph).position === "static") ph.style.position = "relative";
      ph.appendChild(host);
    });
  }
  const isSearch = () => /^\/(recherche|c\/|annonces|boutique)/.test(location.pathname);
  new MutationObserver(() => { if (isSearch() && !badgeTimer) badgeTimer = setTimeout(badgeCards, 1200); }).observe(document.documentElement, { childList: true, subtree: true });

  // Publication confirmée par Leboncoin (page ou message « annonce déposée / en cours de validation ») pendant une file
  // d'annonces : petit compte à rebours, puis l'annonce suivante s'ouvre, déjà remplie. Rien n'est publié par AliEdge.
  const PUBLISHED_RE = /(annonce|votre annonce)[^.]{0,40}(a bien [ée]t[ée] (d[ée]pos[ée]e|publi[ée]e|enregistr[ée]e)|est en (cours de )?(validation|v[ée]rification|mod[ée]ration)|sera (en ligne|visible|publi[ée]e))|f[ée]licitations/i;
  let pubShown = false;
  // Clic sur le bouton qui publie (« Publier », « Déposer sans booster mon annonce »…), où qu'il soit sur Leboncoin :
  // l'annonce AliEdge en cours passe dans « Postés » tout de suite (une seule fois par annonce).
  const PUB_BTN = /^(publier|d[ée]poser|valider)( l.annonce| mon annonce| sans booster( mon annonce)?| gratuitement)?$/i;
  let lastPubMark = 0;
  const onPubClick = (e) => {
    const btn = e.target.closest?.('button, a, [role="button"], input[type="submit"]');
    if (!btn || btn.closest("#aliedge-lbc-deposit, #aliedge-lbc-next")) return;
    if (!PUB_BTN.test((btn.textContent || btn.value || "").replace(/\s+/g, " ").trim())) return;
    if (Date.now() - lastPubMark < 5000) return;
    lastPubMark = Date.now();
    try { sessionStorage.setItem("ae_lbc_pub", String(Date.now())); } catch { /* rien */ }
    send({ type: "lbc:markCurrent" }).catch(() => {});
  };
  document.addEventListener("pointerdown", onPubClick, true);
  document.addEventListener("click", onPubClick, true);
  function watchPublished() {
    let at = 0;
    try { at = Number(sessionStorage.getItem("ae_lbc_pub") || 0); } catch { return; }
    // Page « Boostez votre annonce » (juste avant « Déposer sans booster ») : la publication est en cours.
    if (!at && /boostez votre annonce/i.test(document.body?.innerText || "") && document.getElementById("aliedge-lbc-deposit")) {
      at = Date.now();
      try { sessionStorage.setItem("ae_lbc_pub", String(at)); } catch { /* rien */ }
      // Options payantes jamais cochées : on montre le bouton gratuit « Déposer sans booster mon annonce ».
      const free = [...document.querySelectorAll('button, a, [role="button"]')].find((b) => /d[ée]poser sans booster/i.test(b.textContent || ""));
      if (free) { free.style.outline = "3px solid #7c5cff"; free.style.outlineOffset = "3px"; free.scrollIntoView({ behavior: "smooth", block: "center" }); }
    }
    // Confirmation de Leboncoin vue sans clic détecté (bouton inconnu, page rechargée) : publiée quand même.
    if (!at && !pubShown && !/^\/deposer-une-annonce\/?$/.test(location.pathname) && /votre annonce sera en ligne|annonce (a bien [ée]t[ée] d[ée]pos[ée]e|est en cours de (validation|v[ée]rification|mod[ée]ration))/i.test(document.body?.innerText || "")) {
      at = Date.now();
      send({ type: "lbc:markCurrent", recent: true }).catch(() => {});
    }
    if (!at || pubShown) return;
    if (Date.now() - at > 15 * 60_000) { try { sessionStorage.removeItem("ae_lbc_pub"); } catch { /* rien */ } return; }
    const onForm = /^\/deposer-une-annonce\/?$/.test(location.pathname) && document.querySelector('input[name="subject"], textarea[name="body"]');
    if (onForm || !PUBLISHED_RE.test(document.body?.innerText || "")) return;
    pubShown = true;
    try { sessionStorage.removeItem("ae_lbc_pub"); } catch { /* rien */ }
    document.getElementById("aliedge-lbc-deposit")?.remove();
    const ui = shell("aliedge-lbc-next", "Annonce AliEdge");
    if (!ui) return;
    let n = 3, stop = false;
    ui.panel.innerHTML = `<h4>Annonce publiée ✓</h4><p class="msg" data-c>L'annonce suivante s'ouvre dans ${n} s, déjà remplie.</p><div class="bar" style="margin:4px"><button class="b p" type="button" data-go>Ouvrir maintenant</button><button class="chip" type="button" data-wait>Attendre</button><button class="chip" type="button" data-stop>Arrêter la file</button></div>`;
    ui.panel.hidden = false;
    const go = async () => {
      if (stop) return; stop = true;
      ui.panel.querySelector("[data-c]").textContent = "Préparation de l'annonce suivante…";
      const r = await send({ type: "lbc:next", posted: true });
      const d = r?.ok ? r.data : null;
      if (d && !d.done) location.href = d.sell || "https://www.leboncoin.fr/deposer-une-annonce";
      else ui.panel.innerHTML = `<h4>File terminée ✓</h4><p class="msg">${r?.ok ? "Toutes tes annonces sont passées." : esc(r?.error || "Annonce suivante indisponible.")}</p>`;
    };
    const timer = setInterval(() => { if (stop) return clearInterval(timer); n -= 1; const c = ui.panel.querySelector("[data-c]"); if (c) c.textContent = `L'annonce suivante s'ouvre dans ${n} s, déjà remplie.`; if (n <= 0) { clearInterval(timer); go(); } }, 1000);
    ui.panel.querySelector("[data-go]").addEventListener("click", () => { clearInterval(timer); go(); });
    ui.panel.querySelector("[data-wait]").addEventListener("click", (e) => { clearInterval(timer); e.currentTarget.remove(); ui.panel.querySelector("[data-c]").textContent = "En pause : ouvre l'annonce suivante quand tu veux."; });
    ui.panel.querySelector("[data-stop]").addEventListener("click", async () => { clearInterval(timer); stop = true; await send({ type: "lbc:clearListing", posted: true }).catch(() => {}); await send({ type: "lbc:stopQueue" }); ui.host.remove(); });
  }
  setInterval(watchPublished, 1500);

  function run() {
    if (/^\/messages/.test(location.pathname)) { mountMessages(); setTimeout(mountMessages, 2500); return; }
    if (isSearch()) { setTimeout(badgeCards, 800); }
    document.getElementById("aliedge-lbc-tools")?.remove();
    if (/^\/deposer-une-annonce/.test(location.pathname)) { if (!document.getElementById("aliedge-lbc-deposit")) mountDeposit(); return; }
    document.getElementById("aliedge-lbc-deposit")?.remove();
    const ad = readAd();
    if (ad) mountAd(ad);
  }
  setTimeout(run, 1200);
  let last = location.pathname;
  setInterval(() => { if (location.pathname !== last) { last = location.pathname; setTimeout(run, 1200); } }, 1000);
})();
