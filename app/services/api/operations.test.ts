import assert from "node:assert/strict";
import { test } from "node:test";
import { apiEstornoSchema, apiOrdemCreateSchema, apiOrdemEfetivarSchema, apiOrdemPatchSchema, apiParcelaEfetivarSchema, apiServicoCreateSchema, apiServicoPatchSchema, apiServicoQuerySchema, apiSaleCreateSchema, apiLancamentoQuerySchema, apiParcelaQuerySchema } from "./schemas";
import { executarOperacaoApi } from "./idempotencia";
import { lancamentoWhereApi, parcelaWhereApi, serializeLancamento } from "./financeiroPolicy";
import { buildOpenApi } from "./openapi";

test("ações financeiras validam datas civis, valores, método e campos fechados", () => {
  const input = { dataPagamento: "2026-12-14", metodoPagamento: "PIX" };
  assert.ok(apiParcelaEfetivarSchema.safeParse(input).success);
  for (const change of [{ dataPagamento: "2026-02-30" }, { dataPagamento: "2026-12-14T03:00:00Z" }, { metodoPagamento: "GATEWAY" }, { contaFinanceiraId: 0 }, { valorRecebido: "0" }, { valorRecebido: "1.234" }, { novoVencimento: "2026-11-31" }, { contaId: 1 }, { pago: true }]) assert.equal(apiParcelaEfetivarSchema.safeParse({ ...input, ...change }).success, false);
  assert.ok(apiEstornoSchema.safeParse({}).success);
  assert.equal(apiEstornoSchema.safeParse({ pago: false }).success, false);
});
test("serviços aceitam preço zero e distinguem omissão, null e situação booleana", () => {
  assert.equal(apiServicoCreateSchema.parse({ nome: "Serviço", preco: "0.00" }).status, true);
  assert.deepEqual(apiServicoPatchSchema.parse({ descricao: null }), { descricao: null });
  for (const input of [{}, { nome: "" }, { preco: -1 }, { preco: "1.234" }, { status: "false" }, { contaId: 42 }]) assert.equal(apiServicoPatchSchema.safeParse(input).success, false);
  assert.equal(apiServicoQuerySchema.parse({ status: "false" }).status, false);
  assert.equal(apiServicoQuerySchema.parse({}).status, undefined);
});
test("ordens não permitem falsificar operador, faturar pelo status ou enviar itens duplicados", () => {
  const input = { data: "2026-12-14", clienteId: 1, itens: [{ id: 1, tipo: "SERVICO", quantidade: 1, valor: "150.00" }] };
  assert.ok(apiOrdemCreateSchema.safeParse(input).success);
  for (const change of [{ operadorId: 2 }, { vendedorId: 2 }, { contaId: 2 }, { status: "FATURADA" }, { status: "CANCELADA" }, { clienteId: null }, { itens: [] }, { itens: [input.itens[0], input.itens[0]] }]) assert.equal(apiOrdemCreateSchema.safeParse({ ...input, ...change }).success, false);
  assert.equal(apiOrdemPatchSchema.safeParse({}).success, false);
  assert.equal(apiOrdemEfetivarSchema.safeParse({ dataPagamento: "2026-12-14", metodoPagamento: "PIX", contaFinanceiraId: 1 }).success, false);
});
test("venda admite produtos e serviços sem aceitar referência ambígua ou repetida", () => {
  const input = { data: "2026-12-14", itens: [{ produtoId: 1, quantidade: 2, preco: "10.00" }, { servicoId: 1, quantidade: 1, preco: "50.00" }] };
  assert.ok(apiSaleCreateSchema.safeParse(input).success);
  assert.equal(apiSaleCreateSchema.safeParse({ ...input, itens: [{ ...input.itens[0], servicoId: 1 }] }).success, false);
  assert.equal(apiSaleCreateSchema.safeParse({ ...input, itens: [input.itens[1], input.itens[1]] }).success, false);
});
test("pendências da API dependem da parcela e combinam a conta efetiva no mesmo filtro", () => {
  const where = lancamentoWhereApi(17, apiLancamentoQuerySchema.parse({ status: "PENDENTE", contaFinanceiraId: 3, vendaId: 4 }));
  assert.equal(where.contaId, 17);
  assert.equal(where.status, undefined);
  assert.equal(where.vendaId, 4);
  const some: any = where.parcelas?.some;
  assert.equal(some.pago, false);
  assert.equal(some.ignorado, false);
  assert.ok(some.OR.some((q: any) => q.contaFinanceira === 3));
  const paid = lancamentoWhereApi(17, apiLancamentoQuerySchema.parse({ status: "PAGO" }));
  assert.deepEqual(paid.parcelas?.none, { pago: false, ignorado: false });
  const pieces = parcelaWhereApi(17, apiParcelaQuerySchema.parse({ status: "ATRASADO", inicio: "2026-12-01" }), new Date("2026-12-14T15:00:00Z"));
  assert.equal(pieces.pago, false);
  assert.equal((pieces.lancamento as any).contaId, 17);
  assert.ok((pieces.vencimento as any).lt instanceof Date);
});
test("status retornado não usa cache desatualizado nem parcelas ignoradas", () => {
  const row = serializeLancamento({ status: "PAGO", valorTotal: 150, desconto: 0, parcelas: [
    { pago: true, vencimento: "2026-01-01", ignorado: true, valor: 50 },
    { pago: false, vencimento: "2099-01-01", ignorado: false, valor: 100 },
  ] });
  assert.equal(row.status, "PENDENTE");
});
test("replay fica isolado por token e operação e grava resultado somente após sucesso", async () => {
  const records = new Map<string, any>();
  const lookup = (q: any) => JSON.stringify(q.where.tokenId_chave);
  const tx: any = { apiOperacao: {
    findUnique: async (q: any) => records.get(lookup(q)) ?? null,
    create: async ({ data }: any) => records.set(JSON.stringify({ tokenId: data.tokenId, chave: data.chave }), { ...data }),
    update: async (q: any) => Object.assign(records.get(lookup(q)), q.data),
  } };
  const db: any = { ...tx, $transaction: async (work: any) => { const previous = structuredClone(records); try { return await work(tx); } catch (error) { records.clear(); for (const [k, v] of previous) records.set(k, v); throw error; } } };
  let calls = 0;
  const work = async () => ({ id: ++calls });
  assert.equal((await executarOperacaoApi(db, "a", "chave", "efetivar:1", {}, work)).replay, false);
  assert.equal((await executarOperacaoApi(db, "a", "chave", "efetivar:1", {}, work)).replay, true);
  assert.equal(calls, 1);
  await assert.rejects(executarOperacaoApi(db, "a", "chave", "estornar:1", {}, work), /outra operação/);
  await assert.rejects(executarOperacaoApi(db, "a", "chave", "efetivar:1", { valor: 2 }, work), /outros dados/);
  await assert.rejects(executarOperacaoApi(db, "a", "falha", "efetivar:1", {}, async () => { throw Error("saldo insuficiente"); }), /saldo insuficiente/);
  assert.equal(records.size, 1);
  await executarOperacaoApi(db, "b", "chave", "efetivar:1", {}, work);
  assert.equal(calls, 2);
});
test("exemplos dos novos endpoints passam pelos schemas reais", () => {
  const schemas = buildOpenApi().components.schemas;
  assert.ok(apiServicoCreateSchema.safeParse(schemas.NovoServico.example).success);
  assert.ok(apiOrdemCreateSchema.safeParse(schemas.NovaOrdemServico.example).success);
  assert.ok(apiOrdemEfetivarSchema.safeParse(schemas.FaturarOrdemServico.example).success);
  assert.ok(apiParcelaEfetivarSchema.safeParse(schemas.EfetivarParcela.example).success);
});
