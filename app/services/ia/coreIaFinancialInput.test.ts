import test from "node:test";
import assert from "node:assert/strict";
import { coreIaFinancialInput } from "./coreIaFinancialInput";

test("preserves Brazilian amounts, account and income/expense facts from clarification turns", () => {
  assert.deepEqual(coreIaFinancialInput("lança 20 reais na Nubank QA\n20 reais de receita"), {
    valor: 20, contaFinanceira: "Nubank QA", tipo: "RECEITA",
  });
  assert.deepEqual(coreIaFinancialInput("Registre uma despesa de R$ 1.250,50 na conta Caixa QA, categoria Testes"), {
    valor: 1250.5, contaFinanceira: "Caixa QA", tipo: "DESPESA",
  });
  assert.equal(coreIaFinancialInput("1 real de receita").valor, 1);
  assert.equal(coreIaFinancialInput("Receita de R$ 245.90, na Nubank").valor, 245.9);
  assert.equal(coreIaFinancialInput("Receita de R$ 20, na Nubank").valor, 20);
});
test("does not guess an amount or direction when user facts conflict", () => {
  const fields = coreIaFinancialInput("Receita ou despesa de 20 reais ou 30 reais");
  assert.equal(fields.valor, undefined);
  assert.equal(fields.tipo, undefined);
});
