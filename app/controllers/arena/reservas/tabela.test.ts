import assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import type { Request, Response } from 'express'
const testGlobal = globalThis as unknown as { prisma?: unknown }
const previousPrisma = testGlobal.prisma
const rows = [{id:22,status:'CONFIRMADA'}]
const delegate = {
  findMany: mock.fn(async (_args: any) => rows),
  count: mock.fn(async (_args: any) => 21),
}
let ListagemReservas: typeof import('./tabela')['ListagemReservas']
before(async () => {
  // A substituição ocorre antes de importar o controller: nenhum cliente conecta ao banco.
  testGlobal.prisma = { arenaAgendamentos: delegate }
  ;({ ListagemReservas } = await import('./tabela'))
})
beforeEach(() => {
  delegate.findMany = mock.fn(async (_args: any) => rows)
  delegate.count = mock.fn(async (_args: any) => 21)
})
after(() => { testGlobal.prisma = previousPrisma })
function response() {
  let code = 200
  let body: any
  const res = { status(value: number) { code=value;return this }, json(value: any) { body=value;return this } }
  return { res: res as Response, result: () => ({code,body}) }
}
test('filtra status e conta antes da paginação e usa o mesmo filtro na contagem', async () => {
  const {findMany: find,count} = delegate
  const req = {customData:{contaId:42},query:{status:'CONFIRMADA',page:'2',limit:'10'}} as unknown as Request
  const {res,result}=response()
  await ListagemReservas(req,res)
  const args = find.mock.calls[0].arguments[0] as any
  assert.equal(args.where.status,'CONFIRMADA')
  assert.deepEqual(args.where.Quadra,{contaId:42})
  assert.equal(args.skip,10)
  assert.deepEqual((count.mock.calls[0].arguments[0] as any).where,args.where)
  assert.deepEqual(result().body,{data:rows,pagination:{total:21,page:2,limit:10,totalPages:3}})
})
test('rejeita um status inválido sem consultar o banco', async () => {
  const {findMany: find,count} = delegate
  const {res,result}=response()
  await ListagemReservas({customData:{contaId:42},query:{status:'INVALIDO'}} as unknown as Request,res)
  assert.equal(result().code,400)
  assert.equal(find.mock.callCount(),0)
  assert.equal(count.mock.callCount(),0)
})
