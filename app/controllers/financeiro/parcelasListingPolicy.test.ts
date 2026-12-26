import { test } from "node:test";
import assert from "node:assert/strict";
import type { Request } from "express";
import { parseFinanceiroFilters } from "./queryFilters";
import {
  buildParcelasListingOrderBy,
  buildParcelasListingWhere,
  parcelaListingRow,
} from "./parcelasListingPolicy";

const filters = (query: Record<string, string> = {}) =>
  parseFinanceiroFilters({ query } as unknown as Request);
const now = new Date("2026-12-14T12:00:00-03:00");

test("período e atraso pertencem à parcela, sem filtrar pela data do cabeçalho", () => {
  const where = buildParcelasListingWhere(
    7,
    filters({
      inicio: "2026-12-01",
      fim: "2026-12-31",
      status: "ATRASADO",
      modalidade: "PARCELADOS",
    }),
    now,
  );
  assert.deepEqual(where.AND, [
    { lancamento: { contaId: 7, recorrente: true, recorrencia: { is: null } } },
    {
      vencimento: {
        gte: new Date("2026-12-01T03:00:00Z"),
        lte: new Date("2027-01-01T02:59:59.999Z"),
      },
    },
    { pago: false, vencimento: { lt: new Date("2026-12-14T03:00:00Z") } },
  ]);
});

test("pago filtra a linha; parcial seleciona o lançamento com parcelas pagas e abertas", () => {
  assert.deepEqual(
    buildParcelasListingWhere(7, filters({ status: "PAGO" }), now).AND,
    [{ lancamento: { contaId: 7 } }, { pago: true }],
  );
  const partial = JSON.stringify(
    buildParcelasListingWhere(
      7,
      filters({
        status: "PARCIAL",
        clienteId: "9",
        categoriaId: "3",
        search: "Salário",
      }),
      now,
    ),
  );
  assert.match(partial, /"clienteId":9/);
  assert.match(partial, /"categoriaId":3/);
  assert.match(partial, /"some":\{"pago":true\}/);
  assert.match(partial, /"some":\{"pago":false\}/);
  assert.match(partial, /Salário/);
});

test("ordem usa a categoria por nome, sempre com desempate pelo ID da parcela", () => {
  assert.deepEqual(buildParcelasListingOrderBy("categoriaId", "desc"), [
    { lancamento: { categoria: { nome: "desc" } } },
    { id: "desc" },
  ]);
  assert.deepEqual(buildParcelasListingOrderBy("invalido", "drop"), [
    { vencimento: "asc" },
    { id: "asc" },
  ]);
});

test("linha mantém identidade própria, descrição do lançamento e status no dia de Brasília", () => {
  const row = {
    id: 81,
    lancamentoId: 12,
    numero: 3,
    descricao: "Complemento",
    valor: "51.25",
    pago: false,
    ignorado: false,
    vencimento: new Date("2026-12-14T03:00:00Z"),
    lancamento: {
      id: 12,
      Uid: "FIN_12",
      descricao: "Contrato",
      tipo: "RECEITA",
      recorrente: true,
      recorrencia: null,
      ignorado: false,
      contasFinanceiroId: 9,
      clienteId: 18,
      cliente: { id: 18, nome: "Mariana Costa" },
      categoriaId: 3,
      categoria: { id: 3, nome: "Serviços" },
      _count: { parcelas: 10 },
    },
  } as any;
  assert.deepEqual(parcelaListingRow(row, now), {
    id: 81,
    lancamentoId: 12,
    numero: 3,
    descricao: "Contrato",
    descricaoParcela: "Complemento",
    valor: 51.25,
    pago: false,
    ignorado: false,
    vencimento: row.vencimento,
    lancamentoUid: "FIN_12",
    tipo: "RECEITA",
    modalidade: "PARCELADO",
    categoriaId: 3,
    categoria: row.lancamento.categoria,
    totalParcelas: 10,
    contasFinanceiroId: 9,
    clienteId: 18,
    cliente: { id: 18, nome: "Mariana Costa" },
    ignoradoParcela: false,
    status: "PENDENTE",
  });
  assert.equal(
    parcelaListingRow(
      { ...row, vencimento: new Date("2026-12-14T02:59:59.999Z") },
      now,
    ).status,
    "ATRASADO",
  );
  assert.equal(parcelaListingRow({ ...row, pago: true }, now).status, "PAGO");
  for (const [recorrente, recorrencia, modalidade] of [
    [false, null, "AVISTA"],
    [true, null, "PARCELADO"],
    [true, { id: 9 }, "RECORRENTE"],
  ] as const) {
    const mapped = parcelaListingRow({ ...row, lancamento: { ...row.lancamento, recorrente, recorrencia } }, now);
    assert.equal(mapped.modalidade, modalidade);
    assert.equal(mapped.status, "PENDENTE");
    assert.equal(mapped.id, row.id);
  }
  assert.equal(
    parcelaListingRow({ ...row, lancamento: { ...row.lancamento, clienteId: null, cliente: null } }, now).cliente,
    null,
  );
});
