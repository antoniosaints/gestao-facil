import { z } from "zod";
import Decimal from "decimal.js";
import type { Prisma, PrismaClient } from "../../../generated/client";
import {
  financialDateKey,
  formatFinancialDate,
  startOfDay,
} from "../../helpers/financialDate";
import { parcelaDeContaOperacional } from "../financeiro/contaFinanceiraCalculosPolicy";
import type { montarDemonstrativo } from "../financeiro/demonstrativoService";
import { resolveCoreIaPeriod } from "./coreIaPeriod";
import {
  renderCoreIaReportPdf,
  type CoreIaReportView,
} from "./coreIaReportPdf";

const brl = (v: Decimal.Value | null | undefined) =>
  new Decimal(v ?? 0)
    .toNumber()
    .toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const base = z.object({
  inicio: z.string().optional(),
  fim: z.string().optional(),
  busca: z.string().trim().max(120).default(""),
});
const financeSchema = base
  .extend({
    tipo: z.enum(["TODOS", "RECEITA", "DESPESA"]).default("TODOS"),
    situacao: z.enum(["TODOS", "PENDENTES", "PAGOS"]).default("TODOS"),
    visao: z.enum(["LANCAMENTOS", "DRE"]).default("LANCAMENTOS"),
    regime: z.enum(["COMPETENCIA", "CAIXA"]).default("COMPETENCIA"),
  })
  .strict();
const salesSchema = base
  .extend({
    situacao: z
      .enum([
        "EFETIVADAS",
        "TODAS",
        "ORCAMENTO",
        "FATURADO",
        "ANDAMENTO",
        "FINALIZADO",
        "PENDENTE",
        "CANCELADO",
      ])
      .default("EFETIVADAS"),
  })
  .strict();
const productsSchema = base
  .extend({
    visao: z
      .enum(["CATALOGO", "ESTOQUE_BAIXO", "VENDIDOS"])
      .default("CATALOGO"),
    status: z.enum(["ATIVO", "INATIVO", "TODOS"]).default("ATIVO"),
  })
  .strict();
const LIMIT = 1000;
const note = (total: number, listed: number) =>
  total > listed
    ? `Atenção: ${total} registros encontrados. Este PDF contém os primeiros ${listed}. Refine o período ou a busca para obter todos os detalhes. Os totais gerais informados usam o conjunto filtrado completo, salvo indicação de "listado".`
    : undefined;

