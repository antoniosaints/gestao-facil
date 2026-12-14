import { z } from "zod";
import Decimal from "decimal.js";
const valor = z
  .number()
  .finite()
  .positive()
  .max(9999999999.99)
  .refine(
    (v) => new Decimal(v).decimalPlaces() <= 2,
    "Use até duas casas decimais.",
  );
const id = z.number().int().positive().max(2147483647);
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cor = z
  .string()
  .regex(/^#[\da-fA-F]{6}$/)
  .default("#2563EB");
export const caixinhaSchema = z
  .object({
    nome: z.string().trim().min(2).max(120),
    descricao: z.string().trim().max(500).nullable().optional(),
    cor,
    ativa: z.boolean().default(true),
    metaValor: valor.nullable().optional(),
    metaData: data.nullable().optional(),
    contaSaidaId: id.nullable().optional(),
    depositoMensal: valor.nullable().optional(),
    diaDeposito: z.number().int().min(1).max(31).nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.metaData && !v.metaValor) ctx.addIssue({ code: 'custom', message: 'Informe o valor da meta ao definir uma data.' });
    if (Boolean(v.depositoMensal) !== Boolean(v.diaDeposito))
      ctx.addIssue({
        code: "custom",
        message: "Informe o valor e o dia do lembrete mensal.",
      });
  });
export const movimentoCaixinhaSchema = z.object({
  chaveOperacao: z.string().uuid(),
  tipo: z.enum(["DEPOSITO", "SAQUE"]),
  valor,
  data,
  contaFinanceiraId: id.nullable().default(null),
  competencia: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .nullable()
    .optional(),
  observacao: z.string().trim().max(500).nullable().optional(),
  categoriaId: id.nullable().optional(),
});
export const cartaoSchema = z.object({
  nome: z.string().trim().min(2).max(120),
  bandeira: z.string().trim().max(40).nullable().optional(),
  final: z
    .string()
    .regex(/^\d{4}$/)
    .nullable()
    .optional(),
  cor,
  ativo: z.boolean().default(true),
  limite: z
    .number()
    .finite()
    .min(0)
    .max(9999999999.99)
    .refine((v) => new Decimal(v).decimalPlaces() <= 2)
    .default(0),
  diaFechamento: z.number().int().min(1).max(31),
  diaVencimento: z.number().int().min(1).max(31),
  diasLembrete: z.number().int().min(0).max(30).default(3),
  lembrarVencimento: z.boolean().default(true),
  contaPagamentoId: id.nullable().optional(),
});
export const pagamentoFaturaSchema = z.object({
  chaveOperacao: z.string().uuid(),
  data,
  contaFinanceiraId: id,
  // Compatibilidade com clientes antigos: o serviço sempre efetiva as parcelas pendentes.
  efetivarLancamentos: z.boolean().default(true),
});
export type CaixinhaInput = z.infer<typeof caixinhaSchema>;
export type MovimentoInput = z.infer<typeof movimentoCaixinhaSchema>;
export type CartaoInput = z.infer<typeof cartaoSchema>;
export type PagamentoInput = z.infer<typeof pagamentoFaturaSchema>;
