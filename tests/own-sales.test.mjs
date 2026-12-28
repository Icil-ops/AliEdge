import test from "node:test";
import assert from "node:assert/strict";
import { detectSales } from "../src/lib/own-sales.js";
const it = (id, status, price = 20) => ({ vinted_id: id, status, price, title: "Sac " + id });

test("en ligne puis vendue = une vente, annoncée une seule fois", () => {
  let r = detectSales(null, [it(1, "active"), it(2, "active")]);
  assert.equal(r.sales.length, 0);
  r = detectSales(r.state, [it(1, "sold"), it(2, "active")]);
  assert.deepEqual(r.sales.map((s) => [s.id, s.prix]), [[1, 20]]);
  assert.equal(detectSales(r.state, [it(1, "sold")]).sales.length, 0);
});
test("une ancienne vente jamais vue en ligne n'est pas annoncée", () => {
  assert.equal(detectSales({ a: {}, v: [] }, [it(9, "sold")]).sales.length, 0);
});
test("prix absent de la carte vendue : dernier prix connu", () => {
  const r = detectSales({ a: { 3: 15 }, v: [] }, [it(3, "sold", null)]);
  assert.equal(r.sales[0].prix, 15);
});
test("annulée, remise en ligne puis revendue : nouvelle vente", () => {
  let r = detectSales({ a: { 4: 10 }, v: [] }, [it(4, "sold")]);
  r = detectSales(r.state, [it(4, "active")]);
  assert.equal(detectSales(r.state, [it(4, "sold")]).sales.length, 1);
});
