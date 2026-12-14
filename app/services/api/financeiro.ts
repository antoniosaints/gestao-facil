import Decimal from "decimal.js";
import type { Prisma } from "../../../generated/client";
import { prisma } from "../../utils/prisma";
import { ApiError } from "./policy";
import { apiLancamentoCreateSchema } from "./schemas";
import { criarLancamentoFinanceiro } from "../financeiro/lancamentoService";
import { calcularSaldosAtuaisContas } from "../financeiro/saldoContaFinanceiraService";
import { resumoSaldoOperacional } from "../financeiro/saldoOperacionalService";
import { serializeLancamento, somarPendentesPorConta, type Pendente } from "./financeiroPolicy";
import { endOfDay, endOfMonth, financialDateKey } from "../../helpers/financialDate";

const num = (value: unknown) => new Decimal(String(value ?? 0)).toNumber();

export const lancamentoSelect = {
  id: true, Uid: true, descricao: true, tipo: true, status: true,
  valorTotal: true, desconto: true, formaPagamento: true,
  dataLancamento: true, clienteId: true, categoriaId: true,
  contasFinanceiroId: true, recorrente: true, createdAt: true,
  vendaId: true,
  categoria: { select: { id: true, nome: true } },
  ContasFinanceiro: { select: { id: true, nome: true } },
  parcelas: {
    select: { id: true, numero: true, valor: true, vencimento: true, pago: true, valorPago: true, dataPagamento: true, ignorado: true, contaFinanceira: true, formaPagamento: true },
    orderBy: [{ numero: "asc" }, { id: "asc" }],
  },
} satisfies Prisma.LancamentoFinanceiroSelect;

export async function criarLancamentoApi(contaId: number, tipo: "RECEITA" | "DESPESA", body: unknown) {
  const input = apiLancamentoCreateSchema.parse(body);
  const [categoria, contaFinanceira, cliente] = await Promise.all([
    prisma.categoriaFinanceiro.findFirst({ where: { id: input.categoriaId, contaId }, select: { id: true } }),
    input.contaFinanceiraId
      ? prisma.contasFinanceiro.findFirst({ where: { id: input.contaFinanceiraId, contaId, finalidade: "OPERACIONAL" }, select: { id: true } })
      : Promise.resolve(null),
    input.clienteId
      ? prisma.clientesFornecedores.findFirst({ where: { id: input.clienteId, contaId }, select: { id: true } })
      : Promise.resolve(null),
  ]);
  if (!categoria) throw new ApiError(404, "category_not_found", "Categoria financeira não encontrada nesta conta.");
  if (input.contaFinanceiraId && !contaFinanceira) throw new ApiError(404, "financial_account_not_found", "Conta financeira não encontrada nesta conta.");
  if (input.clienteId && !cliente) throw new ApiError(404, "customer_not_found", "Cliente não encontrado nesta conta.");

  const result = await criarLancamentoFinanceiro(prisma, contaId, {
    descricao: input.descricao,
    valorTotal: input.valor,
    tipo,
    formaPagamento: input.formaPagamento,
    status: input.status,
    lancamentoEfetivado: input.status === "PAGO",
    clienteId: input.clienteId ?? null,
    categoriaId: input.categoriaId,
    contasFinanceiroId: input.contaFinanceiraId ?? null,
    dataLancamento: input.dataLancamento ?? financialDateKey(new Date()),
    tipoLancamentoModo: input.parcelas > 1 ? "PARCELADO" : "AVISTA",
    parcelas: input.parcelas,
  }, { skipNotification: true });

  const data = await prisma.lancamentoFinanceiro.findFirst({
    where: { id: result.id, contaId },
    select: lancamentoSelect,
  });
  return serializeLancamento(data!);
}

export async function saldoEPrevisaoApi(contaId: number, agora = new Date()) {
  const fimMes = endOfMonth(agora);
  const contas = await prisma.contasFinanceiro.findMany({
    where: { contaId, finalidade: "OPERACIONAL" },
    select: { id: true, Uid: true, nome: true, saldoInicial: true, ignorarNosCalculos: true },
    orderBy: { nome: "asc" },
  });
  const ids = contas.map((conta: { id: number }) => conta.id);
  const [saldos, pendentes, geral] = await Promise.all([
    calcularSaldosAtuaisContas(contaId, ids, endOfDay(agora)),
    prisma.parcelaFinanceiro.findMany({
      where: {
        cartaoVinculo: { is: null },
        pago: false,
        ignorado: false,
        vencimento: { lte: fimMes },
        lancamento: { contaId, ignorado: false },
        OR: [
          { contaFinanceira: { in: ids } },
          { contaFinanceira: null, lancamento: { contaId, contasFinanceiroId: { in: ids } } },
        ],
      },
      select: {
        contaFinanceira: true, valor: true,
        lancamento: { select: { tipo: true, contasFinanceiroId: true } },
      },
    }),
    resumoSaldoOperacional(prisma, contaId, null, agora),
  ]);
  const pendentesPorConta = somarPendentesPorConta(pendentes as Pendente[]);

  const porConta = contas.map((conta: { id: number; Uid: string; nome: string; saldoInicial: unknown; ignorarNosCalculos: boolean }) => {
    const saldoInicial = num(conta.saldoInicial);
    const variacao = saldos.get(conta.id)?.variacao ?? 0;
    const saldoAtual = new Decimal(saldoInicial).plus(variacao);
    const pendente = pendentesPorConta.get(conta.id) ?? { aReceber: new Decimal(0), aPagar: new Decimal(0) };
    return {
      id: conta.id,
      Uid: conta.Uid,
      nome: conta.nome,
      ignorarNosCalculos: conta.ignorarNosCalculos,
      saldoInicial,
      saldoAtual: saldoAtual.toNumber(),
      aReceberAteFimDoMes: pendente.aReceber.toNumber(),
      aPagarAteFimDoMes: pendente.aPagar.toNumber(),
      saldoPrevistoFimDoMes: saldoAtual.plus(pendente.aReceber).minus(pendente.aPagar).toNumber(),
    };
  });

  return {
    referencia: financialDateKey(agora),
    fimDoMes: financialDateKey(fimMes),
    geral: {
      saldoAtual: geral.saldo.toNumber(),
      saldoPrevistoFimDoMes: geral.saldoPrevistoMes.toNumber(),
    },
    contas: porConta,
  };
}


export { serializeLancamento };
