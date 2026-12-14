import { calcularValoresLancamento } from '../../services/financeiro/lancamentoService';
import { parcelaTemBaixaLegadaCartao } from "../../services/financeiro/contaFinanceiraCalculosPolicy";
import { cartaoVinculoInclude } from "../../services/financeiro/cartaoLancamentoPolicy";
import { pagarParcelaCartao, estornarParcelaCartao } from '../../services/financeiro/cartaoParcelaPagamentoService';
import { hasPermission } from "../../helpers/userPermission";
import { vincularLancamentoCartao, validarLimiteCartao } from '../../services/financeiro/planejamentoService';
import { endOfDay, endOfMonth, financialDateKey, formatFinancialDate } from '../../helpers/financialDate';
import { registrarPagamentoSePendente } from "../../services/financeiro/parcelaPagamentoService";
import { Request, Response } from "express";
import Decimal from "decimal.js";
import dayjs from "dayjs";
import { addHours } from 'date-fns';
import { differenceInCalendarDays, startOfDay } from '../../helpers/financialDate';
import PDFDocument from "pdfkit";
import { prisma } from "../../utils/prisma";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { atualizarStatusLancamentos } from "./hooks";
import { handleError } from "../../utils/handleError";
import { ResponseHandler } from "../../utils/response";
import {
  aplicarDeslocamentoData,
  criarLancamentoFinanceiro,
  filtrarParcelasPorEscopo,
  type EscopoAtualizacaoParcela,
} from "../../services/financeiro/lancamentoService";
import { contaFinanceiraEfetivaId, contaIgnoradaDaParcela } from "../../services/financeiro/contaFinanceiraCalculosPolicy";
import { buildParcelaFinanceiroWhere, decimalToNumber, getParcelaStatus, isParcelaConsideradaNoResumo, matchesStatusFilter, parseFinanceiroFilters } from "./queryFilters";
import { assertFutureSettlementAllowed, assertLancamentoDateAllowed } from "../../services/financeiro/financeiroPolicyService";
import { processarPosPagamentoAssinaturaPagar } from "../../services/financeiro/assinaturasPagarService";
import {
  processarPosPagamentoRecorrencia,
  sincronizarCursorRecorrencia,
} from "../../services/financeiro/lancamentoRecorrenciaService";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import {
  canDeleteParcelaFinanceira,
  separarParcelasParaEfetivar,
  separarParcelasParaEstornar,
  separarParcelasParaExcluir,
  type ParcelaLoteInput,
} from "../../services/financeiro/parcelaFinanceiraPolicy";
import { canEnableClientDueNotification } from "../../services/financeiro/financialDueNotificationPolicy";
import { requireContaFinanceiraPadrao } from "../../services/financeiro/contaFinanceiraPadraoService";
import {
  syncVendasStatusByLancamentosFinanceiros,
  syncVendasStatusByVendaIds,
} from "../../services/vendas/vendaFinanceiroStatusService";
import { sendUpdateTable as sendVendasUpdateTable } from "../../hooks/vendas/socket";

import { assertMovimentacaoEditavel } from "../../services/financeiro/lancamentoEmprestimoPolicy";
import { AppRequirementError } from "../../utils/appRequirementError";

export const updateParcela = async (req: Request, res: Response): Promise<any> => {
  try {
    const { id } = req.params;
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "parcela", Number(req.params.id));
    const escopo = ((req.body?.escopo as EscopoAtualizacaoParcela | undefined) || "ATUAL") as EscopoAtualizacaoParcela;

    if (!id || isNaN(Number(id))) return res.status(400).json({ message: "Informe o id da parcela!" });
    if (!req.body) return res.status(400).json({ message: "Informe os dados a serem atualizados (vencimento, valor)!" });

    const dataValida = dayjs(req.body.vencimento).isValid();
    if (!dataValida) return res.status(400).json({ message: "Data inválida, informe uma data válida!" });

    if (req.body.valor === undefined || req.body.valor === null || Number(req.body.valor) <= 0) {
      return res.status(400).json({ message: "Informe um valor válido para a parcela." });
    }

    const parcela = await prisma.parcelaFinanceiro.findFirst({
      where: {
        id: Number(id),
        lancamento: {
          contaId: customData.contaId,
        },
      },
      select: {
        id: true,
        numero: true,
        pago: true,
        valor: true,
        valorPago: true,
        vencimento: true,
        lancamentoId: true,
      },
    });

    if (!parcela) {
      return res.status(404).json({ message: "Parcela não encontrada." });
    }

    const novaDataBase = startOfDay(req.body.vencimento);
    const diffDias = differenceInCalendarDays(novaDataBase, startOfDay(parcela.vencimento));
    const novoValor = new Decimal(req.body.valor);

    const parcelasLancamento = await prisma.parcelaFinanceiro.findMany({
      where: {
        lancamentoId: parcela.lancamentoId,
        lancamento: {
          contaId: customData.contaId,
        },
      },
      select: {
        id: true,
        numero: true,
        pago: true,
        valorPago: true,
        vencimento: true,
      },
      orderBy: [{ numero: "asc" }, { id: "asc" }],
    });

    const parcelasSelecionadas = filtrarParcelasPorEscopo(parcelasLancamento, parcela.id, escopo);

    if (!parcelasSelecionadas.length) {
      return res.status(400).json({ message: "Nenhuma parcela encontrada para o escopo selecionado." });
    }

    await prisma.$transaction(async (tx) => {
      for (const item of parcelasSelecionadas) {
        await tx.parcelaFinanceiro.update({
          where: { id: item.id },
          data: {
            valor: novoValor,
            valorPago: item.pago ? novoValor : item.valorPago,
            vencimento: item.id === parcela.id ? novaDataBase : aplicarDeslocamentoData(item.vencimento, diffDias),
          },
        });
      }
    });

    await atualizarStatusLancamentos(customData.contaId);
    const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, customData.contaId, [parcela.lancamentoId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-venda-atualizado", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: "parcela-atualizada" });

    return ResponseHandler(res, "Parcela atualizada", {
      parcelaId: parcela.id,
      parcelasAtualizadas: parcelasSelecionadas.length,
      escopo,
    });
  } catch (error) {
    handleError(res, error);
  }
}

const formasPagamentoValidas = [
  "DINHEIRO",
  "DEBITO",
  "CREDITO",
  "BOLETO",
  "DEPOSITO",
  "TRANSFERENCIA",
  "CHEQUE",
  "PIX",
];

