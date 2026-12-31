import { pagarParcelaCartao } from './cartaoParcelaPagamentoService'
import { startOfDay } from '../../helpers/financialDate'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import Decimal from 'decimal.js'
import { PlanejamentoFinanceiroService } from './planejamentoService'
import type { PrismaClient } from '../../../generated/client'
import { financialDateKey } from '../../helpers/financialDate'
import { criarLancamentoFinanceiro } from './lancamentoService'
import { calcularMovimentacoesRealizadasPorConta } from './saldoContaFinanceiraPolicy'
const today=financialDateKey(new Date())
function setup() {
  let state:any={boxes:[{id:1,contaId:10,ativa:true,excluidaEm:null,nome:'Reserva',saldo:'100',contaReservaId:11,depositoMensal:'20',diaDeposito:1,agendamentoInicio:'2020-01'}],accounts:[{id:11,contaId:10,finalidade:'CAIXINHA'},{id:12,contaId:10,finalidade:'OPERACIONAL'},{id:13,contaId:99,finalidade:'OPERACIONAL'}],movements:[],ledger:[],categories:[],cards:[{id:20,contaId:10,ativo:true,excluidoEm:null,nome:'Cartão',limite:10000,contaControleId:21,diaFechamento:28,diaVencimento:5}],invoices:[],links:[],entries:[{id:30,contaId:10,tipo:'DESPESA',origemSistema:'MANUAL',ignorado:false,recorrencia:null,dataLancamento:new Date('2026-11-20T03:00:00Z'),contasFinanceiroId:12,status:'PENDENTE',formaPagamento:'CREDITO'}],installments:[{id:40,lancamentoId:30,numero:1,valor:'100',vencimento:new Date('2026-12-01T03:00:00Z'),contaFinanceira:12,pago:false,ignorado:false},{id:41,lancamentoId:30,numero:2,valor:'100',vencimento:new Date('2027-01-01T03:00:00Z'),contaFinanceira:12,pago:false,ignorado:false}]}
  const matches=(row:any,w:any):boolean=>!w||Object.entries(w).every(([key,value]:any)=>{if(value===undefined)return true;if(key==='lancamento')return matches(state.entries.find((e:any)=>e.id===row.lancamentoId),value);if(key==='fatura')return matches(state.invoices.find((e:any)=>e.id===row.faturaId),value);if(key==='parcela')return matches(state.installments.find((e:any)=>e.id===row.parcelaId),value);if(value&&typeof value==='object'&&!(value instanceof Date)&&!(value instanceof Decimal)){if('in'in value)return value.in.includes(row[key]);if('gte'in value)return new Decimal(row[key]).gte(value.gte);if('gt'in value)return new Decimal(row[key]).gt(value.gt);return true}return row?.[key]===value})
  const update=(row:any,data:any)=>{for(const [key,value]of Object.entries(data)as any){if(value&&typeof value==='object'&&('increment'in value||'decrement'in value))row[key]=new Decimal(row[key]??0).plus(value.increment??new Decimal(value.decrement).neg()).toString();else row[key]=value}return row}
  const invoice=(row:any)=>row&&({...row,cartao:state.cards.find((c:any)=>c.id===row.cartaoId),parcelas:state.links.filter((v:any)=>v.faturaId===row.id).map((v:any)=>({...v,parcela:state.installments.find((p:any)=>p.id===v.parcelaId)}))})
  const db:any={
    parametrosConta:{findUnique:async()=>null},
    caixinha:{findFirstOrThrow:async({where}:any)=>{const row=state.boxes.find((r:any)=>matches(r,where));if(!row)throw Error("notfound");return row},update:async({where,data}:any)=>update(state.boxes.find((r:any)=>matches(r,where)),data),findMany:async({where}:any)=>state.boxes.filter((r:any)=>matches(r,where)).map((r:any)=>({...r,movimentos:state.movements.filter((m:any)=>m.caixinhaId===r.id)})),findFirst:async({where}:any)=>state.boxes.find((r:any)=>matches(r,where)),updateMany:async({where,data}:any)=>{const rows=state.boxes.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}}},
    contasFinanceiro:{findFirst:async({where}:any)=>state.accounts.find((r:any)=>matches(r,where))},
    categoriaFinanceiro:{findFirst:async({where}:any)=>state.categories.find((r:any)=>matches(r,where)),create:async({data}:any)=>{const row={id:state.categories.length+1,...data};state.categories.push(row);return row}},
    lancamentoFinanceiro:{create:async({data}:any)=>{const row={id:100+state.ledger.length,...data};state.ledger.push(row);return row},findFirst:async({where}:any)=>{const row=state.entries.find((e:any)=>matches(e,where));return row&&{...row,parcelas:state.installments.filter((p:any)=>p.lancamentoId===row.id).map((p:any)=>({...p,cartaoVinculo:(()=>{const v=state.links.find((v:any)=>v.parcelaId===p.id);return v&&{...v,fatura:state.invoices.find((f:any)=>f.id===v.faturaId)}})()}))}},update:async({where,data}:any)=>update(state.entries.find((e:any)=>matches(e,where)),data)},
    caixinhaMovimento:{findUnique:async({where}:any)=>state.movements.find((r:any)=>matches(r,where.contaId_chaveOperacao)),create:async({data}:any)=>{if(state.movements.some((m:any)=>(m.contaId===data.contaId&&m.chaveOperacao===data.chaveOperacao)||(data.competencia&&m.caixinhaId===data.caixinhaId&&m.competencia===data.competencia)))throw Object.assign(Error('unique'),{code:'P2002'});const row={id:state.movements.length+1,...data};state.movements.push(row);return row}},
    cartaoCredito:{findMany:async({where}:any)=>state.cards.filter((r:any)=>matches(r,where)).map((r:any)=>({...r,_count:{faturas:state.invoices.filter((f:any)=>f.cartaoId===r.id&&state.links.some((v:any)=>v.faturaId===f.id)).length}})),findFirst:async({where}:any)=>state.cards.find((r:any)=>matches(r,where)),findFirstOrThrow:async({where}:any)=>{const r=state.cards.find((r:any)=>matches(r,where));if(!r)throw Error('notfound');return r},update:async({where,data}:any)=>{const r=state.cards.find((r:any)=>matches(r,where));if(!r)throw Error('notfound');return update(r,data)},updateMany:async({where,data}:any)=>{const rows=state.cards.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}}},
    faturaCartao:{findMany:async({where}:any)=>state.invoices.filter((f:any)=>matches(f,where)).map(invoice),upsert:async({where,create,update:data}:any)=>{let row=state.invoices.find((f:any)=>matches(f,where.cartaoId_referencia));if(row)return update(row,data);row={id:50+state.invoices.length,valor:'0',paga:false,...create};state.invoices.push(row);return row},update:async({where,data}:any)=>update(state.invoices.find((f:any)=>matches(f,where)),data),updateMany:async({where,data}:any)=>{const rows=state.invoices.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}},findFirst:async({where}:any)=>invoice(state.invoices.find((f:any)=>matches(f,where))),count:async({where}:any)=>state.invoices.filter((f:any)=>matches(f,where)).length},
    cartaoParcela:{count:async({where}:any)=>state.links.filter((v:any)=>matches(v,where)).length,findFirst:async({where}:any)=>{const v=state.links.find((v:any)=>matches(v,where));if(!v)return null;const p=state.installments.find((p:any)=>p.id===v.parcelaId);return {...v,fatura:invoice(state.invoices.find((f:any)=>f.id===v.faturaId)),parcela:{...p,lancamento:state.entries.find((e:any)=>e.id===p.lancamentoId)}}},update:async({where,data}:any)=>update(state.links.find((v:any)=>matches(v,where)),data),create:async({data}:any)=>{if(state.links.some((v:any)=>v.parcelaId===data.parcelaId))throw Object.assign(Error('unique'),{code:'P2002'});const row={id:state.links.length+1,...data};state.links.push(row);return row},findMany:async({where}:any={})=>state.links.filter((v:any)=>matches(v,where)).map((v:any)=>({...v,parcela:state.installments.find((p:any)=>p.id===v.parcelaId),fatura:invoice(state.invoices.find((f:any)=>f.id===v.faturaId))})),delete:async({where}:any)=>{state.links=state.links.filter((v:any)=>v.id!==where.id)}},
    parcelaFinanceiro:{findMany:async({where}:any)=>state.installments.filter((p:any)=>matches(p,where)).map((p:any)=>({...p,lancamento:state.entries.find((e:any)=>e.id===p.lancamentoId)})),update:async({where,data}:any)=>update(state.installments.find((p:any)=>matches(p,where)),data),updateMany:async({where,data}:any)=>{const rows=state.installments.filter((r:any)=>matches(r,where));rows.forEach((r:any)=>update(r,data));return{count:rows.length}},count:async({where}:any)=>state.installments.filter((p:any)=>matches(p,where)).length},
  }
  const clone=(v:any):any=>v instanceof Date?new Date(v):v instanceof Decimal?v.toString():Array.isArray(v)?v.map(clone):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,clone(x)])):v
  let queue=Promise.resolve()
  db.$transaction=(fn:any)=>{const result=queue.then(async()=>{const snapshot=clone(state);try{return await fn(db)}catch(e){state=snapshot;throw e}});queue=result.catch(()=>{});return result}
  return {service:new PlanejamentoFinanceiroService(db as PrismaClient),state:()=>state,db}
}
const movement=(overrides:any={})=>({chaveOperacao:randomUUID(),tipo:'DEPOSITO' as const,valor:20,data:today,contaFinanceiraId:12,...overrides})

