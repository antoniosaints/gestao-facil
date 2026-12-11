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
