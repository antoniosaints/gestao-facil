import {
  addDays,
  endOfDay,
  endOfMonth,
  financialDateKey,
  startOfDay,
  startOfMonth,
  subMonths,
} from "../../helpers/financialDate";

export function resolveCoreIaPeriod(
  args: { inicio?: string; fim?: string },
  now = new Date(),
) {
  const valid = (value?: string) => {
    if (!value) return undefined;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      financialDateKey(startOfDay(value)) !== value
    )
      throw new Error("Informe uma data válida no formato AAAA-MM-DD.");
    return startOfDay(value);
  };
  const from = valid(args.inicio),
    to = valid(args.fim);
  const inicio = from ?? startOfMonth(to ?? now);
  const fim = to ? endOfDay(to) : endOfMonth(from ?? now);
  if (fim < inicio)
    throw new Error("A data final deve ser igual ou posterior à inicial.");
  if (fim.getTime() - inicio.getTime() > 732 * 86400000)
    throw new Error("Escolha um período de até dois anos por relatório.");
  return { inicio, fim, assumido: !args.inicio || !args.fim };
}
const normalize = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
export function coreIaPeriodFromText(
  value: string,
  now = new Date(),
): { inicio: string; fim: string } | undefined {
  const text = normalize(value);
  const pack = (inicio: Date, fim: Date) => ({
    inicio: financialDateKey(inicio),
    fim: financialDateKey(fim),
  });
  const dates = [
    ...text.matchAll(/\b(\d{2})\/(\d{2})\/(\d{4})\b|\b(\d{4}-\d{2}-\d{2})\b/g),
  ].map((m) => m[4] || `${m[3]}-${m[2]}-${m[1]}`);
  if (dates.length) {
    const p = resolveCoreIaPeriod(
      { inicio: dates[0], fim: dates[1] ?? dates[0] },
      now,
    );
    return pack(p.inicio, p.fim);
  }
  if (/\bontem\b/.test(text)) return pack(addDays(now, -1), addDays(now, -1));
  if (/\bhoje\b/.test(text)) return pack(now, now);
  const last = text.match(/ultimos? (\d{1,3}) dias?/);
  if (last)
    return pack(
      addDays(now, -(Math.min(365, Math.max(1, Number(last[1]))) - 1)),
      now,
    );
  if (/mes (?:passado|anterior)|ultimo mes/.test(text))
    return pack(startOfMonth(subMonths(now, 1)), endOfMonth(subMonths(now, 1)));
  const year = text.match(/\bano (?:de )?(20\d{2})\b/);
  if (year || /ano (?:passado|atual)|este ano/.test(text)) {
    const n = year
      ? Number(year[1])
      : Number(financialDateKey(now).slice(0, 4)) -
        (/ano passado/.test(text) ? 1 : 0);
    return { inicio: `${n}-01-01`, fim: `${n}-12-31` };
  }
  const months = [
    "janeiro",
    "fevereiro",
    "marco",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
  ];
  const month = text.match(
    new RegExp(`\\b(${months.join("|")})(?: (?:de )?(20\\d{2}))?\\b`),
  );
  if (month) {
    const date = `${month[2] ?? financialDateKey(now).slice(0, 4)}-${String(months.indexOf(month[1]) + 1).padStart(2, "0")}-01`;
    return pack(startOfMonth(date), endOfMonth(date));
  }
  if (/\b(?:este|esse|neste|nesse|do|no) mes\b|mes atual/.test(text))
    return pack(startOfMonth(now), endOfMonth(now));
  return undefined;
}
