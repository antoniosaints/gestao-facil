import assert from 'node:assert/strict';
import test from 'node:test';
import type { Request, Response } from 'express';
import { prisma } from '../../utils/prisma';
import { getDashboardFinanceiroVisaoGeral } from './dashboard';
import { getLancamentosMensal } from './gerenciar';
import { calcularSaldosAtuaisContas } from '../../services/financeiro/saldoContaFinanceiraService';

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
      { ...parcela(5, 1, 'DESPESA', 100), cartaoVinculo: { id: 50, pagamentoIndividualId: 100 } }, // Compra paga mantém a conta; débito é da fatura.
      parcela(6, null, 'RECEITA', 50, true, 2), // Entrada direta na reserva, conta legada.
      parcela(7, 4, 'RECEITA', 30), // Conta operacional ignorada mantém resumo próprio.
      parcela(8, null, 'RECEITA', 20, true, 1), // Conta operacional legada.
      parcela(9, 1, 'DESPESA', 50, false),
      parcela(10, 3, 'DESPESA', 999, false),
      { ...parcela(11, 1, 'DESPESA', 999, false), cartaoVinculo: { id: 51, fatura: { paga: true, pagamentoId: 100 } } },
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
  assert.equal(result.data.assinaturasPagar.totalVencido, 0);
  assert.equal(result.data.assinaturasPagar.quantidadeVencidas, 0);
  assert.deepEqual(result.data.contas.map((c: any) => c.contaId), [1, 4]);
  assert.equal(result.data.contas[1].saldoAtual, 130);
  assert.equal(result.data.graficos.fluxo.datasets[0].data.at(-1), 720);
  assert.equal(result.data.graficos.fluxo.datasets[1].data.at(-1), 670);
});

test('acompanhamento mensal mantém a conta visível e conta somente o pagamento da fatura no saldo', async t => {
  const originais = [prisma.contasFinanceiro.findMany, prisma.parcelaFinanceiro.findMany];
  t.after(() => { [prisma.contasFinanceiro.findMany, prisma.parcelaFinanceiro.findMany] = originais as any; });
  const data = new Date('2020-01-15T03:00:00Z');
  prisma.contasFinanceiro.findMany = (async () => [
    { id: 1, nome: 'Conta operacional', saldoInicial: 1000, finalidade: 'OPERACIONAL', ignorarNosCalculos: false },
    { id: 3, nome: 'Controle interno', saldoInicial: 0, finalidade: 'CARTAO', ignorarNosCalculos: false },
  ]) as any;
  const row = (id: number, conta: number, tipo: string, cartaoVinculo: unknown = null) => ({
    id, numero: 1, valor: 100, pago: true, ignorado: false, vencimento: data, dataPagamento: data,
    contaFinanceira: conta, formaPagamento: 'CREDITO', cartaoVinculo, CobrancasFinanceiras: [],
    lancamento: { id, Uid: `FIN${id}`, descricao: `Movimento ${id}`, contasFinanceiroId: conta, ignorado: false, tipo, categoria: { id: 1, nome: 'Compras' }, cliente: null, _count: { parcelas: 1 } },
  });
  prisma.parcelaFinanceiro.findMany = (async (query: any) => {
    assert.equal(query.select.cartaoVinculo.include.fatura.select.paga, true);
    return [row(10, 1, 'DESPESA', { id: 40, fatura: { id: 4, referencia: '2020-01', paga: true, pagamentoId: 100 } }), row(11, 1, 'DESPESA'), row(12, 3, 'RECEITA')];
  }) as any;
  let result: any;
  const res = { json: (body: unknown) => { result = body; }, status: () => { throw Error('Resposta inesperada'); } } as unknown as Response;
  await getLancamentosMensal({ customData: { contaId: 10 }, query: { mes: '2020-01' } } as unknown as Request, res);
  assert.equal(result.data.resumo.saldoAtualDia, 900);
  assert.equal(result.data.resumo.despesasRealizadas, 100);
  assert.equal(result.data.dias[0].saldoRealizado, 900);
  assert.equal(result.data.dias[0].lancamentos.find((l: any) => l.id === 10).conta, 'Conta operacional');
  assert.equal(result.data.dias[0].lancamentos.find((l: any) => l.id === 10).contaFinanceiraId, 1);
  assert.equal(result.data.dias[0].lancamentos.find((l: any) => l.id === 10).cartaoVinculo.fatura.id, 4);
});

test('saldo das contas exclui compras vinculadas, pois a saída já está registrada pelo pagamento da fatura', async t => {
  const original = prisma.parcelaFinanceiro.findMany;
  t.after(() => { prisma.parcelaFinanceiro.findMany = original; });
  prisma.parcelaFinanceiro.findMany = (async (query: any) => {
    assert.deepEqual(query.where.AND[0].OR[0].cartaoVinculo, { is: null });
    assert.equal(query.where.lancamento.contaId, 10);
    return [{ contaFinanceira: 1, valor: 100, pago: true, dataPagamento: new Date('2020-01-15T03:00:00Z'), lancamento: { contasFinanceiroId: 1, tipo: 'DESPESA' } }];
  }) as any;
  const saldos = await calcularSaldosAtuaisContas(10, [1], new Date('2020-01-31T03:00:00Z'));
  assert.equal(saldos.get(1).variacao, -100);
});

test('total vencido soma todas as assinaturas atrasadas antes do limite da prévia e independe do período previsto', async t => {
  const originais = [prisma.contasFinanceiro.findMany, prisma.parcelaFinanceiro.findMany, prisma.assinaturaPagar.findMany];
  t.after(() => {
    [prisma.contasFinanceiro.findMany, prisma.parcelaFinanceiro.findMany, prisma.assinaturaPagar.findMany] = originais as any;
  });
  prisma.contasFinanceiro.findMany = (async () => []) as any;
  prisma.parcelaFinanceiro.findMany = (async () => []) as any;
  prisma.assinaturaPagar.findMany = (async (query: any) => {
    assert.equal(query.where.contaId, 10);
    assert.equal(query.where.status, 'ATIVA');
    assert.equal(query.where.AND[0].OR[1].contaFinanceira.is.ignorarNosCalculos, false);
    const row = (id: number, date: string) => ({ id, Uid: `ASS${id}`, nomeServico: `Serviço ${id}`, valor: '100.10', proximoVencimento: new Date(date), status: 'ATIVA', gerarFinanceiro: false, icone: null, corDestaque: null });
    return [
      ...Array.from({ length: 5 }, (_, i) => row(i + 1, `2019-12-${String(i + 1).padStart(2, '0')}T03:00:00Z`)),
      row(6, '2020-01-05T03:00:00Z'), row(7, '2020-01-10T03:00:00Z'), row(8, '2099-01-01T03:00:00Z'),
    ];
  }) as any;
  let result: any;
  const res = { json(body: unknown) { result = body; }, status() { throw Error('Resposta inesperada'); } } as unknown as Response;
  await getDashboardFinanceiroVisaoGeral({ customData: { contaId: 10 }, query: { inicio: '2020-01-01', fim: '2020-01-31' } } as unknown as Request, res);
  const assinaturas = result.data.assinaturasPagar;
  assert.equal(assinaturas.totalVencido, 700.7);
  assert.equal(assinaturas.quantidadeVencidas, 7);
  assert.equal(assinaturas.vencidas.length, 5);
  assert.equal(assinaturas.proximas.length, 1);
  assert.equal(assinaturas.totalPrevistoPeriodo, 200.2);
});
