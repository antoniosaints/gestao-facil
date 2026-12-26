import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";

import {
  applyIgnoredParcelaFilter,
  buildParcelaFinanceiroWhere,
  isParcelaConsideradaNoResumo,
  matchesTotalParcelasFilter,
  parseFinanceiroFilters,
} from "./queryFilters";

test("interpreta o filtro de lançamentos com parcela ignorada", () => {
  const filters = parseFinanceiroFilters({
    query: { ignorado: "COM_PARCELA_IGNORADA" },
  } as unknown as Request);

  assert.equal(filters.ignorado, "COM_PARCELA_IGNORADA");
  assert.deepEqual(applyIgnoredParcelaFilter({}, filters.ignorado), {
    parcelas: { some: { ignorado: true } },
  });
});

test("filtra lançamentos sem nenhuma parcela ignorada", () => {
  assert.deepEqual(applyIgnoredParcelaFilter({}, "SEM_PARCELA_IGNORADA"), {
    parcelas: { none: { ignorado: true } },
  });
});

test("aceita lançamentos parcialmente pagos no filtro de status", () => {
  const filters = parseFinanceiroFilters({
    query: { status: "PARCIAL" },
  } as unknown as Request);

  assert.equal(filters.status, "PARCIAL");
});

test("interpreta os filtros de lançamentos parcelados e recorrentes", () => {
  const parcelados = parseFinanceiroFilters({
    query: { modalidade: "PARCELADOS" },
  } as unknown as Request);
  const recorrentes = parseFinanceiroFilters({
    query: { modalidade: "RECORRENTES" },
  } as unknown as Request);

  assert.equal(parcelados.modalidade, "PARCELADOS");
  assert.equal(recorrentes.modalidade, "RECORRENTES");
});

test("permite listar parcelas ignoradas sem incluí-las nos resumos", () => {
  const where = buildParcelaFinanceiroWhere(12, {
    tipo: "TODOS",
    search: undefined,
  }, { incluirIgnoradas: true });

  assert.deepEqual(where, { lancamento: { contaId: 12 } });
  assert.equal(isParcelaConsideradaNoResumo({ ignorado: true }), false);
  assert.equal(isParcelaConsideradaNoResumo({ lancamento: { ignorado: true } }), false);
  assert.equal(isParcelaConsideradaNoResumo({ ignorado: false, lancamento: { ignorado: false } }), true);
});

test("interpreta o intervalo de valor e compara o total das parcelas", () => {
  const filters = parseFinanceiroFilters({
    query: { valorMinimo: "1.250,50", valorMaximo: "2000" },
  } as unknown as Request);

  assert.equal(filters.valorMinimo, 1250.5);
  assert.equal(filters.valorMaximo, 2000);
  assert.equal(matchesTotalParcelasFilter(1250.5, filters.valorMinimo, filters.valorMaximo), true);
  assert.equal(matchesTotalParcelasFilter(2000.01, filters.valorMinimo, filters.valorMaximo), false);
});


test("pendentes e atrasados consultam parcelas, inclusive de lançamentos parcialmente pagos", async () => {
  const { buildLancamentoWhere } = await import("./tableFilters");
  const referenceDate = new Date("2026-12-14T01:30:00-03:00");
  const filters = (status: string) => parseFinanceiroFilters({ query: { status } } as unknown as Request);
  assert.deepEqual(buildLancamentoWhere(5, filters("PENDENTE"), undefined, referenceDate), {
    contaId: 5, AND: [{ parcelas: { some: { pago: false } } }],
  });
  assert.deepEqual(buildLancamentoWhere(5, filters("ATRASADO"), undefined, referenceDate), {
    contaId: 5, AND: [{ parcelas: { some: { pago: false, vencimento: { lt: new Date("2026-12-14T03:00:00Z") } } } }],
  });
  assert.deepEqual(buildLancamentoWhere(5, filters("PAGO")).AND, [
    { parcelas: { some: { pago: true }, none: { pago: false } } },
  ]);
});

test("combina status, parcelas ignoradas, conta efetiva e demais filtros sem sobrescrever condições", async () => {
  const { buildLancamentoWhere } = await import("./tableFilters");
  const filters = parseFinanceiroFilters({ query: {
    tipo: "DESPESA", status: "PARCIAL", ignorado: "COM_PARCELA_IGNORADA", contaFinanceiraId: "8",
    categoriaId: "2", clienteId: "3", origem: "ASSINATURA_PAGAR", modalidade: "PARCELADOS",
    inicio: "2026-12-01", fim: "2026-12-31", search: "cliente",
  } } as unknown as Request);
  const where = buildLancamentoWhere(5, filters);
  assert.equal(where.contaId, 5);
  assert.equal(where.tipo, "DESPESA");
  assert.equal(where.categoriaId, 2);
  assert.equal(where.clienteId, 3);
  assert.equal(where.origemSistema, "ASSINATURA_PAGAR");
  assert.equal(where.recorrente, true);
  assert.deepEqual(where.recorrencia, { is: null });
  assert.deepEqual(where.parcelas, { some: { ignorado: true } });
  assert.deepEqual(where.AND, [
    { parcelas: { some: { pago: true } } },
    { parcelas: { some: { pago: false } } },
    { parcelas: { some: { OR: [
      { contaFinanceira: 8 }, { contaFinanceira: null, lancamento: { contasFinanceiroId: 8 } },
    ] } } },
    { parcelas: { some: { vencimento: {
      gte: new Date("2026-12-01T03:00:00Z"), lte: new Date("2027-01-01T02:59:59.999Z"),
    } } } },
  ]);
  assert.equal(where.dataLancamento, undefined);
  assert.ok(Array.isArray(where.OR) && where.OR.length === 7);
});

test("ordenação desempata com id e respeita a ordenação padrão solicitada pela tabela", async () => {
  const { buildLancamentoOrderBy } = await import("./tableFilters");
  assert.deepEqual(buildLancamentoOrderBy("id", "asc"), [{ id: "asc" }]);
  for (const field of ["dataLancamento", "descricao", "tipo", "status", "valorTotal", "createdAt", "Uid"]) {
    for (const order of ["asc", "desc"]) {
      assert.deepEqual(buildLancamentoOrderBy(field, order), [{ [field]: order }, { id: order }]);
    }
  }
  assert.deepEqual(buildLancamentoOrderBy("categoriaId", "desc"), [{ categoria: { nome: "desc" } }, { id: "desc" }]);
  assert.deepEqual(buildLancamentoOrderBy(["id"], {}), [{ dataLancamento: "asc" }, { id: "asc" }]);
});
