import { z } from "zod";
import { money, quantity } from "../../modofacil/produtos/schemas";

export const apiProductCreateSchema = z.object({
  nome: z.string().trim().min(2).max(191), descricao: z.string().max(65535).nullable().default(null),
  unidade: z.string().trim().min(1).max(191).default("UN"),
  categoriaId: z.number().int().positive().nullable().default(null),
  preco: money, precoCompra: money.nullable().default(null),
  estoque: quantity.default(0), minimo: quantity.default(0),
}).strict();
export const apiSaleCreateSchema = z.object({
  data: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const date = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }, "Informe uma data válida no formato YYYY-MM-DD."),
  clienteId: z.number().int().positive().nullable().optional(),
  observacoes: z.string().max(4000).optional(),
  desconto: money.default(0),
  status: z.enum(["ORCAMENTO", "ANDAMENTO", "FINALIZADO", "PENDENTE"]).default("FINALIZADO"),
  pagamento: z.enum(["PIX", "DINHEIRO", "CARTAO", "TRANSFERENCIA", "CHEQUE", "CREDITO", "DEBITO", "BOLETO", "OUTRO"]).default("OUTRO"),
  itens: z.array(z.object({ produtoId: z.number().int().positive(), quantidade: z.number().int().positive().max(1000000), preco: money }).strict()).min(1).max(100),
}).strict().refine(data => new Set(data.itens.map(item => item.produtoId)).size === data.itens.length, "Agrupe as quantidades de cada produto em um único item.");

const civilDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Informe uma data válida no formato YYYY-MM-DD.");
export const apiLancamentoCreateSchema = z.object({
  descricao: z.string().trim().min(2).max(191),
  valor: money.refine(value => value > 0, "Informe um valor maior que zero."),
  categoriaId: z.number().int().positive(),
  contaFinanceiraId: z.number().int().positive().nullable().optional(),
  clienteId: z.number().int().positive().nullable().optional(),
  dataLancamento: civilDate.optional(),
  formaPagamento: z.enum(["PIX", "DINHEIRO", "DEBITO", "CREDITO", "BOLETO", "TRANSFERENCIA", "CHEQUE"]).default("PIX"),
  status: z.enum(["PENDENTE", "PAGO"]).default("PENDENTE"),
  parcelas: z.number().int().min(1).max(120).default(1),
}).strict();
export const apiLancamentoQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  tipo: z.enum(["RECEITA", "DESPESA"]).optional(),
  status: z.enum(["PENDENTE", "PAGO", "ATRASADO", "PARCIAL"]).optional(),
  inicio: civilDate.optional(),
  fim: civilDate.optional(),
  contaFinanceiraId: z.coerce.number().int().positive().optional(),
  categoriaId: z.coerce.number().int().positive().optional(),
}).strict().refine(data => !data.inicio || !data.fim || data.inicio <= data.fim, "A data inicial deve ser anterior ou igual à final.");
