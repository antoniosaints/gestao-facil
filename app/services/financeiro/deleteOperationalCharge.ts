import { Prisma } from "../../../generated";
import { assertOperationalCharge } from "./chargeVisibilityService";
import {
  canDeleteOperationalCharge,
  getOperationalChargeDeleteBlockedMessage,
} from "./chargeDeletionPolicy";

function failure(status: number, code: string, message: string): never {
  throw Object.assign(new Error(message), { status, code });
}

type ChargeDeletionDb = Pick<
  Prisma.TransactionClient,
  | "cobrancasFinanceiras"
  | "usuarios"
  | "cobrancaClienteParcela"
  | "cobrancaClienteSelecao"
  | "$queryRaw"
>;
type Db = {
  $transaction: <T>(
    run: (tx: ChargeDeletionDb) => Promise<T>,
    options?: { isolationLevel: "ReadCommitted" },
  ) => Promise<T>;
};

export async function deleteOperationalCharge(
  db: Db,
  contaId: number,
  userId: number,
  id: number,
) {
  await db.$transaction(
    async (tx) => {
      // Mesmo lock usado pela conciliação das cobranças vinculadas a parcelas.
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM CobrancasFinanceiras WHERE id=${id} AND contaId=${contaId} FOR UPDATE`,
      );
      const charge = await tx.cobrancasFinanceiras.findFirst({
        where: { id, contaId },
        include: { moduloOnContaAtual: true },
      });
      if (!charge) failure(404, "charge_not_found", "Cobrança não encontrada.");
      const user = await tx.usuarios.findFirst({
        where: { id: userId, contaId },
        select: { permissao: true },
      });
      if (!user)
        failure(403, "charge_forbidden", "Usuário sem acesso à conta.");
      try {
        assertOperationalCharge(charge);
      } catch (error) {
        failure(403, "internal_charge_forbidden", (error as Error).message);
      }
      const isRoot = user.permissao === "root";
      if (!canDeleteOperationalCharge(charge.status, isRoot, charge)) {
        failure(
          409,
          "charge_delete_blocked",
          getOperationalChargeDeleteBlockedMessage(isRoot),
        );
      }
      const liquidada = await tx.cobrancaClienteParcela.findFirst({
        where: { cobrancaId: id, liquidadaEm: { not: null } },
        select: { parcelaId: true },
      });
      if (liquidada)
        failure(
          409,
          "charge_already_settled",
          "Esta cobrança já possui parcelas liquidadas e não pode ser excluída.",
        );
      // Toda cobrança elegível pode possuir esses vínculos, inclusive pagamentos cancelados.
      // Remover só reservas/relações; não alterar os lançamentos nem as parcelas financeiras.
      await tx.cobrancaClienteSelecao.deleteMany({
        where: { cobrancaId: id },
      });
      await tx.cobrancaClienteParcela.deleteMany({
        where: { cobrancaId: id },
      });
      const deleted = await tx.cobrancasFinanceiras.deleteMany({
        where: {
          id,
          contaId,
          status: charge.status,
          idCobranca: charge.idCobranca,
        },
      });
      if (deleted.count !== 1)
        failure(
          409,
          "charge_changed",
          "A cobrança mudou. Atualize a listagem antes de excluir.",
        );
    },
    { isolationLevel: "ReadCommitted" },
  );
}