function parcelamentoComDiasVariaveis() {
  const fixture = setup()
  const original = ['2026-11-25', '2026-12-26', '2027-01-25', '2027-02-25', '2027-03-26', '2027-04-25', '2027-05-26', '2027-06-25', '2027-07-26', '2027-08-25']
  Object.assign(fixture.state().cards[0], { diaFechamento: 18, diaVencimento: 25 })
  fixture.state().installments = original.map((day, index) => ({
    id: 40 + index, lancamentoId: 30, numero: index + 1, valor: '250',
    vencimento: startOfDay(day), contaFinanceira: 12, pago: index < 2, ignorado: false,
    ...(index < 2 ? { valorPago: '250', dataPagamento: startOfDay(day), formaPagamento: 'PIX' } : {}),
  }))
  return { ...fixture, original }
}

test('vincula dez parcelas com dias variáveis sem pular março nem agrupar abril, junho e agosto', async () => {
  const { service, state, original } = parcelamentoComDiasVariaveis()
  const pagas = structuredClone(state().installments.slice(0, 2))
  await service.vincular(10, 20, 30)
  assert.deepEqual(state().installments.slice(0, 2), pagas)
  assert.deepEqual(state().installments.slice(2).map((p: any) => financialDateKey(p.vencimento)),
    ['2027-01-25', '2027-02-25', '2027-03-25', '2027-04-25', '2027-05-25', '2027-06-25', '2027-07-25', '2027-08-25'])
  assert.deepEqual(state().invoices.map((f: any) => f.valor), Array(8).fill('250'))
  assert.deepEqual(state().links.map((v: any) => financialDateKey(v.vencimentoOriginal)), original.slice(2))
  assert.ok(state().installments.slice(2).every((p: any) => !p.pago && p.contaFinanceira === 12))
  assert.equal(state().ledger.length, 0)
})