export const adicionarParcela = async (req: Request, res: Response): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", Number(req.params.id));
    const lancamentoId = Number(req.params.id);
    const valor = new Decimal(req.body?.valor || 0);
    const vencimento = req.body?.vencimento ? startOfDay(req.body.vencimento) : null;
    const descricao = typeof req.body?.descricao === "string" && req.body.descricao.trim()
      ? req.body.descricao.trim()
      : null;
    const contaFinanceira = req.body?.contaFinanceira === null || req.body?.contaFinanceira === undefined || req.body?.contaFinanceira === ""
      ? null
      : Number(req.body.contaFinanceira);
    const formaPagamento = typeof req.body?.formaPagamento === "string" && req.body.formaPagamento.trim()
      ? req.body.formaPagamento.trim().toUpperCase()
      : null;

    if (!Number.isInteger(lancamentoId) || lancamentoId <= 0) {
      return res.status(400).json({ message: "Informe um lançamento válido." });
    }

    if (valor.lte(0)) {
      return res.status(400).json({ message: "Informe um valor válido para a parcela." });
    }

    if (!vencimento || Number.isNaN(vencimento.getTime())) {
      return res.status(400).json({ message: "Informe uma data de vencimento válida." });
    }

    if (contaFinanceira !== null && Number.isNaN(contaFinanceira)) {
      return res.status(400).json({ message: "Informe uma conta financeira válida." });
    }

    if (formaPagamento && !formasPagamentoValidas.includes(formaPagamento)) {
      return res.status(400).json({ message: "Informe uma forma de pagamento válida." });
    }

    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: { id: lancamentoId, contaId: customData.contaId },
      select: {
        id: true,
        contasFinanceiroId: true,
        ignorado: true,
        vendaId: true,
        parcelas: {
          select: { numero: true },
          orderBy: { numero: "desc" },
          take: 1,
        },
      },
    });

    if (!lancamento) {
      return res.status(404).json({ message: "Laçamento não encontrado." });
    }

    const contaFinanceiraId = contaFinanceira ?? lancamento.contasFinanceiroId ?? null;
    if (contaFinanceiraId) {
      const conta = await prisma.contasFinanceiro.findFirst({
        where: { id: contaFinanceiraId, contaId: customData.contaId },
        select: { id: true },
      });

      if (!conta) {
        return res.status(400).json({ message: "Conta financeira inválida para esta conta." });
      }
    }

    const parcela = await prisma.parcelaFinanceiro.create({
      data: {
        Uid: gerarIdUnicoComMetaFinal("PAR"),
        numero: Math.max(0, ...(lancamento.parcelas.map((item) => item.numero))) + 1,
        descricao,
        valor,
        vencimento,
        pago: false,
        ignorado: lancamento.ignorado,
        formaPagamento: formaPagamento as any,
        lancamentoId,
        contaFinanceira: contaFinanceiraId,
      },
    });

    await atualizarStatusLancamentos(customData.contaId);
    const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, customData.contaId, [lancamentoId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-venda-atualizado", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: "parcela-adicionada", parcelaId: parcela.id, lancamentoId });

    return ResponseHandler(res, "Parcela adicionada com sucesso.", parcela, 201);
  } catch (error) {
    handleError(res, error);
  }
};

export const deletarParcela = async (req: Request, res: Response): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "parcela", Number(req.params.id));
    const parcelaId = Number(req.params.id);

    if (!Number.isInteger(parcelaId) || parcelaId <= 0) {
      return res.status(400).json({ message: "Informe uma parcela válida." });
    }

    const parcela = await prisma.parcelaFinanceiro.findFirst({
      where: {
        id: parcelaId,
        lancamento: {
          contaId: customData.contaId,
        },
      },
      select: {
        id: true,
        pago: true,
        lancamentoId: true,
        lancamento: {
          select: {
            vendaId: true,
            parcelas: {
              select: { id: true },
            },
          },
        },
        CobrancasFinanceiras: {
          select: { id: true },
          take: 1,
        },
      },
    });

    if (!parcela) {
      return res.status(404).json({ message: "Parcela não encontrada." });
    }

    if (!canDeleteParcelaFinanceira(parcela)) {
      return res.status(400).json({ message: "Apenas parcelas pendentes podem ser excluídas." });
    }

    if (parcela.lancamento.parcelas.length <= 1) {
      return res.status(400).json({ message: "O lançamento deve manter ao menos uma parcela." });
    }

    if (parcela.CobrancasFinanceiras.length > 0) {
      return res.status(400).json({ message: "Remova ou cancele a cobrança vinculada antes de excluir esta parcela." });
    }

    await prisma.parcelaFinanceiro.delete({ where: { id: parcela.id } });
    await sincronizarCursorRecorrencia(prisma, parcela.lancamentoId);

    await atualizarStatusLancamentos(customData.contaId);
    const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, customData.contaId, [parcela.lancamentoId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-venda-atualizado", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: "parcela-excluida", parcelaId: parcela.id, lancamentoId: parcela.lancamentoId });

    return ResponseHandler(res, "Parcela excluída com sucesso.", { id: parcela.id, lancamentoId: parcela.lancamentoId });
  } catch (error) {
    handleError(res, error);
  }
};

