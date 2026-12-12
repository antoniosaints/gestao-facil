import { test } from "node:test";
import assert from "node:assert/strict";
import { API_SCOPES, API_SCOPE_LABELS } from "./policy";
import { apiLancamentoCreateSchema, apiLancamentoQuerySchema } from "./schemas";
import { serializeLancamento, somarPendentesPorConta } from "./financeiroPolicy";
import { buildOpenApi } from "./openapi";

test("financeiro scopes are selectable with labels", () => {
  for (const scope of ["financeiro:ler", "financeiro:criar", "financeiro:saldo"] as const) {
    assert.ok(API_SCOPES.includes(scope));
    assert.ok(API_SCOPE_LABELS[scope].length > 3);
  }
});

test("lancamento input accepts a simple expense and rejects foreign fields", () => {
  const valid = { descricao: "Aluguel", valor: "1500.00", categoriaId: 12 };
  const parsed = apiLancamentoCreateSchema.parse(valid);
  assert.equal(parsed.valor, 1500);
  assert.equal(parsed.formaPagamento, "PIX");
  assert.equal(parsed.status, "PENDENTE");
  for (const change of [
    { valor: 0 }, { valor: "1.234" }, { categoriaId: 0 }, { contaId: 99 },
    { tipo: "RECEITA" }, { dataLancamento: "2026-02-30" }, { parcelas: 0 },
    { formaPagamento: "GATEWAY" }, { status: "ATRASADO" },
  ]) assert.equal(apiLancamentoCreateSchema.safeParse({ ...valid, ...change }).success, false);
});

test("lancamento query validates filters and period", () => {
  assert.equal(apiLancamentoQuerySchema.parse({ tipo: "DESPESA" }).tipo, "DESPESA");
  assert.equal(apiLancamentoQuerySchema.safeParse({ inicio: "2026-12-31", fim: "2026-12-01" }).success, false);
  assert.equal(apiLancamentoQuerySchema.safeParse({ contaId: 99 }).success, false);
});

test("pendentes somam por conta efetiva da parcela", () => {
  const totais = somarPendentesPorConta([
    { contaFinanceira: 1, valor: "100.00", lancamento: { tipo: "RECEITA", contasFinanceiroId: 2 } },
    { contaFinanceira: null, valor: 40, lancamento: { tipo: "DESPESA", contasFinanceiroId: 1 } },
    { contaFinanceira: null, valor: 10, lancamento: { tipo: "DESPESA", contasFinanceiroId: null } },
  ]);
  assert.equal(totais.get(1)?.aReceber.toNumber(), 100);
  assert.equal(totais.get(1)?.aPagar.toNumber(), 40);
  assert.equal(totais.size, 1);
});

test("serialize converts decimals to numbers", () => {
  const data = serializeLancamento({
    valorTotal: { toString: () => "1500.00" }, desconto: 0,
    parcelas: [{ valor: { toString: () => "1500.00" }, valorPago: null }],
  });
  assert.equal(data.valorTotal, 1500);
  assert.equal(data.parcelas[0].valor, 1500);
  assert.equal(data.parcelas[0].valorPago, null);
});

test("openapi documents financeiro endpoints with their scopes", () => {
  const doc: any = buildOpenApi();
  assert.deepEqual(doc.paths["/financeiro/despesas"].post["x-permissions"], ["financeiro:criar"]);
  assert.deepEqual(doc.paths["/financeiro/receitas"].post["x-permissions"], ["financeiro:criar"]);
  assert.deepEqual(doc.paths["/financeiro/lancamentos"].get["x-permissions"], ["financeiro:ler"]);
  assert.deepEqual(doc.paths["/financeiro/saldo"].get["x-permissions"], ["financeiro:saldo"]);
  assert.deepEqual(doc.paths["/financeiro/previsao"].get["x-permissions"], ["financeiro:saldo"]);
});
