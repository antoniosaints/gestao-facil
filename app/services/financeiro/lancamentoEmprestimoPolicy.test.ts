import assert from 'node:assert/strict'
import { test } from 'node:test'
import { prisma } from '../../utils/prisma'
import { assertMovimentacaoEditavel } from './lancamentoEmprestimoPolicy'

test('permissão específica de pagamento libera somente o vínculo do cartão e mantém origens gerenciadas protegidas', async t => {
  let where: any
  const original = prisma.lancamentoFinanceiro.findFirst
  t.after(() => { prisma.lancamentoFinanceiro.findFirst = original })
  prisma.lancamentoFinanceiro.findFirst = (async (args: any) => { where = args.where; return null }) as any
  await assertMovimentacaoEditavel(10, 'parcela', 40, { permitirVinculoCartao: true })
  assert.equal(where.contaId, 10)
  assert.deepEqual(where.parcelas.some.id.in, [40])
  assert.deepEqual(where.OR, [{ origemSistema: { in: ['EMPRESTIMO', 'CAIXINHA', 'CARTAO'] } }])
  await assertMovimentacaoEditavel(10, 'lancamento', 30)
  assert.equal(where.OR.length, 2)
  assert.deepEqual(where.OR[1], { parcelas: { some: { cartaoVinculo: { isNot: null } } } })
})
test('movimentações internas do cartão continuam sem baixa manual direta', async t => {
  const original = prisma.lancamentoFinanceiro.findFirst
  t.after(() => { prisma.lancamentoFinanceiro.findFirst = original })
  prisma.lancamentoFinanceiro.findFirst = (async () => ({ id: 50, origemSistema: 'CARTAO' })) as any
  await assert.rejects(assertMovimentacaoEditavel(10, 'parcela', 40, { permitirVinculoCartao: true }), (error: any) => error.status === 409)
})