export class CoreIaReportService {
  constructor(
    private db: PrismaClient,
    private dre?: typeof montarDemonstrativo,
  ) {}
  private async organization(contaId: number) {
    const c = await this.db.contas.findUnique({
      where: { id: contaId },
      select: { nome: true, nomeFantasia: true },
    });
    return c?.nomeFantasia || c?.nome || "Gestão Fácil";
  }
  private financeWhere(
    contaId: number,
    args: z.infer<typeof financeSchema>,
    now: Date,
  ): Prisma.ParcelaFinanceiroWhereInput {
    const p = resolveCoreIaPeriod(args, now);
    return {
      ignorado: false,
      ...(args.regime === "CAIXA"
        ? { pago: true, dataPagamento: { gte: p.inicio, lte: p.fim } }
        : { vencimento: { gte: p.inicio, lte: p.fim } }),
      ...(args.situacao === "TODOS" ? {} : { pago: args.situacao === "PAGOS" }),
      ...parcelaDeContaOperacional,
      lancamento: {
        contaId,
        ignorado: false,
        ...(args.tipo === "TODOS" ? {} : { tipo: args.tipo }),
        ...(args.busca
          ? {
              OR: [
                { descricao: { contains: args.busca } },
                { Uid: { contains: args.busca } },
                { cliente: { nome: { contains: args.busca } } },
              ],
            }
          : {}),
      },
    };
  }
  private async financeTotals(
    where: Prisma.ParcelaFinanceiroWhereInput,
    regime = "COMPETENCIA",
  ) {
    if (regime === "CAIXA") {
      const values = await Promise.all(
        (["RECEITA", "DESPESA"] as const).map(async (tipo) => {
          const [paid, legacy] = await Promise.all([
            this.db.parcelaFinanceiro.aggregate({
              where: {
                AND: [
                  where,
                  { lancamento: { tipo } },
                  { valorPago: { not: null } },
                ],
              },
              _sum: { valorPago: true },
              _count: { _all: true },
            }),
            this.db.parcelaFinanceiro.aggregate({
              where: {
                AND: [where, { lancamento: { tipo } }, { valorPago: null }],
              },
              _sum: { valor: true },
              _count: { _all: true },
            }),
          ]);
          return {
            value: new Decimal(String(paid._sum.valorPago ?? 0)).plus(
              String(legacy._sum.valor ?? 0),
            ),
            count: paid._count._all + legacy._count._all,
          };
        }),
      );
      return {
        receitas: values[0].value,
        despesas: values[1].value,
        quantidade: values[0].count + values[1].count,
      };
    }
    const sums = await Promise.all(
      (["RECEITA", "DESPESA"] as const).map((tipo) =>
        this.db.parcelaFinanceiro.aggregate({
          where: { AND: [where, { lancamento: { tipo } }] },
          _sum: { valor: true },
          _count: { _all: true },
        }),
      ),
    );
    return {
      receitas: new Decimal(String(sums[0]._sum.valor ?? 0)),
      despesas: new Decimal(String(sums[1]._sum.valor ?? 0)),
      quantidade: sums[0]._count._all + sums[1]._count._all,
    };
  }
  async pendencias(contaId: number, raw: unknown, now = new Date()) {
    const args = financeSchema.parse({
      ...(raw as object),
      situacao: "PENDENTES",
      regime: "COMPETENCIA",
    });
    const where = this.financeWhere(contaId, args, now),
      p = resolveCoreIaPeriod(args, now);
    const [totals, overdue, rows] = await Promise.all([
      this.financeTotals(where),
      this.financeTotals({
        AND: [where, { vencimento: { lt: startOfDay(now) } }],
      }),
      this.db.parcelaFinanceiro.findMany({
        where,
        select: {
          valor: true,
          vencimento: true,
          numero: true,
          lancamento: { select: { descricao: true, tipo: true } },
        },
        orderBy: [{ vencimento: "asc" }, { id: "asc" }],
        take: 40,
      }),
    ]);
    return {
      periodo: {
        inicio: financialDateKey(p.inicio),
        fim: financialDateKey(p.fim),
      },
      criterio:
        "Parcelas pendentes pelo vencimento, em contas operacionais; ignorados e controles internos excluídos. Atrasos anteriores ao período não entram.",
      totais: {
        aReceber: brl(totals.receitas),
        aPagar: brl(totals.despesas),
        saldoPrevistoDoFluxo: brl(totals.receitas.minus(totals.despesas)),
        parcelas: totals.quantidade,
        atrasadoAReceber: brl(overdue.receitas),
        atrasadoAPagar: brl(overdue.despesas),
      },
      itens: rows.map((r) => ({
        descricao: r.lancamento.descricao,
        tipo: r.lancamento.tipo,
        valor: brl(String(r.valor)),
        vencimento: formatFinancialDate(r.vencimento),
        parcela: r.numero,
      })),
      listaLimitada: totals.quantidade > rows.length,
    };
  }
  async financeiro(contaId: number, raw: unknown, now = new Date()) {
    const args = financeSchema.parse(raw);
    if (args.regime === "CAIXA" && args.situacao === "PENDENTES")
      throw new Error(
        "Pendências não têm pagamento efetivado. Use regime COMPETENCIA para consultar o vencimento.",
      );
    const p = resolveCoreIaPeriod(args, now),
      where = this.financeWhere(contaId, args, now);
    if (args.visao === "DRE") {
      if (!this.dre)
        throw new Error("Demonstrativo indisponível. Tente novamente.");
      if (args.busca || args.tipo !== "TODOS" || args.situacao !== "TODOS")
        throw new Error(
          "O DRE usa os grupos completos de receitas e despesas. Use a visão de lançamentos para filtrar descrição, tipo ou situação.",
        );
      const [dre, organization] = await Promise.all([
        this.dre(contaId, {
          inicio: p.inicio,
          fim: p.fim,
          regime: args.regime,
          mesesHistorico: 1,
        }),
        this.organization(contaId),
      ]);
      const rows = [
        ...dre.grupos.receitas.map((g) => [
          "Receita",
          g.nome,
          brl(g.anterior),
          brl(g.valor),
          `${g.participacao.toFixed(1)}%`,
        ]),
        ...dre.grupos.despesas.map((g) => [
          "Despesa",
          g.nome,
          brl(g.anterior),
          brl(g.valor),
          `${g.participacao.toFixed(1)}%`,
        ]),
      ];
      const view: CoreIaReportView = {
        title: "Demonstrativo financeiro (DRE)",
        organization,
        subtitle: `${formatFinancialDate(p.inicio)} a ${formatFinancialDate(p.fim)}`,
        criteria: [
          `Regime: ${args.regime}. Mesmos critérios do Demonstrativo Financeiro do sistema.`,
          `Comparativo: ${formatFinancialDate(dre.periodo.anterior.inicio)} a ${formatFinancialDate(dre.periodo.anterior.fim)}. Participação sobre as receitas do período.`,
        ],
        metrics: [
          { label: "Receitas", value: brl(dre.resumo.receitas) },
          { label: "Despesas", value: brl(dre.resumo.despesas) },
          { label: "Resultado", value: brl(dre.resumo.resultado) },
          { label: "Margem", value: `${dre.resumo.margem.toFixed(1)}%` },
        ],
        columns: [
          { label: "Grupo", width: 55 },
          { label: "Categoria", width: 190 },
          { label: "Anterior", width: 100, align: "right" },
          { label: "Atual", width: 100, align: "right" },
          { label: "Part.", width: 70.28, align: "right" },
        ],
        rows: rows.slice(0, LIMIT),
        notice: note(rows.length, Math.min(rows.length, LIMIT)),
      };
      return {
        attachment: await renderCoreIaReportPdf(
          view,
          `dre-${financialDateKey(p.inicio)}-${args.regime.toLowerCase()}.pdf`,
          now,
        ),
        resumo: { periodo: view.subtitle, regime: args.regime },
      };
    }
    const [totals, rows, organization] = await Promise.all([
      this.financeTotals(where, args.regime),
      this.db.parcelaFinanceiro.findMany({
        where,
        select: {
          valor: true,
          valorPago: true,
          dataPagamento: true,
          pago: true,
          vencimento: true,
          numero: true,
          ContaFinanceira: { select: { nome: true } },
          lancamento: {
            select: {
              descricao: true,
              tipo: true,
              ContasFinanceiro: { select: { nome: true } },
            },
          },
        },
        orderBy:
          args.regime === "CAIXA"
            ? [{ dataPagamento: "asc" }, { id: "asc" }]
            : [{ vencimento: "asc" }, { id: "asc" }],
        take: LIMIT,
      }),
      this.organization(contaId),
    ]);
    const view: CoreIaReportView = {
      title:
        args.situacao === "PENDENTES"
          ? "Pendências financeiras"
          : "Relatório financeiro",
      organization,
      subtitle: `${formatFinancialDate(p.inicio)} a ${formatFinancialDate(p.fim)}`,
      criteria: [
        args.regime === "CAIXA"
          ? "Regime: caixa, pela data do pagamento e valor efetivado. Não representa saldo bancário ou lucro."
          : "Regime: competência, pelo vencimento das parcelas. Valores previstos; não representa saldo bancário ou lucro.",
        `Tipo: ${args.tipo}. Situação: ${args.situacao}. Contas operacionais; ignorados e controles internos excluídos.`,
        ...(args.busca ? [`Busca: ${args.busca}`] : []),
      ],
      metrics: [
        {
          label:
            args.situacao === "PENDENTES"
              ? "A receber"
              : args.regime === "CAIXA"
                ? "Receitas recebidas"
                : "Receitas previstas",
          value: brl(totals.receitas),
        },
        {
          label:
            args.situacao === "PENDENTES"
              ? "A pagar"
              : args.regime === "CAIXA"
                ? "Despesas pagas"
                : "Despesas previstas",
          value: brl(totals.despesas),
        },
        {
          label: "Saldo do fluxo",
          value: brl(totals.receitas.minus(totals.despesas)),
        },
      ],
      columns: [
        { label: "Descrição / conta", width: 215 },
        {
          label: args.regime === "CAIXA" ? "Pagamento" : "Vencimento",
          width: 75,
        },
        { label: "Tipo", width: 70 },
        { label: "Situação", width: 70 },
        { label: "Valor", width: 85.28, align: "right" },
      ],
      rows: rows.map((r) => [
        `${r.lancamento.descricao}\n${r.ContaFinanceira?.nome ?? r.lancamento.ContasFinanceiro?.nome ?? "Sem conta"} · Parcela ${r.numero}`,
        formatFinancialDate(
          args.regime === "CAIXA" ? r.dataPagamento! : r.vencimento,
        ),
        r.lancamento.tipo,
        r.pago
          ? "Pago"
          : r.vencimento < startOfDay(now)
            ? "Atrasado"
            : "Pendente",
        brl(
          String(args.regime === "CAIXA" ? (r.valorPago ?? r.valor) : r.valor),
        ),
      ]),
      notice: note(totals.quantidade, rows.length),
    };
    return {
      attachment: await renderCoreIaReportPdf(
        view,
        `financeiro-${financialDateKey(p.inicio)}-${financialDateKey(p.fim)}.pdf`,
        now,
      ),
      resumo: {
        quantidade: totals.quantidade,
        linhas: rows.length,
        periodo: view.subtitle,
      },
    };
  }
  async vendas(contaId: number, raw: unknown, now = new Date()) {
    const args = salesSchema.parse(raw),
      p = resolveCoreIaPeriod(args, now);
    const where: Prisma.VendasWhereInput = {
      contaId,
      data: { gte: p.inicio, lte: p.fim },
      ...(args.situacao === "TODAS"
        ? {}
        : {
            status:
              args.situacao === "EFETIVADAS"
                ? { in: ["FATURADO", "FINALIZADO"] }
                : args.situacao,
          }),
      ...(args.busca
        ? {
            OR: [
              { Uid: { contains: args.busca } },
              { cliente: { nome: { contains: args.busca } } },
            ],
          }
        : {}),
    };
    const [total, rows, organization] = await Promise.all([
      this.db.vendas.aggregate({
        where,
        _sum: { valor: true },
        _count: { _all: true },
      }),
      this.db.vendas.findMany({
        where,
        select: {
          Uid: true,
          data: true,
          valor: true,
          status: true,
          cliente: { select: { nome: true } },
        },
        orderBy: [{ data: "desc" }, { id: "desc" }],
        take: LIMIT,
      }),
      this.organization(contaId),
    ]);
    const amount = new Decimal(String(total._sum.valor ?? 0)),
      count = total._count._all;
    const view: CoreIaReportView = {
      title: "Relatório de vendas",
      organization,
      subtitle: `${formatFinancialDate(p.inicio)} a ${formatFinancialDate(p.fim)}`,
      criteria: [
        `Filtro: ${args.situacao}. Período pela data da venda. O total da venda não representa recebimento financeiro.`,
        ...(args.busca ? [`Busca por número ou cliente: ${args.busca}`] : []),
      ],
      metrics: [
        { label: "Vendas encontradas", value: String(count) },
        { label: "Valor das vendas", value: brl(amount) },
        { label: "Ticket médio", value: brl(count ? amount.div(count) : 0) },
      ],
      columns: [
        { label: "Venda", width: 100 },
        { label: "Cliente", width: 170 },
        { label: "Data", width: 75 },
        { label: "Status", width: 85 },
        { label: "Valor", width: 85.28, align: "right" },
      ],
      rows: rows.map((r) => [
        r.Uid,
        r.cliente?.nome ?? "Não identificado",
        formatFinancialDate(r.data),
        r.status,
        brl(String(r.valor)),
      ]),
      notice: note(count, rows.length),
    };
    return {
      attachment: await renderCoreIaReportPdf(
        view,
        `vendas-${financialDateKey(p.inicio)}-${financialDateKey(p.fim)}.pdf`,
        now,
      ),
      resumo: {
        quantidade: count,
        linhas: rows.length,
        periodo: view.subtitle,
      },
    };
  }
  async produtos(contaId: number, raw: unknown, now = new Date()) {
    const args = productsSchema.parse(raw),
      organization = await this.organization(contaId);
    if (args.visao === "VENDIDOS") {
      const p = resolveCoreIaPeriod(args, now);
      const where: Prisma.ItensVendasWhereInput = {
        produtoId: { not: null },
        venda: {
          contaId,
          status: { in: ["FATURADO", "FINALIZADO"] },
          data: { gte: p.inicio, lte: p.fim },
        },
        ...(args.busca
          ? {
              OR: [
                { itemName: { contains: args.busca } },
                { produto: { nome: { contains: args.busca } } },
                { produto: { codigo: { contains: args.busca } } },
              ],
            }
          : {}),
      };
      const [count, rows] = await Promise.all([
        this.db.itensVendas.count({ where }),
        this.db.itensVendas.findMany({
          where,
          select: {
            itemName: true,
            quantidade: true,
            valor: true,
            produto: {
              select: { nome: true, nomeVariante: true, codigo: true },
            },
            venda: { select: { Uid: true, data: true } },
          },
          orderBy: [{ venda: { data: "desc" } }, { id: "desc" }],
          take: LIMIT,
        }),
      ]);
      const gross = rows.reduce(
        (n, r) => n.plus(new Decimal(String(r.valor)).mul(r.quantidade)),
        new Decimal(0),
      );
      const view: CoreIaReportView = {
        title: "Produtos vendidos",
        organization,
        subtitle: `${formatFinancialDate(p.inicio)} a ${formatFinancialDate(p.fim)}`,
        criteria: [
          "Itens de vendas faturadas/finalizadas. Total bruto dos itens listados, antes de descontos da venda.",
        ],
        metrics: [
          { label: "Itens encontrados", value: String(count) },
          {
            label: "Unidades listadas",
            value: String(rows.reduce((n, r) => n + r.quantidade, 0)),
          },
          { label: "Bruto listado", value: brl(gross) },
        ],
        columns: [
          { label: "Produto / variante", width: 220 },
          { label: "Venda / data", width: 120 },
          { label: "Qtd.", width: 50, align: "right" },
          { label: "Total bruto", width: 125.28, align: "right" },
        ],
        rows: rows.map((r) => [
          [
            r.produto?.nome ?? r.itemName ?? "Produto",
            r.produto?.nomeVariante,
            r.produto?.codigo,
          ]
            .filter(Boolean)
            .join(" · "),
          `${r.venda.Uid}\n${formatFinancialDate(r.venda.data)}`,
          String(r.quantidade),
          brl(new Decimal(String(r.valor)).mul(r.quantidade)),
        ]),
        notice: note(count, rows.length),
      };
      return {
        attachment: await renderCoreIaReportPdf(
          view,
          `produtos-vendidos-${financialDateKey(p.inicio)}.pdf`,
          now,
        ),
        resumo: {
          quantidade: count,
          linhas: rows.length,
          periodo: view.subtitle,
        },
      };
    }
    const where: Prisma.ProdutoWhereInput = {
      contaId,
      ...(args.status === "TODOS" ? {} : { status: args.status }),
      ...(args.visao === "ESTOQUE_BAIXO"
        ? {
            controlaEstoque: true,
            estoque: { lte: this.db.produto.fields.minimo },
          }
        : {}),
      ...(args.busca
        ? {
            OR: [
              { nome: { contains: args.busca } },
              { codigo: { contains: args.busca } },
              { nomeVariante: { contains: args.busca } },
            ],
          }
        : {}),
    };
    const [count, rows] = await Promise.all([
      this.db.produto.count({ where }),
      this.db.produto.findMany({
        where,
        select: {
          nome: true,
          nomeVariante: true,
          codigo: true,
          estoque: true,
          minimo: true,
          preco: true,
          status: true,
          controlaEstoque: true,
        },
        orderBy: [{ nome: "asc" }, { id: "asc" }],
        take: LIMIT,
      }),
    ]);
    const view: CoreIaReportView = {
      title:
        args.visao === "ESTOQUE_BAIXO"
          ? "Produtos com estoque baixo"
          : "Catálogo de produtos",
      organization,
      subtitle: `Posição atual em ${formatFinancialDate(now)}`,
      criteria: [
        `Situação: ${args.status}. Estoque atual, não histórico. Preços de venda cadastrados.`,
        ...(args.busca ? [`Busca: ${args.busca}`] : []),
      ],
      metrics: [
        { label: "Produtos encontrados", value: String(count) },
        { label: "Produtos listados", value: String(rows.length) },
        {
          label: "Com controle (listados)",
          value: String(rows.filter((r) => r.controlaEstoque).length),
        },
      ],
      columns: [
        { label: "Produto / variante", width: 220 },
        { label: "Código", width: 90 },
        { label: "Estoque", width: 65, align: "right" },
        { label: "Mínimo", width: 60, align: "right" },
        { label: "Preço", width: 80.28, align: "right" },
      ],
      rows: rows.map((r) => [
        `${r.nome}\n${r.nomeVariante}`,
        r.codigo ?? "-",
        r.controlaEstoque ? String(r.estoque) : "Sem controle",
        String(r.minimo),
        brl(String(r.preco)),
      ]),
      notice: note(count, rows.length),
    };
    return {
      attachment: await renderCoreIaReportPdf(
        view,
        `produtos-${financialDateKey(now)}.pdf`,
        now,
      ),
      resumo: {
        quantidade: count,
        linhas: rows.length,
        periodo: view.subtitle,
      },
    };
  }
}
