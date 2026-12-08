import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Request } from 'express'
import { endOfDay, endOfMonth, financialDateKey, startOfDay, startOfMonth } from '../../helpers/financialDate'
import { getParcelaStatus, parseFinanceiroFilters } from '../../controllers/financeiro/queryFilters'
import { calcularProximoVencimento, criarLancamentoFinanceiro } from './lancamentoService'
import { avancarDataRecorrencia } from './lancamentoRecorrenciaPolicy'
import { resolveLancamentoStatusFromParcelas } from './parcelaFinanceiraPolicy'
import { assertFutureSettlementAllowed, assertLancamentoDateAllowed } from './financeiroPolicyService'
import { financialDateSchema } from '../../modofacil/operacoes/schemas'
import { lancamentoBasicoSchema } from '../../modofacil/adapters/schemas'
import { resolvePeriodoAnterior } from './demonstrativoPolicy'

for (const timezone of ['UTC', 'America/Sao_Paulo', 'America/Los_Angeles', 'Asia/Tokyo']) {
  describe(`datas financeiras com servidor em ${timezone}`, () => {
    it('preserva o dia 7 à noite e muda somente à meia-noite de Brasília', () => {
      const previous = process.env.TZ
      process.env.TZ = timezone
      try {
        for (const value of ['2026-12-07', '2026-12-07T23:30:00', '2026-12-07T23:30:00-03:00', '2026-12-08T02:59:59.999Z']) {
          assert.equal(startOfDay(value).toISOString(), '2026-12-07T03:00:00.000Z')
          assert.equal(calcularProximoVencimento(value, 0, 'MENSAL').toISOString(), '2026-12-07T03:00:00.000Z')
        }
        assert.equal(financialDateKey('2026-12-08T03:00:00Z'), '2026-12-08')
        assert.equal(endOfDay('2026-12-07').toISOString(), '2026-12-08T02:59:59.999Z')
        assert.equal(startOfMonth('2027-01-01T02:00:00Z').toISOString(), '2026-12-01T03:00:00.000Z')
        assert.equal(endOfMonth('2026-12-07').toISOString(), '2027-01-01T02:59:59.999Z')
        assert.equal(calcularProximoVencimento('2026-12-31T23:00:00-03:00', 1, 'DIARIO').toISOString(), '2027-01-01T03:00:00.000Z')
        assert.equal(calcularProximoVencimento('2026-01-31', 1, 'MENSAL').toISOString(), '2026-02-28T03:00:00.000Z')
        assert.equal(avancarDataRecorrencia('2026-12-31', 'MENSAL').toISOString(), '2027-01-31T03:00:00.000Z')
        const filters = parseFinanceiroFilters({ query: { inicio: '2026-12-07', fim: '2026-12-07' } } as unknown as Request)
        assert.equal(filters.inicio?.toISOString(), '2026-12-07T03:00:00.000Z')
        assert.equal(filters.fim?.toISOString(), '2026-12-08T02:59:59.999Z')
        const parcela = { pago: false, vencimento: '2026-12-07' }
        const night = new Date('2026-12-08T02:30:00Z')
        assert.equal(getParcelaStatus(parcela, night), 'PENDENTE')
        assert.equal(resolveLancamentoStatusFromParcelas([parcela], night), 'PENDENTE')
        assert.equal(getParcelaStatus(parcela, new Date('2026-12-08T03:00:00Z')), 'ATRASADO')
        const previousMonth = resolvePeriodoAnterior(startOfMonth('2026-12-07'), endOfMonth('2026-12-07'))
        assert.equal(previousMonth.inicio.toISOString(), '2026-11-01T03:00:00.000Z')
        assert.equal(previousMonth.fim.toISOString(), '2026-12-01T02:59:59.999Z')
      } finally {
        if (previous === undefined) delete process.env.TZ
        else process.env.TZ = previous
      }
    })
  })
}

it('grava cabeçalho, entrada, vencimento e pagamento no mesmo dia de Brasília', async (t) => {
  const previous = process.env.TZ
  process.env.TZ = 'UTC'
  t.after(() => {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  })
  const writes: any[] = []
  const db: any = {
    contasFinanceiro: { findFirst: async () => ({ id: 9 }) },
    parametrosConta: { findUnique: async () => null },
    lancamentoFinanceiro: { create: async ({ data }: any) => { writes.push(data); return { id: 1, ...data } } },
    parcelaFinanceiro: {
      create: async ({ data }: any) => { writes.push(data); return data },
      createMany: async ({ data }: any) => { writes.push(...data); return { count: data.length } },
    },
  }
  await criarLancamentoFinanceiro(db, 1, {
    descricao: 'Lançamento noturno', valorTotal: 100, valorEntrada: 20,
    dataEntrada: '2026-12-08T02:30:00Z', dataLancamento: '2026-12-08T02:30:00Z',
    tipo: 'RECEITA', formaPagamento: 'PIX', categoriaId: 2, contasFinanceiroId: 9,
    lancamentoEfetivado: true,
  }, { skipNotification: true })
  for (const row of writes) {
    for (const key of ['dataLancamento', 'dataEntrada', 'vencimento', 'dataPagamento']) {
      if (row[key]) assert.equal(row[key].toISOString(), '2026-12-07T03:00:00.000Z')
    }
  }
  assert.equal(writes.length, 3)
})

it('Modo Fácil aceita dias civis e mantém compatibilidade com ISO, rejeitando datas inválidas', () => {
  for (const value of ['2026-12-07', '2026-12-08T02:30:00Z', '2026-12-07T23:30:00-03:00']) {
    assert.equal(financialDateSchema.safeParse(value).success, true)
    assert.equal(lancamentoBasicoSchema.safeParse({ descricao: 'Noturno', dataLancamento: value, categoriaId: 2, contasFinanceiroId: 9, clienteId: null, formaPagamento: 'PIX' }).success, true)
  }
  assert.equal(financialDateSchema.safeParse('2026-02-30').success, false)
  assert.equal(Number.isNaN(startOfDay(undefined as any).getTime()), true)
})

it('políticas usam hoje em Brasília mesmo depois da virada UTC', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-08T02:30:00Z') })
  const db: any = { parametrosConta: { findUnique: async () => ({ permitirLancamentoRetroativo: false, permitirEfetivacaoFutura: false }) } }
  await assertLancamentoDateAllowed(1, '2026-12-07', db)
  await assertFutureSettlementAllowed(1, ['2026-12-07'], db)
  await assert.rejects(assertLancamentoDateAllowed(1, '2026-12-06', db), /retroativa/)
  await assert.rejects(assertFutureSettlementAllowed(1, ['2026-12-08'], db), /futura/)
})
