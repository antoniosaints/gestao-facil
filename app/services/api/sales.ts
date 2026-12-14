import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { criarVendaInternal } from "../vendas/vendaCriacaoService";
import { vendaSchema } from "../../schemas/vendas";
import { apiSaleCreateSchema } from "./schemas";
import { ApiError, idempotencyKey, tokenHash } from "./policy";
import type { ApiRequest } from "../../middlewares/apiToken";

export async function createApiSale(req: ApiRequest) {
  const input = apiSaleCreateSchema.parse(req.body);
  const chave = idempotencyKey.parse(req.get("Idempotency-Key"));
  const tokenId = req.apiToken.id;
  const hash = tokenHash(JSON.stringify(input));
  const where = { tokenId_chave: { tokenId, chave } };
  const replay = async () => {
    const operation = await prisma.apiOperacao.findUnique({ where });
    if (!operation) return null;
    if (operation.hash !== hash) throw new ApiError(409, "idempotency_key_reused", "A chave já foi utilizada com outros dados.");
    return { data: operation.resultado, replay: true };
  };
  const previous = await replay();
  if (previous) return previous;
  const custom = getCustomRequest(req).customData;
  if (input.clienteId && !(await prisma.clientesFornecedores.findFirst({ where: { id: input.clienteId, contaId: custom.contaId }, select: { id: true } }))) throw new ApiError(404, "customer_not_found", "Cliente não encontrado nesta conta.");
  const products = await prisma.produto.findMany({
    where: { contaId: custom.contaId, id: { in: input.itens.flatMap(item => "produtoId" in item ? [item.produtoId] : []) }, status: "ATIVO" },
    select: { id: true, nome: true, nomeVariante: true },
  });
  const services = await prisma.servicos.findMany({
    where: { contaId: custom.contaId, id: { in: input.itens.flatMap(item => "servicoId" in item ? [item.servicoId] : []) }, status: true },
    select: { id: true, nome: true },
  });
  if (products.length !== input.itens.filter(i => "produtoId" in i).length) throw new ApiError(404, "product_not_found", "Um ou mais produtos não foram encontrados ou estão inativos nesta conta.");
  if (services.length !== input.itens.filter(i => "servicoId" in i).length) throw new ApiError(404, "service_not_found", "Um ou mais serviços não foram encontrados ou estão inativos nesta conta.");
  const data = vendaSchema.parse({
    ...input, data: `${input.data}T00:00:00.000Z`, tipoDocumentoFiscal: "NENHUM",
    itens: input.itens.map(item => ({
      id: "produtoId" in item ? item.produtoId : item.servicoId,
      tipo: "produtoId" in item ? "PRODUTO" : "SERVICO", preco: item.preco, quantidade: item.quantidade,
      nome: "produtoId" in item ? products.find(product => product.id === item.produtoId)!.nome : services.find(service => service.id === item.servicoId)!.nome,
    })),
  });
  try {
    return { data: await criarVendaInternal(data, custom, { tokenId, chave, hash }), replay: false };
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      const previous = await replay();
      if (previous) return previous;
    }
    throw error;
  }
}