export const getLancamentosMensal = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const { mes } = req.query;
    const customData = getCustomRequest(req).customData;

    if (!mes || typeof mes !== "string") {
      return res.status(400).json({ error: "Informe o mês no formato YYYY-MM" });
    }

    const inicio = startOfDay(`${mes}-01`);
    const fim = endOfMonth(inicio);

    const filters = parseFinanceiroFilters(req);
    const saldoCompleto = req.query.saldoCompleto === "1" || req.query.saldoCompleto === "true";
    const filtersSaldo = saldoCompleto ? { ...filters, tipo: "TODOS" as const } : filters;

    const contasFinanceiras = await prisma.contasFinanceiro.findMany({
      where: {
        contaId: customData.contaId,
        ...(filters.contaFinanceiraId ? { id: filters.contaFinanceiraId } : {}),
      },
      select: {
        id: true,
        nome: true,
        saldoInicial: true,
        ignorarNosCalculos: true,
        finalidade: true,
      },
    });

    const nomesDasContas = new Map(contasFinanceiras.map((conta) => [conta.id, conta.nome]));
    const contasIgnoradas = new Set(contasFinanceiras.filter((conta) => conta.ignorarNosCalculos || conta.finalidade !== "OPERACIONAL").map((conta) => conta.id));
    const saldoInicialTotal = contasFinanceiras
      .filter((conta) => !conta.ignorarNosCalculos && conta.finalidade === "OPERACIONAL")
      .reduce((acc, conta) => acc + decimalToNumber(conta.saldoInicial), 0);

    const parcelas = await prisma.parcelaFinanceiro.findMany({
      where: buildParcelaFinanceiroWhere(customData.contaId, filters, { incluirIgnoradas: true }),
      select: {
        id: true,
        numero: true,
        valor: true,
        pago: true,
        ignorado: true,
        vencimento: true,
        dataPagamento: true,
        contaFinanceira: true,
        cartaoVinculo: { include: cartaoVinculoInclude },
        formaPagamento: true,
        CobrancasFinanceiras: {
          select: {
            id: true,
            externalLink: true,
          },
        },
        lancamento: {
          select: {
            id: true,
            Uid: true,
            ignorado: true,
            contasFinanceiroId: true,
            descricao: true,
            tipo: true,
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
            _count: {
              select: {
                parcelas: true,
              },
            }
          },
        },
      },
      orderBy: [{ vencimento: "asc" }, { id: "asc" }],
    });

    const parcelasSaldo = saldoCompleto && filters.tipo !== "TODOS"
      ? await prisma.parcelaFinanceiro.findMany({
        where: buildParcelaFinanceiroWhere(customData.contaId, filtersSaldo, { incluirIgnoradas: true }),
        select: {
          valor: true,
          pago: true,
          ignorado: true,
          vencimento: true,
          dataPagamento: true,
          contaFinanceira: true,
        cartaoVinculo: { include: cartaoVinculoInclude },
          lancamento: {
            select: {
              ignorado: true,
              contasFinanceiroId: true,
              tipo: true,
            },
          },
        },
      })
      : parcelas;

    const hoje = startOfDay(new Date());
    const parcelasFiltradas = parcelas.filter((parcela) => matchesStatusFilter(parcela, filters.status, hoje));
    const parcelasFiltradasSaldo = parcelasSaldo.filter((parcela) => matchesStatusFilter(parcela, filters.status, hoje));
    const consideradaNoResumo = (parcela: (typeof parcelasSaldo)[number]) =>
      isParcelaConsideradaNoResumo(parcela) && !parcelaTemBaixaLegadaCartao(parcela) && !contaIgnoradaDaParcela(parcela, contasIgnoradas);
    const parcelasParaResumo = parcelasFiltradas.filter(consideradaNoResumo);
    const parcelasParaResumoSaldo = parcelasFiltradasSaldo.filter(consideradaNoResumo);

    const parcelasDoMes = parcelasFiltradas.filter(
      (parcela) => parcela.vencimento >= inicio && parcela.vencimento <= fim
    );
    const parcelasDoMesParaResumo = parcelasParaResumo.filter(
      (parcela) => parcela.vencimento >= inicio && parcela.vencimento <= fim
    );

    const saldoRealizadoInicial = saldoInicialTotal + parcelasParaResumoSaldo
      .filter((parcela) => parcela.pago && parcela.dataPagamento && parcela.dataPagamento < inicio)
      .reduce((acc, parcela) => acc + (parcela.lancamento.tipo === "RECEITA" ? decimalToNumber(parcela.valor) : -decimalToNumber(parcela.valor)), 0);

    const saldoPrevistoInicial = saldoInicialTotal + parcelasParaResumoSaldo
      .filter((parcela) => parcela.vencimento < inicio)
      .reduce((acc, parcela) => acc + (parcela.lancamento.tipo === "RECEITA" ? decimalToNumber(parcela.valor) : -decimalToNumber(parcela.valor)), 0);

    const agrupado = parcelasDoMes.reduce((acc, parcela) => {
      const dia = financialDateKey(parcela.vencimento);

      if (!acc[dia]) {
        acc[dia] = {
          dia: parcela.vencimento,
          entradasPrevistas: 0,
          saidasPrevistas: 0,
          entradasRealizadas: 0,
          saidasRealizadas: 0,
          saldoRealizado: 0,
          saldoPrevisto: 0,
          lancamentos: [],
        };
      }

      const valor = decimalToNumber(parcela.valor);
      const status = getParcelaStatus(parcela, hoje);
      const contaFinanceiraId = contaFinanceiraEfetivaId(parcela);
      const contaIgnoradaNosCalculos = contaIgnoradaDaParcela(parcela, contasIgnoradas);
      const ignorado = !isParcelaConsideradaNoResumo(parcela);
      const incluirNoResumo = !ignorado && !parcelaTemBaixaLegadaCartao(parcela) && !contaIgnoradaNosCalculos;

      if (incluirNoResumo && parcela.lancamento.tipo === "RECEITA") {
        acc[dia].entradasPrevistas += valor;
        if (parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicio && parcela.dataPagamento <= fim) {
          acc[dia].entradasRealizadas += valor;
        }
      } else if (incluirNoResumo) {
        acc[dia].saidasPrevistas += valor;
        if (parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicio && parcela.dataPagamento <= fim) {
          acc[dia].saidasRealizadas += valor;
        }
      }

      acc[dia].lancamentos.push({
        id: parcela.lancamento.id,
        uid: parcela.lancamento.Uid,
        parcelaId: parcela.id,
        numero: parcela.numero,
        totalParcelas: parcela.lancamento._count.parcelas,
        descricao: parcela.lancamento.descricao,
        categoria: parcela.lancamento.categoria.nome,
        categoriaId: parcela.lancamento.categoria.id,
        clienteId: parcela.lancamento.cliente?.id ?? null,
        cliente: parcela.lancamento.cliente?.nome || null,
        conta: contaFinanceiraId === null ? null : nomesDasContas.get(contaFinanceiraId) ?? null,
        contaFinanceiraId,
        cartaoVinculo: parcela.cartaoVinculo,
        valor,
        tipo: parcela.lancamento.tipo,
        status,
        pago: parcela.pago,
        vencimento: parcela.vencimento,
        dataPagamento: parcela.dataPagamento,
        formaPagamento: parcela.formaPagamento,
        cobrancaLink: parcela.CobrancasFinanceiras[0]?.externalLink || null,
        ignorado,
        contaIgnoradaNosCalculos,
      });

      return acc;
    }, {} as Record<string, {
      dia: Date;
      entradasPrevistas: number;
      saidasPrevistas: number;
      entradasRealizadas: number;
      saidasRealizadas: number;
      saldoRealizado: number;
      saldoPrevisto: number;
      lancamentos: Array<{
        id: number;
        uid: string;
        parcelaId: number;
        numero: number;
        totalParcelas: number;
        descricao: string;
        categoria: string;
        categoriaId: number;
        cliente: string | null;
        clienteId: number | null;
        conta: string | null;
        contaFinanceiraId: number | null;
        valor: number;
        tipo: "RECEITA" | "DESPESA";
        status: "PAGO" | "PENDENTE" | "ATRASADO" | "PARCIAL";
        pago: boolean;
        vencimento: Date;
        dataPagamento: Date | null;
        formaPagamento: string | null;
        cobrancaLink: string | null;
        ignorado: boolean;
        contaIgnoradaNosCalculos: boolean;
        cartaoVinculo: (typeof parcelas)[number]["cartaoVinculo"];
      }>;
    }>);

    const diasOrdenados = Object.values(agrupado)
      .sort((a, b) => a.dia.getTime() - b.dia.getTime())
      .map((dia) => {
        const inicioDia = startOfDay(dia.dia);
        const fimDia = endOfDay(inicioDia);

        dia.entradasRealizadas = parcelasParaResumoSaldo
          .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicioDia && parcela.dataPagamento <= fimDia)
          .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

        dia.saidasRealizadas = parcelasParaResumoSaldo
          .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicioDia && parcela.dataPagamento <= fimDia)
          .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

        const saldoRealizado = saldoRealizadoInicial + parcelasParaResumoSaldo
          .filter((parcela) => parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicio && parcela.dataPagamento <= fimDia)
          .reduce((acc, parcela) => acc + (parcela.lancamento.tipo === "RECEITA" ? decimalToNumber(parcela.valor) : -decimalToNumber(parcela.valor)), 0);

        const saldoPrevisto = saldoPrevistoInicial + parcelasParaResumoSaldo
          .filter((parcela) => parcela.vencimento >= inicio && parcela.vencimento <= fimDia)
          .reduce((acc, parcela) => acc + (parcela.lancamento.tipo === "RECEITA" ? decimalToNumber(parcela.valor) : -decimalToNumber(parcela.valor)), 0);

        return {
          dia: dia.dia,
          entradasPrevistas: dia.entradasPrevistas,
          saidasPrevistas: dia.saidasPrevistas,
          entradasRealizadas: dia.entradasRealizadas,
          saidasRealizadas: dia.saidasRealizadas,
          saldoRealizado,
          saldoPrevisto,
          lancamentos: dia.lancamentos,
        };
      });

    const receitasPrevistas = parcelasDoMesParaResumo
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA")
      .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

    const despesasPrevistas = parcelasDoMesParaResumo
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA")
      .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

    const receitasRealizadas = parcelasParaResumo
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicio && parcela.dataPagamento <= fim)
      .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

    const despesasRealizadas = parcelasParaResumo
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicio && parcela.dataPagamento <= fim)
      .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

    const pendenteReceber = parcelasDoMesParaResumo
      .filter((parcela) => parcela.lancamento.tipo === "RECEITA" && !parcela.pago)
      .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

    const pendentePagar = parcelasDoMesParaResumo
      .filter((parcela) => parcela.lancamento.tipo === "DESPESA" && !parcela.pago)
      .reduce((acc, parcela) => acc + decimalToNumber(parcela.valor), 0);

    const referenciaSaldo =
      financialDateKey(inicio).slice(0, 7) === financialDateKey(hoje).slice(0, 7)
        ? hoje
        : fim;

    const saldoRealizadoReferencia = saldoRealizadoInicial + parcelasParaResumoSaldo
      .filter((parcela) => parcela.pago && parcela.dataPagamento && parcela.dataPagamento >= inicio && parcela.dataPagamento <= referenciaSaldo)
      .reduce((acc, parcela) => acc + (parcela.lancamento.tipo === "RECEITA" ? decimalToNumber(parcela.valor) : -decimalToNumber(parcela.valor)), 0);

    const saldoPrevistoReferencia = saldoPrevistoInicial + parcelasParaResumoSaldo
      .filter((parcela) => parcela.vencimento >= inicio && parcela.vencimento <= referenciaSaldo)
      .reduce((acc, parcela) => acc + (parcela.lancamento.tipo === "RECEITA" ? decimalToNumber(parcela.valor) : -decimalToNumber(parcela.valor)), 0);

    return res.json({
      data: {
        dias: diasOrdenados,
        resumo: {
          saldoInicialPeriodo: saldoRealizadoInicial,
          receitasPrevistas,
          despesasPrevistas,
          receitasRealizadas,
          despesasRealizadas,
          pendenteReceber,
          pendentePagar,
          saldoAtualDia: saldoRealizadoReferencia,
          saldoPossivelDia: saldoPrevistoReferencia,
          dataReferenciaSaldo: referenciaSaldo,
        },
      },
    });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: "Erro ao listar lançamentos" });
  }
};

