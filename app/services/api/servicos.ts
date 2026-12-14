import type { PrismaClient } from "../../../generated/client";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { ApiError } from "./policy";
import { apiServicoCreateSchema, apiServicoPatchSchema } from "./schemas";
import { executarOperacaoApi } from "./idempotencia";

export const servicoSelect = { id: true, Uid: true, nome: true, preco: true, descricao: true, status: true, createdAt: true, updatedAt: true } as const;
export function criarServicoApi(db: PrismaClient, contaId: number, tokenId: string, chave: string, body: unknown) {
  const input = apiServicoCreateSchema.parse(body);
  return executarOperacaoApi(db, tokenId, chave, "servico:criar", input, tx => tx.servicos.create({ data: { ...input, contaId, Uid: gerarIdUnicoComMetaFinal("SRV") }, select: servicoSelect }));
}
export async function editarServicoApi(db: PrismaClient, contaId: number, id: number, body: unknown) {
  const input = apiServicoPatchSchema.parse(body);
  return db.$transaction(async tx => {
    const result = await tx.servicos.updateMany({ where: { id, contaId }, data: input });
    if (result.count !== 1) throw new ApiError(404, "service_not_found", "Serviço não encontrado nesta conta.");
    return tx.servicos.findFirstOrThrow({ where: { id, contaId }, select: servicoSelect });
  });
}
