import Decimal from "decimal.js";
import type { PrismaClient } from "../../../generated";
import { AppRequirementError } from "../../utils/appRequirementError";

export type ComprovanteFormato = "A4" | "80mm";
export function parseComprovanteInput(id: unknown, body: unknown) {
  const parsedId =
    typeof id === "string" && /^\d+$/.test(id) ? Number(id) : NaN;
  if (
    !Number.isSafeInteger(parsedId) ||
    parsedId <= 0 ||
    parsedId > 2_147_483_647
  )
    throw new AppRequirementError(
      "Informe um registro válido.",
      "comprovante_id_invalido",
      400,
    );
  const input = body as Record<string, unknown> | null | undefined;
  const formato = input?.formato ?? "A4";
  if (formato !== "A4" && formato !== "80mm")
    throw new AppRequirementError(
      "Escolha o formato A4 ou 80 mm.",
      "comprovante_formato_invalido",
      400,
    );
  if (input?.mensagem != null && typeof input.mensagem !== "string")
    throw new AppRequirementError(
      "Informe uma mensagem em texto.",
      "comprovante_mensagem_invalida",
      400,
    );
  const mensagem = (input?.mensagem as string | undefined)?.trim() ?? "";
  if (mensagem.length > 2_000)
    throw new AppRequirementError(
      "A mensagem pode ter no máximo 2.000 caracteres.",
      "comprovante_mensagem_longa",
      400,
    );
  return { id: parsedId, formato: formato as ComprovanteFormato, mensagem };
}

/** Somente dados persistidos e quitados; o cliente não informa valores ou datas. */
export async function carregarComprovanteQuitacao(
  db: Pick<PrismaClient, "lancamentoFinanceiro" | "contas">,
  contaId: number,
  id: number,
  escopo: "lancamento" | "parcela",
) {
  const lancamento = await db.lancamentoFinanceiro.findFirst({
    where: {
      contaId,
      ...(escopo === "lancamento" ? { id } : { parcelas: { some: { id } } }),
    },
    select: {
      id: true,
      Uid: true,
      descricao: true,
      tipo: true,
      formaPagamento: true,
      recorrente: true,
      recorrencia: { select: { id: true } },
      cliente: { select: { nome: true, documento: true } },
      parcelas: {
        select: {
          id: true,
          numero: true,
          descricao: true,
          pago: true,
          valor: true,
          valorPago: true,
          vencimento: true,
          dataPagamento: true,
          formaPagamento: true,
        },
        orderBy: [{ numero: "asc" }, { id: "asc" }],
      },
    },
  });
  if (!lancamento)
    throw new AppRequirementError(
      "Registro não encontrado.",
      "comprovante_nao_encontrado",
      404,
    );
  const parcelas = lancamento.parcelas.filter((parcela) =>
    escopo === "parcela" ? parcela.id === id && parcela.pago : parcela.pago,
  );
  if (!parcelas.length)
    throw new AppRequirementError(
      "O comprovante está disponível apenas para parcelas quitadas.",
      "comprovante_sem_quitacao",
      409,
    );
  const empresa = await db.contas.findUnique({
    where: { id: contaId },
    select: {
      nome: true,
      nomeFantasia: true,
      documento: true,
      telefone: true,
      email: true,
      endereco: true,
      profile: true,
    },
  });
  if (!empresa)
    throw new AppRequirementError(
      "Empresa não encontrada.",
      "comprovante_empresa_nao_encontrada",
      404,
    );
  const quitadas = parcelas.map((parcela) => ({
    ...parcela,
    valor: new Decimal(
      parcela.valorPago?.toString() ?? parcela.valor.toString(),
    )
      .toDecimalPlaces(2)
      .toNumber(),
    formaPagamento: parcela.formaPagamento ?? lancamento.formaPagamento,
  }));
  const total = quitadas
    .reduce((soma, parcela) => soma.plus(parcela.valor), new Decimal(0))
    .toNumber();
  return {
    empresa,
    lancamento,
    parcelas: quitadas,
    total,
    escopo,
    parcelaId: escopo === "parcela" ? id : null,
    emAberto: lancamento.parcelas.filter((parcela) => !parcela.pago).length,
  };
}

export type ComprovanteQuitacao = Awaited<
  ReturnType<typeof carregarComprovanteQuitacao>
>;
