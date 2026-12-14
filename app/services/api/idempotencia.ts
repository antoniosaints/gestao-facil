import type { Prisma, PrismaClient } from "../../../generated/client";
import { ApiError, tokenHash } from "./policy";

/** Reserva a chave e grava o resultado na mesma transação dos efeitos. */
export async function executarOperacaoApi<T>(db: PrismaClient, tokenId: string, chave: string, operacao: string, input: unknown, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  const hash = tokenHash(JSON.stringify({ operacao, input }));
  const where = { tokenId_chave: { tokenId, chave } };
  const replay = async () => {
    const row = await db.apiOperacao.findUnique({ where });
    if (!row) return null;
    if (row.hash !== hash) throw new ApiError(409, "idempotency_key_reused", "A chave já foi utilizada em outra operação ou com outros dados.");
    return { data: row.resultado as T, replay: true };
  };
  const previous = await replay();
  if (previous) return previous;
  try {
    return await db.$transaction(async tx => {
      await tx.apiOperacao.create({ data: { tokenId, chave, hash, resultado: {} } });
      const data = JSON.parse(JSON.stringify(await work(tx))) as T;
      await tx.apiOperacao.update({ where, data: { resultado: data as Prisma.InputJsonValue } });
      return { data, replay: false };
    }, { isolationLevel: "ReadCommitted", timeout: 30000 });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      const previous = await replay();
      if (previous) return previous;
    }
    throw error;
  }
}
