import { prisma } from '../../utils/prisma';
import { parcelaDeContaContabilizada } from '../financeiro/contaFinanceiraCalculosPolicy';
import { addMonths, startOfMonth } from '../../helpers/financialDate';
import { calcularScoreCliente, type ParcelaCliente } from './clienteFinanceiroPolicy';
import type { Prisma } from '../../../generated';

/** Uma consulta para os clientes da página, sem N+1 nem dados de outras contas. */
export async function scoresDaPagina(contaId: number, clientes: { id: number }[], agora = new Date(), db = prisma) {
  if (!clientes.length) return new Map<number, ReturnType<typeof calcularScoreCliente>>();
  const parcelas = await db.parcelaFinanceiro.findMany({
    where: {
      ...parcelaDeContaContabilizada,
      ignorado: false,
      AND: [{ OR: [{ pago: false }, { dataPagamento: { gte: addMonths(startOfMonth(agora), -11) } }] }],
      lancamento: { contaId, clienteId: { in: clientes.map(c => c.id) }, tipo: 'RECEITA', ignorado: false },
    },
    select: { id: true, valor: true, valorPago: true, pago: true, vencimento: true, dataPagamento: true, lancamento: { select: { clienteId: true, tipo: true } } },
  });
  const grupos = new Map<number, ParcelaCliente[]>();
  for (const parcela of parcelas) {
    const id = parcela.lancamento.clienteId!;
    if (!grupos.has(id)) grupos.set(id, []);
    grupos.get(id)!.push(parcela);
  }
  return new Map(clientes.map(c => [c.id, calcularScoreCliente(grupos.get(c.id) || [], agora)]));
}

/** Score é derivado: ranqueia todos os IDs filtrados antes de carregar a página. */
export async function paginaClientesPorScore(
  contaId: number,
  where: Prisma.ClientesFornecedoresWhereInput,
  options: { page: number; pageSize: number; order: 'asc' | 'desc' },
  agora = new Date(),
  db = prisma,
) {
  const batchSize = 500;
  const ranking: { id: number; score: ReturnType<typeof calcularScoreCliente> }[] = [];
  let ultimoId = 0;
  // Busca apenas IDs e os dados financeiros necessários em lotes limitados.
  // Os cadastros completos são carregados somente para a página resultante.
  for (;;) {
    const clientes = await db.clientesFornecedores.findMany({
      where: { AND: [where, { contaId, id: { gt: ultimoId } }] },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
    });
    if (!clientes.length) break;
    const scores = await scoresDaPagina(contaId, clientes, agora, db);
    for (const cliente of clientes) ranking.push({ id: cliente.id, score: scores.get(cliente.id)! });
    ultimoId = clientes[clientes.length - 1].id;
    if (clientes.length < batchSize) break;
  }
  const direction = options.order === 'desc' ? -1 : 1;
  ranking.sort((a, b) => direction * (a.score.valor - b.score.valor) || a.id - b.id);
  const pageRanking = ranking.slice((options.page - 1) * options.pageSize, options.page * options.pageSize);
  if (!pageRanking.length) return [];
  const clientes = await db.clientesFornecedores.findMany({
    where: { AND: [where, { contaId, id: { in: pageRanking.map(cliente => cliente.id) } }] },
  });
  const porId = new Map(clientes.map(cliente => [cliente.id, cliente]));
  return pageRanking.flatMap(({ id, score }) => {
    const cliente = porId.get(id);
    return cliente ? [{ ...cliente, score }] : [];
  });
}