test('recalcular corrige vínculos legados com meses repetidos e redistribui os totais sem alterar pagamentos', async () => {
  const { service, state } = parcelamentoComDiasVariaveis()
  const pagas = structuredClone(state().installments.slice(0, 2))
  const antigas = ['2027-01-25', '2027-02-25', '2027-04-25', '2027-04-25', '2027-06-25', '2027-06-25', '2027-08-25', '2027-08-25']
  for (const [i, parcela] of state().installments.slice(2).entries()) {
    const referencia = antigas[i].slice(0, 7)
    let fatura = state().invoices.find((f: any) => f.referencia === referencia)
    if (!fatura) {
      fatura = { id: 50 + state().invoices.length, cartaoId: 20, contaId: 10, referencia, fechamento: startOfDay(`${referencia}-18`), vencimento: startOfDay(antigas[i]), valor: '0', paga: false }
      state().invoices.push(fatura)
    }
    state().links.push({ id: 100 + i, parcelaId: parcela.id, faturaId: fatura.id, vencimentoOriginal: parcela.vencimento, contaOriginalId: 12 })
    fatura.valor = new Decimal(fatura.valor).plus(parcela.valor).toString()
    parcela.vencimento = startOfDay(antigas[i])
  }
  await service.recalcularVinculo(10, 30)
  assert.deepEqual(state().installments.slice(0, 2), pagas)
  assert.deepEqual(state().installments.slice(2).map((p: any) => financialDateKey(p.vencimento)),
    ['2027-01-25', '2027-02-25', '2027-03-25', '2027-04-25', '2027-05-25', '2027-06-25', '2027-07-25', '2027-08-25'])
  assert.equal(state().invoices.reduce((sum: number, f: any) => sum + Number(f.valor), 0), 2000)
  assert.ok(state().invoices.every((f: any) => f.valor === '250'))
  assert.equal(state().links.length, 8)
  assert.equal(state().ledger.length, 0)
})
test('depósito entre contas move os valores para a reserva e registra a saída operacional',async()=>{const {service,state}=setup();await service.movimentar(10,7,1,movement());assert.equal(state().boxes[0].saldo,'120');assert.equal(state().ledger.length,1);assert.deepEqual(state().ledger.map((r:any)=>[r.contasFinanceiroId,r.tipo]),[[12,'DESPESA']]);assert.ok(state().ledger.every((r:any)=>r.parcelas.create.pago));assert.equal(state().movements[0].lancamentoId,state().ledger[0].id)})
test('entrada e saída diretas alteram somente a caixinha, sem lançamentos ou categorias',async()=>{const{service,state}=setup();await service.movimentar(10,7,1,movement({contaFinanceiraId:null}));await service.movimentar(10,7,1,movement({tipo:'SAQUE',valor:10,contaFinanceiraId:null}));assert.equal(state().boxes[0].saldo,'110');assert.equal(state().ledger.length,0);assert.equal(state().categories.length,0);assert.ok(state().movements.every((m:any)=>m.lancamentoId===null))})
test('repetir a mesma operação não duplica dinheiro e alterar o valor com a mesma chave falha',async()=>{const{service,state}=setup(),input=movement();await service.movimentar(10,7,1,input);await service.movimentar(10,7,1,input);assert.equal(state().boxes[0].saldo,'120');assert.equal(state().movements.length,1);await assert.rejects(service.movimentar(10,7,1,{...input,valor:30}),/outros dados/);assert.equal(state().boxes[0].saldo,'120')})
test('dois saques não permitem gastar além do saldo',async()=>{const{service,state}=setup();const results=await Promise.allSettled([service.movimentar(10,7,1,movement({tipo:'SAQUE',valor:70})),service.movimentar(10,7,1,movement({tipo:'SAQUE',valor:70}))]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(state().boxes[0].saldo,'30');assert.equal(state().ledger.length,1)})
test('conta e caixinha de outro cliente não podem receber uma movimentação',async()=>{const{service,state}=setup();await assert.rejects(service.movimentar(10,7,1,movement({contaFinanceiraId:13})),/Conta financeira/);await assert.rejects(service.movimentar(99,7,1,movement()),/Caixinha/);assert.equal(state().ledger.length,0);assert.equal(state().boxes[0].saldo,'100')})
test('depósito agendado só pode ser confirmado uma vez na mesma competência',async()=>{const{service,state}=setup();const competencia=today.slice(0,7);await service.movimentar(10,7,1,movement({competencia}));await assert.rejects(service.movimentar(10,7,1,movement({competencia})),/agendamento já/);assert.equal(state().boxes[0].saldo,'120');assert.equal(state().ledger.length,1)})
test('parcelas são vinculadas a faturas mensais e vínculo repetido não duplica valores',async()=>{const{service,state}=setup();await service.vincular(10,20,30);await service.vincular(10,20,30);assert.equal(state().links.length,2);assert.deepEqual(state().invoices.map((f:any)=>f.referencia),['2026-12','2027-01']);assert.deepEqual(state().invoices.map((f:any)=>String(f.valor)),['100','100']);assert.ok(state().installments.every((p:any)=>p.contaFinanceira===12))})
test('cartão de outra conta não aceita vínculo',async()=>{const{service,state}=setup();await assert.rejects(service.vincular(99,20,30),/Cartão/);assert.equal(state().links.length,0)})
test('pagamento com baixa efetiva somente as parcelas da fatura e é idempotente',async()=>{const{service,state}=setup();await service.vincular(10,20,30);const input={chaveOperacao:randomUUID(),data:today,contaFinanceiraId:12,efetivarLancamentos:true};await service.pagarFatura(10,50,input);await service.pagarFatura(10,50,input);assert.equal(state().ledger.length,0);assert.equal(state().installments[0].pago,true);assert.equal(state().installments[1].pago,false);assert.equal(state().entries[0].status,'PARCIAL');assert.equal(state().invoices[0].paga,true)})
test('clientes antigos com opção sem baixa também efetivam os itens sem novo lançamento',async()=>{const{service,state}=setup();await service.vincular(10,20,30);await service.pagarFatura(10,50,{chaveOperacao:randomUUID(),data:today,contaFinanceiraId:12,efetivarLancamentos:false});assert.equal(state().installments[0].pago,true);await service.efetivarFatura(10,50);await service.efetivarFatura(10,50);assert.equal(state().installments[0].pago,true);assert.equal(state().ledger.length,0)})
test('pagamento fora do escopo e desvínculo de fatura paga são rejeitados',async()=>{const{service,state}=setup();await service.vincular(10,20,30);const input={chaveOperacao:randomUUID(),data:today,contaFinanceiraId:12,efetivarLancamentos:true};await assert.rejects(service.pagarFatura(99,50,input),/Fatura/);await service.pagarFatura(10,50,input);await assert.rejects(service.desvincular(10,30),/fatura paga/);assert.equal(state().links.length,2)})
test('desvínculo mantém a conta e restaura vencimentos sem movimentar dinheiro',async()=>{const{service,state}=setup();await service.vincular(10,20,30);await service.desvincular(10,30);assert.equal(state().links.length,0);assert.equal(state().installments[0].contaFinanceira,12);assert.equal(financialDateKey(state().installments[0].vencimento),'2026-12-01');assert.equal(state().invoices[0].valor,'0');assert.equal(state().ledger.length,0)})


test('lista despesas elegíveis sem filtro de período e pesquisa também pelo código', async () => {
  const { service, db } = setup();
  let consulta: any;
  db.lancamentoFinanceiro.findMany = async (query: any) => {
    consulta = query;
    return [{ id: 30, Uid: 'FIN30', descricao: 'Compra antiga', valorTotal: '200.50', dataLancamento: new Date('2020-01-10T03:00:00Z'), tipo: 'DESPESA', origemSistema: 'MANUAL', ignorado: false, recorrencia: null, parcelas: [{ pago: false, valor: 100, ignorado: false }, { pago: false, valor: 100.5, ignorado: false }] }];
  };
  db.lancamentoFinanceiro.count = async ({ where }: any) => {
    assert.deepEqual(where, consulta.where);
    return 16;
  };
  const result = await service.lancamentosDisponiveis(10, '  FIN30  ', 2);
  assert.equal(consulta.where.contaId, 10);
  assert.equal(consulta.where.tipo, 'DESPESA');
  assert.equal(consulta.where.recorrencia, undefined);
  assert.equal(consulta.where.formaPagamento, undefined);
  assert.equal(consulta.where.recorrente, undefined);
  assert.equal(consulta.where.dataLancamento, undefined);
  assert.deepEqual(consulta.where.OR, [{ descricao: { contains: 'FIN30' } }, { Uid: { contains: 'FIN30' } }]);
  assert.equal(consulta.where.parcelas, undefined);
  assert.equal(result.items[0].podeVincular, true);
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
    state().installments.forEach((p: any) => p[field] = true);
    await assert.rejects(service.vincular(10, 20, 30), /totalmente paga|Reative a despesa/);
  }
  const { service, state } = setup();
  state().entries[0].recorrencia = { ativo: true };
  await assert.rejects(service.vincular(10, 20, 30), /despesa avulsa ou parcelada/);
});