export const getLacamento = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    const { id } = req.params;
    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: {
        id: Number(id),
        contaId: customData.contaId,
      },
      include: {
        categoria: true,
        cliente: true,
        ContasFinanceiro: true,
        recorrencia: true,
        venda: { select: { Uid: true } },
        emprestimoSaida: { select: { id: true } },
        emprestimoRecebimento: { select: { emprestimoId: true } },
        assinaturaPagar: {
          select: {
            id: true,
            Uid: true,
            nomeServico: true,
            icone: true,
            corDestaque: true,
          },
        },
        parcelas: {
          include: {
            cartaoVinculo: { include: cartaoVinculoInclude },
            CobrancasFinanceiras: true,
            ContaFinanceira: true,
          }
        },
      },
    });

    if (!lancamento) return ResponseHandler(res, "Lancamento encontrado", null);
    const { emprestimoSaida, emprestimoRecebimento, ...dados } = lancamento;
    return ResponseHandler(res, "Lancamento encontrado", {
      ...dados,
      emprestimoId: emprestimoSaida?.id ?? emprestimoRecebimento?.emprestimoId ?? null,
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const updateLancamentoBasico = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", Number(req.params.id));
    const { id } = req.params;

    if (!id || Number.isNaN(Number(id))) {
      return res.status(400).json({ message: "Informe um lançamento válido." });
    }

    const descricao = typeof req.body?.descricao === "string" ? req.body.descricao.trim() : "";
    const dataLancamento = req.body?.dataLancamento
      ? startOfDay(req.body.dataLancamento)
      : null;
    const categoriaId = Number(req.body?.categoriaId);
    const contasFinanceiroId = Number(req.body?.contasFinanceiroId);
    const clienteId = req.body?.clienteId === null || req.body?.clienteId === undefined || req.body?.clienteId === ""
      ? null
      : Number(req.body?.clienteId);
    const formaPagamento = typeof req.body?.formaPagamento === "string" ? req.body.formaPagamento.trim().toUpperCase() : "";

    const formasPagamentoValidas = [
      "DINHEIRO",
      "DEBITO",
      "CREDITO",
      "BOLETO",
      "DEPOSITO",
      "TRANSFERENCIA",
      "CHEQUE",
      "PIX",
    ];

    if (!descricao) {
      return res.status(400).json({ message: "Informe a descrição do lançamento." });
    }

    if (!dataLancamento || Number.isNaN(dataLancamento.getTime())) {
      return res.status(400).json({ message: "Informe uma data válida para o lançamento." });
    }

    if (!categoriaId || Number.isNaN(categoriaId)) {
      return res.status(400).json({ message: "Informe uma categoria válida." });
    }

    if (!contasFinanceiroId || Number.isNaN(contasFinanceiroId)) {
      return res.status(400).json({ message: "Informe uma conta financeira válida." });
    }

    if (!formaPagamento || !formasPagamentoValidas.includes(formaPagamento)) {
      return res.status(400).json({ message: "Informe uma forma de pagamento válida." });
    }

    if (clienteId !== null && Number.isNaN(clienteId)) {
      return res.status(400).json({ message: "Informe um cliente válido." });
    }

    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: {
        id: Number(id),
        contaId: customData.contaId,
      },
      select: {
        id: true,
        tipo: true,
        notificarClienteVencimento: true,
      },
    });

    if (!lancamento) {
      return res.status(404).json({ message: "Lançamento não encontrado." });
    }

    await assertLancamentoDateAllowed(customData.contaId, dataLancamento);

    const [categoria, contaFinanceira, cliente] = await Promise.all([
      prisma.categoriaFinanceiro.findFirst({
        where: {
          id: categoriaId,
          contaId: customData.contaId,
        },
        select: { id: true },
      }),
      prisma.contasFinanceiro.findFirst({
        where: {
          id: contasFinanceiroId,
          contaId: customData.contaId,
          finalidade: "OPERACIONAL",
        },
        select: { id: true },
      }),
      clienteId === null
        ? Promise.resolve(null)
        : prisma.clientesFornecedores.findFirst({
          where: {
            id: clienteId,
            contaId: customData.contaId,
          },
          select: { id: true },
        }),
    ]);

    if (!categoria) {
      return res.status(400).json({ message: "Categoria inválida para esta conta." });
    }

    if (!contaFinanceira) {
      return res.status(400).json({ message: "Conta financeira inválida para esta conta." });
    }

    if (clienteId !== null && !cliente) {
      return res.status(400).json({ message: "Cliente/fornecedor inválido para esta conta." });
    }

    await prisma.$transaction(async (tx) => {
      await tx.lancamentoFinanceiro.update({
        where: {
          id: Number(id),
        },
        data: {
          descricao,
          dataLancamento,
          categoriaId,
          contasFinanceiroId,
          clienteId,
          formaPagamento: formaPagamento as any,
          notificarClienteVencimento: canEnableClientDueNotification({
            tipo: lancamento.tipo,
            clienteId,
            notificarClienteVencimento: lancamento.notificarClienteVencimento,
          }),
        },
      });

      await tx.parcelaFinanceiro.updateMany({
        where: {
          lancamentoId: Number(id),
          pago: false,
        },
        data: {
          contaFinanceira: contasFinanceiroId,
          formaPagamento: formaPagamento as any,
        },
      });
    });

    sendFinanceiroUpdated(customData.contaId, { reason: "lancamento-atualizado" });

    return ResponseHandler(res, "Lançamento atualizado com sucesso.", {
      id: Number(id),
      atualizacaoRestrita: true,
      parcelasPendentesAtualizadas: true,
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const atualizarIgnoradoLancamento = async (req: Request, res: Response): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", Number(req.params.id));
    const lancamentoId = Number(req.params.id);
    const ignorado = Boolean(req.body?.ignorado);

    if (!Number.isInteger(lancamentoId) || lancamentoId <= 0) {
      return res.status(400).json({ message: "Informe um lançamento válido." });
    }

    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: { id: lancamentoId, contaId: customData.contaId },
      select: { id: true, vendaId: true },
    });

    if (!lancamento) {
      return res.status(404).json({ message: "Lançamento não encontrado." });
    }

    const parcelasAtualizadas = await prisma.$transaction(async (tx) => {
      await tx.lancamentoFinanceiro.update({ where: { id: lancamentoId }, data: { ignorado } });
      // A ação do lançamento é uma decisão global: propaga tanto ao ignorar
      // quanto ao reativar, restaurando imediatamente os valores nos painéis.
      const resultado = await tx.parcelaFinanceiro.updateMany({
        where: { lancamentoId },
        data: { ignorado },
      });
      return resultado.count;
    });

    await atualizarStatusLancamentos(customData.contaId);
    const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, customData.contaId, [lancamentoId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-ignorado", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: "lancamento-ignorado", lancamentoId, ignorado });

    return ResponseHandler(res, ignorado ? "Lançamento ignorado nos cálculos." : "Lançamento reativado nos cálculos.", {
      lancamentoId,
      ignorado,
      parcelasAtualizadas,
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const atualizarIgnoradoParcela = async (req: Request, res: Response): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "parcela", Number(req.params.id));
    const parcelaId = Number(req.params.id);
    const ignorado = Boolean(req.body?.ignorado);

    const parcela = await prisma.parcelaFinanceiro.findFirst({
      where: { id: parcelaId, lancamento: { contaId: customData.contaId } },
      select: { id: true, lancamentoId: true },
    });
    if (!parcela) return res.status(404).json({ message: "Parcela não encontrada." });

    await prisma.parcelaFinanceiro.update({ where: { id: parcelaId }, data: { ignorado } });
    await atualizarStatusLancamentos(customData.contaId);
    sendFinanceiroUpdated(customData.contaId, { reason: "parcela-ignorada", parcelaId, lancamentoId: parcela.lancamentoId, ignorado });
    return ResponseHandler(res, ignorado ? "Parcela ignorada nos cálculos." : "Parcela reativada nos cálculos.", { parcelaId, ignorado });
  } catch (error) {
    handleError(res, error);
  }
};

