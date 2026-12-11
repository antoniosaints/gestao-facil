import assert from 'node:assert/strict'
import test from 'node:test'
import { buildArenaComandaWhere } from './tableFilters'

test('combina conta, busca, status e limites inclusivos na consulta de comandas', () => {
  const inicio = '2026-12-01T03:00:00.000Z'
  const fim = '2026-12-12T02:59:59.999Z'
  assert.deepEqual(buildArenaComandaWhere(42, {search:'Maria',status:'ABERTA,PENDENTE',inicio,fim}), {
    contaId:42,OR:[{observacao:{contains:'Maria'}},{clienteNome:{contains:'Maria'}}],
    status:{in:['ABERTA','PENDENTE']},abertura:{gte:new Date(inicio),lte:new Date(fim)},
  })
})
test('limpar o período remove os limites e preserva o isolamento da conta', () => {
  assert.deepEqual(buildArenaComandaWhere(42,{inicio:'',fim:'',status:'null'}),{contaId:42})
})
test('rejeita datas inválidas e intervalos invertidos', () => {
  assert.throws(()=>buildArenaComandaWhere(42,{inicio:'inválido'}),RangeError)
  assert.throws(()=>buildArenaComandaWhere(42,{inicio:['2026-12-01']}),RangeError)
  assert.throws(()=>buildArenaComandaWhere(42,{inicio:'2026-12-12',fim:'2026-12-01'}),RangeError)
})
test('aceita um único limite sem inventar a outra data', () => {
  assert.deepEqual(buildArenaComandaWhere(42,{fim:'2026-12-12'}),{contaId:42,abertura:{lte:new Date('2026-12-12')}})
})
