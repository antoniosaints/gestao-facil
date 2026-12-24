import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Request } from 'express'
import type { Prisma } from '../generated'
import { isDerivedListingSort, rankedLancamentoPageIds } from '../app/services/financeiro/lancamentoListingSort'
import { prisma } from '../app/utils/prisma'
import { startOfDay } from '../app/helpers/financialDate'
import { buildLancamentoOrderBy, buildLancamentoWhere } from '../app/controllers/financeiro/tableFilters'
import { applyTotalParcelasFilter, parseFinanceiroFilters } from '../app/controllers/financeiro/queryFilters'

// Dados sintéticos numa transação revertida inclusive no sucesso.
async function main() {
  assert.equal(process.env.FINANCEIRO_QA_FILTROS, '1', 'Opt-in: FINANCEIRO_QA_FILTROS=1')
  const rollback = new Error('ROLLBACK_QA_SUCCESS')
  const tag = `filtros-qa-${randomUUID()}`
  let contaId: number | undefined
  let assertions = 0
  try {
    await prisma.$transaction(async tx => {
      const tenant = await tx.contas.create({ data: { nome: tag, email: `${tag}@example.invalid`, asaasCustomerId: tag, status: 'INATIVO', valor: 0, data: new Date() } })
      contaId = tenant.id
      const conta = await tx.contasFinanceiro.create({ data: { contaId, nome: 'Banco QA' } })
      const outraConta = await tx.contasFinanceiro.create({ data: { contaId, nome: 'Outro banco QA' } })
      const categoria = await tx.categoriaFinanceiro.create({ data: { contaId, nome: 'Categoria QA' } })
      const outraCategoria = await tx.categoriaFinanceiro.create({ data: { contaId, nome: 'Outra categoria QA' } })
      const cliente = await tx.clientesFornecedores.create({ data: { contaId, nome: 'Cliente QA', tipo: 'CLIENTE' } })
      const now = new Date('2026-12-14T12:00:00-03:00')
      const future = startOfDay('2026-12-15')
      const overdue = startOfDay('2026-12-13')
      const today = startOfDay('2026-12-14')
      const ids: Record<string, number> = {}
      async function create(name: string, parts: { pago: boolean; vencimento?: Date; numero?: number; ignorado?: boolean; contaFinanceira?: number; dataPagamento?: Date; valor?: number }[], extra: Partial<Prisma.LancamentoFinanceiroUncheckedCreateInput> = {}) {
        const row = await tx.lancamentoFinanceiro.create({ data: {
          contaId: tenant.id, descricao: name, Uid: name, categoriaId: categoria.id,
          tipo: 'RECEITA', formaPagamento: 'PIX', status: 'PAGO', // Propositalmente desatualizado.
          contasFinanceiroId: conta.id, dataLancamento: today, recorrente: parts.length > 1,
          ...extra,
          parcelas: { create: parts.map((part, index) => ({ numero: index + 1, valor: 50, vencimento: future, ...part })) },
        } })
        ids[name] = row.id
      }
      await create('futuro', [{ pago: false }], { origemSistema: 'ASSINATURA_PAGAR' })
      await create('vencido', [{ pago: false, vencimento: overdue }], { tipo: 'DESPESA' })
      await create('parcial', [{ pago: true }, { pago: false }], { clienteId: cliente.id })
      await create('parcialVencido', [{ pago: true, numero: 0 }, { pago: false, vencimento: overdue }], { categoriaId: outraCategoria.id })
      await create('pago', [{ pago: true }])
      await create('venceHoje', [{ pago: false, vencimento: today }])
      await create('ignorado', [{ pago: false, ignorado: true }], { ignorado: true })
      await create('contaParcela', [{ pago: false, contaFinanceira: outraConta.id }])
      await create('recorrente', [{ pago: false }], { recorrencia: { create: { contaId: tenant.id, valorParcela: 50, frequencia: 'MENSAL', dataInicio: today } } })

      async function check(query: Record<string, string>, expected: string[]) {
        const filters = parseFinanceiroFilters({ query } as unknown as Request)
        const where = await applyTotalParcelasFilter(buildLancamentoWhere(tenant.id, filters, undefined, now), tenant.id, filters, tx)
        const rows = await tx.lancamentoFinanceiro.findMany({ where, orderBy: { id: 'asc' } })
        assert.deepEqual(rows.map(row => row.id).sort((a,b) => a-b), expected.map(name => ids[name]).sort((a,b) => a-b), JSON.stringify(query))
        assert.equal(await tx.lancamentoFinanceiro.count({ where }), expected.length)
        assertions++
      }
      const all = Object.keys(ids)
      const pendentes = all.filter(name => name !== 'pago')
      await check({}, all)
      await check({ status: 'PENDENTE' }, pendentes)
      await check({ status: 'ATRASADO' }, ['vencido', 'parcialVencido'])
      await check({ status: 'PARCIAL' }, ['parcial', 'parcialVencido'])
      await check({ status: 'PAGO' }, ['pago'])
      await check({ tipo: 'DESPESA', status: 'PENDENTE' }, ['vencido'])
      await check({ modalidade: 'PARCELADOS', status: 'PENDENTE' }, ['parcial', 'parcialVencido'])
      await check({ modalidade: 'RECORRENTES', status: 'PENDENTE' }, ['recorrente'])
      await check({ ignorado: 'COM_PARCELA_IGNORADA', status: 'PENDENTE' }, ['ignorado'])
      await check({ ignorado: 'SEM_PARCELA_IGNORADA', status: 'PENDENTE' }, pendentes.filter(name => name !== 'ignorado'))
      await check({ contaFinanceiraId: String(outraConta.id), status: 'PENDENTE' }, ['contaParcela'])
      await check({ contaFinanceiraId: String(conta.id), status: 'PENDENTE' }, pendentes.filter(name => name !== 'contaParcela'))
      await check({ clienteId: String(cliente.id), status: 'PENDENTE' }, ['parcial'])
      await check({ categoriaId: String(outraCategoria.id), status: 'PENDENTE' }, ['parcialVencido'])
      await check({ inicio: '2026-12-14', fim: '2026-12-14' }, all)
      await check({ inicio: '2026-12-15' }, [])
      await check({ fim: '2026-12-13' }, [])
      await check({ valorMinimo: '100,00', valorMaximo: '100,00', status: 'PENDENTE' }, ['parcial', 'parcialVencido'])
      await check({ valorMaximo: '0,00' }, [])
      await check({ search: 'parcial', status: 'PENDENTE' }, ['parcial', 'parcialVencido'])
      await check({ search: 'Cliente QA' }, ['parcial'])
      await check({ origem: 'ASSINATURA_PAGAR' }, ['futuro'])
      // Valores denormalizados divergentes e datas distintas exercitam a mesma regra visível da tabela.
      await create('pagoAnterior', [{ pago: true, vencimento: overdue, dataPagamento: overdue, valor: 25 }])
      await create('pagoPosterior', [{ pago: true, vencimento: future, dataPagamento: future, valor: 70 }])
      await tx.categoriaFinanceiro.update({ where: { id: categoria.id }, data: { nome: 'Zeta QA' } })
      await tx.categoriaFinanceiro.update({ where: { id: outraCategoria.id }, data: { nome: 'Alfa QA' } })
      for (const [index, id] of Object.values(ids).entries()) {
        await tx.lancamentoFinanceiro.update({ where: { id }, data: { status: (['ATRASADO', 'PARCIAL', 'PAGO', 'PENDENTE'] as const)[index % 4] } })
      }
      const source = await tx.lancamentoFinanceiro.findMany({ where: { contaId: tenant.id }, include: { parcelas: true, categoria: true } })
      function value(row: typeof source[number], field: string): number | string | null {
        if (field === 'categoriaId') return row.categoria.nome
        if (field === 'valorTotal') return row.parcelas.reduce((sum, p) => sum + Number(p.valor), 0)
        if (field === 'vencimento' || field === 'quitacao') {
          const schedule = row.parcelas.filter(p => p.numero !== 0)
          const open = schedule.filter(p => !p.pago)
          if (field === 'vencimento') {
            const dates = (open.length ? open : schedule).map(p => p.vencimento.getTime())
            return dates.length ? (open.length ? Math.min(...dates) : Math.max(...dates)) : null
          }
          if (open.length || !schedule.length) return null
          const last = [...schedule].sort((a,b) => b.vencimento.getTime() - a.vencimento.getTime() || b.numero - a.numero)[0]
          return last.dataPagamento?.getTime() ?? null
        }
        const v = row[field as keyof typeof row]
        return v instanceof Date ? v.getTime() : v as number | string
      }
      for (const field of ['id', 'dataLancamento', 'status', 'tipo', 'descricao', 'categoriaId', 'valorTotal', 'createdAt', 'Uid', 'vencimento', 'quitacao']) {
        for (const direction of ['asc', 'desc'] as const) {
          const filters = parseFinanceiroFilters({ query: {} } as unknown as Request)
          const where = buildLancamentoWhere(tenant.id, filters)
          const sign = direction === 'desc' ? -1 : 1
          const expected = [...source].sort((a,b) => {
            const av = value(a, field), bv = value(b, field)
            if (av == null || bv == null) return av == null && bv == null ? sign * (a.id-b.id) : av == null ? 1 : -1
            return sign * ((typeof av === 'string' ? av.localeCompare(String(bv), 'pt-BR') : av - Number(bv)) || a.id-b.id)
          }).map(row => row.id)
          const paged: number[] = []
          for (let page = 1; paged.length < expected.length; page++) {
            const rows = isDerivedListingSort(field)
              ? await rankedLancamentoPageIds(tenant.id, where, { field, order: direction, page, pageSize: 3 }, tx)
              : (await tx.lancamentoFinanceiro.findMany({ where, orderBy: buildLancamentoOrderBy(field, direction), skip: (page-1)*3, take: 3, select: { id: true } })).map(row => row.id)
            assert.ok(rows.length, `pagina vazia: ${field} ${direction}`)
            paged.push(...rows)
          }
          assert.deepEqual(paged, expected, `${field} ${direction}`)
          assert.equal(new Set(paged).size, source.length)
          assertions++
        }
      }
      throw rollback
    }, { timeout: 60000, maxWait: 5000 })
  } catch (error) {
    if (error !== rollback) throw error
  } finally {
    if (contaId) assert.equal(await prisma.contas.count({ where: { id: contaId } }), 0, 'QA deve ser revertida')
    await prisma.$disconnect()
  }
  console.log(JSON.stringify({ assertions, syntheticOnly: true, rollbackComplete: true }))
}
main().then(() => process.exit(0), error => { console.error(error.message); process.exit(1) })
