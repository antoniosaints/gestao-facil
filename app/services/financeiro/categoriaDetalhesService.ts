import { prisma } from "../../utils/prisma";
import { startOfDay } from "../../helpers/financialDate";
import { coletarDescendentes, montarArvoreCategorias, achatarArvoreCategorias } from "./categoriaArvorePolicy";
import { parcelaDeContaContabilizada, parcelaDeContaOperacional } from "./contaFinanceiraCalculosPolicy";
import { resumoCategoriaFinanceira } from "./categoriaDetalhesPolicy";

export async function detalhesCategoriaFinanceira(contaId: number, id: number, ano: number, incluirSubcategorias: boolean, db = prisma) {
  const categorias = await db.categoriaFinanceiro.findMany({
    where: { contaId }, select: { id: true, Uid: true, nome: true, parentId: true },
  });
  const categoria = categorias.find(item => item.id === id);
  if (!categoria) throw Object.assign(new Error("Categoria financeira não encontrada."), { status: 404, code: "categoria_nao_encontrada" });
  const descendentes = coletarDescendentes(categorias, id);
  const ids = incluirSubcategorias ? [id, ...descendentes] : [id];
  const inicio = startOfDay(`${ano}-01-01`), fim = startOfDay(`${ano + 1}-01-01`);
  const parcelas = await db.parcelaFinanceiro.findMany({
    where: { ignorado: false, lancamento: { contaId, ignorado: false },
      AND: [parcelaDeContaContabilizada, parcelaDeContaOperacional],
      OR: [{ dataPagamento: { gte: inicio, lt: fim } }, { pago: false, vencimento: { gte: inicio, lt: fim } }],
    },
    select: { id: true, valor: true, valorPago: true, pago: true, vencimento: true, dataPagamento: true,
      lancamento: { select: { id: true, categoriaId: true, tipo: true } } },
  });
  const caminho = achatarArvoreCategorias(montarArvoreCategorias(categorias)).find(item => item.id === id)?.caminho || categoria.nome;
  return { categoria: { ...categoria, caminho, totalSubcategorias: descendentes.size }, ano, incluirSubcategorias,
    ...resumoCategoriaFinanceira(parcelas, ids, ano) };
}
