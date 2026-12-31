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
const courts = { findMany: mock.fn(async (_args: any) => []), count: mock.fn(async (_args: any) => 5) }
let ListagemQuadras: typeof import('../quadras/tabela')['ListagemQuadras']
let ListagemReservas: typeof import('./tabela')['ListagemReservas']
before(async () => {
  // A substituição ocorre antes de importar o controller: nenhum cliente conecta ao banco.
  testGlobal.prisma = { arenaAgendamentos: delegate, arenaQuadras: courts }
  ;({ ListagemReservas } = await import('./tabela'))
  ;({ ListagemQuadras } = await import('../quadras/tabela'))
})
beforeEach(() => {
  courts.findMany = mock.fn(async (_args: any) => [])
  courts.count = mock.fn(async (_args: any) => 5)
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

test('o contrato padrão de reservas usa filtros e ordenação antes da paginação', async () => {
 const {res,result}=response()
 await ListagemReservas({customData:{contaId:42},query:{status:'FINALIZADA',quadraId:'7',page:'2',pageSize:'20',sortBy:'valor',order:'desc',inicio:'2026-12-01T00:00:00Z',fim:'2026-12-31T23:59:59Z'}} as unknown as Request,res)
 const args=delegate.findMany.mock.calls[0].arguments[0]
 assert.deepEqual(args.orderBy,{valor:'desc'})
 assert.equal(args.take,20);assert.equal(args.skip,20)
 assert.equal(args.where.quadraId,7);assert.equal(args.where.status,'FINALIZADA')
 assert.deepEqual(args.where.Quadra,{contaId:42})
 assert.equal(args.where.startAt.gte.toISOString(),'2026-12-01T00:00:00.000Z')
 assert.deepEqual(result().body,{data:rows,total:21,page:2,pageSize:20,totalPages:2})
})
test('filtra quadras inativas no banco e preserva o isolamento da conta', async () => {
 const {res,result}=response()
 await ListagemQuadras({customData:{contaId:42},query:{active:'false',page:'2',pageSize:'2',sortBy:'precoHora',order:'desc'}} as unknown as Request,res)
 const args=courts.findMany.mock.calls[0].arguments[0]
 assert.deepEqual(args.where,{contaId:42,active:false})
 assert.deepEqual(courts.count.mock.calls[0].arguments[0].where,args.where)
 assert.deepEqual(args.orderBy,{precoHora:'desc'})
 assert.equal(args.take,2);assert.equal(args.skip,2)
 assert.deepEqual(result().body,{data:[],total:5,page:2,pageSize:2,totalPages:3})
})
test('mantém o contrato antigo de quadras e ignora campos de ordenação não declarados', async () => {
 const {res,result}=response()
 await ListagemQuadras({customData:{contaId:42},query:{limit:'10',sortBy:'contaId'}} as unknown as Request,res)
 assert.deepEqual(courts.findMany.mock.calls[0].arguments[0].orderBy,{name:'asc'})
 assert.deepEqual(result().body,{data:[],pagination:{total:5,page:1,limit:10,totalPages:1}})
})
