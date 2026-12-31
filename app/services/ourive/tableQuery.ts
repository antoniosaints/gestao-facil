import { includesSearchText } from '../../helpers/searchText'

type SortValue = string | number | Date | null | undefined
export type OuriveTableSorters<T> = Record<string, (row: T) => SortValue>
const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' })
function positiveInteger(value: unknown, fallback: number, max = Number.MAX_SAFE_INTEGER) {
  const number = Number(value)
  return Number.isFinite(number) && number > 0 ? Math.max(1, Math.min(max, Math.floor(number))) : fallback
}

/** Ordena o conjunto filtrado antes de recortar a página; só aceita colunas declaradas. */
export function ouriveTablePage<T>(
  rows: T[], query: Record<string, unknown>, searchable: (row: T) => string,
  sorters: OuriveTableSorters<T> = {},
) {
  const page = positiveInteger(query.page, 1)
  const pageSize = positiveInteger(query.pageSize, 10, 100)
  const search = String(query.search || '').trim()
  let filtered = search ? rows.filter(row => includesSearchText(searchable(row), search)) : [...rows]
  const key = typeof query.sortBy === 'string' ? query.sortBy : ''
  if (Object.prototype.hasOwnProperty.call(sorters, key)) {
    const value = sorters[key]!
    const direction = query.order === 'desc' ? -1 : 1
    filtered = [...filtered].sort((left, right) => {
      const a = value(left), b = value(right)
      if (a == null) return b == null ? 0 : 1
      if (b == null) return -1
      const first = a instanceof Date ? a.getTime() : a
      const second = b instanceof Date ? b.getTime() : b
      const comparison = typeof first === 'number' && typeof second === 'number'
        ? first - second : collator.compare(String(first), String(second))
      return comparison * direction
    })
  }
  const total = filtered.length
  return { data: filtered.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) }
}

export function ouriveOrdersOrderBy(query: Record<string, unknown>) {
  const fields = new Set(['codigoRastreio', 'status', 'updatedAt', 'prazoPrevisto', 'tipo'])
  const key = typeof query.sortBy === 'string' ? query.sortBy : ''
  return fields.has(key) ? { [key]: query.order === 'desc' ? 'desc' : 'asc' } : { updatedAt: 'desc' }
}
