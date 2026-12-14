import 'dotenv/config'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'
import Decimal from 'decimal.js'
import { PrismaClient } from '../generated/client'

// O banco configurado é usado apenas para criar/remover um banco descartável.
// Schema, migration e serviços são executados exclusivamente nesse banco de QA.
async function main() {
  assert.equal(process.env.CAIXINHA_QA, '1', 'Opt-in: CAIXINHA_QA=1')
  const originalUrl = process.env.DATABASE_URL!
  const databaseName = `codex_caixinha_qa_${randomUUID().replace(/-/g, '')}`
  assert.match(databaseName, /^codex_caixinha_qa_[a-f0-9]{32}$/)
  const qaUrl = new URL(originalUrl)
  qaUrl.pathname = `/${databaseName}`
  const control = new PrismaClient({ datasourceUrl: originalUrl })
  const work = mkdtempSync(resolve(tmpdir(), 'caixinha-migration-qa-'))
  let created = false
  let db: PrismaClient | undefined
  let sharedDb: PrismaClient | undefined
  try {
    await control.$executeRawUnsafe(`CREATE DATABASE \`${databaseName}\``)
    created = true
    const schema = readFileSync(resolve('prisma/schema.prisma'), 'utf8')
    const start = schema.indexOf('model CaixinhaMovimento {')
    const old = schema.slice(0, start) + schema.slice(start).replace('lancamentoId       Int?', 'lancamentoId       Int').replace('lancamento         LancamentoFinanceiro?', 'lancamento         LancamentoFinanceiro')
    const schemaPath = resolve(work, 'before.prisma')
    writeFileSync(schemaPath, old)
    await new Promise<void>((resolveRun, reject) => {
      const child = spawn(process.execPath, [resolve('node_modules/prisma/build/index.js'), 'db', 'push', '--schema', schemaPath, '--skip-generate'], { env: { ...process.env, DATABASE_URL: qaUrl.href }, stdio: ['ignore', 'pipe', 'pipe'] })
      let output = ''
      child.stdout.on('data', b => { output += b })
      child.stderr.on('data', b => { output += b })
      child.on('error', reject)
      child.on('exit', code => code === 0 ? resolveRun() : reject(Error(`Schema de QA: ${output.split(originalUrl).join('[database]').split(qaUrl.href).join('[qa-database]')}`)))
    })
    process.env.DATABASE_URL = qaUrl.href
    const { PlanejamentoFinanceiroService, criarMovimentacaoPlanejamento } = await import('../app/services/financeiro/planejamentoService')
    const { caixinhaSchema, movimentoCaixinhaSchema } = await import('../app/services/financeiro/planejamentoSchemas')
    const { montarDemonstrativo } = await import('../app/services/financeiro/demonstrativoService')
    const { calcularSaldosAtuaisContas } = await import('../app/services/financeiro/saldoContaFinanceiraService')
    const { financialDateKey, startOfDay, endOfDay } = await import('../app/helpers/financialDate')
    sharedDb = (await import('../app/utils/prisma')).prisma
    db = new PrismaClient({ datasourceUrl: qaUrl.href })
    const service = new PlanejamentoFinanceiroService(db)
    const data = financialDateKey(new Date())
    const dia = startOfDay(data)
    const tenant = await db.contas.create({ data: { nome: databaseName, email: `${databaseName}@example.invalid`, asaasCustomerId: databaseName, status: 'INATIVO', valor: 0, data: dia } })
    const contaId = tenant.id
    const banco = await db.contasFinanceiro.create({ data: { contaId, nome: 'Nubank QA', saldoInicial: 1000 } })
    const categoria = await db.categoriaFinanceiro.create({ data: { contaId, nome: 'Categoria QA' } })
    const box = await service.salvarCaixinha(contaId, caixinhaSchema.parse({ nome: 'Reserva QA', contaSaidaId: banco.id }))
    const legacy = await db.$transaction(tx => criarMovimentacaoPlanejamento(tx, contaId, banco.id, 'DESPESA', new Decimal(10), dia, 'Fixture legado', 'CAIXINHA', categoria.id))
    const legacyMove = await db.caixinhaMovimento.create({ data: { caixinhaId: box.id, contaId, usuarioId: 1, tipo: 'DEPOSITO', valor: 10, data: dia, chaveOperacao: randomUUID(), contaFinanceiraId: banco.id, lancamentoId: legacy.id } })
    await db.caixinha.update({ where: { id: box.id }, data: { saldo: 10 } })
    const migration = readFileSync(resolve('prisma/migrations/20261214120000_caixinha_movimento_sem_lancamento/migration.sql'), 'utf8')
    await db.$executeRawUnsafe(migration)
    assert.deepEqual(await db.caixinhaMovimento.findUniqueOrThrow({ where: { id: legacyMove.id } }), legacyMove)
    const move = (tipo: 'SAQUE' | 'DEPOSITO', valor: number, contaFinanceiraId: number | null = null) => movimentoCaixinhaSchema.parse({ tipo, valor, contaFinanceiraId, data, chaveOperacao: randomUUID() })
    const saldo = async () => (await db!.caixinha.findUniqueOrThrow({ where: { id: box.id } })).saldo.toNumber()
    const count = () => db!.lancamentoFinanceiro.count({ where: { contaId } })
    const direct = await service.movimentar(contaId, 1, box.id, move('DEPOSITO', 200))
    await service.movimentar(contaId, 1, box.id, move('SAQUE', 10))
    assert.equal(direct.lancamentoId, null)
    assert.equal(await saldo(), 200)
    assert.equal(await count(), 1, 'Somente a fixture legada deve existir após movimentos diretos.')
    const saque = move('SAQUE', 200, banco.id)
    const saqueResult = await service.movimentar(contaId, 1, box.id, saque)
    await service.movimentar(contaId, 1, box.id, saque)
    assert.equal(await saldo(), 0)
    assert.equal(await count(), 2)
    const entrada = await db.lancamentoFinanceiro.findUniqueOrThrow({ where: { id: saqueResult.lancamentoId! }, include: { parcelas: true } })
    assert.equal(entrada.tipo, 'RECEITA')
    assert.equal(entrada.contasFinanceiroId, banco.id)
    assert.equal(entrada.valorTotal.toNumber(), 200)
    assert.equal(entrada.parcelas[0].pago, true)
    await service.movimentar(contaId, 1, box.id, move('DEPOSITO', 75, banco.id))
    assert.equal(await saldo(), 75)
    assert.equal(await count(), 3)
    assert.equal(await db.lancamentoFinanceiro.count({ where: { contasFinanceiroId: box.contaReservaId } }), 0)
    assert.equal((await calcularSaldosAtuaisContas(contaId, [banco.id], endOfDay(dia))).get(banco.id)?.variacao, 115)
    for (const regime of ['CAIXA', 'COMPETENCIA'] as const) {
      const dre = await montarDemonstrativo(contaId, { inicio: dia, fim: endOfDay(dia), regime })
      assert.equal(Number(dre.resumo.receitas), 0)
      assert.equal(Number(dre.resumo.despesas), 0)
    }
    await assert.rejects(service.movimentar(contaId, 1, box.id, move('SAQUE', 76, banco.id)), /Saldo insuficiente/)
    assert.equal(await saldo(), 75)
    assert.equal(await count(), 3)
    const results = await Promise.allSettled([service.movimentar(contaId, 1, box.id, move('SAQUE', 50, banco.id)), service.movimentar(contaId, 1, box.id, move('SAQUE', 50, banco.id))])
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
    assert.equal(await saldo(), 25)
    assert.equal(await count(), 4)
    assert.ok((await service.movimentos(contaId, box.id)).items.every(m => m.data === data))
    const manual = await db.lancamentoFinanceiro.create({ data: { contaId, Uid: randomUUID(), descricao: 'Despesa operacional QA', tipo: 'DESPESA', valorTotal: 20, valorBruto: 20, formaPagamento: 'PIX', status: 'PAGO', contasFinanceiroId: banco.id, categoriaId: categoria.id, dataLancamento: dia, parcelas: { create: { Uid: randomUUID(), numero: 1, valor: 20, vencimento: dia, pago: true, valorPago: 20, dataPagamento: dia, contaFinanceira: banco.id } } } })
    assert.ok(manual.id)
    for (const regime of ['CAIXA', 'COMPETENCIA'] as const) {
      const dre = await montarDemonstrativo(contaId, { inicio: dia, fim: endOfDay(dia), regime })
      assert.equal(Number(dre.resumo.receitas), 0)
      assert.equal(Number(dre.resumo.despesas), 20, 'A despesa operacional continua no DRE.')
    }
    console.log(JSON.stringify({ syntheticOnly: true, migrationPreservaHistorico: true, diretosSemLancamentos: true, saqueNubank200: true, depositoSomenteSaida: true, idempotencia: true, saldoInsuficienteBloqueado: true, concorrencia: true, dreCaixaECompetenciaSemCaixinha: true }))
  } finally {
    await db?.$disconnect()
    await sharedDb?.$disconnect()
    if (created) await control.$executeRawUnsafe(`DROP DATABASE \`${databaseName}\``)
    await control.$disconnect()
    rmSync(work, { recursive: true, force: true })
    console.log(JSON.stringify({ disposableDatabaseRemoved: created }))
  }
}
main().then(() => process.exit(0), error => { console.error(error instanceof Error ? error.message : error); process.exit(1) })