test('compra única aceita vínculo mesmo cadastrada como à vista ou em outra forma de pagamento', async () => {
  const { service, state } = setup();
  state().installments.splice(1);
  Object.assign(state().entries[0], { recorrente: false, formaPagamento: 'DINHEIRO', valorTotal: '78.93' });
  state().installments[0].valor = '78.93';
  await service.vincular(10, 20, 30);
  assert.equal(state().links.length, 1);
  assert.equal(state().invoices[0].valor, '78.93');
  assert.equal(state().entries[0].formaPagamento, 'CREDITO');
  await service.desvincular(10, 30);
  assert.equal(state().links.length, 0);
  assert.equal(state().installments[0].contaFinanceira, 12);
});
test('lista compras únicas pagas com explicação e mantém a baixa protegida', async () => {
  const { service, db, state } = setup();
  state().installments.splice(1);
  state().installments[0].pago = true;
  db.lancamentoFinanceiro.findMany = async () => [{ ...state().entries[0], valorTotal: '100', parcelas: state().installments }];
  db.lancamentoFinanceiro.count = async () => 1;
  const result = await service.lancamentosDisponiveis(10, '');
  assert.equal(result.items[0]._count.parcelas, 1);
  assert.equal(result.items[0].podeVincular, false);
  assert.match(result.items[0].motivo!, /totalmente paga/g);
  await assert.rejects(service.vincular(10, 20, 30), /totalmente paga/g);
  assert.equal(state().links.length, 0);
  assert.equal(state().installments[0].pago, true);
});
test('consulta rápida de vínculo respeita a conta e bloqueia desvínculo depois do pagamento', async () => {
  const { service, state, db } = setup();
  // Completa as relações que o Prisma entrega na consulta de detalhes.
  const find = db.lancamentoFinanceiro.findFirst;
  db.lancamentoFinanceiro.findFirst = async (query: any) => {
    const item = await find(query);
    if (item) for (const p of item.parcelas) if (p.cartaoVinculo) p.cartaoVinculo.fatura.cartao = state().cards[0];
    return item;
  };
  await assert.rejects(service.vinculoLancamento(99, 30), /não encontrado/);
  assert.equal((await service.vinculoLancamento(10, 30)).podeVincular, true);
  await service.vincular(10, 20, 30);
  const info = await service.vinculoLancamento(10, 30);
  assert.equal(info.cartao?.id, 20);
  assert.equal(info.faturas.length, 2);
  assert.equal(info.podeDesvincular, true);
  state().invoices[0].paga = true;
  assert.equal((await service.vinculoLancamento(10, 30)).podeDesvincular, false);
});

