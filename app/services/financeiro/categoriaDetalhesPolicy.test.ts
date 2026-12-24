import assert from "node:assert/strict";
import { test } from "node:test";
import { resumoCategoriaFinanceira, type ParcelaResumoCategoria } from "./categoriaDetalhesPolicy";
import { detalhesCategoriaFinanceira } from "./categoriaDetalhesService";
import { parcelaDeContaContabilizada, parcelaDeContaOperacional } from "./contaFinanceiraCalculosPolicy";

const dia = (value: string) => new Date(`${value}T03:00:00Z`);
function parcela(id: number, categoriaId: number, tipo: "RECEITA" | "DESPESA", valor: number, extra: Partial<ParcelaResumoCategoria> = {}): ParcelaResumoCategoria {
  return { id, valor, valorPago: null, pago: true, vencimento: dia("2025-12-01"), dataPagamento: dia("2026-02-10"),
    lancamento: { id: id * 10, categoriaId, tipo }, ...extra };
}
test("recebimentos usam pagamento e pendências usam vencimento, sem duplicar a baixa parcial", () => {
  const result = resumoCategoriaFinanceira([
    parcela(1, 1, "RECEITA", 100, { valorPago: 80 }),
    parcela(2, 2, "DESPESA", 30),
    parcela(3, 1, "RECEITA", 100, { pago: false, valorPago: 20, dataPagamento: dia("2026-01-10"), vencimento: dia("2026-03-10") }),
    parcela(4, 9, "RECEITA", 100),
    parcela(5, 1, "DESPESA", 10, { pago: false, dataPagamento: null, vencimento: dia("2026-12-24") }),
  ], [1, 2], 2026, dia("2026-12-24"));
  assert.equal(result.resumo.entradas, 100);
  assert.equal(result.resumo.saidas, 30);
  assert.equal(result.resumo.receber, 80);
  assert.equal(result.resumo.pagar, 10);
  assert.equal(result.resumo.atrasadoReceber, 80);
  assert.equal(result.resumo.atrasadoPagar, 0);
  assert.equal(result.resumo.resultado, 70);
  assert.equal(result.resumo.resultadoPrevisto, 140);
  assert.equal(result.resumo.totalParcelas, 4);
  assert.equal(result.meses.length, 12);
  assert.equal(result.meses[0].entradas, 20);
  assert.equal(result.meses[1].entradas, 80);
  assert.equal(result.meses[2].receber, 80);
  assert.equal(result.geral.entradas, 200);
  assert.equal(result.geral.participacaoEntradas, 50);
  assert.equal(result.geral.participacaoSaidas, 100);
});
test("ano civil de Brasília, valores centesimais e meses sem movimento", () => {
  const result = resumoCategoriaFinanceira([
    parcela(1, 1, "RECEITA", 0.1, { dataPagamento: new Date("2026-01-01T02:59:59Z") }),
    parcela(2, 1, "RECEITA", 0.1, { dataPagamento: new Date("2027-01-01T02:59:59Z") }),
    parcela(3, 1, "RECEITA", 0.2, { dataPagamento: dia("2026-12-01") }),
    parcela(4, 1, "RECEITA", 999, { dataPagamento: null }),
  ], [1], 2026);
  assert.equal(result.resumo.entradas, 0.3);
  assert.equal(result.meses[0].entradas, 0);
  assert.equal(result.meses[11].entradas, 0.3);
  assert.equal(result.resumo.totalLancamentos, 2);
  assert.equal(resumoCategoriaFinanceira([], [1], 2026).geral.participacaoSaidas, 0);
});

function fixture() {
  let query: any;
  const db: any = {
    categoriaFinanceiro: { findMany: async ({ where }: any) => {
      assert.deepEqual(where, { contaId: 23 });
      return [{ id: 1, Uid: "CAT_1", nome: "Principal", parentId: null }, { id: 2, Uid: "CAT_2", nome: "Filha", parentId: 1 }, { id: 3, Uid: "CAT_3", nome: "Neta", parentId: 2 }];
    } },
    parcelaFinanceiro: { findMany: async (args: any) => { query = args; return [parcela(1, 1, "RECEITA", 10), parcela(2, 2, "RECEITA", 20), parcela(3, 3, "RECEITA", 30)]; } },
  };
  return { db, query: () => query };
}
test("serviço isola a conta, aplica exclusões financeiras e inclui descendentes em todos os níveis", async () => {
  const f = fixture();
  const data = await detalhesCategoriaFinanceira(23, 1, 2026, true, f.db);
  assert.equal(data.resumo.entradas, 60);
  assert.equal(data.categoria.totalSubcategorias, 2);
  assert.deepEqual(f.query().where.AND, [parcelaDeContaContabilizada, parcelaDeContaOperacional]);
  assert.deepEqual(f.query().where.lancamento, { contaId: 23, ignorado: false });
  assert.equal(f.query().where.ignorado, false);
  const isolated = await detalhesCategoriaFinanceira(23, 1, 2026, false, f.db);
  assert.equal(isolated.resumo.entradas, 10);
  assert.equal(isolated.geral.entradas, 60);
  assert.equal(isolated.geral.participacaoEntradas, 16.67);
});
test("categoria inexistente ou de outra conta não consulta valores financeiros", async () => {
  const f = fixture();
  await assert.rejects(detalhesCategoriaFinanceira(23, 999, 2026, true, f.db), { status: 404 });
  assert.equal(f.query(), undefined);
});
