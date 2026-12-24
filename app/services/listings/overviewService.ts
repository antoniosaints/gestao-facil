import Decimal from 'decimal.js';
import { prisma } from '../../utils/prisma';
import { buildLancamentoWhere } from '../../controllers/financeiro/tableFilters';
import type { FinanceiroQueryFilters } from '../../controllers/financeiro/queryFilters';

export type OverviewDomain = 'lancamentos' | 'vendas' | 'ordens' | 'servicos' | 'clientes';
export interface OverviewGroup { key: string; count: number; value?: string }
export interface ListingOverview {
  total: number;
  groups: OverviewGroup[];
  values?: Record<string, string | null>;
}

export async function getListingOverview(domain: OverviewDomain, contaId: number, clienteId?: number): Promise<ListingOverview> {
  const scope = { contaId, ...(clienteId ? { clienteId } : {}) };
  if (domain === 'clientes') {
    const grouped = await prisma.clientesFornecedores.groupBy({
      by: ['tipo', 'status'], where: { contaId }, _count: { id: true },
    });
    const totals = new Map<string, number>([
      ['CLIENTE', 0], ['FORNECEDOR', 0], ['ATIVO', 0], ['INATIVO', 0], ['BLOQUEADO', 0],
    ]);
    for (const group of grouped) {
      totals.set(group.tipo, (totals.get(group.tipo) ?? 0) + group._count.id);
      totals.set(group.status, (totals.get(group.status) ?? 0) + group._count.id);
    }
    return {
      total: grouped.reduce((total, group) => total + group._count.id, 0),
      groups: [...totals].map(([key, count]) => ({ key, count })),
    };
  }
  if (domain === 'servicos') {
    const [groups, prices] = await Promise.all([
      prisma.servicos.groupBy({ by: ['status'], where: { contaId }, _count: { id: true } }),
      prisma.servicos.aggregate({ where: { contaId }, _avg: { preco: true }, _min: { preco: true }, _max: { preco: true } }),
    ]);
    return {
      total: groups.reduce((total, group) => total + group._count.id, 0),
      groups: groups.map(group => ({ key: group.status ? 'ATIVO' : 'INATIVO', count: group._count.id })),
      values: {
        medio: prices._avg.preco?.toString() ?? null,
        minimo: prices._min.preco?.toString() ?? null,
        maximo: prices._max.preco?.toString() ?? null,
      },
    };
  }
  if (domain === 'ordens') {
    const groups = await prisma.ordensServico.groupBy({ by: ['status'], where: scope, _count: { id: true } });
    return { total: groups.reduce((total, group) => total + group._count.id, 0), groups: groups.map(group => ({ key: group.status, count: group._count.id })) };
  }
  if (domain === 'vendas') {
    // Cada grupo é contado uma vez, inclusive quando o faturamento tem status legado.
    const groups = await prisma.vendas.groupBy({ by: ['status', 'faturado'], where: scope, _count: { id: true }, _sum: { valor: true } });
    const status = new Map<string, OverviewGroup>();
    let revenue = new Decimal(0), recognized = 0;
    for (const group of groups) {
      const current = status.get(group.status) ?? { key: group.status, count: 0, value: '0' };
      current.count += group._count.id;
      current.value = new Decimal(current.value || 0).plus(group._sum.valor || 0).toFixed(2);
      status.set(group.status, current);
      if (group.faturado || ['FATURADO', 'FINALIZADO'].includes(group.status)) {
        recognized += group._count.id;
        revenue = revenue.plus(group._sum.valor || 0);
      }
    }
    return {
      total: groups.reduce((total, group) => total + group._count.id, 0),
      groups: [...status.values()],
      values: { faturamento: revenue.toFixed(2), ticketMedio: recognized ? revenue.div(recognized).toFixed(2) : null },
    };
  }

  // Usa os mesmos predicados de parcelas da listagem: parcial pode também estar atrasado.
  const neutral: FinanceiroQueryFilters = { tipo: 'TODOS', status: 'TODOS', origem: 'TODOS', ignorado: 'TODOS', modalidade: 'TODOS', clienteId };
  const criteria = [
    { key: 'RECEITA', tipo: 'RECEITA' as const },
    { key: 'DESPESA', tipo: 'DESPESA' as const },
    ...(['PENDENTE', 'ATRASADO', 'PARCIAL', 'PAGO'] as const).map(status => ({ key: status, status })),
  ];
  const groups = await Promise.all(criteria.map(async criterion => {
    const result = await prisma.lancamentoFinanceiro.aggregate({
      where: buildLancamentoWhere(contaId, { ...neutral, ...criterion }),
      _count: { id: true }, _sum: { valorTotal: true },
    });
    return { key: criterion.key, count: result._count.id, value: result._sum.valorTotal?.toString() ?? '0' };
  }));
  return { total: groups[0].count + groups[1].count, groups };
}
