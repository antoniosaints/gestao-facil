import test from "node:test";
import assert from "node:assert/strict";
import { normalizeSearchText, includesSearchText } from "./searchText";
const cases = [
  ["Feijão carioca", "feijao"],
  ["Feijao carioca", "FEIJÃO"],
  ["Açúcar cristal", "acucar"],
  ["Acucar cristal", "AÇÚCAR"],
  ["João da Conceição", "joao"],
  ["Joao da Conceicao", "conceição"],
  ["Pão de queijo", "pao"],
  ["Manutencao elétrica", "manutenção"],
  ["Alimentação › Feijão", "alimentacao"],
  ["FEIJA\u0303O", "feijão"],
];
for (const [label, search] of cases)
  test(`busca ${search} encontra ${label}`, () =>
    assert.ok(includesSearchText(label, search)));
test("preserva o texto original e não mistura pontuação, códigos e palavras diferentes", () => {
  const text = "  Feijão · Lote ABC-123  ";
  assert.equal(normalizeSearchText(text), "feijao · lote abc-123");
  assert.equal(text, "  Feijão · Lote ABC-123  ");
  assert.equal(includesSearchText("Feijão", "arroz"), false);
  assert.equal(includesSearchText("ABC-123", "ABC123"), false);
  assert.equal(includesSearchText("Feijão", ""), true);
  assert.equal(includesSearchText(undefined, "feijao"), false);
});
