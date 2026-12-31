import { Request, Response } from "express";
import { getCustomRequest } from "../../helpers/getCustomRequest";
import { handleError } from "../../utils/handleError";
import { prisma } from "../../utils/prisma";
import { ResponseHandler } from "../../utils/response";
import Decimal from "decimal.js";
import { formatCurrency } from "../../utils/formatters";
import { getLastMonth, getThisMonth } from "./hooks";
import { hasPermission } from "../../helpers/userPermission";

export const resumoDashboard = async (
  req: Request,
  res: Response
): Promise<any> => {
  const customData = getCustomRequest(req).customData;
  const permission = await hasPermission(customData, 3);
  const { inicio, fim } = req.query as { inicio: string; fim: string };

  const dateFilter = {
    gte: getThisMonth().start,
    lte: getThisMonth().end,
  };

  if (inicio && fim) {
    dateFilter.gte = new Date(inicio);
    dateFilter.lte = new Date(fim);
  }

  try {
    const result = await prisma.$transaction(async (tsc) => {
      const vendasMesPassado = await tsc.vendas.findMany({
        where: {
          OR: [
            {
              contaId: customData.contaId,
              vendedorId: permission ? undefined : customData.userId,
              status: {
                in: ["FATURADO", "FINALIZADO"],
              },
              data: {
                gte: getLastMonth().start,
                lte: getLastMonth().end,
              },
            },
          ],
        },
      });
      const vendasEsteMes = await tsc.vendas.findMany({
        where: {
          OR: [
            {
              contaId: customData.contaId,
              vendedorId: permission ? undefined : customData.userId,
              status: {
                in: ["FATURADO", "FINALIZADO"],
              },
              data: {
                gte: getThisMonth().start,
                lte: getThisMonth().end,
              },
            },
          ],
        },
      });

      const vendas = await tsc.vendas.findMany({
        where: {
          OR: [
            {
              contaId: customData.contaId,
              vendedorId: permission ? undefined : customData.userId,
              status: {
                in: ["FATURADO", "FINALIZADO"],
              },
              data: dateFilter,
            },
          ],
        },
      });

      const vendasTotalMesPassado = vendasMesPassado.reduce(
        (acc, cur) => acc.add(cur.valor),
        new Decimal(0)
      );
      const vendasTotal = vendasEsteMes.reduce(
        (acc, cur) => acc.add(cur.valor),
        new Decimal(0)
      );
      const percentageByLastMonth = vendasTotalMesPassado.gt(0)
        ? vendasTotal
            .minus(vendasTotalMesPassado)
            .div(vendasTotalMesPassado)
            .mul(100)
            .toNumber()
        : 0;

      const vendasCount =
        vendas && vendas.length > 0
          ? formatCurrency(
              vendas.reduce((acc, cur) => acc.add(cur.valor), new Decimal(0))
            )
          : "R$ 0,00";

      const produtos = await tsc.produto.findMany({
        select: {
          id: true,
          estoque: true,
          minimo: true,
          nome: true,
          nomeVariante: true,
          preco: true,
          unidade: true,
          controlaEstoque: true,
        },
        where: {
          OR: [{ contaId: customData.contaId }],
        },
        orderBy: { id: "desc" },
      });

      const estoquesBaixos =
        produtos && produtos.length > 0
          ? produtos.filter((produto) => {
              return (
                produto.controlaEstoque === true &&
                Number(produto.estoque) > 0 &&
                Number(produto.estoque) <= Number(produto.minimo)
              );
            })
          : [];

      const clientes = await tsc.clientesFornecedores.count({
        where: {
          OR: [{ contaId: customData.contaId }],
        },
      });

      return {
        vendasCount,
        estoquesBaixos,
        clientes,
        produtos,
        percentageByLastMonth,
      };
    });

    const grants = customData.permissoes;
    const data = !grants ? result : {
      ...result,
      vendasCount: grants.includes('vendas:visualizar') ? result.vendasCount : null,
      percentageByLastMonth: grants.includes('vendas:visualizar') ? result.percentageByLastMonth : null,
      produtos: grants.includes('produtos:visualizar') ? result.produtos : [],
      estoquesBaixos: grants.includes('produtos:visualizar') ? result.estoquesBaixos : [],
      clientes: grants.includes('clientes:visualizar') ? result.clientes : null,
    };
    return ResponseHandler(res, "Resumo", data);
  } catch (error) {
    handleError(res, error);
  }
};
