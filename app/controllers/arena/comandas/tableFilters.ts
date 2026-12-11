import type { Prisma, StatusComanda } from '../../../../generated'

/** Mantém busca, status e período na mesma consulta paginada da conta. */
export function buildArenaComandaWhere(contaId: number, query: Record<string, unknown>): Prisma.ComandaVendaWhereInput {
  const where: Prisma.ComandaVendaWhereInput = { contaId }
  if (typeof query.search === 'string' && query.search) {
    where.OR = [{ observacao: { contains: query.search } }, { clienteNome: { contains: query.search } }]
  }
  const validStatus: StatusComanda[] = ['ABERTA', 'PENDENTE', 'FECHADA', 'CANCELADA']
  const statuses = typeof query.status === 'string'
    ? query.status.split(',').map(status => status.trim()).filter((status): status is StatusComanda => validStatus.includes(status as StatusComanda))
    : []
  if (statuses.length === 1) where.status = statuses[0]
  else if (statuses.length > 1) where.status = { in: statuses }
  function date(value: unknown) {
    if (value == null || value === '') return undefined
    const parsed = typeof value === 'string' ? new Date(value) : new Date(NaN)
    if (Number.isNaN(parsed.getTime())) throw new RangeError('Período inválido. Selecione datas válidas.')
    return parsed
  }
  const gte = date(query.inicio)
  const lte = date(query.fim)
  if (gte && lte && gte > lte) throw new RangeError('A data final deve ser igual ou posterior à inicial.')
  if (gte || lte) where.abertura = { ...(gte ? { gte } : {}), ...(lte ? { lte } : {}) }
  return where
}
