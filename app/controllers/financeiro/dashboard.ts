import { parcelaSemBaixaLegadaCartao, parcelaTemBaixaLegadaCartao, cartaoVinculoSaldoSelect } from "../../services/financeiro/contaFinanceiraCalculosPolicy";
import { endOfDay } from '../../helpers/financialDate';
import { Request, Response } from "express";
import Decimal from "decimal.js";
import { isWithinInterval } from 'date-fns';
import { eachDayOfInterval, eachMonthOfInterval, format } from '../../helpers/financialDate';
import { endOfMonth, startOfDay, startOfMonth } from '../../helpers/financialDate';
import { ptBR } from "date-fns/locale";
import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { contaFinanceiraEfetivaId, contaIgnoradaDaParcela } from "../../services/financeiro/contaFinanceiraCalculosPolicy";
import { buildParcelaFinanceiroWhere, decimalToNumber, getParcelaStatus, parseFinanceiroFilters } from "./queryFilters";

type ParcelaAnalytics = {
  id: number;
  valor: number;
  pago: boolean;
  vencimento: Date;
  dataPagamento: Date | null;
  contaFinanceira: number | null;
  formaPagamento: string | null;
  lancamento: {
    id: number;
    Uid: string;
    descricao: string;
    tipo: "RECEITA" | "DESPESA";
    contasFinanceiroId: number | null;
    categoria: { id: number; nome: string };
    cliente: { id: number; nome: string } | null;
  };
};

const toSignedValue = (tipo: "RECEITA" | "DESPESA", value: number) =>
  tipo === "RECEITA" ? value : -value;

const isBetween = (date: Date | null | undefined, inicio: Date, fim: Date) => {
  if (!date) return false;
  return isWithinInterval(date, { start: inicio, end: fim });
};