/** Alterna a natureza financeira sem recriar o lançamento nem suas parcelas. */
export const converterTipoLancamento = async (
  req: Request,
  res: Response,
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", Number(req.params.id));
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: "Informe um lançamento válido." });
    }

    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: { id, contaId: customData.contaId },
      select: { id: true, tipo: true },
    });
    if (!lancamento) {
      return res.status(404).json({ message: "Lançamento não encontrado." });
    }

    const tipo = lancamento.tipo === "RECEITA" ? "DESPESA" : "RECEITA";
    const atualizado = await prisma.lancamentoFinanceiro.update({
      where: { id: lancamento.id },
      data: {
        tipo,
        // Notificações de vencimento ao cliente são próprias de receitas.
        ...(tipo === "DESPESA" ? { notificarClienteVencimento: false } : {}),
      },
      select: { id: true, tipo: true },
    });

    sendFinanceiroUpdated(customData.contaId, { reason: "lancamento-tipo-convertido" });
    return ResponseHandler(res, "Lançamento convertido com sucesso.", atualizado);
  } catch (error) {
    handleError(res, error);
  }
};

export const atualizarLancamentosEmMassa = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    const ids = Array.isArray(req.body?.lancamentoIds)
      ? [...new Set<number>(req.body.lancamentoIds.map(Number).filter((id: number) => Number.isInteger(id) && id > 0))]
      : [];
    const temCategoria = Object.prototype.hasOwnProperty.call(req.body || {}, "categoriaId");
    const temCliente = Object.prototype.hasOwnProperty.call(req.body || {}, "clienteId");

    if (!ids.length || ids.length > 500) {
      return res.status(400).json({ message: "Selecione entre 1 e 500 lançamentos válidos." });
    }
    if (!temCategoria && !temCliente) {
      return res.status(400).json({ message: "Informe a categoria ou o cliente para alterar." });
    }

    const categoriaId = temCategoria ? Number(req.body.categoriaId) : undefined;
    const clienteId = !temCliente || req.body.clienteId === null || req.body.clienteId === ""
      ? null
      : Number(req.body.clienteId);

    if (temCategoria && (!categoriaId || Number.isNaN(categoriaId))) {
      return res.status(400).json({ message: "Informe uma categoria válida." });
    }
    if (temCliente && clienteId !== null && Number.isNaN(clienteId)) {
      return res.status(400).json({ message: "Informe um cliente válido." });
    }

    await assertMovimentacaoEditavel(customData.contaId, "lancamento", ids);
    const [categoria, cliente] = await Promise.all([
      !temCategoria
        ? Promise.resolve(null)
        : prisma.categoriaFinanceiro.findFirst({ where: { id: categoriaId!, contaId: customData.contaId }, select: { id: true } }),
      !temCliente || clienteId === null
        ? Promise.resolve(null)
        : prisma.clientesFornecedores.findFirst({ where: { id: clienteId, contaId: customData.contaId }, select: { id: true } }),
    ]);

    if (temCategoria && !categoria) {
      return res.status(400).json({ message: "Categoria inválida para esta conta." });
    }
    if (temCliente && clienteId !== null && !cliente) {
      return res.status(400).json({ message: "Cliente/fornecedor inválido para esta conta." });
    }

    const atualizados = await prisma.lancamentoFinanceiro.updateMany({
      where: { contaId: customData.contaId, id: { in: ids } },
      data: {
        ...(temCategoria ? { categoriaId: categoriaId! } : {}),
        ...(temCliente ? { clienteId } : {}),
      },
    });

    if (!atualizados.count) {
      return res.status(404).json({ message: "Nenhum lançamento selecionado foi encontrado." });
    }

    sendFinanceiroUpdated(customData.contaId, { reason: "lancamentos-atualizados-em-massa", lancamentoIds: ids });
    return ResponseHandler(res, "Lançamentos atualizados com sucesso.", { atualizados: atualizados.count });
  } catch (error) {
    handleError(res, error);
  }
};
export const criarLancamento = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;

    if (req.body?.cartaoCreditoId != null && !(await hasPermission(customData, 3))) {
      throw new AppRequirementError('Sem permissão para vincular lançamentos a cartões.', 'cartao_sem_permissao', 403);
    }
    const lancamentoTx = await prisma.$transaction(async (tx) => {
      if (req.body.cartaoCreditoId != null) {
        const cartaoId = Number(req.body.cartaoCreditoId);
        if (!Number.isInteger(cartaoId) || cartaoId <= 0) throw new AppRequirementError('Cartão inválido.', 'cartao_invalido', 422);
        const valores = calcularValoresLancamento(req.body);
        await validarLimiteCartao(tx, customData.contaId, cartaoId,
          valores.valoresParcelas.reduce((sum, valor) => sum.plus(valor), new Decimal(0)), req.body.confirmacaoLimiteCartao);
      }
      const created = await criarLancamentoFinanceiro(tx, customData.contaId, req.body);
      if (req.body.cartaoCreditoId != null) {
        const cartaoId = Number(req.body.cartaoCreditoId);
        if (!Number.isInteger(cartaoId) || cartaoId <= 0) throw new AppRequirementError('Cartão inválido.', 'cartao_invalido', 422);
        await vincularLancamentoCartao(tx, customData.contaId, cartaoId, created.id, { dataCompra: created.lancamento.dataLancamento, confirmacaoLimiteCartao: req.body.confirmacaoLimiteCartao });
      }
      return created;
    }, { isolationLevel: "ReadCommitted", timeout: 30000, maxWait: 5000 });

    sendFinanceiroUpdated(customData.contaId, { reason: "lancamento-criado", lancamentoId: lancamentoTx.id });

    return res.status(201).json({
      message: "Lançamento criado com sucesso",
      id: lancamentoTx.id,
    });
  } catch (error: any) {
    console.error("Erro ao criar lançamento:", error);
    return handleError(res, error);
  }
};

export const updateLancamentoNotificacaoVencimento = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", Number(req.params.id));
    const id = Number(req.params.id);
    const ativo = Boolean(req.body?.ativo);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: "ID inválido." });
    }

    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: { id, contaId: customData.contaId },
      select: { id: true },
    });

    if (!lancamento) {
      return res.status(404).json({ message: "Lançamento não encontrado." });
    }

    const updated = await prisma.lancamentoFinanceiro.update({
      where: { id },
      data: { notificarVencimento: ativo },
      select: { id: true, notificarVencimento: true },
    });

    sendFinanceiroUpdated(customData.contaId, {
      reason: "lancamento-notificacao-vencimento-atualizada",
      lancamentoId: id,
    });

    return ResponseHandler(
      res,
      ativo ? "Notificação de vencimento ativada." : "Notificação de vencimento desativada.",
      updated,
    );
  } catch (error) {
    handleError(res, error);
  }
};

