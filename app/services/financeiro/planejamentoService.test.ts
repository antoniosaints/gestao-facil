import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Decimal from 'decimal.js'
import { PlanejamentoFinanceiroService } from './planejamentoService'
import type { PrismaClient } from '../../../generated/client'
import { financialDateKey } from '../../helpers/financialDate'
const today=financialDateKey(new Date())
function setup() {
  let state:any={boxes:[{id:1,contaId:10,ativa:true,nome:'Reserva',saldo:'100',contaReservaId:11,depositoMensal:'20',diaDeposito:1,agendamentoInicio:'2020-01'}],accounts:[{id:11,contaId:10,finalidade:'CAIXINHA'},{id:12,contaId:10,finalidade:'OPERACIONAL'},{id:13,contaId:99,finalidade:'OPERACIONAL'}],movements:[],ledger:[],categories:[],cards:[{id:20,contaId:10,ativo:true,nome:'Cartão',contaControleId:21,diaFechamento:28,diaVencimento:5}],invoices:[],links:[],entries:[{id:30,contaId:10,tipo:'DESPESA',origemSistema:'MANUAL',ignorado:false,recorrencia:null,dataLancamento:new Date('2026-11-20T03:00:00Z'),contasFinanceiroId:12,status:'PENDENTE',formaPagamento:'CREDITO'}],installments:[{id:40,lancamentoId:30,numero:1,valor:'100',vencimento:new Date('2026-12-01T03:00:00Z'),contaFinanceira:12,pago:false,ignorado:false},{id:41,lancamentoId:30,numero:2,valor:'100',vencimento:new Date('2027-01-01T03:00:00Z'),contaFinanceira:12,pago:false,ignorado:false}]}
  const matches=(row:any,w:any):boolean=>!w||Object.entries(w).every(([key,value]:any)=>{if(value===undefined)return true;if(key==='lancamento')return matches(state.entries.find((e:any)=>e.id===row.lancamentoId),value);if(key==='parcela')return matches(state.installments.find((e:any)=>e.id===row.parcelaId),value);if(value&&typeof value==='object'&&!(value instanceof Date)&&!(value instanceof Decimal)){if('in'in value)return value.in.includes(row[key]);if('gte'in value)return new Decimal(row[key]).gte(value.gte);if('gt'in value)return new Decimal(row[key]).gt(value.gt);return true}return row?.[key]===value})
  const update=(row:any,data:any)=>{for(const [key,value]of Object.entries(data)as any){if(value&&typeof value==='object'&&('increment'in value||'decrement'in value))row[key]=new Decimal(row[key]??0).plus(value.increment??new Decimal(value.decrement).neg()).toString();else row[key]=value}return row}
  const invoice=(row:any)=>row&&({...row,cartao:state.cards.find((c:any)=>c.id===row.cartaoId),parcelas:state.links.filter((v:any)=>v.faturaId===row.id).map((v:any)=>({...v,parcela:state.installments.find((p:any)=>p.id===v.parcelaId)}))})
  const db:any={
    parametrosConta:{findUnique:async()=>null},
    caixinha:{findFirst:async({where}:any)=>state.boxes.find((r:any)=>matches(r,where)),updateMany:async({where,data}:any)=>{const rows=state.boxes.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}}},
    contasFinanceiro:{findFirst:async({where}:any)=>state.accounts.find((r:any)=>matches(r,where))},
    categoriaFinanceiro:{findFirst:async({where}:any)=>state.categories.find((r:any)=>matches(r,where)),create:async({data}:any)=>{const row={id:state.categories.length+1,...data};state.categories.push(row);return row}},
    lancamentoFinanceiro:{create:async({data}:any)=>{const row={id:100+state.ledger.length,...data};state.ledger.push(row);return row},findFirst:async({where}:any)=>{const row=state.entries.find((e:any)=>matches(e,where));return row&&{...row,parcelas:state.installments.filter((p:any)=>p.lancamentoId===row.id).map((p:any)=>({...p,cartaoVinculo:(()=>{const v=state.links.find((v:any)=>v.parcelaId===p.id);return v&&{...v,fatura:state.invoices.find((f:any)=>f.id===v.faturaId)}})()}))}},update:async({where,data}:any)=>update(state.entries.find((e:any)=>matches(e,where)),data)},
    caixinhaMovimento:{findUnique:async({where}:any)=>state.movements.find((r:any)=>matches(r,where.contaId_chaveOperacao)),create:async({data}:any)=>{if(state.movements.some((m:any)=>(m.contaId===data.contaId&&m.chaveOperacao===data.chaveOperacao)||(data.competencia&&m.caixinhaId===data.caixinhaId&&m.competencia===data.competencia)))throw Object.assign(Error('unique'),{code:'P2002'});const row={id:state.movements.length+1,...data};state.movements.push(row);return row}},
    cartaoCredito:{findFirst:async({where}:any)=>state.cards.find((r:any)=>matches(r,where)),findFirstOrThrow:async({where}:any)=>{const r=state.cards.find((r:any)=>matches(r,where));if(!r)throw Error('notfound');return r},update:async({where,data}:any)=>{const r=state.cards.find((r:any)=>matches(r,where));if(!r)throw Error('notfound');return update(r,data)},updateMany:async({where,data}:any)=>{const rows=state.cards.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}}},
    faturaCartao:{upsert:async({where,create,update:data}:any)=>{let row=state.invoices.find((f:any)=>matches(f,where.cartaoId_referencia));if(row)return update(row,data);row={id:50+state.invoices.length,valor:'0',paga:false,...create};state.invoices.push(row);return row},update:async({where,data}:any)=>update(state.invoices.find((f:any)=>matches(f,where)),data),updateMany:async({where,data}:any)=>{const rows=state.invoices.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}},findFirst:async({where}:any)=>invoice(state.invoices.find((f:any)=>matches(f,where))),count:async({where}:any)=>state.invoices.filter((f:any)=>matches(f,where)).length},
    cartaoParcela:{create:async({data}:any)=>{if(state.links.some((v:any)=>v.parcelaId===data.parcelaId))throw Object.assign(Error('unique'),{code:'P2002'});const row={id:state.links.length+1,...data};state.links.push(row);return row},findMany:async()=>state.links.map((v:any)=>({...v,parcela:state.installments.find((p:any)=>p.id===v.parcelaId),fatura:invoice(state.invoices.find((f:any)=>f.id===v.faturaId))})),delete:async({where}:any)=>{state.links=state.links.filter((v:any)=>v.id!==where.id)}},
    parcelaFinanceiro:{findMany:async({where}:any)=>state.installments.filter((p:any)=>matches(p,where)),update:async({where,data}:any)=>update(state.installments.find((p:any)=>matches(p,where)),data),updateMany:async({where,data}:any)=>{const rows=state.installments.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}},count:async({where}:any)=>state.installments.filter((p:any)=>matches(p,where)).length},
  }
  const clone=(v:any):any=>v instanceof Date?new Date(v):v instanceof Decimal?v.toString():Array.isArray(v)?v.map(clone):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,clone(x)])):v
  let queue=Promise.resolve()
  db.$transaction=(fn:any)=>{const result=queue.then(async()=>{const snapshot=clone(state);try{return await fn(db)}catch(e){state=snapshot;throw e}});queue=result.catch(()=>{});return result}
  return {service:new PlanejamentoFinanceiroService(db as PrismaClient),state:()=>state,db}
}
const movement=(overrides:any={})=>({chaveOperacao:randomUUID(),tipo:'DEPOSITO' as const,valor:20,data:today,contaFinanceiraId:12,...overrides})
test('depósito entre contas move os valores para a reserva e registra a saída operacional',async()=>{const {service,state}=setup();await service.movimentar(10,7,1,movement());assert.equal(state().boxes[0].saldo,'120');assert.equal(state().ledger.length,2);assert.deepEqual(state().ledger.map((r:any)=>[r.contasFinanceiroId,r.tipo]),[[11,'RECEITA'],[12,'DESPESA']]);assert.ok(state().ledger.every((r:any)=>r.parcelas.create.pago))})
test('entrada e gasto diretos geram somente o lançamento necessário',async()=>{const{service,state}=setup();await service.movimentar(10,7,1,movement({contaFinanceiraId:null}));await service.movimentar(10,7,1,movement({tipo:'SAQUE',valor:10,contaFinanceiraId:null}));assert.equal(state().boxes[0].saldo,'110');assert.deepEqual(state().ledger.map((r:any)=>r.tipo),['RECEITA','DESPESA'])})
test('repetir a mesma operação não duplica dinheiro e alterar o valor com a mesma chave falha',async()=>{const{service,state}=setup(),input=movement();await service.movimentar(10,7,1,input);await service.movimentar(10,7,1,input);assert.equal(state().boxes[0].saldo,'120');assert.equal(state().movements.length,1);await assert.rejects(service.movimentar(10,7,1,{...input,valor:30}),/outros dados/);assert.equal(state().boxes[0].saldo,'120')})
test('dois saques não permitem gastar além do saldo',async()=>{const{service,state}=setup();const results=await Promise.allSettled([service.movimentar(10,7,1,movement({tipo:'SAQUE',valor:70})),service.movimentar(10,7,1,movement({tipo:'SAQUE',valor:70}))]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(state().boxes[0].saldo,'30');assert.equal(state().ledger.length,2)})
test('conta e caixinha de outro cliente não podem receber uma movimentação',async()=>{const{service,state}=setup();await assert.rejects(service.movimentar(10,7,1,movement({contaFinanceiraId:13})),/Conta financeira/);await assert.rejects(service.movimentar(99,7,1,movement()),/Caixinha/);assert.equal(state().ledger.length,0);assert.equal(state().boxes[0].saldo,'100')})
test('depósito agendado só pode ser confirmado uma vez na mesma competência',async()=>{const{service,state}=setup();const competencia=today.slice(0,7);await service.movimentar(10,7,1,movement({competencia}));await assert.rejects(service.movimentar(10,7,1,movement({competencia})),/agendamento já/);assert.equal(state().boxes[0].saldo,'120');assert.equal(state().ledger.length,2)})
test('parcelas são vinculadas a faturas mensais e vínculo repetido não duplica valores',async()=>{const{service,state}=setup();await service.vincular(10,20,30);await service.vincular(10,20,30);assert.equal(state().links.length,2);assert.deepEqual(state().invoices.map((f:any)=>f.referencia),['2026-12','2027-01']);assert.deepEqual(state().invoices.map((f:any)=>String(f.valor)),['100','100']);assert.ok(state().installments.every((p:any)=>p.contaFinanceira===21))})
test('cartão de outra conta não aceita vínculo',async()=>{const{service,state}=setup();await assert.rejects(service.vincular(99,20,30),/Cartão/);assert.equal(state().links.length,0)})
test('pagamento com baixa efetiva somente as parcelas da fatura e é idempotente',async()=>{const{service,state}=setup();await service.vincular(10,20,30);const input={chaveOperacao:randomUUID(),data:today,contaFinanceiraId:12,efetivarLancamentos:true};await service.pagarFatura(10,50,input);await service.pagarFatura(10,50,input);assert.equal(state().ledger.length,2);assert.equal(state().installments[0].pago,true);assert.equal(state().installments[1].pago,false);assert.equal(state().entries[0].status,'PARCIAL');assert.equal(state().invoices[0].paga,true)})
test('sem baixa os itens permanecem pendentes e podem ser efetivados depois sem novo pagamento',async()=>{const{service,state}=setup();await service.vincular(10,20,30);await service.pagarFatura(10,50,{chaveOperacao:randomUUID(),data:today,contaFinanceiraId:12,efetivarLancamentos:false});assert.equal(state().installments[0].pago,false);await service.efetivarFatura(10,50);await service.efetivarFatura(10,50);assert.equal(state().installments[0].pago,true);assert.equal(state().ledger.length,2)})
test('pagamento fora do escopo e desvínculo de fatura paga são rejeitados',async()=>{const{service,state}=setup();await service.vincular(10,20,30);const input={chaveOperacao:randomUUID(),data:today,contaFinanceiraId:12,efetivarLancamentos:true};await assert.rejects(service.pagarFatura(99,50,input),/Fatura/);await service.pagarFatura(10,50,input);await assert.rejects(service.desvincular(10,30),/fatura paga/);assert.equal(state().links.length,2)})
test('desvínculo restaura conta e vencimentos sem movimentar dinheiro',async()=>{const{service,state}=setup();await service.vincular(10,20,30);await service.desvincular(10,30);assert.equal(state().links.length,0);assert.equal(state().installments[0].contaFinanceira,12);assert.equal(financialDateKey(state().installments[0].vencimento),'2026-12-01');assert.equal(state().invoices[0].valor,'0');assert.equal(state().ledger.length,0)})


test('lista despesas elegíveis sem filtro de período e pesquisa também pelo código', async () => {
  const { service, db } = setup();
  let consulta: any;
  db.lancamentoFinanceiro.findMany = async (query: any) => {
    consulta = query;
    return [{ id: 30, Uid: 'FIN30', descricao: 'Compra antiga', valorTotal: '200.50', dataLancamento: new Date('2020-01-10T03:00:00Z'), _count: { parcelas: 2 } }];
  };
  db.lancamentoFinanceiro.count = async ({ where }: any) => {
    assert.deepEqual(where, consulta.where);
    return 16;
  };
  const result = await service.lancamentosDisponiveis(10, '  FIN30  ', 2);
  assert.equal(consulta.where.contaId, 10);
  assert.equal(consulta.where.tipo, 'DESPESA');
  assert.deepEqual(consulta.where.recorrencia, { is: null });
  assert.equal(consulta.where.dataLancamento, undefined);
  assert.deepEqual(consulta.where.OR, [{ descricao: { contains: 'FIN30' } }, { Uid: { contains: 'FIN30' } }]);
  assert.deepEqual(consulta.where.parcelas.none.OR, [{ pago: true }, { ignorado: true }, { cartaoVinculo: { isNot: null } }]);
  assert.deepEqual(consulta.where.origemSistema.notIn, ['EMPRESTIMO', 'CAIXINHA', 'CARTAO']);
  assert.equal(consulta.skip, 15);
  assert.equal(result.totalPages, 2);
  assert.equal(result.items[0].dataLancamento, '2020-01-10');
  assert.equal(result.items[0].valorTotal, 200.5);
});

test('vínculo recusa registros gerenciados, recorrentes, pagos ou ignorados', async () => {
  for (const origem of ['EMPRESTIMO', 'CAIXINHA', 'CARTAO']) {
    const { service, state } = setup();
    state().entries[0].origemSistema = origem;
    await assert.rejects(service.vincular(10, 20, 30), /despesa avulsa ou parcelada/);
  }
  for (const field of ['pago', 'ignorado']) {
    const { service, state } = setup();
    state().installments[0][field] = true;
    await assert.rejects(service.vincular(10, 20, 30), /parcelas pendentes e ativas/);
  }
  const { service, state } = setup();
  state().entries[0].recorrencia = { ativo: true };
  await assert.rejects(service.vincular(10, 20, 30), /despesa avulsa ou parcelada/);
});
