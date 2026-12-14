import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import express from 'express'
import { handleError } from '../app/utils/handleError'
import { prisma } from '../app/utils/prisma'
import { authenticateJWT } from '../app/middlewares/auth'
import { getCustomRequest } from '../app/helpers/getCustomRequest'
import { JwtUtil } from '../app/utils/jwt'
import { routerLancamentos } from '../app/routers/lancamentos/router'
import { PlanejamentoFinanceiroService } from '../app/services/financeiro/planejamentoService'
import { criarLancamentoFinanceiro } from '../app/services/financeiro/lancamentoService'
import { pagarParcelaCartao } from '../app/services/financeiro/cartaoParcelaPagamentoService'
import { cartaoSchema, pagamentoFaturaSchema } from '../app/services/financeiro/planejamentoSchemas'
import { select2Clientes } from '../app/controllers/clientes/hooks'
import { financialDateKey, startOfDay } from '../app/helpers/financialDate'

const tag = `card-invoices-ui-qa-${randomUUID()}`
const email = `${tag}@example.invalid`
const secret = randomBytes(24).toString('hex')
const output = resolve(__dirname, '../../output/faturas-cartao-ui')
const controlFile = '/tmp/card-invoices-ui-qa-control.json'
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
    await tx.cartaoParcela.deleteMany({ where: { fatura: { contaId } } })
    await tx.faturaCartao.deleteMany({ where })
    await tx.cartaoCredito.deleteMany({ where })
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
    writeFileSync(resolve(output, 'cleanup.json'), JSON.stringify({ syntheticOnly: true, cleanupComplete: true, traffic }, null, 2))
    try { unlinkSync(controlFile) } catch {}
    await prisma.$disconnect()
    console.log('CARD_INVOICES_UI_QA_CLEANUP_COMPLETE')
    process.exit(0)
  } catch (error) { console.error(error instanceof Error ? error.message : error); process.exit(1) }
}
async function main() {
  assert.equal(process.env.CARTAO_FATURA_QA_UI, '1', 'Opt-in: CARTAO_FATURA_QA_UI=1')
  const tenant = await prisma.contas.create({ data: { nome: tag, email, asaasCustomerId: tag, valor: 0, data: new Date(), vencimento: new Date('2099-12-31'), status: 'ATIVO' } })
  contaId = tenant.id
  await prisma.parametrosConta.create({ data: { contaId, whatsappNotificacoesAtivo: false, financeiroVencimentosNotificacoesAtivo: false, eventoVendaConcluida: false, eventoEstoqueBaixo: false, eventoProdutoAlterado: false, eventoSangria: false } })
  const user = await prisma.usuarios.create({ data: { contaId, nome: 'Operador QA Filtros', email, senha: '!DISABLED-QA-NO-LOGIN', permissao: 'admin', status: 'ATIVO', pushReceiver: false, emailReceiver: false } })
  const a = await prisma.contasFinanceiro.create({ data: { contaId, nome: 'Banco Alfa QA' } })
  const b = await prisma.contasFinanceiro.create({ data: { contaId, nome: 'Banco Beta QA' } })
  const catA = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: 'Operacional QA' } })
  const catB = await prisma.categoriaFinanceiro.create({ data: { contaId, nome: 'Serviços QA' } })
  const clientA = await prisma.clientesFornecedores.create({ data: { contaId, nome: 'Cliente Alfa QA' } })
  const clientB = await prisma.clientesFornecedores.create({ data: { contaId, nome: 'Cliente Beta QA' } })
  const service = new PlanejamentoFinanceiroService(prisma)
  const card = await service.salvarCartao(contaId, cartaoSchema.parse({ nome: 'Cartão da empresa QA', bandeira: 'Mastercard', final: '4582', diaFechamento: 1, diaVencimento: 8, limite: 20000, contaPagamentoId: a.id }))
  const specs = [
    { descricao: 'Computadores da equipe', valor: 6000, parcelas: 3, categoriaId: catA.id },
    { descricao: 'Equipamentos de rede', valor: 9000, parcelas: 6, categoriaId: catA.id },
    { descricao: 'Serviços em nuvem', valor: 1250.75, parcelas: 1, categoriaId: catB.id },
    { descricao: 'Licenças de software', valor: 450, parcelas: 1, categoriaId: catB.id },
    { descricao: 'Internet do escritório', valor: 100, parcelas: 1, categoriaId: catB.id },
  ]
  let internet: number | undefined
  for (const spec of specs) {
    const entry = await prisma.$transaction(tx => criarLancamentoFinanceiro(tx, contaId!, {
      descricao: spec.descricao, tipo: 'DESPESA', formaPagamento: 'PIX', valorTotal: spec.valor,
      tipoLancamentoModo: spec.parcelas > 1 ? 'PARCELADO' : 'AVISTA', parcelas: spec.parcelas,
      categoriaId: spec.categoriaId, contasFinanceiroId: a.id, dataLancamento: '2026-12-04',
    }, { skipNotification: true }))
    await service.vincular(contaId, card.id, entry.id)
    if (spec.parcelas === 1 && spec.valor === 100) internet = entry.id
  }
  const piece = await prisma.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: internet } })
  await prisma.$transaction(tx => pagarParcelaCartao(tx, contaId!, piece.id, { valor: 100, data: startOfDay('2026-12-08'), contaPagamento: a.id, metodoPagamento: 'PIX' }))
  const existente = await prisma.$transaction(tx => criarLancamentoFinanceiro(tx, contaId!, {
    descricao: 'Notebook existente · 1 de 3 já paga', tipo: 'DESPESA', formaPagamento: 'PIX', valorTotal: 900,
    tipoLancamentoModo: 'PARCELADO', parcelas: 3, categoriaId: catA.id, contasFinanceiroId: a.id, dataLancamento: '2026-11-04',
  }, { skipNotification: true }))
  const primeiraPaga = await prisma.parcelaFinanceiro.findFirstOrThrow({ where: { lancamentoId: existente.id }, orderBy: { numero: 'asc' } })
  await prisma.parcelaFinanceiro.update({ where: { id: primeiraPaga.id }, data: { pago: true, valorPago: primeiraPaga.valor, dataPagamento: startOfDay('2026-11-04'), formaPagamento: 'PIX' } })
  if (process.env.CARTAO_FATURA_QA_QUITADA === '1') {
    const fatura = await prisma.faturaCartao.findFirstOrThrow({ where: { contaId, cartaoId: card.id, referencia: '2026-12' } })
    await service.pagarFatura(contaId, fatura.id, { chaveOperacao: randomUUID(), contaFinanceiraId: a.id, data: '2026-12-14', efetivarLancamentos: true })
  }
  if (process.env.CARTAO_FATURA_QA_LIMITE === '1') await prisma.cartaoCredito.update({ where: { id: card.id }, data: { limite: 17000 } })
  await reference()
  const token = JwtUtil.encode({ id: user.id, contaId, email, permissao: 'admin', tv: 0 }, 7200)
  app.use(express.json())
  app.get('/qa/context', (_req, res) => { res.json({ token, user: { id: user.id, contaId, nome: user.nome, permissao: 'admin', superAdmin: false } }) })
  app.post('/qa/finish', (req, res) => {
    if (req.headers.authorization !== `Qa ${secret}`) return void res.sendStatus(403)
    res.json({ finishing: true }); setTimeout(() => void finish(), 50)
  })
  app.use('/api', authenticateJWT, (req, res, next) => {
    if (getCustomRequest(req).customData.contaId !== contaId) return void res.sendStatus(403)
    const escritaPermitida = req.method === 'POST' && (/^\/lancamentos\/cartoes\/lancamentos\/\d+\/vinculo$/.test(req.path) || /^\/lancamentos\/faturas-cartao\/\d+\/pagamento$/.test(req.path))
    if (req.method !== 'GET' && !escritaPermitida) return void res.sendStatus(405)
    res.once('finish', () => traffic.push({ path: req.originalUrl, status: res.statusCode }))
    next()
  })
  // A sessão de QA usa os serviços reais; não publica eventos no Socket.IO do ambiente.
  app.post('/api/lancamentos/cartoes/lancamentos/:id/vinculo', async (req, res) => {
    try { res.json({ data: await service.vincular(contaId!, Number(req.body.cartaoId), Number(req.params.id), req.body.confirmacaoLimiteCartao) }) }
    catch (e) { handleError(res, e) }
  })
  app.post('/api/lancamentos/faturas-cartao/:id/pagamento', async (req, res) => {
    try { res.json({ data: await service.pagarFatura(contaId!, Number(req.params.id), pagamentoFaturaSchema.parse(req.body)) }) }
    catch (e) { handleError(res, e) }
  })
  app.use('/api/lancamentos', routerLancamentos)
  app.get('/api/clientes/select2', select2Clientes)
  app.use((_req, res) => { res.json({ data: [], results: [] }) })
  const server = app.listen(4194, '127.0.0.1', () => {
    writeFileSync(controlFile, JSON.stringify({ port: 4194, secret }), { mode: 0o600 })
    console.log('CARD_INVOICES_UI_QA_READY http://127.0.0.1:4194')
  })
  server.on('error', error => { console.error(error.message); void finish() })
  process.on('SIGINT', () => void finish()); process.on('SIGTERM', () => void finish())
}
main().catch(async error => { console.error(error instanceof Error ? error.message : error); if (contaId) await finish(); else process.exit(1) })
