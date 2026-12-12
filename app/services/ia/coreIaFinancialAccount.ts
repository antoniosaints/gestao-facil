import type { Prisma } from "../../../generated/client";

type Db = Pick<Prisma.TransactionClient, "contasFinanceiro">;
type Account = { id: number; nome: string };
type AccountInput = { contaFinanceiraId?: number; contaFinanceira?: string };
export type CoreIaAccountResolution =
  | { conta: Account; precisaEscolha: false }
  | { conta: null; precisaEscolha: true; mensagem: string; opcoes: Account[] };

// A finalidade é a fonte de verdade. Não filtramos pelo texto do nome: uma conta
// operacional pode compartilhar o nome do banco com uma reserva ou um cartão.
export async function resolveCoreIaFinancialAccount(
  db: Db,
  args: AccountInput,
  contaId: number,
): Promise<CoreIaAccountResolution> {
  const where = { contaId, finalidade: "OPERACIONAL" };
  const select = { id: true, nome: true } as const;
  const listar = () =>
    db.contasFinanceiro.findMany({
      where,
      select,
      orderBy: { nome: "asc" },
      take: 20,
    });
  const escolher = (
    mensagem: string,
    opcoes: Account[],
  ): CoreIaAccountResolution => ({
    conta: null,
    precisaEscolha: true,
    mensagem,
    opcoes,
  });

  if (args.contaFinanceiraId !== undefined && args.contaFinanceiraId !== null) {
    const id = Number(args.contaFinanceiraId);
    const conta =
      Number.isSafeInteger(id) && id > 0 && id <= 2147483647
        ? await db.contasFinanceiro.findFirst({
            where: { ...where, id },
            select,
          })
        : null;
    // Não troca um ID inválido por uma conta de nome semelhante ou pela única opção.
    return conta
      ? { conta, precisaEscolha: false }
      : escolher(
          "Conta financeira inválida ou indisponível para este lançamento. Escolha uma conta financeira operacional.",
          await listar(),
        );
  }

  const nome = String(args.contaFinanceira ?? "").trim();
  if (nome) {
    const exatas = await db.contasFinanceiro.findMany({
      where: { ...where, nome },
      select,
      orderBy: { nome: "asc" },
      take: 8,
    });
    const contas = exatas.length
      ? exatas
      : await db.contasFinanceiro.findMany({
          where: { ...where, nome: { contains: nome } },
          select,
          orderBy: { nome: "asc" },
          take: 8,
        });
    if (contas.length === 1) return { conta: contas[0], precisaEscolha: false };
    return escolher(
      contas.length
        ? "Mais de uma conta financeira encontrada. Peça ao usuário para identificar a conta desejada, sem escolher por aproximação."
        : "Nenhuma conta financeira operacional encontrada com esse nome. Peça ao usuário para escolher uma conta financeira existente.",
      contas.length ? contas : await listar(),
    );
  }

  const contas = await listar();
  if (contas.length === 1) return { conta: contas[0], precisaEscolha: false };
  return escolher(
    contas.length
      ? "Escolha a conta financeira antes de criar o lançamento."
      : "Nenhuma conta financeira operacional disponível. Cadastre uma conta em Financeiro > Contas antes de criar lançamentos.",
    contas,
  );
}
