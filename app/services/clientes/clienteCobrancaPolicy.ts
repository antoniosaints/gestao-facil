import { z } from "zod";
import Decimal from "decimal.js";
import {
  endOfDay,
  financialDateKey,
  startOfDay,
} from "../../helpers/financialDate";

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = startOfDay(value);
    return (
      Number.isFinite(parsed.getTime()) && financialDateKey(parsed) === value
    );
  }, "Informe uma data válida.");
export const periodoCobrancaSchema = z
  .object({ inicio: date, fim: date })
  .refine((v) => v.inicio <= v.fim, "O início deve ser anterior ao fim.");
export const selecaoCobrancaSchema = z
  .object({
    inicio: date,
    fim: date,
    parcelaIds: z
      .array(z.number().int().positive())
      .min(1)
      .max(500)
      .transform((ids) => [...new Set(ids)].sort((a, b) => a - b)),
  })
  .refine((v) => v.inicio <= v.fim, "O início deve ser anterior ao fim.");
export type SelecaoCliente = z.infer<typeof selecaoCobrancaSchema>;
export const gerarCobrancaClienteSchema = selecaoCobrancaSchema.and(
  z.object({ chave: z.string().uuid() }),
);
export function cobrancaError(
  message: string,
  status = 409,
  code = "cliente_cobranca_conflict",
) {
  return Object.assign(new Error(message), { status, code });
}
export function filtroPeriodo(selecao: { inicio: string; fim: string }) {
  return { gte: startOfDay(selecao.inicio), lte: endOfDay(selecao.fim) };
}
export function valorEmCentavos(value: Decimal.Value) {
  return new Decimal(value).times(100).toDecimalPlaces(0).toNumber();
}
export function saldoParcela(parcela: {
  valor: Decimal.Value;
  valorPago?: Decimal.Value | null;
}) {
  return (
    Math.max(
      0,
      valorEmCentavos(parcela.valor) - valorEmCentavos(parcela.valorPago || 0),
    ) / 100
  );
}
export function conferirSelecao<T extends { id: number; valor: Decimal.Value }>(
  parcelas: T[],
  ids: number[],
) {
  if (
    parcelas.length !== ids.length ||
    parcelas.some((p) => !ids.includes(p.id) || valorEmCentavos(p.valor) <= 0)
  )
    throw cobrancaError(
      "A seleção mudou ou contém parcelas indisponíveis. Atualize o período e selecione novamente.",
    );
  return (
    parcelas.reduce((total, p) => total + valorEmCentavos(p.valor), 0) / 100
  );
}
