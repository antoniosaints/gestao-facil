import { parcelaSemBaixaLegadaCartao } from "./contaFinanceiraCalculosPolicy";
import { startOfDay } from '../../helpers/financialDate';
import { prisma } from "../../utils/prisma";
import { calcularMovimentacoesRealizadasPorConta } from "./saldoContaFinanceiraPolicy";
import { calcularPendenciasMesPorConta, type PeriodoPrevisaoConta } from "./previsaoSaldoContaPolicy";

export async function calcularPendenciasMesContas(
  contaId: number,
  contaFinanceiraIds: number[],
  periodo: PeriodoPrevisaoConta,
) {
  if (!contaFinanceiraIds.length) return new Map();
  const parcelas = await prisma.parcelaFinanceiro.findMany({
    where: {
      AND: [parcelaSemBaixaLegadaCartao],
      pago: false,
      ignorado: false,
      vencimento: { gte: periodo.inicio, lte: periodo.fim },
      lancamento: { contaId, ignorado: false },
      OR: [
        { contaFinanceira: { in: contaFinanceiraIds } },
        { contaFinanceira: null, lancamento: { contaId, contasFinanceiroId: { in: contaFinanceiraIds } } },
      ],
    },
    select: {
      contaFinanceira: true, valor: true, pago: true, vencimento: true,
      lancamento: { select: { tipo: true, contasFinanceiroId: true } },
    },
  });
  return calcularPendenciasMesPorConta(parcelas, periodo);
}

export async function calcularSaldosAtuaisContas(
  contaId: number,
  contaFinanceiraIds: number[],
  referencia: Date = startOfDay(new Date()),
) {
  if (!contaFinanceiraIds.length) {
    return new Map();
  }

  const parcelas = await prisma.parcelaFinanceiro.findMany({
    where: {
      AND: [parcelaSemBaixaLegadaCartao],
      pago: true,
      ignorado: false,
      dataPagamento: {
        not: null,
        lte: referencia,
      },
      lancamento: {
        contaId,
        ignorado: false,
      },
      OR: [
        { contaFinanceira: { in: contaFinanceiraIds } },
        {
          contaFinanceira: null,
          lancamento: {
            contaId,
            contasFinanceiroId: { in: contaFinanceiraIds },
          },
        },
      ],
    },
    select: {
      contaFinanceira: true,
      valor: true,
      valorPago: true,
      pago: true,
      dataPagamento: true,
      lancamento: {
        select: {
          tipo: true,
          contasFinanceiroId: true,
        },
      },
    },
  });

  return calcularMovimentacoesRealizadasPorConta(parcelas, referencia);
}
