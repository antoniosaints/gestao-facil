import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "../../../generated/client";
import { resumoSaldoOperacional } from "./saldoOperacionalService";
import { financialDateKey } from "../../helpers/financialDate";

const agora = new Date("2026-12-12T15:00:00Z");
const movimento = (
  tipo: string,
  valor: string,
  pago = true,
  valorPago: string | null = null,
) => ({
  valor,
  valorPago,
  pago,
  dataPagamento: pago ? new Date("2026-12-10T03:00:00Z") : null,
  vencimento: new Date("2026-12-20T03:00:00Z"),
  lancamento: { tipo },
});
test("saldo disponível exclui reserva e controle, preserva o débito operacional e projeta o mês atual", async () => {
  let contasQuery: any, parcelasQuery: any;
  const db = {
    contasFinanceiro: {
      findMany: async (query: unknown) => {
        contasQuery = query;
        return [{ saldoInicial: "1000.50" }];
      },
    },
    parcelaFinanceiro: {
      findMany: async (query: unknown) => {
        parcelasQuery = query;
        return [
          movimento("DESPESA", "200"), // Depósito saindo da conta operacional.
          movimento("DESPESA", "100"), // Pagamento da fatura, contado uma vez.
          movimento("RECEITA", "50", true, "45.32"), // Saldo usa o valor realmente recebido.
          movimento("DESPESA", "80.13", false),
          movimento("RECEITA", "20.20", false),
        ];
      },
    },
  } as unknown as PrismaClient;
  const resumo = await resumoSaldoOperacional(db, 10, null, agora);
  assert.deepEqual(contasQuery.where, {
    contaId: 10,
    finalidade: "OPERACIONAL",
    ignorarNosCalculos: false,
  });
  assert.deepEqual(parcelasQuery.where.lancamento, {
    contaId: 10,
    ignorado: false,
  });
  const operacionais = parcelasQuery.where.AND[0].OR;
  assert.deepEqual(parcelasQuery.where.AND[0].AND[0].OR[0].cartaoVinculo, { is: null });
  assert.equal(operacionais[0].ContaFinanceira.is.finalidade, "OPERACIONAL");
  assert.equal(operacionais[0].ContaFinanceira.is.ignorarNosCalculos, false);
  assert.equal(operacionais[1].contaFinanceira, null);
  assert.equal(
    operacionais[1].lancamento.OR[1].ContasFinanceiro.is.finalidade,
    "OPERACIONAL",
  );
  const tempo = parcelasQuery.where.AND[1].OR;
  assert.equal(financialDateKey(tempo[0].dataPagamento.lte), "2026-12-12");
  assert.equal(financialDateKey(tempo[1].vencimento.lte), "2026-12-31");
  assert.equal(resumo.saldo.toString(), "745.82");
  assert.equal(resumo.saldoPrevistoMes.toString(), "685.89");
  assert.equal(resumo.receitas.toString(), "45.32");
  assert.equal(resumo.despesas.toString(), "300");
});
test("movimentos fora do período não alteram totais do período e previsão permanece no mês atual", async () => {
  const db = {
    contasFinanceiro: { findMany: async () => [{ saldoInicial: "500" }] },
    parcelaFinanceiro: {
      findMany: async () => [
        movimento("DESPESA", "100"),
        movimento("DESPESA", "40", false),
      ],
    },
  } as unknown as PrismaClient;
  const resumo = await resumoSaldoOperacional(
    db,
    10,
    { inicio: new Date("2026-11-01"), fim: new Date("2026-11-30") },
    agora,
  );
  assert.equal(resumo.saldo.toString(), "0");
  assert.equal(resumo.saldoPrevistoMes.toString(), "360");
  assert.equal(financialDateKey(resumo.fimMes), "2026-12-31");
});

