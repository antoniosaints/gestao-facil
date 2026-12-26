import assert from 'node:assert/strict'
import test from 'node:test'
import type { Request } from 'express'
import { buildLancamentoWhere } from './tableFilters'
import { parseFinanceiroFilters } from './queryFilters'

const filters = (query: Record<string, string>) => parseFinanceiroFilters({ query } as unknown as Request)

const queries: Record<string, string>[] = [
  {}, { modalidade: 'PARCELADOS' }, { modalidade: 'RECORRENTES' },
  { status: 'PARCIAL' }, { status: 'PAGO' }, { status: 'PENDENTE' },
]
for (const query of queries) {
  test(`período seleciona qualquer parcela pelo vencimento: ${JSON.stringify(query)}`, () => {
    const where = buildLancamentoWhere(41, filters({ ...query, inicio: '2026-12-01', fim: '2026-12-31' }))
    assert.equal(where.contaId, 41)
    assert.equal(where.dataLancamento, undefined)
    const conditions = Array.isArray(where.AND) ? where.AND : [where.AND]
    assert.ok(conditions.some(condition => JSON.stringify(condition) === JSON.stringify({
      parcelas: { some: { vencimento: { gte: new Date('2026-12-01T03:00:00Z'), lte: new Date('2027-01-01T02:59:59.999Z') } } },
    })))
  })
}

test('intervalos abertos usam vencimento e todo o período dispensa condição de data', () => {
  assert.deepEqual(buildLancamentoWhere(41, filters({ inicio: '2026-12-01' })), {
    contaId: 41, AND: [{ parcelas: { some: { vencimento: { gte: new Date('2026-12-01T03:00:00Z') } } } }],
  })
  assert.deepEqual(buildLancamentoWhere(41, filters({ fim: '2026-12-31' })), {
    contaId: 41, AND: [{ parcelas: { some: { vencimento: { lte: new Date('2027-01-01T02:59:59.999Z') } } } }],
  })
  assert.deepEqual(buildLancamentoWhere(41, filters({})), { contaId: 41 })
})

for (const timezone of ['UTC', 'America/Sao_Paulo', 'America/Los_Angeles', 'Asia/Tokyo']) {
  test(`limites de mês preservam os milissegundos de Brasília com servidor em ${timezone}`, t => {
    const previous = process.env.TZ
    process.env.TZ = timezone
    t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous })
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-01-01T02:59:59.999Z') })
    const period = parseFinanceiroFilters({ query: {} } as Request, { defaultRange: 'current-month' })
    assert.equal(period.inicio?.toISOString(), '2026-12-01T03:00:00.000Z')
    assert.equal(period.fim?.toISOString(), '2027-01-01T02:59:59.999Z')
    t.mock.timers.tick(1)
    const next = parseFinanceiroFilters({ query: {} } as Request, { defaultRange: 'current-month' })
    assert.equal(next.inicio?.toISOString(), '2027-01-01T03:00:00.000Z')
    assert.equal(next.fim?.toISOString(), '2027-02-01T02:59:59.999Z')
    const explicit = filters({ inicio: '2026-12-01T00:00:00-03:00', fim: '2027-01-01T02:59:59.999Z' })
    assert.equal(explicit.inicio?.toISOString(), period.inicio?.toISOString())
    assert.equal(explicit.fim?.toISOString(), period.fim?.toISOString())
  })
}
