import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { Request, Response } from 'express'
import { PrismaClient } from '../generated/client'

// Executa os serviços e controllers reais num banco descartável. Copia apenas
// a estrutura das tabelas necessárias, sem copiar dados do banco configurado.
async function main() {
  assert.equal(process.env.DEMONSTRATIVO_QA_IGNORADOS, '1', 'Opt-in: DEMONSTRATIVO_QA_IGNORADOS=1')
  const originalUrl = process.env.DATABASE_URL!
  const databaseName = `codex_dre_qa_${randomUUID().replace(/-/g, '')}`
  assert.match(databaseName, /^codex_dre_qa_[a-f0-9]{32}$/)
  const source = new URL(originalUrl)
  const sourceName = decodeURIComponent(source.pathname.slice(1))
  const quote = (name: string) => `\`${name.replace(/`/g, '``')}\``
  const qaUrl = new URL(originalUrl)
  qaUrl.pathname = `/${databaseName}`
  const control = new PrismaClient({ datasourceUrl: originalUrl })
  let created = false
  let db: PrismaClient | undefined
  try {
    await control.$executeRawUnsafe(`CREATE DATABASE ${quote(databaseName)}`)
    created = true
    for (const table of ['Contas', 'ContasFinanceiro', 'CategoriaFinanceiro', 'ClientesFornecedores', 'LancamentoFinanceiro', 'ParcelaFinanceiro']) {
      await control.$executeRawUnsafe(`CREATE TABLE ${quote(databaseName)}.${quote(table)} LIKE ${quote(sourceName)}.${quote(table)}`)
    }
    process.env.DATABASE_URL = qaUrl.href
    db = (await import('../app/utils/prisma')).prisma
    const { montarDemonstrativo } = await import('../app/services/financeiro/demonstrativoService')
    const { getDemonstrativoCsv, getDemonstrativoFinanceiro } = await import('../app/controllers/financeiro/demonstrativo')
    const { getDRELancamentos } = await import('../app/controllers/financeiro/relatorios')
    const { startOfDay, endOfDay } = await import('../app/helpers/financialDate')
    const tenant = await db.contas.create({ data: { nome: databaseName, email: `${databaseName}@example.invalid`, asaasCustomerId: databaseName, status: 'INATIVO', valor: 0, data: new Date() } })
    const contaId = tenant.id
    const ativa = await db.contasFinanceiro.create({ data: { contaId, nome: 'Ativa QA' } })
    const ignorada = await db.contasFinanceiro.create({ data: { contaId, nome: 'IGNOR_CONTA', ignorarNosCalculos: true } })
    const cliente = await db.clientesFornecedores.create({ data: { contaId, nome: 'Cliente QA' } })
    const categorias = new Map<string, number>()
    const rows = new Map<string, number[]>()
    type Spec = { name: string; valor: number; tipo?: 'RECEITA' | 'DESPESA'; parent?: number | null; part?: number | null; ignoredEntry?: boolean; ignoredPart?: boolean; pago?: boolean; origem?: 'CAIXINHA' | 'CARTAO' }
    const accepted: Spec[] = [
      { name: 'Normal', valor: 100 },
      { name: 'Normal', valor: 40, tipo: 'DESPESA' },
      { name: 'Conta efetiva ativa', valor: 20, parent: ignorada.id, part: ativa.id },
      { name: 'Sem conta', valor: 5, parent: null, part: null },
      { name: 'Conta no lançamento', valor: 7, part: null },
      { name: 'Pendente', valor: 30, pago: false },
    ]
    const excluded: Spec[] = [
      { name: 'IGNOR_LANCAMENTO', valor: 1000, ignoredEntry: true },
      { name: 'IGNOR_PARCELA', valor: 2000, ignoredPart: true },
      { name: 'IGNOR_CONTA_EXPLICITA', valor: 4000, parent: ignorada.id, part: ignorada.id },
      { name: 'IGNOR_CONTA_HERDADA', valor: 8000, parent: ignorada.id, part: null },
      { name: 'IGNOR_CONTA_SOBRESCRITA', valor: 16000, part: ignorada.id },
      { name: 'IGNOR_LANCAMENTO_CONTA_ATIVA', valor: 32000, parent: ignorada.id, part: ativa.id, ignoredEntry: true },
      { name: 'IGNOR_CAIXINHA', valor: 64000, origem: 'CAIXINHA' },
      { name: 'IGNOR_CARTAO_LEGADO', valor: 128000, origem: 'CARTAO' },
    ]
    for (const [month, factor] of [['2026-12', 1], ['2026-11', 2], ['2026-10', 3]] as const) {
      const day = startOfDay(`${month}-15`)
      for (const spec of [...accepted, ...excluded.flatMap(s => [{ ...s, tipo: 'RECEITA' as const }, { ...s, tipo: 'DESPESA' as const }])]) {
        if (!categorias.has(spec.name)) categorias.set(spec.name, (await db.categoriaFinanceiro.create({ data: { contaId, nome: spec.name } })).id)
        const row = await db.lancamentoFinanceiro.create({ data: {
          contaId, Uid: randomUUID(), descricao: spec.name, categoriaId: categorias.get(spec.name)!, clienteId: cliente.id,
          tipo: spec.tipo ?? 'RECEITA', formaPagamento: 'PIX', status: spec.pago === false ? 'PENDENTE' : 'PAGO',
          origemSistema: spec.origem ?? 'MANUAL', ignorado: spec.ignoredEntry ?? false,
          contasFinanceiroId: spec.parent === undefined ? ativa.id : spec.parent,
          dataLancamento: day, valorTotal: spec.valor * factor,
          parcelas: { create: { Uid: randomUUID(), numero: 1, valor: spec.valor * factor, vencimento: day,
            pago: spec.pago !== false, valorPago: spec.pago === false ? null : spec.valor * factor,
            dataPagamento: spec.pago === false ? null : day, ignorado: spec.ignoredPart ?? false,
            contaFinanceira: spec.part === undefined ? ativa.id : spec.part,
          } },
        } })
        rows.set(spec.name, [...(rows.get(spec.name) ?? []), row.id])
      }
    }
    const filtro = { inicio: startOfDay('2026-12-01'), fim: endOfDay('2026-12-31'), mesesHistorico: 3 }
    for (const regime of ['CAIXA', 'COMPETENCIA'] as const) {
      const receitas = regime === 'CAIXA' ? 132 : 162
      const result = await montarDemonstrativo(contaId, { ...filtro, regime })
      assert.equal(Number(result.resumo.receitas), receitas)
      assert.equal(Number(result.resumo.despesas), 40)
      assert.equal(Number(result.resumo.resultado), receitas - 40)
      assert.equal(Number(result.resumo.anterior.receitas), receitas * 2)
      assert.equal(Number(result.resumo.anterior.despesas), 80)
      assert.equal(result.resumo.totalLancamentos, regime === 'CAIXA' ? 5 : 6)
      assert.ok(!JSON.stringify(result.grupos).includes('IGNOR_'))
      for (const [index, month] of ['2026-12', '2026-11', '2026-10'].entries()) {
        const ponto = result.mensal.find(m => m.mes === month)!
        assert.ok(ponto)
        assert.equal(Number(ponto.receitas), receitas * (index + 1))
        assert.equal(Number(ponto.despesas), 40 * (index + 1))
      }
      const contaAtiva = await montarDemonstrativo(contaId, { ...filtro, regime, contaFinanceiraId: ativa.id })
      assert.equal(Number(contaAtiva.resumo.receitas), receitas - 5)
      const contaIgnorada = await montarDemonstrativo(contaId, { ...filtro, regime, contaFinanceiraId: ignorada.id })
      assert.equal(contaIgnorada.resumo.totalLancamentos, 0, 'Selecionar uma conta ignorada não deve reincluí-la.')
      for (const name of ['IGNOR_LANCAMENTO', 'IGNOR_PARCELA', 'IGNOR_CONTA_EXPLICITA']) {
        const recorte = await montarDemonstrativo(contaId, { ...filtro, regime, categoriaId: categorias.get(name), clienteId: cliente.id })
        assert.equal(recorte.resumo.totalLancamentos, 0, name)
      }
      const combinado = await montarDemonstrativo(contaId, { ...filtro, regime, contaFinanceiraId: ativa.id, categoriaId: categorias.get('Normal'), clienteId: cliente.id })
      assert.equal(Number(combinado.resumo.receitas), 100)
      assert.equal(Number(combinado.resumo.despesas), 40)
    }
    // A reativação precisa ter efeito imediato sem reintroduzir parcelas ou lançamentos ignorados.
    await db.contasFinanceiro.update({ where: { id: ignorada.id }, data: { ignorarNosCalculos: false } })
    const reativado = await montarDemonstrativo(contaId, { ...filtro, regime: 'CAIXA' })
    assert.equal(Number(reativado.resumo.receitas), 132 + 28000)
    assert.equal(Number(reativado.resumo.despesas), 40 + 28000)
    await db.contasFinanceiro.update({ where: { id: ignorada.id }, data: { ignorarNosCalculos: true } })
    for (const [name, valor] of [['IGNOR_LANCAMENTO', 1000], ['IGNOR_PARCELA', 2000]] as const) {
      const ids = rows.get(name)!
      if (name === 'IGNOR_LANCAMENTO') await db.lancamentoFinanceiro.updateMany({ where: { id: { in: ids } }, data: { ignorado: false } })
      else await db.parcelaFinanceiro.updateMany({ where: { lancamentoId: { in: ids } }, data: { ignorado: false } })
      const result = await montarDemonstrativo(contaId, { ...filtro, regime: 'CAIXA' })
      assert.equal(Number(result.resumo.receitas), 132 + valor)
      assert.equal(Number(result.resumo.despesas), 40 + valor)
      if (name === 'IGNOR_LANCAMENTO') await db.lancamentoFinanceiro.updateMany({ where: { id: { in: ids } }, data: { ignorado: true } })
      else await db.parcelaFinanceiro.updateMany({ where: { lancamentoId: { in: ids } }, data: { ignorado: true } })
    }
    async function call(controller: (r: Request, s: Response) => Promise<any>, regime: string) {
      let body: any
      let status = 200
      const req = { customData: { contaId }, query: { inicio: '2026-12-01', fim: '2026-12-31', regime, mesesHistorico: '3' } } as unknown as Request
      const res = { status(n: number) { status = n; return this }, json(v: unknown) { body = v }, send(v: unknown) { body = v }, setHeader() { return this } } as unknown as Response
      await controller(req, res)
      assert.equal(status, 200)
      return body
    }
    for (const regime of ['CAIXA', 'COMPETENCIA']) {
      const json = await call(getDemonstrativoFinanceiro, regime)
      assert.equal(Number(json.data.resumo.receitas), regime === 'CAIXA' ? 132 : 162)
      assert.ok(!JSON.stringify(json.data.grupos).includes('IGNOR_'))
      const csv = await call(getDemonstrativoCsv, regime)
      assert.equal(typeof csv, 'string')
      assert.ok(!csv.includes('IGNOR_'))
      assert.ok(csv.includes('Normal'))
    }
    const legado = await call(getDRELancamentos, 'COMPETENCIA')
    assert.equal(Number(legado.totalReceitas), 162)
    assert.equal(Number(legado.totalDespesas), 40)
    assert.ok(!JSON.stringify(legado).includes('IGNOR_'))
    console.log(JSON.stringify({ syntheticOnly: true, lancamentosIgnoradosExcluidos: true, parcelasIgnoradasExcluidas: true, contasIgnoradasExcluidas: true, contaEfetivaDaParcela: true, regimesCaixaECompetencia: true, categoriasComparativoEGraficos: true, filtrosCombinados: true, reativacao: true, jsonCsvEDreLegado: true }))
  } finally {
    await db?.$disconnect()
    if (created) await control.$executeRawUnsafe(`DROP DATABASE ${quote(databaseName)}`)
    await control.$disconnect()
    console.log(JSON.stringify({ disposableDatabaseRemoved: created }))
  }
}
main().then(() => process.exit(0), error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
