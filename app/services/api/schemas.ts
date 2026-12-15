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
  itens: z.array(z.union([
    z.object({ produtoId: z.number().int().positive(), quantidade: z.number().int().positive().max(1000000), preco: money }).strict(),
    z.object({ servicoId: z.number().int().positive(), quantidade: z.number().int().positive().max(1000000), preco: money }).strict(),
  ])).min(1).max(100),
}).strict().refine(data => new Set(data.itens.map(item => "produtoId" in item ? `p:${item.produtoId}` : `s:${item.servicoId}`)).size === data.itens.length, "Agrupe as quantidades de cada produto ou serviço em um único item.");

const civilDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Informe uma data válida no formato YYYY-MM-DD.");
export const apiDreQuerySchema = z.object({
  modelo: z.enum(["1", "2", "01", "02"]).default("1").transform(value => Number(value) as 1 | 2),
  inicio: civilDate.optional(),
  fim: civilDate.optional(),
}).strict()
  .refine(data => Boolean(data.inicio) === Boolean(data.fim), "Informe inicio e fim juntos ou omita ambos para usar o mês vigente em Brasília.")
  .refine(data => !data.inicio || !data.fim || data.inicio <= data.fim, "A data inicial deve ser anterior ou igual à final.");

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
  clienteId: z.coerce.number().int().positive().optional(),
  vendaId: z.coerce.number().int().positive().optional(),
}).strict().refine(data => !data.inicio || !data.fim || data.inicio <= data.fim, "A data inicial deve ser anterior ou igual à final.");

export const apiParcelaQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  lancamentoId: z.coerce.number().int().positive().optional(),
  clienteId: z.coerce.number().int().positive().optional(),
  contaFinanceiraId: z.coerce.number().int().positive().optional(),
  tipo: z.enum(["RECEITA", "DESPESA"]).optional(),
  status: z.enum(["PENDENTE", "PAGO", "ATRASADO"]).optional(),
  inicio: civilDate.optional(), fim: civilDate.optional(),
}).strict().refine(data => !data.inicio || !data.fim || data.inicio <= data.fim, "A data inicial deve ser anterior ou igual à final.");

export const apiParcelaEfetivarSchema = z.object({
  dataPagamento: civilDate,
  metodoPagamento: z.enum(["PIX", "DINHEIRO", "DEBITO", "CREDITO", "BOLETO", "TRANSFERENCIA", "CHEQUE"]),
  contaFinanceiraId: z.number().int().positive().optional(),
  valorRecebido: money.refine(value => value > 0).optional(),
  novoVencimento: civilDate.optional(),
}).strict();
export const apiEstornoSchema = z.object({}).strict();
const serviceFields = {
  nome: z.string().trim().min(2).max(191), preco: money,
  descricao: z.string().max(65535).nullable(), status: z.boolean(),
};
export const apiServicoCreateSchema = z.object({ ...serviceFields, descricao: serviceFields.descricao.default(null), status: serviceFields.status.default(true) }).strict();
export const apiServicoPatchSchema = z.object(serviceFields).partial().strict().refine(data => Object.keys(data).length > 0, "Informe ao menos um campo.");
export const apiServicoSituacaoSchema = z.object({ status: z.boolean() }).strict();
export const apiServicoQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(),
  status: z.enum(["true", "false"]).optional().transform(value => value === undefined ? undefined : value === "true"),
}).strict();

const ordemItem = z.object({
  id: z.number().int().positive(), tipo: z.enum(["PRODUTO", "SERVICO"]),
  quantidade: z.number().int().min(1).max(1000000), valor: money,
}).strict();
const ordemFields = {
  data: civilDate, clienteId: z.number().int().positive(),
  status: z.enum(["ABERTA", "ORCAMENTO", "APROVADA", "ANDAMENTO"]),
  descricao: z.string().max(4000).nullable(), descricaoCliente: z.string().max(4000).nullable(),
  garantia: z.number().int().min(0).max(36500), desconto: money,
  itens: z.array(ordemItem).min(1).max(100).refine(items => new Set(items.map(i => `${i.tipo}:${i.id}`)).size === items.length, "Agrupe os itens repetidos."),
};
export const apiOrdemCreateSchema = z.object({
  ...ordemFields, status: ordemFields.status.default("ABERTA"),
  descricao: ordemFields.descricao.default(null), descricaoCliente: ordemFields.descricaoCliente.default(null),
  garantia: ordemFields.garantia.default(0), desconto: ordemFields.desconto.default(0),
}).strict();
export const apiOrdemPatchSchema = z.object(ordemFields).partial().strict().refine(data => Object.keys(data).length > 0, "Informe ao menos um campo.");
export const apiOrdemQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100000).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(100).optional(), clienteId: z.coerce.number().int().positive().optional(),
  status: z.enum(["ABERTA", "ORCAMENTO", "APROVADA", "ANDAMENTO", "FATURADA", "CANCELADA"]).optional(),
  inicio: civilDate.optional(), fim: civilDate.optional(),
}).strict().refine(data => !data.inicio || !data.fim || data.inicio <= data.fim, "A data inicial deve ser anterior ou igual à final.");
export const apiOrdemEfetivarSchema = z.object({
  dataPagamento: civilDate,
  metodoPagamento: z.enum(["PIX", "DINHEIRO", "DEBITO", "CREDITO", "BOLETO", "TRANSFERENCIA", "CHEQUE"]),
  contaFinanceiraId: z.number().int().positive(), categoriaId: z.number().int().positive(),
}).strict();
