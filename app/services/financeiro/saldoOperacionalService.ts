import Decimal from "decimal.js";
import { parcelaDeContaOperacional } from "./contaFinanceiraCalculosPolicy";
import type { PrismaClient } from "../../../generated/client";
import {
  endOfDay,
  endOfMonth,
  startOfMonth,
} from "../../helpers/financialDate";

// A conta efetiva da parcela prevalece sobre a conta original do lançamento.
// Reservas e controles de cartão não são dinheiro disponível para operar.
export async function resumoSaldoOperacional(
  db: PrismaClient,
  contaId: number,
  periodo: { inicio: Date; fim: Date } | null = null,
  agora = new Date(),
) {
  const hoje = endOfDay(agora);
  const fimMes = endOfMonth(agora);
  const inicioMes = startOfMonth(agora);
  const [contas, parcelas] = await Promise.all([
    db.contasFinanceiro.findMany({
      where: { contaId, finalidade: "OPERACIONAL", ignorarNosCalculos: false },
      select: { saldoInicial: true },
    }),
    db.parcelaFinanceiro.findMany({
      where: {
        ignorado: false,
        lancamento: { contaId, ignorado: false },
        AND: [
          parcelaDeContaOperacional,
          {
            OR: [
              { pago: true, dataPagamento: { lte: hoje } },
              { pago: false, vencimento: { lte: fimMes } },
            ],
          },
        ],
      },
      select: {
        valor: true,
        valorPago: true,
        pago: true,
        dataPagamento: true,
        vencimento: true,
        lancamento: { select: { tipo: true } },
      },
    }),
  ]);
  let receitas = new Decimal(0),
    despesas = new Decimal(0);
  let realizado = contas.reduce(
    (soma, conta) => soma.plus(String(conta.saldoInicial)),
    new Decimal(0),
  );
  let pendente = new Decimal(0);
  for (const parcela of parcelas) {
    const valor = new Decimal(
      String(
        parcela.pago ? (parcela.valorPago ?? parcela.valor) : parcela.valor,
      ),
    );
    const sinal =
      parcela.lancamento.tipo === "RECEITA" ? valor : valor.negated();
    if (parcela.pago) {
      realizado = realizado.plus(sinal);
      if (
        !periodo ||
        (parcela.dataPagamento &&
          parcela.dataPagamento >= periodo.inicio &&
          parcela.dataPagamento <= periodo.fim)
      ) {
        if (parcela.lancamento.tipo === "RECEITA")
          receitas = receitas.plus(valor);
        else despesas = despesas.plus(valor);
      }
    } else pendente = pendente.plus(sinal);
  }
  return {
    receitas,
    despesas,
    saldo: periodo ? receitas.minus(despesas) : realizado,
    saldoPrevistoMes: realizado.plus(pendente),
    inicioMes,
    fimMes,
  };
}