export const updateLancamentoNotificacaoClienteVencimento = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", Number(req.params.id));
    const id = Number(req.params.id);
    const ativo = Boolean(req.body?.ativo);

    if (!Number.isInteger(id) || id <= 0) {
      return res.status(400).json({ message: "ID inválido." });
    }

    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: { id, contaId: customData.contaId },
      select: { id: true, tipo: true, clienteId: true },
    });

    if (!lancamento) {
      return res.status(404).json({ message: "Lançamento não encontrado." });
    }

    if (ativo && !canEnableClientDueNotification({
      tipo: lancamento.tipo,
      clienteId: lancamento.clienteId,
      notificarClienteVencimento: true,
    })) {
      return res.status(400).json({
        message: "A cobrança ao cliente só pode ser ativada em receitas com cliente vinculado.",
      });
    }

    const updated = await prisma.lancamentoFinanceiro.update({
      where: { id },
      data: { notificarClienteVencimento: ativo },
      select: { id: true, notificarClienteVencimento: true },
    });

    sendFinanceiroUpdated(customData.contaId, {
      reason: "lancamento-notificacao-cliente-vencimento-atualizada",
      lancamentoId: id,
    });

    return ResponseHandler(
      res,
      ativo ? "Cobrança automática ao cliente ativada." : "Cobrança automática ao cliente desativada.",
      updated,
    );
  } catch (error) {
    handleError(res, error);
  }
};

export const pagarParcela = async (
  req: Request,
  res: Response
): Promise<any> => {
  const parcelaId = parseInt(req.params.id);
  const customData = getCustomRequest(req).customData;
  if (!req.body) return res.status(400).json({ message: "Dados obrigatorio!" });
  if (!req.body.metodoPagamento || !req.body.dataPagamento) return res.status(400).json({ message: "Preencha os dados (metodoPagamento, dataPagamento)!" });
  try {
    await assertMovimentacaoEditavel(customData.contaId, "parcela", parcelaId, { permitirVinculoCartao: true });
    const parcela = await prisma.parcelaFinanceiro.findFirst({
      where: {
        id: parcelaId,
        lancamento: {
          contaId: customData.contaId,
        },
      },
      include: {
        cartaoVinculo: { include: { fatura: true } },
        lancamento: {
          select: { contasFinanceiroId: true },
        },
      },
    });

    if (!parcela) {
      return res.status(404).json({ message: "Parcela não encontrada." });
    }

    const contaPagamento = await requireContaFinanceiraPadrao(
      prisma,
      customData.contaId,
      req.body.contaPagamento ?? parcela.contaFinanceira ?? parcela.lancamento.contasFinanceiroId,
    );

    if (parcela.pago) {
      return res.status(400).json({ message: "Parcela já está paga." });
    }

    const valorRecebido = new Decimal(req.body.valorRecebido ?? parcela.valor);
    if (!valorRecebido.isFinite() || valorRecebido.lte(0)) {
      return res.status(400).json({ message: "O valor recebido deve ser maior que zero." });
    }
    const criarSaldoPendente = Boolean(req.body.criarSaldoPendente) && valorRecebido.lt(parcela.valor);
    const saldoPendente = criarSaldoPendente ? new Decimal(parcela.valor).minus(valorRecebido) : new Decimal(0);
    const novoVencimento = criarSaldoPendente
      ? startOfDay(req.body.novoVencimento)
      : null;
    if (!parcela.cartaoVinculo && criarSaldoPendente && (!novoVencimento || Number.isNaN(novoVencimento.getTime()))) {
      return res.status(400).json({ message: "Informe a data da nova parcela para o valor pendente." });
    }

    await assertFutureSettlementAllowed(customData.contaId, [req.body.dataPagamento]);

    const pagamentoResult = await prisma.$transaction(async (tx) => {
      const cartao = await pagarParcelaCartao(tx, customData.contaId, parcelaId, {
        valor: valorRecebido, data: startOfDay(req.body.dataPagamento), contaPagamento,
        metodoPagamento: req.body.metodoPagamento,
      });
      if (cartao) return { ...cartao,
        automacao: await processarPosPagamentoAssinaturaPagar(tx, cartao.lancamentoId),
        recorrencia: await processarPosPagamentoRecorrencia(tx, cartao.lancamentoId),
      };
      await registrarPagamentoSePendente(tx, parcelaId, {
          pago: true,
          valorPago: valorRecebido,
          // A parcela quitada sempre reflete o que entrou de fato. Quando há
          // saldo pendente, ele existe somente na nova parcela criada abaixo.
          valor: valorRecebido,
          formaPagamento: req.body.metodoPagamento,
          dataPagamento: startOfDay(req.body.dataPagamento),
          contaFinanceira: contaPagamento,
        }, true);

      if (criarSaldoPendente) {
        const ultimaParcela = await tx.parcelaFinanceiro.findFirst({
          where: { lancamentoId: parcela.lancamentoId },
          orderBy: [{ numero: "desc" }, { id: "desc" }],
          select: { numero: true },
        });
        await tx.parcelaFinanceiro.create({
          data: {
            Uid: gerarIdUnicoComMetaFinal("PAR"),
            lancamentoId: parcela.lancamentoId,
            numero: (ultimaParcela?.numero || 0) + 1,
            valor: saldoPendente,
            vencimento: novoVencimento!,
            pago: false,
            descricao: `Saldo parcial da parcela ${parcela.numero}`,
            contaFinanceira: contaPagamento,
          },
        });
      }

      const parcelaAtualizada = await tx.parcelaFinanceiro.findUnique({
        where: { id: parcelaId },
        select: { lancamentoId: true },
      });

      const automacao = parcelaAtualizada
        ? await processarPosPagamentoAssinaturaPagar(tx, parcelaAtualizada.lancamentoId)
        : null;

      const recorrencia = await processarPosPagamentoRecorrencia(tx, parcelaAtualizada?.lancamentoId);

      return {
        lancamentoId: parcelaAtualizada?.lancamentoId || null,
        automacao,
        recorrencia,
        saldoCriado: criarSaldoPendente,
        somenteEfetivacao: false,
      };
    }, { isolationLevel: "ReadCommitted", timeout: 30000 });

    await atualizarStatusLancamentos(customData.contaId);
    const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, customData.contaId, [pagamentoResult.lancamentoId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-venda-atualizado", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: pagamentoResult.saldoCriado ? "parcela-paga-parcial" : "parcela-paga", parcelaId, lancamentoId: pagamentoResult.lancamentoId });

    if (pagamentoResult.automacao?.generated && pagamentoResult.automacao.lancamentoId) {
      sendFinanceiroUpdated(customData.contaId, {
        reason: "assinatura-pagar-proximo-lancamento-gerado",
        lancamentoId: pagamentoResult.automacao.lancamentoId,
      });
    }

    if (pagamentoResult.recorrencia?.criadas) {
      sendFinanceiroUpdated(customData.contaId, {
        reason: "recorrencia-parcela-gerada",
        lancamentoId: pagamentoResult.lancamentoId,
        parcelasGeradas: pagamentoResult.recorrencia.criadas,
      });
    }

    return res.json({ message: pagamentoResult.somenteEfetivacao ? "Parcela efetivada. O pagamento já estava registrado na fatura." : pagamentoResult.saldoCriado ? "Pagamento parcial registrado. O restante permanece pendente." : "Parcela efetivada com o valor recebido." });
  } catch (error: any) {
    console.error("Erro ao pagar parcela:", error);
    return handleError(res, error);
  }
};

type ParcelaLoteSelecionada = ParcelaLoteInput & {
  valor: Decimal;
  contaFinanceira: number | null;
  contaFinanceiraLancamento: number | null;
  cartaoId: number | null;
};

/**
 * Carrega as parcelas informadas garantindo o escopo da conta e já no formato
 * esperado pelas policies de lote.
 */
async function carregarParcelasDoLote(ids: number[], contaId: number): Promise<ParcelaLoteSelecionada[]> {
  const parcelas = await prisma.parcelaFinanceiro.findMany({
    where: {
      id: { in: ids },
      lancamento: {
        contaId,
      },
    },
    select: {
      id: true,
      numero: true,
      pago: true,
      valor: true,
      contaFinanceira: true,
      lancamentoId: true,
      cartaoVinculo: { select: { fatura: { select: { cartaoId: true } } } },
      lancamento: {
        select: { contasFinanceiroId: true },
      },
      CobrancasFinanceiras: {
        select: { id: true },
        take: 1,
      },
    },
  });

  return parcelas.sort((a, b) => (a.cartaoVinculo?.fatura.cartaoId ?? 0) - (b.cartaoVinculo?.fatura.cartaoId ?? 0) || a.id - b.id).map((parcela) => ({
    id: parcela.id,
    cartaoId: parcela.cartaoVinculo?.fatura.cartaoId ?? null,
    numero: parcela.numero,
    pago: parcela.pago,
    valor: parcela.valor,
    contaFinanceira: parcela.contaFinanceira,
    contaFinanceiraLancamento: parcela.lancamento.contasFinanceiroId,
    lancamentoId: parcela.lancamentoId,
    temCobranca: parcela.CobrancasFinanceiras.length > 0,
  }));
}

function parseIdsDoLote(valor: unknown) {
  if (!Array.isArray(valor)) return [];
  return [...new Set(valor.map((item) => Number(item)).filter((item) => Number.isInteger(item) && item > 0))];
}

export const atualizarIgnoradoMultiplasParcelas = async (req: Request, res: Response): Promise<any> => {
  try {
    const customData = getCustomRequest(req).customData;
    const ids = parseIdsDoLote(req.body?.parcelas);
    const ignorado = Boolean(req.body?.ignorado);

    if (!ids.length) {
      return res.status(400).json({ message: "Selecione ao menos uma parcela." });
    }

    await assertMovimentacaoEditavel(customData.contaId, "parcela", ids);
    const parcelas = await carregarParcelasDoLote(ids, customData.contaId);
    if (!parcelas.length) return res.status(404).json({ message: "Nenhuma parcela encontrada." });

    const resultado = await prisma.parcelaFinanceiro.updateMany({
      where: { id: { in: parcelas.map((parcela) => parcela.id) } },
      data: { ignorado },
    });

    const lancamentoIds = [...new Set(parcelas.map((parcela) => parcela.lancamentoId))];
    await propagarAtualizacaoParcelas(customData.contaId, lancamentoIds, {
      reason: ignorado ? "parcelas-ignoradas-em-lote" : "parcelas-reativadas-em-lote",
      total: parcelas.length,
    });

    return ResponseHandler(res, ignorado ? "Parcelas ignoradas nos cálculos." : "Parcelas reativadas nos cálculos.", {
      atualizadas: resultado.count,
      ignorado,
    });
  } catch (error) {
    handleError(res, error);
  }
};

/**
 * Propaga status, vendas e sockets após uma operação em lote de parcelas.
 */
async function propagarAtualizacaoParcelas(contaId: number, lancamentoIds: number[], payload: Record<string, unknown>) {
  await atualizarStatusLancamentos(contaId);
  const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, contaId, lancamentoIds);
  if (vendasAtualizadas.length) {
    sendVendasUpdateTable(contaId, { reason: "financeiro-venda-atualizado", vendaIds: vendasAtualizadas });
  }
  sendFinanceiroUpdated(contaId, payload);
}