test('pagamento usa a conta da baixa nas parcelas e preserva a conta original do lançamento', async () => {
  const { service, state } = setup();
  state().accounts.push({ id: 14, contaId: 10, finalidade: 'OPERACIONAL' }, { id: 15, contaId: 10, finalidade: 'OPERACIONAL' });
  state().installments[1].contaFinanceira = 14;
  await service.vincular(10, 20, 30);
  assert.equal(state().entries[0].contasFinanceiroId, 12);
  assert.deepEqual(state().installments.map((p: any) => p.contaFinanceira), [12, 14]);
  await service.pagarFatura(10, 50, { chaveOperacao: randomUUID(), data: today, contaFinanceiraId: 15, efetivarLancamentos: true });
  await service.pagarFatura(10, 51, { chaveOperacao: randomUUID(), data: today, contaFinanceiraId: 15, efetivarLancamentos: false });
  await service.efetivarFatura(10, 51);
  assert.equal(state().entries[0].contasFinanceiroId, 12);
  assert.deepEqual(state().installments.map((p: any) => p.contaFinanceira), [15, 15]);
  assert.equal(state().ledger.length, 0);
  assert.equal(state().entries[0].status, 'PAGO');
  assert.deepEqual(state().invoices.map((f: any) => f.contaPagamentoId), [15, 15]);
  const caixa = calcularMovimentacoesRealizadasPorConta([
    ...state().installments.map((p: any) => ({ ...p, cartaoVinculo: { id: p.id }, lancamento: state().entries[0] })),
    ...state().ledger.flatMap((l: any) => [{ ...l.parcelas.create, lancamento: l }]),
  ], new Date(`${today}T23:59:59-03:00`));
  assert.equal(caixa.get(12), undefined);
  assert.equal(caixa.get(14), undefined);
  assert.equal(caixa.get(15)?.variacao, -200);
});

test('cartão opcional nunca permite vincular receita, lançamento sem conta ou conta interna', async () => {
  for (const account of [null, 11, 13, 21]) {
    const { service, state } = setup();
    state().accounts.push({ id: 21, contaId: 10, finalidade: 'CARTAO' });
    state().entries[0].contasFinanceiroId = account;
    await assert.rejects(service.vincular(10, 20, 30), /conta financeira|Conta financeira/);
    assert.equal(state().links.length, 0);
  }
  const { service, state } = setup();
  state().entries[0].tipo = 'RECEITA';
  await assert.rejects(service.vincular(10, 20, 30), /despesa/);
  assert.equal(state().links.length, 0);
});

test('desvincular não sobrescreve a conta atual com o snapshot e repara o controle em vínculos antigos', async () => {
  const { service, state } = setup();
  await service.vincular(10, 20, 30);
  state().installments[0].contaFinanceira = 14;
  state().installments[1].contaFinanceira = 21; // Comportamento antigo.
  await service.desvincular(10, 30);
  assert.deepEqual(state().installments.map((p: any) => p.contaFinanceira), [14, 12]);
  assert.equal(state().entries[0].contasFinanceiroId, 12);
});

test('criação mantém conta operacional obrigatória com ou sem cartão, inclusive via conta padrão', async () => {
  for (const tipo of ['RECEITA', 'DESPESA'] as const) {
    for (const cartaoCreditoId of [undefined, 20]) {
      const { db, state } = setup();
      db.parcelaFinanceiro.createMany = async ({ data }: any) => {
        state().installments.push(...data.map((p: any, i: number) => ({ ...p, id: 100 + i })));
        return { count: data.length };
      };
      const payload = { descricao: 'Compra ou receita QA', tipo, cartaoCreditoId, formaPagamento: 'CREDITO' as const, categoriaId: 1, contasFinanceiroId: null, dataLancamento: today, valorTotal: 100, parcelas: 1 };
      await assert.rejects(criarLancamentoFinanceiro(db, 10, payload, { skipNotification: true }), /conta financeira/);
      db.parametrosConta.findUnique = async () => ({ contaFinanceiraPadraoId: 12 });
      const created = await criarLancamentoFinanceiro(db, 10, payload, { skipNotification: true });
      assert.equal(created.lancamento.contasFinanceiroId, 12);
      assert.equal(state().installments.at(-1).contaFinanceira, 12);
      await assert.rejects(criarLancamentoFinanceiro(db, 10, { ...payload, contasFinanceiroId: 11 }, { skipNotification: true }), /Conta financeira invalida/);
    }
  }
});

