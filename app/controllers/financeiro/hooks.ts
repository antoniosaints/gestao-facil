import { startOfDay } from "../../helpers/financialDate";
import { prisma } from "../../utils/prisma";
import { Prisma, StatusPagamentoFinanceiro } from "../../../generated";
import { Request, Response } from "express";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { resolveLancamentoStatusFromParcelas, resolveLancamentoValoresFromParcelas } from "../../services/financeiro/parcelaFinanceiraPolicy";

export const atualizarStatusLancamentos = async (idConta: number) => {
  const hoje = startOfDay(new Date());
  const lancamentos = await prisma.lancamentoFinanceiro.findMany({
    where: { contaId: idConta },
    include: {
      parcelas: true,
    },
  });

  for (const lancamento of lancamentos) {
    // Ignorar exclui valores de relatórios, mas não muda o ciclo operacional da
    // parcela: uma parcela efetivada precisa manter o lançamento como pago.
    const novoStatus = resolveLancamentoStatusFromParcelas(lancamento.parcelas, hoje) as StatusPagamentoFinanceiro;
    const { valorTotal, valorBruto } = resolveLancamentoValoresFromParcelas(lancamento.parcelas, lancamento.desconto);

    if (lancamento.status !== novoStatus || !new Prisma.Decimal(lancamento.valorTotal).equals(valorTotal) || !new Prisma.Decimal(lancamento.valorBruto).equals(valorBruto)) {
      await prisma.lancamentoFinanceiro.update({
        where: { id: lancamento.id },
        data: {
          status: novoStatus,
          valorTotal,
          valorBruto,
          recorrente: lancamento.parcelas.filter((parcela) => parcela.numero !== 0).length > 1,
        },
      });
    }
  }
};

export const select2ContasFinanceiras = async (
  req: Request,
  res: Response
): Promise<any> => {
  try {
    const search = (req.query.search as string) || null;
    const id = (req.query.id as string) || null;
    const customData = getCustomRequest(req).customData;

    if (id) {
      const responseUnique = await prisma.contasFinanceiro.findUniqueOrThrow({
        where: { id: Number(id), contaId: customData.contaId, finalidade: "OPERACIONAL" },
      });
      if (!responseUnique) {
        return res.json({ results: [] });
      }

      return res.json({
        results: [{ id: responseUnique.id, label: responseUnique.nome }],
      });
    }

    const where: Prisma.ContasFinanceiroWhereInput = {
      contaId: customData.contaId,
      finalidade: "OPERACIONAL",
    };

    if (search) {
      where.OR = [
        { nome: { contains: search } },
        { Uid: { contains: search } },
      ];
    }

    const data = await prisma.contasFinanceiro.findMany({
      where,
      take: 20,
      orderBy: { nome: "asc" },
    });
    return res.json({
      results: data.map((produto) => ({ id: produto.id, label: produto.nome })),
    });
  } catch (error) {
    return res.json({ results: [] });
  }
};