export const pagarMultiplasParcelas = async (
  req: Request,
  res: Response
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length) {
    return res
      .status(400)
      .json({ message: "Informe um array de parcelas de parcelas." });
  }

  try {
    const dataPagamento = startOfDay(req.body?.dataPagamento || new Date());
    if (Number.isNaN(dataPagamento.getTime())) {
      return res.status(400).json({ message: "Informe uma data de pagamento válida." });
    }

    const metodoPagamento = req.body?.metodoPagamento || "PIX";

    // Erros de política (conta padrão ausente, efetivação futura bloqueada) são
    // acionáveis pelo usuário, então voltam como 400 e não como erro genérico.
    await assertMovimentacaoEditavel(customData.contaId, "parcela", ids, { permitirVinculoCartao: true });
    const parcelas = await carregarParcelasDoLote(ids, customData.contaId);
    const contasVinculadas = [...new Set(
      parcelas
        .map((parcela) => parcela.contaFinanceira ?? parcela.contaFinanceiraLancamento)
        .filter((conta): conta is number => conta !== null),
    )];
    const contaVinculadaPadrao = contasVinculadas.length === 1 ? contasVinculadas[0] : undefined;

    let contaPagamento: number;
    try {
      contaPagamento = await requireContaFinanceiraPadrao(
        prisma,
        customData.contaId,
        req.body?.contaPagamento ?? contaVinculadaPadrao,
      );
      await assertFutureSettlementAllowed(customData.contaId, [dataPagamento]);
    } catch (error: any) {
      return res.status(400).json({ message: error?.message || "Não foi possível efetivar as parcelas." });
    }

    const { aplicar, ignoradas } = separarParcelasParaEfetivar(parcelas);

    if (!aplicar.length) {
      return res.status(404).json({ message: "Nenhuma parcela válida encontrada para pagamento.", data: { efetivadas: 0, ignoradas } });
    }

    const selecionadas = parcelas.filter((parcela) => aplicar.includes(parcela.id));

    await prisma.$transaction(async (tx) => {
      for (const parcela of selecionadas) {
        const cartao = await pagarParcelaCartao(tx, customData.contaId, parcela.id, { valor: parcela.valor, data: dataPagamento, contaPagamento, metodoPagamento });
        if (cartao) continue;
        await registrarPagamentoSePendente(tx, parcela.id, {
            pago: true,
            valorPago: parcela.valor,
            formaPagamento: metodoPagamento,
            dataPagamento,
            contaFinanceira: contaPagamento,
        }, true);
      }
    }, { isolationLevel: "ReadCommitted", timeout: 30000 });

    const lancamentosAfetados = [...new Set(selecionadas.map((item) => item.lancamentoId))];
    let parcelasRecorrentesGeradas = 0;
    for (const lancamentoId of lancamentosAfetados) {
      const resultado = await prisma.$transaction(async (tx) => {
        await processarPosPagamentoAssinaturaPagar(tx, lancamentoId);
        return processarPosPagamentoRecorrencia(tx, lancamentoId);
      });
      parcelasRecorrentesGeradas += resultado.criadas;
    }

    await propagarAtualizacaoParcelas(customData.contaId, lancamentosAfetados, {
      reason: "parcelas-pagas-em-lote",
      total: aplicar.length,
      parcelasRecorrentesGeradas,
    });

    return ResponseHandler(res, "Parcelas efetivadas com sucesso.", {
      efetivadas: aplicar.length,
      ignoradas,
      parcelasRecorrentesGeradas,
    });
  } catch (error: any) {
    handleError(res, error);
  }
};

