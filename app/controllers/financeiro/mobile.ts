import { cartaoVinculoInclude } from "../../services/financeiro/cartaoLancamentoPolicy";
import { Request, Response } from 'express'
import { getCustomRequest } from '../../helpers/getCustomRequest'
import { prisma } from '../../utils/prisma'
import { applyTotalParcelasFilter, parseFinanceiroFilters } from './queryFilters'

import { buildLancamentoOrderBy, buildLancamentoWhere } from './tableFilters'
import { clampPageSize, parsePage } from '../../utils/pagination'
import { resolveLancamentoStatusFromParcelas } from '../../services/financeiro/parcelaFinanceiraPolicy'

export const ListagemMobileLancamentos = async (req: Request, res: Response): Promise<any> => {
  const customData = getCustomRequest(req).customData
  const page = parsePage(req.query.page)
  const take = clampPageSize(req.query.limit)

  try {
    const filters = parseFinanceiroFilters(req)
    const where = await applyTotalParcelasFilter(
      buildLancamentoWhere(customData.contaId, filters),
      customData.contaId,
      filters,
    )

    const skip = (page - 1) * take

    const [data, total] = await Promise.all([
      prisma.lancamentoFinanceiro.findMany({
        where,
        skip,
        take,
        orderBy: buildLancamentoOrderBy('dataLancamento', 'desc'),
        include: {
          parcelas: { include: { cartaoVinculo: { include: cartaoVinculoInclude } } },
          recorrencia: true,
          categoria: true,
          cliente: true,
          ContasFinanceiro: true,
          assinaturaPagar: {
            select: { id: true, nomeServico: true, icone: true, corDestaque: true },
          },
        },
      }),
      prisma.lancamentoFinanceiro.count({ where }),
    ])

    const totalPages = Math.ceil(total / take)

    res.json({
      data: data.map(row => ({ ...row, status: resolveLancamentoStatusFromParcelas(row.parcelas) })),
      pagination: {
        total,
        page,
        limit: take,
        totalPages,
      },
    })
  } catch (err: any) {
    res.status(500).json({ message: err.message || 'Erro ao buscar os dados' })
  }
}
