export function arenaTableParams(query: Record<string, unknown>, fields: string[], defaultField: string) {
  function positive(value: unknown, fallback: number) {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? Math.max(1, Math.floor(number)) : fallback
  }
  const page = positive(query.page, 1)
  const take = Math.min(100, positive(query.pageSize ?? query.limit, 10))
  const field = typeof query.sortBy === 'string' && fields.includes(query.sortBy) ? query.sortBy : defaultField
  const direction: 'asc' | 'desc' = query.order === 'desc' ? 'desc' : 'asc'
  return { page, take, skip: (page - 1) * take, orderBy: { [field]: direction }, standard: query.pageSize !== undefined }
}
export function arenaTableResponse<T>(data: T[], total: number, params: ReturnType<typeof arenaTableParams>) {
  return params.standard
    ? { data, total, page: params.page, pageSize: params.take, totalPages: Math.max(1, Math.ceil(total / params.take)) }
    : { data, pagination: { total, page: params.page, limit: params.take, totalPages: Math.ceil(total / params.take) } }
}
