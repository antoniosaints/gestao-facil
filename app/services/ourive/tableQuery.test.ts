import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ouriveOrdersOrderBy, ouriveTablePage } from './tableQuery'

const rows = [
  { id: 1, nome: 'Zélia', valor: '1000.00', data: new Date('2026-12-10'), opcional: null },
  { id: 2, nome: 'Ágata', valor: '20.00', data: new Date('2026-12-12'), opcional: 10 },
  { id: 3, nome: 'Carlos', valor: '300.00', data: new Date('2026-12-11'), opcional: 20 },
]
const sorters = { nome: (row: typeof rows[number]) => row.nome, valor: (row: typeof rows[number]) => Number(row.valor), data: (row: typeof rows[number]) => row.data, opcional: (row: typeof rows[number]) => row.opcional }
const page = (query: Record<string, unknown>) => ouriveTablePage(rows, query, row => row.nome, sorters)

describe('listagens da ourivesaria', () => {
  it('ordena todos os valores numericamente antes de selecionar a página', () => {
    const first = page({ pageSize: 1, page: 1, sortBy: 'valor', order: 'asc' })
    const second = page({ pageSize: 1, page: 2, sortBy: 'valor', order: 'asc' })
    assert.deepEqual(first.data.map(row => row.id), [2])
    assert.deepEqual(second.data.map(row => row.id), [3])
    assert.equal(second.total, 3)
    assert.equal(second.totalPages, 3)
    assert.deepEqual(rows.map(row => row.id), [1, 2, 3])
  })
  it('combina busca sem acentos e ordenação sem alterar a origem', () => {
    assert.deepEqual(page({ search: 'agata', sortBy: 'nome' }).data.map(row => row.id), [2])
    assert.deepEqual(page({ sortBy: 'nome' }).data.map(row => row.id), [2, 3, 1])
  })
  it('ordena datas e mantém valores ausentes no fim', () => {
    assert.deepEqual(page({ sortBy: 'data', order: 'desc' }).data.map(row => row.id), [2, 3, 1])
    assert.deepEqual(page({ sortBy: 'opcional', order: 'desc' }).data.map(row => row.id), [3, 2, 1])
  })
  it('ignora colunas desconhecidas e nomes herdados do protótipo', () => {
    for (const sortBy of ['inexistente', '__proto__', 'constructor', 'id']) assert.deepEqual(page({ sortBy }).data, rows)
  })
  it('normaliza a paginação e devolve resultados vazios com total consistente', () => {
    assert.equal(page({ page: 'NaN', pageSize: 'NaN' }).page, 1)
    assert.equal(page({ pageSize: 0.5 }).pageSize, 1)
    assert.equal(page({ pageSize: 900 }).pageSize, 100)
    assert.equal(page({ search: 'nunca cadastrado' }).totalPages, 1)
    assert.equal(page({ page: 9, pageSize: 1 }).data.length, 0)
  })
  it('libera apenas campos existentes da ordem na consulta ao banco', () => {
    assert.deepEqual(ouriveOrdersOrderBy({ sortBy: 'prazoPrevisto', order: 'desc' }), { prazoPrevisto: 'desc' })
    assert.deepEqual(ouriveOrdersOrderBy({ sortBy: 'codigoRastreio', order: 'asc' }), { codigoRastreio: 'asc' })
    for (const sortBy of ['cliente', '__proto__', 'contaId', 'status; DROP']) assert.deepEqual(ouriveOrdersOrderBy({ sortBy }), { updatedAt: 'desc' })
  })
})
