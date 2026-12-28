import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";

const queries: { model: string; args: any }[] = [];
let vazio = false;
const db = {
  emprestimo: {
    aggregate: async (args: any) => {
      queries.push({ model: "emprestimo", args });
      return { _sum: { principalCentavos: vazio ? null : 200000 }, _count: { id: vazio ? 0 : 12 } };
    },
    count: async (args: any) => { queries.push({ model: "tabela", args }); return 0; },
  },
  emprestimoParcela: { aggregate: async (args: any) => {
    queries.push({ model: "parcela", args });
    if (args.where.recebidoEm !== null) return { _sum: { recebidoCentavos: vazio ? null : 45000 }, _count: { id: vazio ? 0 : 3 } };
    return { _sum: vazio ? { principalCentavos: null, jurosCentavos: null, descontoFixoCentavos: null }
      : args.where.vencimento ? { principalCentavos: 20000, jurosCentavos: 2000, descontoFixoCentavos: 500 }
        : { principalCentavos: 150000, jurosCentavos: 15000, descontoFixoCentavos: 3000 },
    _count: { id: vazio ? 0 : args.where.vencimento ? 2 : 9 } };
  } },
};
const saved = new Map<string, NodeModule | undefined>();
function stub(path: string, exports: unknown) {
  const id = require.resolve(path);
  saved.set(id, require.cache[id]);
  require.cache[id] = { id, filename: id, loaded: true, exports } as NodeModule;
}
let resumoEmprestimos: typeof import('./service')['resumoEmprestimos'];
let tabelaEmprestimos: typeof import('./service')['tabelaEmprestimos'];
before(() => {
  stub('../../utils/prisma', { prisma: db });
  stub('../../hooks/financeiro/socket', { sendFinanceiroUpdated: () => {} });
  stub('../financeiro/tenantMercadoPagoService', {});
  stub('./lembretes', { resumoLembreteSelect: {} });
  ({ resumoEmprestimos, tabelaEmprestimos } = require('./service'));
});
after(() => {
  for (const [id, original] of saved) {
    if (original) require.cache[id] = original;
    else delete require.cache[id];
  }
});
beforeEach(() => { queries.length = 0; vazio = false; });
const filtros = { busca: '', situacao: 'TODOS' as const, inicioVencimento: undefined, fimVencimento: undefined };

test('resume todos os resultados em centavos, separa recebido real de saldo nominal e restringe o tenant', async () => {
  assert.deepEqual(await resumoEmprestimos(23, filtros), {
    totalEmprestadoCentavos: 200000, recebidoCentavos: 45000, aReceberCentavos: 162000, emAtrasoCentavos: 21500,
    emprestimos: 12, parcelasRecebidas: 3, parcelasAbertas: 9, parcelasVencidas: 2,
  });
  assert.equal(queries.length, 4);
  assert.deepEqual(queries[0].args.where, { contaId: 23 });
  for (const query of queries.slice(1)) {
    assert.deepEqual(query.args.where.emprestimo, { contaId: 23 });
    assert.equal(query.args.take, undefined);
    assert.equal(query.args.skip, undefined);
  }
  assert.deepEqual(queries[1].args.where.recebidoEm, { not: null });
  assert.equal(queries[2].args.where.recebidoEm, null);
  assert.equal(queries[3].args.where.vencimento.lt.toISOString().slice(11), '03:00:00.000Z');
});

test('resumo e tabela usam exatamente os mesmos recortes por situação, busca e vencimento', async () => {
  for (const situacao of ['TODOS', 'EM_ANDAMENTO', 'EM_ATRASO', 'QUITADO', 'COMPROVANTE_EM_ANALISE'] as const) {
    queries.length = 0;
    const params = { ...filtros, situacao, busca: '#42', inicioVencimento: '2026-12-01', fimVencimento: '2026-12-31' };
    await resumoEmprestimos(23, params);
    const where = queries[0].args.where;
    assert.equal(where.OR[1].id, 42);
    await tabelaEmprestimos(23, { ...params, page: 1, pageSize: 10, sortBy: 'id', order: 'asc' });
    assert.deepEqual(queries.at(-1)!.args.where, where);
    const range = where.AND.at(-1).parcelas.some.vencimento;
    assert.equal(range.gte.toISOString(), '2026-12-01T03:00:00.000Z');
    assert.equal(range.lte.toISOString(), '2027-01-01T02:59:59.999Z');
  }
});

test('lista vazia produz indicadores zerados', async () => {
  vazio = true;
  const resumo = await resumoEmprestimos(23, filtros);
  assert.ok(Object.values(resumo).every(value => value === 0));
});
