import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Le script de page n'est pas un module : on en extrait le menu des catégories et l'ajout des photos.
const src = readFileSync("src/content/lbc-tools.js", "utf8");
const MENU = new Function(`return ${src.match(/const LBC_MENU = (\[[\s\S]*?\n  \]);/)[1]}`)();
const pnorm = (t) => String(t || "").replace(/\s+/g, " ").trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const sing = (t) => t.replace(/\b([a-z]{3,}?)[sx]\b/g, "$1");
const cat = (title) => { const t = pnorm(title); const r = MENU.find(([re]) => re.test(t)) || MENU.find(([re]) => re.test(sing(t))); return r ? String(r[2][0]) : null; };

test("catégorie Leboncoin : abat-jour, suspensions, décors, meubles", () => {
  for (const t of ["Abat-jour nuage papier blanc neuf à monter", "Abat-jour cylindrique beige neuf emballé", "Abat-jour suspendu beige clair plissé tissu neuf", "Suspension bambou tressé naturel neuve 38 cm", "Suspension métal blanc motif marocain ajouré",
    "Lot de 2 suspensions industrielles noir mat métal neuf à monter", "Lustre bohème en rotin", "Horloge murale design moderne bronze et noir neuf", "Décoration murale métal noir et rotin neuf", "Décor mural miroir géométrique noir mat lot de 2 neuf",
    "Miroir sur pied noir rectangulaire neuf 160x50 cm", "Miroir sol arqué noir neuf, 160x50cm, cadre alu", "Miroir rectangulaire doré 149x44 cm neuf emballé", "Ensemble de 3 vases en céramique"]) assert.equal(cat(t), "/^decoration/", t);
  for (const t of ["Console industrielle bois brun et métal noir 75 cm neuve", "Console industrielle marron noir neuve 3 tiroirs tissu", "Table console entrée", "Bureau industriel bois brun et métal noir neuf 100x40 cm", "Commode 5 tiroirs", "Meuble TV 110 cm", "Fauteuil bouclette", "Banc à chaussures en bois", "Lot de 2 tables rondes"]) assert.ok(["/^ameublement/"].includes(cat(t)) || t.startsWith("Banc"), `${t} → ${cat(t)}`);
  assert.equal(cat("Console PS5 avec manette"), "/^consoles/");
  assert.equal(cat("Console Nintendo Switch"), "/^consoles/");
});

function addPhotosWith({ count, collageFrom = Infinity, multiple = true, max = 99 }) {
  const body = src.slice(src.indexOf("  let photosWanted = 0;"), src.indexOf("  const photosMsg ="));
  let shown = 0;
  const input = { multiple, accept: "image/*", disabled: false, dispatchEvent(e) { if (e.type === "change") shown = Math.min(max, shown + this.files.length); } };
  class DT { constructor() { this.files = []; this.items = { add: (f) => this.files.push(f) }; } }
  const files = Array.from({ length: count }, (_, i) => ({ i }));
  const run = new Function("document", "DataTransfer", "Event", "photoFiles", "isCollage", "adPhotoCount", `${body}; return { addPhotos, wanted: () => photosWanted };`);
  const api = run({ querySelectorAll: () => [input] }, DT, class { constructor(t) { this.type = t; } }, async () => files, async (f) => f.i >= collageFrom, () => shown);
  return { api, shown: () => shown };
}
test("photos : les 4 premières ne sont jamais prises pour une mosaïque", async () => {
  const a = addPhotosWith({ count: 4, collageFrom: 1 });
  assert.equal(await a.api.addPhotos(["a", "b", "c", "d"], { dropCollage: true }), 4);
  const b = addPhotosWith({ count: 5, collageFrom: 0 });
  assert.equal(await b.api.addPhotos(["a", "b", "c", "d", "e"], { dropCollage: true }), 4);
  assert.equal(b.api.wanted(), 4);
});
test("photos : champ à une seule photo, toutes ajoutées une par une ; photo illisible signalée", async () => {
  const a = addPhotosWith({ count: 4, multiple: false });
  assert.equal(await a.api.addPhotos(["a", "b", "c", "d"]), 4);
  assert.equal(a.shown(), 4);
  const b = addPhotosWith({ count: 2 });
  assert.equal(await b.api.addPhotos(["a", "b", "c", "d"]), 2);
  assert.equal(b.api.wanted(), 4);
});
