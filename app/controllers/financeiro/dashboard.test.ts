import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { getDashboardFinanceiroVisaoGeral } from './dashboard';

test('painel exclui reservas e controles de cartões sem perder o lado operacional das movimentações', async (t) => {
  const conta = (id: number, finalidade: string, saldoInicial: number, ignorarNosCalculos = false) => ({
    id, nome: `Conta ${id}`, finalidade, saldoInicial, ignorarNosCalculos, icone: null, corDestaque: null,
  });
  const originais = [prisma.contasFinanceiro.findMany, prisma.parcelaFinanceiro.findMany, prisma.assinaturaPagar.findMany];
  t.after(() => {
    [prisma.contasFinanceiro.findMany, prisma.parcelaFinanceiro.findMany, prisma.assinaturaPagar.findMany] = originais as any;
  });
  prisma.contasFinanceiro.findMany = (async (query: any) => {
    assert.equal(query.where.contaId, 10);
    assert.equal(query.select.finalidade, true);
    return [conta(1, 'OPERACIONAL', 1000), conta(2, 'CAIXINHA', 500), conta(3, 'CARTAO', 0), conta(4, 'OPERACIONAL', 100, true)];
  }) as any;
  const parcela = (id: number, contaFinanceira: number | null, tipo: string, valor: number, pago = true, contaLancamento = contaFinanceira) => ({
    id, contaFinanceira, valor, pago, vencimento: new Date('2020-01-15T03:00:00Z'),
    dataPagamento: pago ? new Date('2020-01-15T03:00:00Z') : null, formaPagamento: null,
    lancamento: { id, Uid: `FIN${id}`, descricao: `Movimento ${id}`, tipo, contasFinanceiroId: contaLancamento, categoria: { id: 1, nome: 'Geral' }, cliente: null },
  });
  prisma.parcelaFinanceiro.findMany = (async (query: any) => {
    assert.equal(query.where.lancamento.contaId, 10);
    return [
      parcela(1, 1, 'DESPESA', 200), // Depósito: saída operacional.
      parcela(2, 2, 'RECEITA', 200), // Entrada da reserva não devolve o saldo.
      parcela(3, 1, 'DESPESA', 100), // Pagamento da fatura.
      parcela(4, 3, 'RECEITA', 100), // Contrapartida do pagamento.
      parcela(5, 3, 'DESPESA', 100, true, 1), // Compra efetivada no controle do cartão.
      parcela(6, null, 'RECEITA', 50, true, 2), // Entrada direta na reserva, conta legada.
      parcela(7, 4, 'RECEITA', 30), // Conta operacional ignorada mantém resumo próprio.
      parcela(8, null, 'RECEITA', 20, true, 1), // Conta operacional legada.
      parcela(9, 1, 'DESPESA', 50, false),
      parcela(10, 3, 'DESPESA', 999, false),
    ];
  }) as any;
  prisma.assinaturaPagar.findMany = (async () => []) as any;
  let result: any;
  const res = { json: (body: unknown) => { result = body; }, status: () => { throw Error('Resposta inesperada'); } } as unknown as Response;
  await getDashboardFinanceiroVisaoGeral({ customData: { contaId: 10 }, query: { inicio: '2020-01-01', fim: '2020-01-31' } } as unknown as Request, res);
  assert.equal(result.data.cards.saldoAtual, 720);
  assert.equal(result.data.cards.saldoPrevisto, 670);
  assert.equal(result.data.cards.receitasRealizadas, 20);
  assert.equal(result.data.cards.despesasRealizadas, 300);
  assert.equal(result.data.cards.aPagarPendente, 50);
  assert.deepEqual(result.data.contas.map((c: any) => c.contaId), [1, 4]);
  assert.equal(result.data.contas[1].saldoAtual, 130);
  assert.equal(result.data.graficos.fluxo.datasets[0].data.at(-1), 720);
  assert.equal(result.data.graficos.fluxo.datasets[1].data.at(-1), 670);
});
