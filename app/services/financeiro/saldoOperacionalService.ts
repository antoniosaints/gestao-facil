import Decimal from "decimal.js";
import { contaFinanceiraEfetivaId, parcelaDeContaOperacional } from "./contaFinanceiraCalculosPolicy";
import type { PrismaClient } from "../../../generated/client";
import {
  endOfDay,
  endOfMonth,
  startOfMonth,
  financialDateKey,
} from "../../helpers/financialDate";

// A conta efetiva da parcela prevalece sobre a conta original do lançamento.
// Reservas e controles de cartão não são dinheiro disponível para operar.
export async function resumoSaldoOperacional(
  db: PrismaClient,
  contaId: number,
  periodo: { inicio: Date; fim: Date } | null = null,
  agora = new Date(),
  comporContas = false,
) {
  const hoje = endOfDay(agora);
  const fimMes = endOfMonth(agora);
  const inicioMes = startOfMonth(agora);
  const [contas, parcelas] = await Promise.all([
    db.contasFinanceiro.findMany({
      where: { contaId, finalidade: "OPERACIONAL", ignorarNosCalculos: false },
      select: { id: true, nome: true, icone: true, corDestaque: true, saldoInicial: true },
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
        contaFinanceira: true,
        lancamento: { select: { tipo: true, contasFinanceiroId: true } },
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
  const distribuicao = new Map<number | null, {
    id: number | null; nome: string; icone: string | null; corDestaque: string | null;
    tipo: 'CONTA' | 'SEM_CONTA' | 'ARREDONDAMENTO'; saldo: Decimal;
  }>();
  if (comporContas) for (const conta of contas) {
    distribuicao.set(conta.id, { id: conta.id, nome: conta.nome, icone: conta.icone, corDestaque: conta.corDestaque,
      tipo: 'CONTA', saldo: new Decimal(String(conta.saldoInicial)) });
  }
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
      if (comporContas) {
        const efetiva = contaFinanceiraEfetivaId(parcela);
        const id = efetiva != null && distribuicao.has(efetiva) ? efetiva : null;
        const conta = distribuicao.get(id) ?? { id: null, nome: 'Sem conta identificada', icone: null,
          corDestaque: null, tipo: 'SEM_CONTA' as const, saldo: new Decimal(0) };
        conta.saldo = conta.saldo.plus(sinal);
        distribuicao.set(id, conta);
      }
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
  const centavos = (valor: Decimal) => valor.times(100).toDecimalPlaces(0).toNumber();
  const contasSaldo = Array.from(distribuicao.values(), ({ saldo, ...conta }) => ({ ...conta, saldoAtualCentavos: centavos(saldo) }));
  const ajusteCentavos = centavos(realizado) - contasSaldo.reduce((soma, conta) => soma + conta.saldoAtualCentavos, 0);
  if (comporContas && ajusteCentavos) contasSaldo.push({ id: null, nome: 'Ajuste de arredondamento', icone: null,
    corDestaque: null, tipo: 'ARREDONDAMENTO', saldoAtualCentavos: ajusteCentavos });
  return {
    receitas,
    despesas,
    saldo: periodo ? receitas.minus(despesas) : realizado,
    saldoPrevistoMes: realizado.plus(pendente),
    inicioMes,
    fimMes,
    composicaoSaldo: comporContas ? {
      base: 'SALDO_OPERACIONAL_ATUAL' as const,
      referencia: financialDateKey(agora),
      saldoAtualCentavos: centavos(realizado),
      contas: contasSaldo,
    } : undefined,
  };
}
