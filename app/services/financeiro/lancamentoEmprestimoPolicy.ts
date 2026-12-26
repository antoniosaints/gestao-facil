import { AppRequirementError } from "../../utils/appRequirementError";
import { prisma } from "../../utils/prisma";

export function motivoMovimentacaoProtegida(origem: string, temVinculoCartao: boolean, permitirVinculoCartao = false): string | null {
  if (origem === "EMPRESTIMO") return "Esta movimentação está vinculada a um empréstimo. Consulte o registro em Financeiro → Empréstimos.";
  if (["CAIXINHA", "CARTAO"].includes(origem) || (temVinculoCartao && !permitirVinculoCartao)) {
    return "Movimentação gerenciada pelo planejamento financeiro. Use Financeiro → Caixinhas ou Cartões para movimentar, pagar ou desvincular os registros.";
  }
  return null;
}

export async function assertMovimentacaoEditavel(contaId: number, tipo: "lancamento" | "parcela", ids: number | number[], options: { permitirVinculoCartao?: boolean } = {}) {
  const validos = (Array.isArray(ids) ? ids : [ids]).filter((id) => Number.isInteger(id) && id > 0 && id <= 2_147_483_647);
  if (!validos.length) return;
  const registro = await prisma.lancamentoFinanceiro.findFirst({
    where: {
      contaId,
      OR: [{ origemSistema: { in: ["EMPRESTIMO", "CAIXINHA", "CARTAO"] } }, ...(!options.permitirVinculoCartao ? [{ parcelas: { some: { cartaoVinculo: { isNot: null } } } }] : [])],
      ...(tipo === "lancamento" ? { id: { in: validos } } : { parcelas: { some: { id: { in: validos } } } }),
    },
    select: { id: true, origemSistema: true },
  });
  if (registro) {
    throw new AppRequirementError(
      motivoMovimentacaoProtegida(registro.origemSistema, true, options.permitirVinculoCartao)!,
      registro.origemSistema === "EMPRESTIMO" ? "lancamento_vinculado_emprestimo" : "lancamento_gerenciado_planejamento",
      409,
    );
  }
}
