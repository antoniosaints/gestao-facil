import { Prisma, type MetodoPagamento } from "../../../generated";
import {
  cobrancaError,
  valorEmCentavos,
  saldoParcela,
} from "./clienteCobrancaPolicy";

/** Chamado apenas com o pagamento consultado na API autenticada do gateway. */
export async function aplicarPagamentoSelecao(
  tx: Prisma.TransactionClient,
  contaId: number,
  cobrancaId: number,
  payment: {
    id: number;
    status?: string;
    transaction_amount?: number | null;
    currency_id?: string | null;
  },
  metodo: MetodoPagamento,
  agora = new Date(),
) {
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM CobrancasFinanceiras WHERE id=${cobrancaId} AND contaId=${contaId} FOR UPDATE`,
  );
  const charge = await tx.cobrancasFinanceiras.findFirst({
    where: { id: cobrancaId, contaId },
    include: {
      clienteSelecao: { select: { dados: true } },
      clienteParcelas: {
        include: {
          parcela: { include: { lancamento: { select: { contaId: true } } } },
        },
      },
    },
  });
  if (
    !charge ||
    !/^(CCP|CCL)_/.test(charge.Uid) ||
    !charge.clienteParcelas.length
  )
    throw cobrancaError("Seleção de cobrança não encontrada.");
  if (
    !charge.idCobranca.startsWith("CCP_") &&
    charge.idCobranca !== String(payment.id)
  )
    throw cobrancaError("O pagamento não corresponde à cobrança.");
  if (
    payment.currency_id !== "BRL" ||
    valorEmCentavos(payment.transaction_amount || 0) !==
      valorEmCentavos(charge.valor)
  )
    throw cobrancaError("O pagamento não corresponde ao total da seleção.");
  const paid = payment.status === "approved";
  const reversed = ["refunded", "cancelled"].includes(payment.status || "");
  if (!paid && !reversed) return [];
  if (paid && charge.status !== "PENDENTE") return [];
  if (
    reversed &&
    ["ESTORNADO", "CANCELADO"].includes(charge.status) &&
    !charge.clienteParcelas.some((item) => item.liquidadaEm)
  )
    return [];
  const ids = charge.clienteParcelas
    .map((item) => item.parcelaId)
    .sort((a, b) => a - b);
  await tx.$queryRaw(
    Prisma.sql`SELECT id FROM ParcelaFinanceiro WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`,
  );
  // Releitura sob lock: uma baixa manual pode ter ocorrido enquanto aguardávamos.
  const parcelas = await tx.parcelaFinanceiro.findMany({
    where: { id: { in: ids }, lancamento: { contaId } },
    select: {
      id: true,
      valor: true,
      valorPago: true,
      pago: true,
      ignorado: true,
      dataPagamento: true,
      lancamentoId: true,
      lancamento: { select: { ignorado: true } },
    },
  });
  const alterados = new Set<number>();
  type Snapshot = {
    id: number;
    valorOriginal: number;
    valorPagoAnterior: number;
    dataPagamentoAnterior: string | null;
    formaPagamentoAnterior: MetodoPagamento | null;
  };
  const snapshots =
    (charge.clienteSelecao?.dados as { parcelas?: Snapshot[] } | undefined)
      ?.parcelas || [];
  for (const item of charge.clienteParcelas) {
    const parcela = parcelas.find((p) => p.id === item.parcelaId);
    if (!parcela) throw cobrancaError("Parcela da seleção indisponível.");
    const snapshot = snapshots.find((p) => p.id === parcela.id);
    if (paid) {
      if (
        parcela.pago ||
        parcela.ignorado ||
        parcela.lancamento.ignorado ||
        valorEmCentavos(saldoParcela(parcela)) !==
          valorEmCentavos(item.valor) ||
        (snapshot &&
          valorEmCentavos(parcela.valor) !==
            valorEmCentavos(snapshot.valorOriginal))
      )
        throw cobrancaError(
          "A parcela foi alterada após a cobrança. A conciliação precisa ser revisada.",
        );
      await tx.parcelaFinanceiro.update({
        where: { id: parcela.id },
        data: {
          pago: true,
          valorPago: parcela.valor,
          dataPagamento: agora,
          formaPagamento: metodo,
        },
      });
      await tx.cobrancaClienteParcela.update({
        where: { cobrancaId_parcelaId: { cobrancaId, parcelaId: parcela.id } },
        data: { liquidadaEm: agora },
      });
      alterados.add(parcela.lancamentoId);
    } else if (item.liquidadaEm) {
      if (
        !parcela.pago ||
        parcela.dataPagamento?.getTime() !== item.liquidadaEm.getTime() ||
        valorEmCentavos(parcela.valorPago || 0) !==
          valorEmCentavos(parcela.valor) ||
        (snapshot &&
          valorEmCentavos(parcela.valor) !==
            valorEmCentavos(snapshot.valorOriginal))
      )
        throw cobrancaError(
          "A baixa foi alterada após o pagamento. O estorno precisa ser revisado.",
        );
      await tx.parcelaFinanceiro.update({
        where: { id: parcela.id },
        data: {
          pago: false,
          valorPago: snapshot?.valorPagoAnterior || null,
          dataPagamento: snapshot?.dataPagamentoAnterior
            ? new Date(snapshot.dataPagamentoAnterior)
            : null,
          formaPagamento: snapshot?.formaPagamentoAnterior || null,
        },
      });
      await tx.cobrancaClienteParcela.update({
        where: { cobrancaId_parcelaId: { cobrancaId, parcelaId: parcela.id } },
        data: { liquidadaEm: null },
      });
      alterados.add(parcela.lancamentoId);
    }
  }
  await tx.cobrancasFinanceiras.update({
    where: { id: cobrancaId },
    data: {
      idCobranca: String(payment.id),
      status: paid
        ? "EFETIVADO"
        : payment.status === "refunded"
          ? "ESTORNADO"
          : "CANCELADO",
    },
  });
  return [...alterados];
}