test('pagamento concorrente da mesma parcela efetiva uma vez sem criar lançamentos', async () => {
  const { service, state, db } = setup()
  await service.vincular(10, 20, 30)
  const pagar = () => db.$transaction((tx: any) => pagarParcelaCartao(tx, 10, 40, { valor: 100, data: startOfDay(today), contaPagamento: 12, metodoPagamento: 'PIX' }))
  const results = await Promise.allSettled([pagar(), pagar()])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(state().ledger.length, 0)
  assert.equal(state().invoices[0].paga, true)
  assert.equal(state().installments[0].contaFinanceira, 12)
})

test('erro ao concluir a fatura reverte a baixa individual inteira', async () => {
  const { service, state, db } = setup()
  await service.vincular(10, 20, 30)
  db.faturaCartao.update = async () => { throw new Error('falha ao concluir') }
  await assert.rejects(db.$transaction((tx: any) => pagarParcelaCartao(tx, 10, 40, { valor: 100, data: startOfDay(today), contaPagamento: 12, metodoPagamento: 'PIX' })), /falha ao concluir/)
  assert.equal(state().installments[0].pago, false)
  assert.equal(state().ledger.length, 0)
  assert.equal(state().invoices[0].paga, false)
})

test('parcelamento parcialmente pago vincula só as pendentes e preserva histórico e numeração', async () => {
  const { service, state } = setup()
  Object.assign(state().installments[0], { pago: true, valorPago: '100', dataPagamento: new Date('2026-11-02T03:00:00Z'), formaPagamento: 'PIX' })
  const antes = structuredClone(state().installments[0])
  await service.vincular(10, 20, 30)
  await service.vincular(10, 20, 30)
  assert.deepEqual(state().installments[0], antes)
  assert.deepEqual(state().links.map((v: any) => v.parcelaId), [41])
  assert.deepEqual(state().invoices.map((f: any) => [f.referencia, f.valor]), [['2027-01', '100']])
  assert.equal(state().installments[1].numero, 2)
  assert.equal((await service.vinculoLancamento(10, 30)).podeDesvincular, true)
  await service.desvincular(10, 30)
  assert.deepEqual(state().installments[0], antes)
  assert.equal(state().links.length, 0)
  await service.vincular(10, 20, 30)
  await service.pagarFatura(10, 50, { chaveOperacao: randomUUID(), data: today, contaFinanceiraId: 12, efetivarLancamentos: true })
  assert.deepEqual(state().installments[0], antes)
  assert.equal(state().installments[1].pago, true)
  assert.equal(state().entries[0].status, 'PAGO')
  assert.equal(state().ledger.length, 0)
})

test('falha na baixa consolidada reverte a fatura e todas as parcelas', async () => {
  const { service, state, db } = setup()
  state().installments[1].vencimento = state().installments[0].vencimento
  await service.vincular(10, 20, 30)
  const update = db.parcelaFinanceiro.updateMany
  db.parcelaFinanceiro.updateMany = async (args: any) => {
    if (args.where.id === 41) throw Error('falha na segunda baixa')
    return update(args)
  }
  await assert.rejects(service.pagarFatura(10, 50, { chaveOperacao: randomUUID(), data: today, contaFinanceiraId: 12, efetivarLancamentos: true }), /segunda baixa/)
  assert.ok(state().installments.every((p: any) => !p.pago))
  assert.equal(state().invoices[0].paga, false)
  assert.equal(state().ledger.length, 0)
})

test('parcelas pagas entre as pendentes não antecipam o vencimento das seguintes', async () => {
  const { service, state } = setup()
  state().installments[1].pago = true
  state().installments.push({ ...state().installments[0], id: 42, numero: 3, vencimento: new Date('2027-02-01T03:00:00Z') })
  await service.vincular(10, 20, 30)
  assert.deepEqual(state().invoices.map((f: any) => f.referencia), ['2026-12', '2027-02'])
  assert.deepEqual(state().links.map((v: any) => v.parcelaId), [40, 42])
})

test('vínculo pula faturas quitadas e mantém as pendentes em meses distintos, sem alterar o histórico', async () => {
  const { service, state } = setup()
  state().installments.unshift({ ...state().installments[0], id: 39, numero: 0, vencimento: new Date('2026-11-01T03:00:00Z'), pago: true, valorPago: '100', dataPagamento: new Date('2026-11-01T03:00:00Z') })
  const paga = structuredClone(state().installments[0])
  state().invoices.push({ id: 90, contaId: 10, cartaoId: 20, referencia: '2026-12', valor: '500', paga: true, pagaEm: new Date(), pagamentoId: 99 })
  const faturaPaga = structuredClone(state().invoices[0])
  await service.vincular(10, 20, 30)
  await service.vincular(10, 20, 30)
  assert.deepEqual(state().installments[0], paga)
  assert.deepEqual(state().invoices[0], faturaPaga)
  assert.deepEqual(state().invoices.slice(1).map((f: any) => [f.referencia, f.valor]), [['2027-01', '100'], ['2027-02', '100']])
  assert.equal(state().links.length, 2)
  assert.ok(state().installments.slice(1).every((p: any) => !p.pago))
  assert.equal(state().ledger.length, 0)
  await service.recalcularVinculo(10, 30)
  assert.deepEqual(state().invoices[0], faturaPaga)
  assert.deepEqual(state().invoices.slice(1).map((f: any) => [f.referencia, f.valor]), [['2027-01', '100'], ['2027-02', '100']])
  await service.desvincular(10, 30)
  assert.deepEqual(state().installments.slice(1).map((p: any) => financialDateKey(p.vencimento)), ['2026-12-01', '2027-01-01'])
})

