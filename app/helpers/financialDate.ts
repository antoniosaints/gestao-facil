import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc'
import { format as formatDate, type FormatOptions } from 'date-fns'

dayjs.extend(utc)

/** Dias financeiros seguem Brasília (UTC-3), independentemente do TZ do processo. */
export const FINANCIAL_UTC_OFFSET = -180
const OFFSET_MS = FINANCIAL_UTC_OFFSET * 60_000
export type FinancialDate = Date | string

function inBrasilia(value: FinancialDate) {
  if (!(value instanceof Date) && typeof value !== 'string') return dayjs.utc(NaN)
  let input = value
  if (typeof input === 'string') {
    input = input.trim()
    if (/^\d{4}-\d{2}-\d{2}$/.test(input)) input += 'T00:00:00-03:00'
    else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(input)) input += '-03:00'
  }
  // Aritmética em UTC sobre os componentes civis evita o DST do servidor.
  return dayjs.utc(dayjs(input).valueOf() + OFFSET_MS)
}

const toInstant = (calendar: ReturnType<typeof inBrasilia>) => new Date(calendar.valueOf() - OFFSET_MS)

export const startOfDay = (value: FinancialDate) => toInstant(inBrasilia(value).startOf('day'))
export const endOfDay = (value: FinancialDate) => toInstant(inBrasilia(value).endOf('day'))
export const startOfMonth = (value: FinancialDate) => toInstant(inBrasilia(value).startOf('month'))
export const endOfMonth = (value: FinancialDate) => toInstant(inBrasilia(value).endOf('month'))
export const addDays = (value: FinancialDate, amount: number) => toInstant(inBrasilia(value).add(amount, 'day'))
export const addWeeks = (value: FinancialDate, amount: number) => addDays(value, amount * 7)
export const addMonths = (value: FinancialDate, amount: number) => toInstant(inBrasilia(value).add(amount, 'month'))
export const addYears = (value: FinancialDate, amount: number) => toInstant(inBrasilia(value).add(amount, 'year'))
export const subDays = (value: FinancialDate, amount: number) => addDays(value, -amount)
export const subMonths = (value: FinancialDate, amount: number) => addMonths(value, -amount)
export const differenceInCalendarDays = (left: FinancialDate, right: FinancialDate) =>
  Math.round((startOfDay(left).getTime() - startOfDay(right).getTime()) / 86_400_000)
export const financialDateKey = (value: FinancialDate) => inBrasilia(value).format('YYYY-MM-DD')
export const formatFinancialDate = (value: FinancialDate) => inBrasilia(value).format('DD/MM/YYYY')

/** Formata os componentes de Brasília com os tokens/locale já usados nos relatórios. */
export function format(value: FinancialDate, pattern: string, options?: FormatOptions) {
  const date = inBrasilia(value)
  const calendar = new Date(date.year(), date.month(), date.date(), date.hour(), date.minute(), date.second())
  return formatDate(calendar, pattern, options)
}

export function eachMonthOfInterval(interval: { start: Date; end: Date }): Date[] {
  const result: Date[] = []
  const end = startOfMonth(interval.end)
  for (let cursor = startOfMonth(interval.start); cursor <= end; cursor = addMonths(cursor, 1)) result.push(cursor)
  return result
}

export function eachDayOfInterval(interval: { start: Date; end: Date }): Date[] {
  const result: Date[] = []
  const end = startOfDay(interval.end)
  for (let cursor = startOfDay(interval.start); cursor <= end; cursor = addDays(cursor, 1)) result.push(cursor)
  return result
}
