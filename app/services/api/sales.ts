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
  const products = await prisma.produto.findMany({
    where: { contaId: custom.contaId, id: { in: input.itens.map(item => item.produtoId) }, status: "ATIVO" },
    select: { id: true, nome: true, nomeVariante: true },
  });
  if (products.length !== input.itens.length) throw new ApiError(404, "product_not_found", "Um ou mais produtos não foram encontrados ou estão inativos nesta conta.");
  const data = vendaSchema.parse({
    ...input, data: `${input.data}T00:00:00.000Z`, tipoDocumentoFiscal: "NENHUM",
    itens: input.itens.map(item => ({
      id: item.produtoId, tipo: "PRODUTO", preco: item.preco, quantidade: item.quantidade,
      nome: products.find(product => product.id === item.produtoId)!.nome,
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