test('pula vários meses pagos e também uma fatura paga no meio da sequência', async () => {
  const { service, state } = setup()
  for (const [i, mes] of ['2026-12', '2027-01', '2027-03'].entries()) {
    state().invoices.push({ id: 90 + i, contaId: 10, cartaoId: 20, referencia: mes, valor: '500', paga: true })
  }
  const quitadas = structuredClone(state().invoices)
  await service.vincular(10, 20, 30)
  assert.deepEqual(state().invoices.slice(0, 3), quitadas)
  assert.deepEqual(state().invoices.slice(3).map((f: any) => f.referencia), ['2027-02', '2027-04'])
  assert.equal(state().ledger.length, 0)
})

test('fatura paga de outro cartão ou outra conta não desloca as parcelas', async () => {
  const { service, state } = setup()
  state().invoices.push({ id: 90, contaId: 10, cartaoId: 21, referencia: '2026-12', paga: true }, { id: 91, contaId: 99, cartaoId: 22, referencia: '2027-01', paga: true })
  await service.vincular(10, 20, 30)
  assert.deepEqual(state().invoices.slice(2).map((f: any) => f.referencia), ['2026-12', '2027-01'])
})

test('saque de 200 valida a caixinha e gera só uma entrada na conta selecionada', async () => {
  const { service, state } = setup()
  await assert.rejects(service.movimentar(10, 7, 1, movement({ tipo: 'SAQUE', valor: 200 })), /Saldo insuficiente/)
  assert.equal(state().boxes[0].saldo, '100')
  assert.equal(state().ledger.length, 0)
  await service.movimentar(10, 7, 1, movement({ valor: 100, contaFinanceiraId: null }))
  const entrada = movement({ tipo: 'SAQUE', valor: 200 })
  const result = await service.movimentar(10, 7, 1, entrada)
  await service.movimentar(10, 7, 1, entrada)
  assert.equal(state().boxes[0].saldo, '0')
  assert.equal(state().ledger.length, 1)
  assert.deepEqual(state().ledger.map((l: any) => [l.tipo, l.contasFinanceiroId, String(l.valorTotal)]), [['RECEITA', 12, '200']])
  assert.equal(result.lancamentoId, state().ledger[0].id)
})

test('falha no registro do movimento reverte o saldo e o lançamento da conta', async () => {
  const { service, state, db } = setup()
  db.caixinhaMovimento.create = async () => { throw Error('Falha no histórico') }
  await assert.rejects(service.movimentar(10, 7, 1, movement()), /Falha no histórico/)
  assert.equal(state().boxes[0].saldo, '100')
  assert.equal(state().ledger.length, 0)
  assert.equal(state().movements.length, 0)
})

test('repetição de movimento reconhece a data civil que o MySQL devolve em UTC', async () => {
  const { service, state } = setup()
  const input = movement()
  await service.movimentar(10, 7, 1, input)
  state().movements[0].data = new Date(`${today}T00:00:00.000Z`)
  await service.movimentar(10, 7, 1, input)
  assert.equal(state().boxes[0].saldo, '120')
  assert.equal(state().movements.length, 1)
  assert.equal(state().ledger.length, 1)
})

test('despesa acima do limite só cria vínculos depois da confirmação e não duplica ao repetir', async () => {
  const { service, state } = setup()
  state().cards[0].limite = 150
  let confirmacao = ''
  await assert.rejects(service.vincular(10, 20, 30), (error: any) => {
    assert.equal(error.code, 'CARTAO_LIMITE_EXCEDIDO')
    assert.equal(error.details.valorDespesa, 200)
    assert.equal(error.details.disponivel, 150)
    assert.equal(error.details.excedente, 50)
    confirmacao = error.details.confirmacao
    return true
  })
  assert.equal(state().links.length, 0)
  assert.equal(state().invoices.length, 0)
  assert.ok(state().installments.every((p: any) => !p.pago))
  await service.vincular(10, 20, 30, confirmacao)
  await service.vincular(10, 20, 30, confirmacao)
  assert.equal(state().links.length, 2)
  assert.equal(state().ledger.length, 0)
})

test('confirmação desatualizada exige novo aviso e parcelas já pagas não consomem novo limite', async () => {
  const { service, state } = setup()
  state().cards[0].limite = 50
  state().installments[0].pago = true
  let confirmacao = ''
  await assert.rejects(service.vincular(10, 20, 30), (e: any) => {
    assert.equal(e.details.valorDespesa, 100)
    confirmacao = e.details.confirmacao
    return true
  })
  state().cards[0].limite = 60
  let atualizada = ''
  await assert.rejects(service.vincular(10, 20, 30, confirmacao), (e: any) => {
    assert.equal(e.details.disponivel, 60)
    assert.notEqual(e.details.confirmacao, confirmacao)
    atualizada = e.details.confirmacao
    return true
  })
  assert.equal(state().links.length, 0)
  await service.vincular(10, 20, 30, atualizada)
  assert.deepEqual(state().links.map((v: any) => v.parcelaId), [41])
})

