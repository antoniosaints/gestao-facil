import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cicloFatura, cicloFaturaPorVencimento, dataDaFatura, diaDoMes, diaFinanceiro, dinheiro, lembreteMensal } from './planejamentoPolicy'
import { financialDateKey } from '../../helpers/financialDate'
import { caixinhaSchema, movimentoCaixinhaSchema } from './planejamentoSchemas'

test('valores monetários preservam centavos e rejeitam entradas inválidas', () => {
  assert.equal(dinheiro('1234.56').toString(),'1234.56')
  for(const value of [0,-1,NaN,Infinity,1.001,10000000000]) assert.throws(()=>dinheiro(value))
})
test('datas inválidas são rejeitadas sem normalizar para outro dia', () => {
  assert.equal(financialDateKey(diaFinanceiro('2028-02-29')),'2028-02-29')
  for(const value of ['2026-02-29','2026-02-31','2026-13-01','11/12/2026']) assert.throws(()=>diaFinanceiro(value))
})
test('compra no fechamento inicia a próxima fatura', () => {
  assert.equal(cicloFatura('2026-12-04',5,12).referencia,'2026-12')
  assert.equal(cicloFatura('2026-12-05',5,12).referencia,'2027-01')
  assert.equal(cicloFatura('2026-12-06',5,12).referencia,'2027-01')
})
test('parcelas avançam por meses sem pular ciclos na virada do ano', () => {
  assert.deepEqual([0,1,2].map(i=>cicloFatura('2026-11-20',28,5,i).referencia),['2026-12','2027-01','2027-02'])
})
test('fechamento e vencimento respeitam fevereiro e anos bissextos', () => {
  assert.equal(financialDateKey(diaDoMes('2028-02',31)),'2028-02-29')
  const cycle=cicloFatura('2026-02-27',31,31)
  assert.equal(financialDateKey(cycle.fechamento),'2026-02-28')
  assert.equal(financialDateKey(cycle.vencimento),'2026-03-31')
  assert.ok(cycle.vencimento>cycle.fechamento)
})
const box={depositoMensal:200,diaDeposito:5,agendamentoInicio:'2026-12',ativa:true}
test('lembrete mensal é somente calculado e não nasce atrasado antes do início', () => {
  assert.deepEqual(lembreteMensal(box,[],'2026-12-02'),{competencia:'2026-12',data:'2026-12-05',valor:200,pendente:false})
  assert.equal(lembreteMensal(box,[],'2026-12-05')?.pendente,true)
  assert.equal(lembreteMensal(box,['2026-12'],'2026-12-11')?.competencia,'2027-01')
})
test('agendamento anterior continua pendente e o mês curto usa o último dia', () => {
  assert.equal(lembreteMensal(box,[],'2027-01-02')?.competencia,'2026-12')
  assert.equal(lembreteMensal({...box,diaDeposito:31},[],'2027-02-28')?.data,'2027-02-28')
  assert.equal(lembreteMensal({...box,ativa:false},[],'2026-12-11'),null)
})
test('cadastro exige par valor/dia e movimento exige chave de operação válida', () => {
  assert.equal(caixinhaSchema.safeParse({nome:'Reserva',depositoMensal:100}).success,false)
  assert.equal(caixinhaSchema.safeParse({nome:'Reserva',depositoMensal:100,diaDeposito:31}).success,true)
  assert.equal(movimentoCaixinhaSchema.safeParse({tipo:'SAQUE',valor:1,data:'2026-12-11'}).success,false)
})


test('vínculo posterior usa 04/12 como primeiro vencimento, sem deslocar para 08/02', () => {
  for (const fechamento of [1, 5, 28]) {
    const ciclos = [0, 1, 2].map(i => cicloFaturaPorVencimento('2026-12-04', fechamento, 8, i))
    assert.deepEqual(ciclos.map(c => financialDateKey(c.vencimento)), ['2026-12-08', '2027-01-08', '2027-02-08'])
    assert.ok(ciclos.every(c => c.fechamento < c.vencimento))
  }
  assert.equal(cicloFaturaPorVencimento('2026-12-08', 5, 8).referencia, '2026-12')
  assert.equal(cicloFaturaPorVencimento('2026-12-09', 5, 8).referencia, '2027-01')
})
test('compra nova e vínculo de despesa existente mantêm significados diferentes para a data', () => {
  assert.equal(cicloFatura('2026-12-04', 1, 8).referencia, '2027-01')
  assert.equal(cicloFaturaPorVencimento('2026-12-04', 1, 8).referencia, '2026-12')
  assert.equal(cicloFaturaPorVencimento('2028-02-29', 31, 31).referencia, '2028-02')
})
test('datas de fatura persistidas como DATE não voltam para o dia anterior', () => {
  assert.equal(dataDaFatura(new Date('2026-12-08T00:00:00Z')), '2026-12-08')
  assert.equal(dataDaFatura(new Date('2026-12-08T03:00:00Z')), '2026-12-08')
})
