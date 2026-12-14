import assert from "node:assert/strict";
import { test } from "node:test";
import { efetivarOsSchema } from "../../schemas/ordemservico";
import { resolverFinanceiroFaturamentoOs } from "./ordemFinanceiroRefs";

const payload = { pagamento: "PIX", dataPagamento: "2026-12-14", lancamentoManual: true, conta: null, categoria: null };
test("faturamento aceita referências vazias e IDs numéricos vindos dos selects", () => {
  assert.ok(efetivarOsSchema.safeParse(payload).success);
  assert.ok(efetivarOsSchema.safeParse({ ...payload, conta: undefined, categoria: undefined }).success);
  assert.equal(efetivarOsSchema.parse({ ...payload, conta: "12", categoria: "34" }).conta, 12);
  assert.equal(efetivarOsSchema.parse({ ...payload, conta: "", categoria: "" }).categoria, null);
  for (const value of [0, -1, 1.5, true, [], {}, "abc", "1.5", "1e3", 2147483648]) {
    assert.equal(efetivarOsSchema.safeParse({ ...payload, conta: value }).success, false);
    assert.equal(efetivarOsSchema.safeParse({ ...payload, categoria: value }).success, false);
  }
});
function db(params: unknown, conta = true, categoria = true) {
  return {
    parametrosConta: { findUnique: async ({ where }: any) => { assert.equal(where.contaId, 7); return params } },
    contasFinanceiro: { findFirst: async ({ where }: any) => { assert.equal(where.contaId, 7); assert.equal(where.finalidade, "OPERACIONAL"); return conta ? { id: where.id } : null } },
    categoriaFinanceiro: { findFirst: async ({ where }: any) => { assert.equal(where.contaId, 7); return categoria ? { id: where.id } : null } },
  } as any;
}
test("sem geração de financeiro não exige conta ou categoria", async () => {
  assert.equal(await resolverFinanceiroFaturamentoOs(db(null), 7, payload), null);
});
test("geração obrigatória usa padrões da conta mesmo com null no modal", async () => {
  const result = await resolverFinanceiroFaturamentoOs(db({ osLancamentoAutomatico: true, osContaFinanceiraId: 12, osCategoriaFinanceiraId: 34 }), 7, payload);
  assert.deepEqual(result, { contaFinanceiraId: 12, categoriaId: 34 });
});
test("geração escolhida no modal aceita referências explícitas validadas", async () => {
  assert.deepEqual(await resolverFinanceiroFaturamentoOs(db(null), 7, { lancamentoManual: false, conta: 12, categoria: 34 }), { contaFinanceiraId: 12, categoriaId: 34 });
});
test("padrões incompletos retornam erro de configuração e não um erro genérico de tipo", async () => {
  await assert.rejects(resolverFinanceiroFaturamentoOs(db({ osLancamentoAutomatico: true }), 7, payload), (error: any) => error.status === 422 && error.code === "os_financeiro_configuracao" && error.message.includes("Configurações"));
  await assert.rejects(resolverFinanceiroFaturamentoOs(db(null), 7, { ...payload, lancamentoManual: false }), /Selecione a conta e a categoria/);
});
test("referências explícitas e padrões não podem usar outra conta ou conta de controle", async () => {
  for (const [conta, categoria] of [[false, true], [true, false]]) {
    await assert.rejects(resolverFinanceiroFaturamentoOs(db({ osLancamentoAutomatico: true, osContaFinanceiraId: 12, osCategoriaFinanceiraId: 34 }, conta, categoria), 7, payload), (error: any) => error.status === 422 && error.code === "os_financeiro_referencia_invalida");
  }
});
