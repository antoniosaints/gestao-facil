import Decimal from 'decimal.js';
import type { Prisma } from '../../../generated';
import { prisma } from '../../utils/prisma';

type ParcelaListingSort = 'vencimento' | 'quitacao' | 'valorTotal';
export type DerivedListingSort = ParcelaListingSort | 'tipo' | 'status';
export function isDerivedListingSort(value: unknown): value is DerivedListingSort {
  return value === 'vencimento' || value === 'quitacao' || value === 'valorTotal' || value === 'tipo' || value === 'status';
}

interface ParcelaOrdenacao {
  numero: number;
  pago: boolean;
  vencimento: Date;
  dataPagamento: Date | null;
  valor: Prisma.Decimal;
}

/** Mesmas datas mostradas na tabela: próxima parcela em aberto ou última do cronograma. */
export function listingSortValue(parcelas: ParcelaOrdenacao[], field: ParcelaListingSort): Decimal | number | null {
  if (field === 'valorTotal') return parcelas.reduce((total, parcela) => total.plus(parcela.valor), new Decimal(0));
  const schedule = parcelas.filter(parcela => parcela.numero !== 0)
    .sort((a, b) => a.vencimento.getTime() - b.vencimento.getTime() || a.numero - b.numero);
  const open = schedule.find(parcela => !parcela.pago);
  if (field === 'vencimento') return (open ?? schedule.at(-1))?.vencimento.getTime() ?? null;
  return open ? null : schedule.at(-1)?.dataPagamento?.getTime() ?? null;
}

/** Ranqueia todos os resultados antes da paginação, lendo só IDs e campos das parcelas em lotes. */
export async function rankedLancamentoPageIds(
  contaId: number,
  where: Prisma.LancamentoFinanceiroWhereInput,
  options: { field: DerivedListingSort; order: unknown; page: number; pageSize: number },
  db: Pick<Prisma.TransactionClient, 'lancamentoFinanceiro'> = prisma,
): Promise<number[]> {
  const ranking: { id: number; value: ReturnType<typeof listingSortValue> | string }[] = [];
  const batchSize = 500;
  let cursor = 0;
  for (;;) {
    const batch = await db.lancamentoFinanceiro.findMany({
      where: { AND: [where, { contaId, id: { gt: cursor } }] },
      select: {
        id: true,
        tipo: true,
        status: true,
        parcelas: { select: { numero: true, pago: true, vencimento: true, dataPagamento: true, valor: true } },
      },
      orderBy: { id: 'asc' },
      take: batchSize,
    });
    for (const item of batch) ranking.push({
      id: item.id,
      value: options.field === 'tipo' || options.field === 'status'
        ? item[options.field]
        : listingSortValue(item.parcelas, options.field),
    });
    if (batch.length < batchSize) break;
    cursor = batch.at(-1)!.id;
  }
  const direction = options.order === 'desc' ? -1 : 1;
  ranking.sort((a, b) => {
    // Datas ausentes ficam ao final nas duas direções, sem parecer uma quitação antiga.
    if (a.value == null || b.value == null) {
      return a.value == null && b.value == null ? direction * (a.id - b.id) : a.value == null ? 1 : -1;
    }
    const comparison = typeof a.value === 'string'
      ? a.value.localeCompare(String(b.value), 'pt-BR')
      : new Decimal(a.value).cmp(b.value);
    return direction * (comparison || a.id - b.id);
  });
  return ranking.slice((options.page - 1) * options.pageSize, options.page * options.pageSize).map(item => item.id);
}
