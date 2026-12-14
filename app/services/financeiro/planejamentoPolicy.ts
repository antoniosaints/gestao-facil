import Decimal from "decimal.js";
import { financialDateKey, startOfDay } from "../../helpers/financialDate";
import { AppRequirementError } from "../../utils/appRequirementError";

export function fail(message: string, status = 422): never {
  throw new AppRequirementError(message, "planejamento_financeiro", status);
}
export function dinheiro(value: number | string | Decimal) {
  const result = new Decimal(value);
  if (
    !result.isFinite() ||
    result.lte(0) ||
    result.decimalPlaces() > 2 ||
    result.gt("9999999999.99")
  )
    fail("Informe um valor positivo com até duas casas decimais.");
  return result;
}
export function diaFinanceiro(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) fail("Informe uma data válida.");
  const date = startOfDay(value);
  if (!Number.isFinite(date.getTime()) || financialDateKey(date) !== value)
    fail("Informe uma data válida.");
  return date;
}
export function somarMes(referencia: string, amount: number) {
  const [year, month] = referencia.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1 + amount, 1, 12));
  return date.toISOString().slice(0, 7);
}
export function diaDoMes(referencia: string, dia: number) {
  const [year, month] = referencia.split("-").map(Number);
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return diaFinanceiro(
    `${referencia}-${String(Math.min(dia, last)).padStart(2, "0")}`,
  );
}
/** Compras no fechamento entram no próximo ciclo; vencimento sempre após o fechamento. */
export function cicloFatura(
  dataCompra: Date | string,
  fechamento: number,
  vencimento: number,
  parcela = 0,
) {
  const day = financialDateKey(dataCompra);
  let mes = day.slice(0, 7);
  if (diaFinanceiro(day).getTime() >= diaDoMes(mes, fechamento).getTime())
    mes = somarMes(mes, 1);
  mes = somarMes(mes, parcela);
  const fecha = diaDoMes(mes, fechamento);
  let vence = diaDoMes(mes, vencimento);
  if (vence.getTime() <= fecha.getTime())
    vence = diaDoMes(somarMes(mes, 1), vencimento);
  return {
    referencia: financialDateKey(vence).slice(0, 7),
    fechamento: fecha,
    vencimento: vence,
  };
}
/** Prisma devolve @db.Date à meia-noite UTC; esse campo já é um dia civil. */
export function dataDaFatura(value: Date) {
  return value.toISOString().slice(0, 10);
}

/** Um lançamento existente informa o primeiro vencimento, não a data da compra. */
export function cicloFaturaPorVencimento(
  primeiroVencimento: Date | string,
  fechamento: number,
  vencimento: number,
  parcela = 0,
) {
  const day = financialDateKey(primeiroVencimento);
  let mes = day.slice(0, 7);
  if (diaDoMes(mes, vencimento) < diaFinanceiro(day)) mes = somarMes(mes, 1);
  mes = somarMes(mes, parcela);
  const vence = diaDoMes(mes, vencimento);
  let fecha = diaDoMes(mes, fechamento);
  if (fecha >= vence) fecha = diaDoMes(somarMes(mes, -1), fechamento);
  return { referencia: mes, fechamento: fecha, vencimento: vence };
}
export function lembreteMensal(
  caixinha: {
    depositoMensal: unknown;
    diaDeposito: number | null;
    agendamentoInicio: string | null;
    ativa: boolean;
  },
  competencias: string[],
  hoje = financialDateKey(new Date()),
) {
  if (
    !caixinha.ativa ||
    !caixinha.depositoMensal ||
    !caixinha.diaDeposito ||
    !caixinha.agendamentoInicio
  )
    return null;
  let competencia = hoje.slice(0, 7);
  if (financialDateKey(diaDoMes(competencia, caixinha.diaDeposito)) > hoje)
    competencia = somarMes(competencia, -1);
  if (
    competencia < caixinha.agendamentoInicio ||
    competencias.includes(competencia)
  ) {
    competencia = hoje.slice(0, 7);
    if (
      financialDateKey(diaDoMes(competencia, caixinha.diaDeposito)) <= hoje ||
      competencias.includes(competencia)
    )
      competencia = somarMes(competencia, 1);
  }
  if (competencia < caixinha.agendamentoInicio)
    competencia = caixinha.agendamentoInicio;
  const data = financialDateKey(diaDoMes(competencia, caixinha.diaDeposito));
  return {
    competencia,
    data,
    valor: Number(caixinha.depositoMensal),
    pendente: data <= hoje,
  };
}
