// Ventes Vinted du membre : une annonce de son dressing vue « en ligne », puis « vendue », est une vente.
// Tout vient des pages qu'il ouvre lui-même : aucune requête vers Vinted. Une vieille vente affichée en
// faisant défiler le dressing n'a jamais été vue en ligne : elle n'est donc jamais annoncée par erreur.
export const MAX_SUIVI = 4000;

/** state = { a: { id: prix }, v: [ids déjà annoncés] } → { state, sales } (state est une copie). */
export function detectSales(state, items) {
  const a = { ...(state?.a || {}) }, v = new Set(state?.v || []), sales = [];
  for (const i of items || []) {
    const id = Number(i?.vinted_id);
    if (!(id > 0)) continue;
    const price = Number(i.price) > 0 ? Number(i.price) : null;
    if (i.status === "active") { a[id] = price ?? a[id] ?? 0; v.delete(id); continue; } // remise en vente après une annulation
    if (i.status !== "sold" || !(id in a)) continue;
    const p = price ?? a[id];
    delete a[id];
    if (v.has(id) || !(p > 0)) continue;
    v.add(id);
    sales.push({ id, titre: String(i.title || "Article").slice(0, 200), prix: p, url: i.url || null, photo: i.photo_url || null });
  }
  const ids = Object.keys(a);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SUIVI))) delete a[id];
  return { state: { a, v: [...v].slice(-1000) }, sales };
}