test('resumo do cartão escolhe a primeira fatura com saldo sem limitar a busca aos três primeiros meses', async () => {
  const { service, state, db } = setup()
  state().installments = []
  for (let i = 0; i < 6; i++) {
    const mes = `2026-${String(i + 1).padStart(2, '0')}`
    state().invoices.push({ id: 90 + i, cartaoId: 20, contaId: 10, valor: 100, paga: false, referencia: mes, vencimento: new Date(`${mes}-05T00:00:00Z`), fechamento: new Date(`${mes}-01T00:00:00Z`) })
    state().installments.push({ id: 100 + i, lancamentoId: 30, numero: i + 1, valor: 100, pago: i < 4 })
    state().links.push({ id: 200 + i, faturaId: 90 + i, parcelaId: 100 + i })
  }
  const [cartao] = await service.cartoes(10)
  assert.equal(cartao.utilizado, 200)
  assert.equal(cartao.disponivel, 9800)
  assert.deepEqual(cartao.faturas.map(f => [f.referencia, f.saldoDevedor]), [['2026-05', 100], ['2026-06', 100]])
})

test('exclui cartão sem vínculo, preserva contas e faturas e não permite reativação', async () => {
  const { service, state } = setup()
  state().invoices.push({ id: 50, contaId: 10, cartaoId: 20, valor: '0', paga: false })
  await service.excluirCartao(10, 20)
  assert.equal(state().cards[0].ativo, false)
  assert.ok(state().cards[0].excluidoEm instanceof Date)
  assert.equal(state().invoices.length, 1)
  assert.equal(state().accounts.length, 3)
  assert.equal((await service.cartoes(10)).length, 0)
  await assert.rejects(service.salvarCartao(10, { nome: 'Reativar', ativo: true } as any, 20), /Cartão não encontrado/)
  await assert.rejects(service.vincular(10, 20, 30), /Cartão não encontrado/)
})
test('qualquer vínculo impede exclusão do cartão, inclusive parcelas pagas', async () => {
  const { service, state } = setup()
  await service.vincular(10, 20, 30)
  await assert.rejects(service.excluirCartao(10, 20), /parcelas vinculadas/)
  state().installments.forEach((p: any) => { p.pago = true })
  state().invoices.forEach((f: any) => { f.paga = true })
  const [card] = await service.cartoes(10)
  assert.equal(card.possuiParcelasVinculadas, true)
  assert.equal(card.faturas.length, 0)
  await assert.rejects(service.excluirCartao(10, 20), /parcelas vinculadas/)
  assert.equal(state().cards[0].excluidoEm, null)
  assert.equal(state().links.length, 2)
})
test('exclusão de cartão respeita a conta e rejeita repetição', async () => {
  const { service, state } = setup()
  await assert.rejects(service.excluirCartao(99, 20), /Cartão não encontrado/)
  assert.equal(state().cards[0].excluidoEm, null)
  await service.excluirCartao(10, 20)
  await assert.rejects(service.excluirCartao(10, 20), /Cartão não encontrado/)
})
test('vincular e excluir simultaneamente não deixam cartão excluído com parcelas', async () => {
  for (const excluirPrimeiro of [true, false]) {
    const { service, state } = setup()
    const operations = excluirPrimeiro
      ? [service.excluirCartao(10, 20), service.vincular(10, 20, 30)]
      : [service.vincular(10, 20, 30), service.excluirCartao(10, 20)]
    const results = await Promise.allSettled(operations)
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
    assert.equal(Boolean(state().cards[0].excluidoEm) && state().links.length > 0, false)
  }
})
test('caixinha com saldo não pode ser excluída', async () => {
  const { service, state } = setup()
  await assert.rejects(service.excluirCaixinha(10, 1), /Retire o saldo/)
  assert.equal(state().boxes[0].excluidaEm, null)
  assert.equal(state().boxes[0].saldo, '100')
})
test('caixinha sem saldo sai da lista e preserva todos os movimentos e lançamentos', async () => {
  const { service, state } = setup()
  await service.movimentar(10, 7, 1, movement({ tipo: 'SAQUE', valor: 100 }))
  const movements = JSON.stringify(state().movements)
  const ledgerIds = state().ledger.map((row: any) => row.id)
  await service.excluirCaixinha(10, 1)
  assert.ok(state().boxes[0].excluidaEm instanceof Date)
  assert.equal(state().boxes[0].ativa, false)
  assert.equal(JSON.stringify(state().movements), movements)
  assert.deepEqual(state().ledger.map((row: any) => row.id), ledgerIds)
  assert.equal((await service.caixinhas(10)).length, 0)
  await assert.rejects(service.movimentar(10, 7, 1, movement()), /Caixinha não encontrada/)
  await assert.rejects(service.salvarCaixinha(10, { nome: 'Reativar', ativa: true } as any, 1), /Caixinha não encontrada/)
})
test('exclusão de caixinha respeita a conta e rejeita repetição', async () => {
  const { service, state } = setup()
  state().boxes[0].saldo = '0'
  await assert.rejects(service.excluirCaixinha(99, 1), /Caixinha não encontrada/)
  await service.excluirCaixinha(10, 1)
  await assert.rejects(service.excluirCaixinha(10, 1), /Caixinha não encontrada/)
})
