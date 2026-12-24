import type { Prisma, Status } from '../../../generated';

export function buildPeopleWhere(contaId: number, query: Record<string, unknown>, options: { includeDocument?: boolean } = {}): Prisma.ClientesFornecedoresWhereInput {
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  return {
    contaId,
    ...(search ? { OR: [{ nome: { contains: search } }, { Uid: { contains: search } }, ...(options.includeDocument ? [{ documento: { contains: search } }] : [])] } : {}),
    ...(['ATIVO', 'INATIVO', 'BLOQUEADO'].includes(String(query.status)) ? { status: query.status as Status } : {}),
    ...(query.tipo === 'CLIENTE' || query.tipo === 'FORNECEDOR' ? { tipo: query.tipo } : {}),
  };
}