test('composição concilia ao saldo financeiro usando valor pago, conta efetiva, saldo inicial e item sem conta', async () => {
  let query: any;
  const db = {
    contasFinanceiro: { findMany: async () => [
      { id: 1, nome: 'Principal', icone: null, corDestaque: null, saldoInicial: '1000.50' },
      { id: 2, nome: 'Negativa', icone: null, corDestaque: null, saldoInicial: '-200' },
    ] },
    parcelaFinanceiro: { findMany: async (args: any) => {
      query = args;
      return [
        { ...movimento('RECEITA', '50', true, '45.32'), contaFinanceira: 1, lancamento: { tipo: 'RECEITA', contasFinanceiroId: 2 } },
        { ...movimento('DESPESA', '100'), contaFinanceira: 2, lancamento: { tipo: 'DESPESA', contasFinanceiroId: 1 } },
        { ...movimento('DESPESA', '25'), contaFinanceira: null, lancamento: { tipo: 'DESPESA', contasFinanceiroId: 1 } },
        { ...movimento('RECEITA', '10'), contaFinanceira: null, lancamento: { tipo: 'RECEITA', contasFinanceiroId: null } },
        { ...movimento('RECEITA', '80', false), contaFinanceira: 1, lancamento: { tipo: 'RECEITA', contasFinanceiroId: 1 } },
      ];
    } },
  } as unknown as PrismaClient;
  const resumo = await resumoSaldoOperacional(db, 10, null, agora, true);
  const composicao = resumo.composicaoSaldo!;
  assert.equal(resumo.saldo.toString(), '730.82');
  assert.equal(composicao.saldoAtualCentavos, 73082);
  assert.equal(composicao.contas.reduce((total, conta) => total + conta.saldoAtualCentavos, 0), 73082);
  assert.deepEqual(composicao.contas.map(conta => [conta.nome, conta.saldoAtualCentavos]), [
    ['Principal', 102082], ['Negativa', -30000], ['Sem conta identificada', 1000],
  ]);
  assert.equal(composicao.referencia, '2026-12-12');
  assert.equal(financialDateKey(query.where.AND[1].OR[0].dataPagamento.lte), '2026-12-12');
  assert.equal(query.where.AND[1].OR[0].dataPagamento.lte.toISOString(), '2026-12-13T02:59:59.999Z');
});

test('composição mantém total zero, negativos e contas zeradas sem descartar contribuições', async () => {
  const db = { contasFinanceiro: { findMany: async () => [
    { id: 1, nome: 'Positiva', saldoInicial: '100' }, { id: 2, nome: 'Negativa', saldoInicial: '-100' }, { id: 3, nome: 'Zerada', saldoInicial: '0' },
  ] }, parcelaFinanceiro: { findMany: async () => [] } } as unknown as PrismaClient;
  const result = await resumoSaldoOperacional(db, 10, null, agora, true);
  assert.equal(result.composicaoSaldo!.saldoAtualCentavos, 0);
  assert.deepEqual(result.composicaoSaldo!.contas.map(conta => conta.saldoAtualCentavos), [10000, -10000, 0]);
});

test('eventual diferença de arredondamento fica explícita e não altera o saldo consolidado', async () => {
  const db = { contasFinanceiro: { findMany: async () => [
    { id: 1, nome: 'A', saldoInicial: '0.005' }, { id: 2, nome: 'B', saldoInicial: '0.005' },
  ] }, parcelaFinanceiro: { findMany: async () => [] } } as unknown as PrismaClient;
  const result = await resumoSaldoOperacional(db, 10, null, agora, true);
  assert.equal(result.saldo.toString(), '0.01');
  assert.equal(result.composicaoSaldo!.contas.at(-1)!.tipo, 'ARREDONDAMENTO');
  assert.equal(result.composicaoSaldo!.contas.at(-1)!.saldoAtualCentavos, -1);
  assert.equal(result.composicaoSaldo!.contas.reduce((total, conta) => total + conta.saldoAtualCentavos, 0), 1);
});