export const estornarMultiplasParcelas = async (
  req: Request,
  res: Response
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length) {
    return res.status(400).json({ message: "Informe as parcelas que deseja estornar." });
  }

  try {
    await assertMovimentacaoEditavel(customData.contaId, "parcela", ids, { permitirVinculoCartao: true });
    const parcelas = await carregarParcelasDoLote(ids, customData.contaId);
    const { aplicar, ignoradas } = separarParcelasParaEstornar(parcelas);

    if (!aplicar.length) {
      return res.status(404).json({ message: "Nenhuma parcela válida encontrada para estorno.", data: { estornadas: 0, ignoradas } });
    }

    await prisma.$transaction(async tx => {
      for (const id of aplicar) {
        if (await estornarParcelaCartao(tx, customData.contaId, id)) continue;
        await tx.parcelaFinanceiro.updateMany({ where: { id, pago: true, lancamento: { contaId: customData.contaId } }, data: {
          pago: false, formaPagamento: null, valorPago: null, dataPagamento: null, contaFinanceira: null,
        } });
      }
    }, { isolationLevel: "ReadCommitted", timeout: 30000 });

    const lancamentosAfetados = [
      ...new Set(parcelas.filter((parcela) => aplicar.includes(parcela.id)).map((item) => item.lancamentoId)),
    ];

    await propagarAtualizacaoParcelas(customData.contaId, lancamentosAfetados, {
      reason: "parcelas-estornadas-em-lote",
      total: aplicar.length,
    });

    return ResponseHandler(res, "Parcelas estornadas com sucesso.", {
      estornadas: aplicar.length,
      ignoradas,
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const deletarMultiplasParcelas = async (
  req: Request,
  res: Response
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const ids = parseIdsDoLote(req.body?.parcelas);
  if (!ids.length) {
    return res.status(400).json({ message: "Informe as parcelas que deseja excluir." });
  }

  try {
    await assertMovimentacaoEditavel(customData.contaId, "parcela", ids);
    const parcelas = await carregarParcelasDoLote(ids, customData.contaId);

    if (!parcelas.length) {
      return res.status(404).json({ message: "Nenhuma parcela encontrada." });
    }

    const totaisPorLancamento = await prisma.parcelaFinanceiro.groupBy({
      by: ["lancamentoId"],
      where: { lancamentoId: { in: [...new Set(parcelas.map((item) => item.lancamentoId))] } },
      _count: { _all: true },
    });

    const totalParcelasPorLancamento = Object.fromEntries(
      totaisPorLancamento.map((item) => [item.lancamentoId, item._count._all]),
    );

    const { aplicar, ignoradas } = separarParcelasParaExcluir(parcelas, totalParcelasPorLancamento);

    if (!aplicar.length) {
      return res.status(400).json({ message: "Nenhuma parcela pôde ser excluída.", data: { excluidas: 0, ignoradas } });
    }

    const lancamentosAfetados = [
      ...new Set(parcelas.filter((parcela) => aplicar.includes(parcela.id)).map((item) => item.lancamentoId)),
    ];

    await prisma.parcelaFinanceiro.deleteMany({ where: { id: { in: aplicar } } });

    for (const lancamentoId of lancamentosAfetados) {
      await sincronizarCursorRecorrencia(prisma, lancamentoId);
    }

    await propagarAtualizacaoParcelas(customData.contaId, lancamentosAfetados, {
      reason: "parcelas-excluidas-em-lote",
      total: aplicar.length,
    });

    return ResponseHandler(res, "Parcelas excluídas com sucesso.", {
      excluidas: aplicar.length,
      ignoradas,
    });
  } catch (error) {
    handleError(res, error);
  }
};

export const estornarParcela = async (
  req: Request,
  res: Response
): Promise<any> => {
  const parcelaId = parseInt(req.params.id);
  const customData = getCustomRequest(req).customData;
  try {
    await assertMovimentacaoEditavel(customData.contaId, "parcela", parcelaId, { permitirVinculoCartao: true });
    const parcela = await prisma.parcelaFinanceiro.findFirst({
      where: {
        id: parcelaId,
        pago: true,
        lancamento: {
          contaId: customData.contaId,
        },
      },
    });

    if (!parcela || !parcela.pago) {
      return res
        .status(400)
        .json({ message: "Parcela não existe ou não foi paga." });
    }

    const parcelaAtualizada = await prisma.$transaction(async tx => {
      const cartao = await estornarParcelaCartao(tx, customData.contaId, parcelaId);
      if (cartao) return cartao;
      return tx.parcelaFinanceiro.update({
      where: { id: parcelaId },
      data: {
        pago: false,
        formaPagamento: null,
        valorPago: null,
        dataPagamento: null,
        contaFinanceira: null,
      },
      select: {
        lancamentoId: true,
      },
    });

    }, { isolationLevel: "ReadCommitted", timeout: 30000 });

    await atualizarStatusLancamentos(customData.contaId);
    const vendasAtualizadas = await syncVendasStatusByLancamentosFinanceiros(prisma, customData.contaId, [parcelaAtualizada.lancamentoId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-venda-atualizado", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: "parcela-estornada", parcelaId });

    return res.json({ message: "Pagamento estornado com sucesso." });
  } catch (error) {
    return handleError(res, error);
  }
};

export const listarParcelas = async (
  req: Request,
  res: Response
): Promise<any> => {
  const { clienteId, vencimentoInicio, vencimentoFim } = req.query;
  const customData = getCustomRequest(req).customData;

  try {
    const parcelas = await prisma.parcelaFinanceiro.findMany({
      where: {
        lancamento: {
          contaId: customData.contaId,
          clienteId: clienteId ? parseInt(clienteId as string) : undefined,
        },
        vencimento: {
          gte: vencimentoInicio
            ? startOfDay(vencimentoInicio as string)
            : undefined,
          lte: vencimentoFim ? endOfDay(vencimentoFim as string) : undefined,
        },
      },
      include: {
        lancamento: {
          select: {
            descricao: true,
            tipo: true,
            cliente: true,
            categoria: true,
          },
        },
      },
      orderBy: { vencimento: "asc" },
    });

    return res.json(parcelas);
  } catch (error) {
    return res.status(500).json({ message: "Erro ao listar parcelas." });
  }
};

export const gerarReciboPdf = async (
  req: Request,
  res: Response
): Promise<any> => {
  const parcelaId = parseInt(req.params.id);
  const customData = getCustomRequest(req).customData;

  const parcela = await prisma.parcelaFinanceiro.findFirst({
    where: {
      id: parcelaId,
      lancamento: {
        contaId: customData.contaId,
      },
    },
    include: {
      lancamento: {
        include: {
          cliente: true,
          categoria: true,
          ContasFinanceiro: true,
        },
      },
    },
  });

  if (!parcela || !parcela.pago) {
    return res
      .status(400)
      .json({ erro: "Parcela não encontrada ou não foi paga." });
  }

  const doc = new PDFDocument({ size: "A6", margin: 20 });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `inline; filename=recibo-parcela-${parcela.id}.pdf`
  );
  doc.pipe(res);

  doc.fontSize(12).text("RECIBO DE PAGAMENTO", { align: "center" });
  doc.moveDown();

  doc
    .fontSize(10)
    .text(`Cliente: ${parcela.lancamento.cliente?.nome || "N/A"}`);
  doc.text(`Descrição: ${parcela.lancamento.descricao}`);
  doc.text(`Categoria: ${parcela.lancamento.categoria.nome}`);
  doc.text(`Valor: R$ ${parcela.valor.toFixed(2)}`);
  doc.text(
    `Data do Pagamento: ${formatFinancialDate(parcela.dataPagamento!)}`
  );
  doc.text(`Forma de Pagamento: ${parcela.lancamento.formaPagamento}`);
  doc.text(`Conta: ${parcela.lancamento.ContasFinanceiro?.nome}`);

  doc.moveDown();
  doc
    .fontSize(9)
    .text("Este recibo confirma o pagamento da parcela registrada no sistema.");
  doc.text("Obrigado pela preferência.", { align: "center" });

  doc.end();
};

export const deletarLancamento = async (
  req: Request,
  res: Response
): Promise<any> => {
  const id = parseInt(req.params.id);
  const customData = getCustomRequest(req).customData;
  try {
    await assertMovimentacaoEditavel(customData.contaId, "lancamento", id);
    const lancamento = await prisma.lancamentoFinanceiro.findFirst({
      where: { id, contaId: customData.contaId },
      select: {
        id: true,
        vendaId: true,
      },
    });

    if (!lancamento) {
      return res.status(404).json({ erro: "Lançamento não encontrado." });
    }

    await prisma.lancamentoFinanceiro.deleteMany({
      where: { id, contaId: customData.contaId },
    });

    const vendasAtualizadas = await syncVendasStatusByVendaIds(prisma, customData.contaId, [lancamento.vendaId]);
    if (vendasAtualizadas.length) {
      sendVendasUpdateTable(customData.contaId, { reason: "financeiro-venda-removido", vendaIds: vendasAtualizadas });
    }
    sendFinanceiroUpdated(customData.contaId, { reason: "lancamento-deletado", lancamentoId: id });

    return res.json({ message: "Lançamento deletado com sucesso." });
  } catch (error) {
    if (error instanceof AppRequirementError) return handleError(res, error);
    return res.status(500).json({ erro: "Erro ao deletar o lançamento." });
  }
};
