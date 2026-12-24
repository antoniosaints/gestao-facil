import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import express from 'express'
import { prisma } from '../app/utils/prisma'
import { authenticateJWT } from '../app/middlewares/auth'
import { getCustomRequest } from '../app/helpers/getCustomRequest'
import { JwtUtil } from '../app/utils/jwt'
import { routerLancamentos } from '../app/routers/lancamentos/router'
import { select2Clientes } from '../app/controllers/clientes/hooks'
import { financialDateKey, startOfDay } from '../app/helpers/financialDate'

const tag = `financial-filters-ui-qa-${randomUUID()}`
const email = `${tag}@example.invalid`
const secret = randomBytes(24).toString('hex')
const output = resolve(__dirname, '../../output/financeiro-filtros-ui')
const controlFile = '/tmp/financial-filters-ui-qa-control.json'
let contaId: number | undefined, finishing = false
const app = express()
mkdirSync(output, { recursive: true })
const traffic: { path: string; status: number }[] = []
async function reference() {
  assert.ok(contaId)
  const rows = await prisma.lancamentoFinanceiro.findMany({ where: { contaId }, include: { parcelas: true, recorrencia: true }, orderBy: { id: 'asc' } })
  writeFileSync(resolve(output, 'reference.json'), JSON.stringify({ syntheticOnly: true, tag, rows }, null, 2))
}
async function cleanup() {
  if (!contaId) return
  const owner = await prisma.contas.findUniqueOrThrow({ where: { id: contaId } })
  assert.equal(owner.nome, tag)
  assert.equal(owner.email, email)
  const where = { contaId }
  await prisma.$transaction(async tx => {
    await tx.lancamentoRecorrencia.deleteMany({ where })
    await tx.lancamentoFinanceiro.deleteMany({ where })
    await tx.clientesFornecedores.deleteMany({ where })
    await tx.categoriaFinanceiro.deleteMany({ where })
    await tx.contasFinanceiro.deleteMany({ where })
    await tx.parametrosConta.deleteMany({ where })
    await tx.usuarios.deleteMany({ where })
    await tx.contas.delete({ where: { id: contaId } })
  }, { timeout: 30000 })
  assert.equal(await prisma.contas.count({ where: { id: contaId } }), 0)
}
async function finish() {
  if (finishing) return
  finishing = true
  try {
    await reference()
    await cleanup()
    writeFileSync(resolve(output, 'cleanup.json'), JSON.stringify({ syntheticOnly: true, tag, contaId, cleanupComplete: true, traffic }, null, 2))
    try { unlinkSync(controlFile) } catch {}
    await prisma.$disconnect()
    console.log('FINANCIAL_FILTERS_UI_QA_CLEANUP_COMPLETE')
    process.exit(0)
  } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1) }
}
async function main() {
  assert.equal(process.env.FINANCEIRO_QA_UI, '1', 'Opt-in: FINANCEIRO_QA_UI=1')
  const tenant = await prisma.contas.create({ data: { nome: tag, email, asaasCustomerId: tag, valor: 0, data: new Date(), vencimento: new Date('2099-12-31'), status: 'ATIVO' } })
  contaId = tenant.id
  writeFileSync(resolve(output, 'cleanup.json'), JSON.stringify({ syntheticOnly: true, tag, contaId, cleanupComplete: false }))
  await prisma.parametrosConta.create({ data: { contaId, whatsappNotificacoesAtivo: false, financeiroVencimentosNotificacoesAtivo: false, eventoVendaConcluida: false, eventoEstoqueBaixo: false, eventoProdutoAlterado: false, eventoSangria: false } })
  const user = await prisma.usuarios.create({ data: { contaId, nome: 'Operador QA Filtros', email, senha: '!DISABLED-QA-NO-LOGIN', permissao: 'admin', status: 'ATIVO', pushReceiver: false, emailReceiver: false } })
  const a = await prisma.contasFinanceiro.create({ data: { contaId, nome: 'Banco Alfa QA' } })
  const b = await prisma.contasFinanceiro.create({ data: { contaId, nome: 'Banco Beta QA' } })
  const catA = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: 'Operacional QA' } })
  const catB = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: 'Serviços QA' } })
  await prisma.categoriaFinanceiro.createMany({ data: Array.from({ length: 35 }, (_, index) => ({ contaId: contaId!, nome: `Categoria de teste ${String(index + 1).padStart(2, '0')} QA` })) })
  const clientA = await prisma.clientesFornecedores.create({ data: { contaId, nome: 'Cliente Alfa QA' } })
  const clientB = await prisma.clientesFornecedores.create({ data: { contaId, nome: 'Cliente Beta QA' } })
  const today = startOfDay(financialDateKey(new Date()))
  const month = financialDateKey(today).slice(0, 7)
  const current = startOfDay(`${month}-05`)
  const previous = new Date(current); previous.setUTCMonth(previous.getUTCMonth() - 1)
  const future = new Date(today.getTime() + 10 * 86400000)
  const past = new Date(today.getTime() - 10 * 86400000)
  for (let i = 1; i <= 48; i++) {
    const kind = i % 6
    const partial = kind === 3 || kind === 4
    const paid = kind === 0
    const overdue = kind === 2 || kind === 4
    const recurring = i % 8 === 0
    const parts = partial || i % 3 !== 0 ? 2 : 1
    const total = 100 + i * 10
    const bank = i % 4 < 2 ? a.id : b.id
    const num = String(i).padStart(2, '0')
    const label = paid ? 'pago' : partial ? overdue ? 'parcial vencido' : 'parcial futuro' : overdue ? 'pendente vencido' : 'pendente futuro'
    await prisma.lancamentoFinanceiro.create({ data: {
      contaId, Uid: `QA_${num}`, descricao: `QA ${num} ${label}`, tipo: i % 2 ? 'RECEITA' : 'DESPESA', formaPagamento: 'PIX', status: 'PENDENTE',
      categoriaId: i % 5 < 3 ? catA.id : catB.id, clienteId: i % 4 === 0 ? clientA.id : clientB.id,
      contasFinanceiroId: bank, dataLancamento: i <= 36 ? current : previous, recorrente: parts > 1, valorTotal: total, valorBruto: total,
      origemSistema: i % 7 === 0 ? 'ASSINATURA_PAGAR' : 'MANUAL',
      ...(recurring ? { recorrencia: { create: { contaId, valorParcela: total / parts, frequencia: 'MENSAL', dataInicio: current } } } : {}),
      parcelas: { create: Array.from({ length: parts }, (_, n) => ({ numero: partial && n === 0 && i % 2 === 0 ? 0 : n + 1, valor: total / parts,
        vencimento: new Date((overdue && n === parts - 1 ? past : future).getTime() + (overdue && n === parts - 1 ? -i : i) * 86400000), pago: paid || (partial && n === 0),
        dataPagamento: paid || (partial && n === 0) ? new Date(today.getTime() - (i % 5) * 86400000) : null,
        ignorado: i % 11 === 0 && n === parts - 1,
        contaFinanceira: i % 10 === 0 ? (bank === a.id ? b.id : a.id) : null,
      })) },
    } })
  }
  await reference()
  const token = JwtUtil.encode({ id: user.id, contaId, email, permissao: 'admin', tv: 0 }, 7200)
  app.use(express.json())
  app.get('/qa/context', (_req, res) => { res.json({ token, contas: [{ id: a.id, nome: a.nome }, { id: b.id, nome: b.nome }], user: { id: user.id, contaId, nome: user.nome, permissao: 'admin', superAdmin: false } }) })
  app.post('/qa/finish', (req, res) => {
    if (req.headers.authorization !== `Qa ${secret}`) return void res.sendStatus(403)
    res.json({ finishing: true }); setTimeout(() => void finish(), 50)
  })
  app.use('/api', authenticateJWT, (req, res, next) => {
    if (getCustomRequest(req).customData.contaId !== contaId) return void res.sendStatus(403)
    if (req.method !== 'GET') return void res.sendStatus(405)
    res.once('finish', () => traffic.push({ path: req.originalUrl, status: res.statusCode }))
    next()
  })
  app.use('/api/lancamentos', routerLancamentos)
  app.get('/api/clientes/select2', select2Clientes)
  app.use((_req, res) => { res.json({ data: [], results: [] }) })
  const server = app.listen(4192, '127.0.0.1', () => {
    writeFileSync(controlFile, JSON.stringify({ port: 4192, secret, tag, contaId }), { mode: 0o600 })
    console.log('FINANCIAL_FILTERS_UI_QA_READY http://127.0.0.1:4192')
  })
  server.on('error', error => { console.error(error.message); void finish() })
  process.on('SIGINT', () => void finish()); process.on('SIGTERM', () => void finish())
}
main().catch(async error => { console.error(error instanceof Error ? error.message : error); if (contaId) await finish(); else process.exit(1) })