export const getDashboardFinanceiroVisaoGeral = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const { contaId } = getCustomRequest(req).customData;
    const filters = parseFinanceiroFilters(req, { defaultRange: "current-month" });

    if (!filters.inicio || !filters.fim) {
      return res.status(400).json({ message: "Informe um período válido." });
    }

    const [contasFinanceiras, parcelasBrutas, assinaturasPagarBrutas] = await Promise.all([
      prisma.contasFinanceiro.findMany({
        where: {
          contaId,
          ...(filters.contaFinanceiraId ? { id: filters.contaFinanceiraId } : {}),
        },
        select: {
          id: true,
          nome: true,
          saldoInicial: true,
          ignorarNosCalculos: true,
          finalidade: true,
          icone: true,
          corDestaque: true,
        },
        orderBy: { nome: "asc" },
      }),
      prisma.parcelaFinanceiro.findMany({
        where: { ...buildParcelaFinanceiroWhere(contaId, filters), AND: [parcelaSemBaixaLegadaCartao] },
        select: {
          id: true,
          valor: true,
          pago: true,
          vencimento: true,
          dataPagamento: true,
          contaFinanceira: true,
          cartaoVinculo: { select: cartaoVinculoSaldoSelect },
          formaPagamento: true,
          lancamento: {
            select: {
              id: true,
              Uid: true,
              descricao: true,
              tipo: true,
              contasFinanceiroId: true,
              categoria: {
                select: {
                  id: true,
                  nome: true,
                },
              },
              cliente: {
                select: {
                  id: true,
                  nome: true,
                },
              },
            },
          },
        },
        orderBy: [{ vencimento: "asc" }, { id: "asc" }],
      }),
      prisma.assinaturaPagar.findMany({
        where: {
          contaId,
          status: "ATIVA",
          AND: [{
            OR: [
              { contaFinanceiraId: null },
              { contaFinanceira: { is: { ignorarNosCalculos: false } } },
            ],
          }],
          proximoVencimento: { not: null },
          ...(filters.contaFinanceiraId ? { contaFinanceiraId: filters.contaFinanceiraId } : {}),
          ...(filters.categoriaId ? { categoriaId: filters.categoriaId } : {}),
          ...(filters.search
            ? {
                OR: [
                  { nomeServico: { contains: filters.search } },
                  { Uid: { contains: filters.search } },
                  { observacoes: { contains: filters.search } },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          Uid: true,
          nomeServico: true,
          valor: true,
          proximoVencimento: true,
          status: true,
          gerarFinanceiro: true,
          icone: true,
          corDestaque: true,
        },
        orderBy: [{ proximoVencimento: "asc" }, { nomeServico: "asc" }],
      }),
    ]);

    const hoje = startOfDay(new Date());
    // As contas de reserva/controle são escrituração interna do planejamento.
    // Só o lado operacional de depósitos, saques e pagamentos compõe o painel.
    const contasOperacionais = contasFinanceiras.filter((conta) => conta.finalidade === "OPERACIONAL");
    const contasIgnoradas = new Set(contasFinanceiras.filter((conta) => conta.ignorarNosCalculos || conta.finalidade !== "OPERACIONAL").map((conta) => conta.id));
    const saldoInicialTotal = contasOperacionais
      .filter((conta) => !conta.ignorarNosCalculos)
      .reduce((acc, conta) => acc + decimalToNumber(conta.saldoInicial), 0);

    const todasParcelas = parcelasBrutas.filter(p => !parcelaTemBaixaLegadaCartao(p)).map((parcela) => ({
      id: parcela.id,
      valor: decimalToNumber(parcela.valor),
      pago: parcela.pago,
      vencimento: parcela.vencimento,
      dataPagamento: parcela.dataPagamento,
      contaFinanceira: parcela.contaFinanceira,
      formaPagamento: parcela.formaPagamento,
      lancamento: {
        id: parcela.lancamento.id,
        Uid: parcela.lancamento.Uid,
        descricao: parcela.lancamento.descricao,
        tipo: parcela.lancamento.tipo,
        contasFinanceiroId: parcela.lancamento.contasFinanceiroId,
        categoria: {
          id: parcela.lancamento.categoria.id,
          nome: parcela.lancamento.categoria.nome,
        },
        cliente: parcela.lancamento.cliente,
      },
    })) as ParcelaAnalytics[];
    const parcelas = todasParcelas.filter((parcela) => !contaIgnoradaDaParcela(parcela, contasIgnoradas));

    const saldoRealizadoAtual = saldoInicialTotal + parcelas
      .filter((parcela) => parcela.pago && parcela.dataPagamento && parcela.dataPagamento <= hoje)
      .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

    const saldoPrevistoPeriodo = saldoInicialTotal + parcelas
      .filter((parcela) => parcela.vencimento <= filters.fim!)
      .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

    const receitasRealizadasPeriodo = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && parcela.pago && isBetween(parcela.dataPagamento, filters.inicio!, filters.fim!))
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const despesasRealizadasPeriodo = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && parcela.pago && isBetween(parcela.dataPagamento, filters.inicio!, filters.fim!))
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const receitasPrevistasPeriodo = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const despesasPrevistasPeriodo = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const aReceberPendente = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && !parcela.pago && isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const aPagarPendente = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && !parcela.pago && isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const atrasadoReceber = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && getParcelaStatus(parcela, hoje) === "ATRASADO")
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const atrasadoPagar = parcelas
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && getParcelaStatus(parcela, hoje) === "ATRASADO")
      .reduce((acc, parcela) => acc + parcela.valor, 0);

    const saldoRealizadoInicial = saldoInicialTotal + parcelas
      .filter((parcela) => parcela.pago && parcela.dataPagamento && parcela.dataPagamento < filters.inicio!)
      .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

    const saldoPrevistoInicial = saldoInicialTotal + parcelas
      .filter((parcela) => parcela.vencimento < filters.inicio!)
      .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

    const fluxoBuckets = (() => {
      const totalDias = Math.ceil((filters.fim!.getTime() - filters.inicio!.getTime()) / (1000 * 60 * 60 * 24));
      const mode = totalDias <= 45 ? "day" : "month";
      const starts = mode === "day"
        ? eachDayOfInterval({ start: filters.inicio!, end: filters.fim! })
        : eachMonthOfInterval({ start: filters.inicio!, end: filters.fim! });

      let saldoRealizadoAcumulado = saldoRealizadoInicial;
      let saldoPrevistoAcumulado = saldoPrevistoInicial;

      const labels: string[] = [];
      const saldoRealizado: number[] = [];
      const saldoPrevisto: number[] = [];

      starts.forEach((bucketStart) => {
        const bucketEnd = mode === "day"
          ? endOfDay(bucketStart)
          : endOfMonth(bucketStart);

        labels.push(format(bucketStart, mode === "day" ? "dd/MM" : "MMM/yyyy", { locale: ptBR }));

        const realizadoLiquido = parcelas
          .filter((parcela) => parcela.pago && isBetween(parcela.dataPagamento, bucketStart, bucketEnd))
          .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

        const previstoLiquido = parcelas
          .filter((parcela) => isBetween(parcela.vencimento, bucketStart, bucketEnd))
          .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

        saldoRealizadoAcumulado += realizadoLiquido;
        saldoPrevistoAcumulado += previstoLiquido;

        saldoRealizado.push(saldoRealizadoAcumulado);
        saldoPrevisto.push(saldoPrevistoAcumulado);
      });

      return {
        labels,
        datasets: [
          {
            label: "Saldo realizado acumulado",
            data: saldoRealizado,
            borderColor: "#2563eb",
            backgroundColor: "rgba(37, 99, 235, 0.12)",
            fill: true,
            tension: 0.3,
          },
          {
            label: "Saldo previsto acumulado",
            data: saldoPrevisto,
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.08)",
            fill: false,
            tension: 0.3,
            borderDash: [6, 6],
          },
        ],
      };
    })();

    const categoriasPeriodoMap = new Map<string, { receita: number; despesa: number }>();
    parcelas
      .filter((parcela) => isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
      .forEach((parcela) => {
        const key = parcela.lancamento.categoria.nome;
        const current = categoriasPeriodoMap.get(key) ?? { receita: 0, despesa: 0 };

        if (parcela.lancamento.tipo === "RECEITA") {
          current.receita += parcela.valor;
        } else {
          current.despesa += parcela.valor;
        }

        categoriasPeriodoMap.set(key, current);
      });

    const categoriasOrdenadas = Array.from(categoriasPeriodoMap.entries())
      .sort((a, b) => (b[1].receita + b[1].despesa) - (a[1].receita + a[1].despesa))
      .slice(0, 8);

    const categoriasChart = {
      labels: categoriasOrdenadas.map(([label]) => label),
      datasets: [
        {
          label: "Receitas previstas",
          backgroundColor: "#10b981",
          data: categoriasOrdenadas.map(([, values]) => values.receita),
        },
        {
          label: "Despesas previstas",
          backgroundColor: "#ef4444",
          data: categoriasOrdenadas.map(([, values]) => values.despesa),
        },
      ],
    };

    const statusChart = {
      labels: ["Recebido", "Pago", "A receber", "A pagar", "Atrasado receber", "Atrasado pagar"],
      datasets: [
        {
          label: "Valor",
          backgroundColor: ["#16a34a", "#dc2626", "#22c55e", "#f97316", "#eab308", "#ef4444"],
          data: [
            receitasRealizadasPeriodo,
            despesasRealizadasPeriodo,
            aReceberPendente,
            aPagarPendente,
            atrasadoReceber,
            atrasadoPagar,
          ],
        },
      ],
    };

    const contasResumo = contasOperacionais.map((conta) => {
      const saldoInicialConta = decimalToNumber(conta.saldoInicial);
      const parcelasConta = todasParcelas.filter((parcela) => contaFinanceiraEfetivaId(parcela) === conta.id);

      const saldoAtual = saldoInicialConta + parcelasConta
        .filter((parcela) => parcela.pago && parcela.dataPagamento && parcela.dataPagamento <= hoje)
        .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

      const saldoPrevisto = saldoInicialConta + parcelasConta
        .filter((parcela) => parcela.vencimento <= filters.fim!)
        .reduce((acc, parcela) => acc + toSignedValue(parcela.lancamento.tipo, parcela.valor), 0);

      const pendenteReceber = parcelasConta
        .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && !parcela.pago && isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
        .reduce((acc, parcela) => acc + parcela.valor, 0);

      const pendentePagar = parcelasConta
        .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && !parcela.pago && isBetween(parcela.vencimento, filters.inicio!, filters.fim!))
        .reduce((acc, parcela) => acc + parcela.valor, 0);

      return {
        contaId: conta.id,
        conta: conta.nome,
        icone: conta.icone,
        corDestaque: conta.corDestaque,
        ignorarNosCalculos: conta.ignorarNosCalculos,
        saldoInicial: saldoInicialConta,
        saldoAtual,
        saldoPrevisto,
        pendenteReceber,
        pendentePagar,
      };
    });

    const assinaturasPagar = assinaturasPagarBrutas.map((item) => ({
      id: item.id,
      Uid: item.Uid,
      nomeServico: item.nomeServico,
      valor: decimalToNumber(item.valor),
      proximoVencimento: item.proximoVencimento as Date,
      status: item.status,
      gerarFinanceiro: item.gerarFinanceiro,
      icone: item.icone,
      corDestaque: item.corDestaque,
      atrasada: item.proximoVencimento ? startOfDay(item.proximoVencimento) < hoje : false,
    }));

    const assinaturasPagarPeriodo = assinaturasPagar.filter((item) =>
      isBetween(item.proximoVencimento, filters.inicio!, filters.fim!),
    );

    const todasAssinaturasVencidas = assinaturasPagar.filter((item) => item.atrasada);
    const totalAssinaturasVencidas = todasAssinaturasVencidas
      .reduce((acc, item) => acc.plus(item.valor), new Decimal(0)).toNumber();
    const assinaturasPagarAtrasadas = todasAssinaturasVencidas
      .sort((a, b) => a.proximoVencimento.getTime() - b.proximoVencimento.getTime())
      .slice(0, 5);

    const assinaturasPagarProximas = assinaturasPagar
      .filter((item) => !item.atrasada)
      .sort((a, b) => a.proximoVencimento.getTime() - b.proximoVencimento.getTime())
      .slice(0, 5);

    const totalAssinaturasPagarPeriodo = assinaturasPagarPeriodo.reduce((acc, item) => acc + item.valor, 0);

    return res.json({
      data: {
        periodo: {
          inicio: filters.inicio,
          fim: filters.fim,
        },
        filtros: {
          contaFinanceiraId: filters.contaFinanceiraId ?? null,
          categoriaId: filters.categoriaId ?? null,
          clienteId: filters.clienteId ?? null,
          tipo: filters.tipo,
          search: filters.search ?? "",
        },
        cards: {
          saldoAtual: saldoRealizadoAtual,
          saldoPrevisto: saldoPrevistoPeriodo,
          receitasRealizadas: receitasRealizadasPeriodo,
          despesasRealizadas: despesasRealizadasPeriodo,
          receitasPrevistas: receitasPrevistasPeriodo,
          despesasPrevistas: despesasPrevistasPeriodo,
          aReceberPendente,
          aPagarPendente,
          atrasadoReceber,
          atrasadoPagar,
        },
        graficos: {
          fluxo: fluxoBuckets,
          categorias: categoriasChart,
          status: statusChart,
        },
        contas: contasResumo,
        assinaturasPagar: {
          totalPrevistoPeriodo: totalAssinaturasPagarPeriodo,
          totalVencido: totalAssinaturasVencidas,
          quantidadeVencidas: todasAssinaturasVencidas.length,
          proximas: assinaturasPagarProximas,
          vencidas: assinaturasPagarAtrasadas,
        },
      },
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: "Erro ao carregar o dashboard financeiro." });
  }
};
