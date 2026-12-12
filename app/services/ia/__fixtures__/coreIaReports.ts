import Decimal from "decimal.js";
import type { PrismaClient } from "../../../../generated/client";
const day = (s: string) => new Date(`${s}T12:00:00-03:00`);
const account = (
  nome: string,
  finalidade = "OPERACIONAL",
  ignorarNosCalculos = false,
) => ({ nome, finalidade, ignorarNosCalculos });
export const reportNow = day("2026-12-12");
export function reportFixture() {
  const operational = account("Conta principal"),
    reserve = account("Reserva de férias", "CAIXINHA"),
    card = account("Cartão interno", "CARTAO");
  const parcela = (
    id: number,
    tipo: string,
    valor: number,
    vencimento: string,
    extra: any = {},
  ) => ({
    id,
    numero: 1,
    valor: new Decimal(valor),
    valorPago: null,
    pago: false,
    ignorado: false,
    vencimento: day(vencimento),
    dataPagamento: null,
    contaFinanceira: 1,
    ContaFinanceira: operational,
    lancamento: {
      contaId: 10,
      ignorado: false,
      tipo,
      descricao: `${tipo} de teste ${id}`,
      Uid: `FIN${id}`,
      contasFinanceiroId: 1,
      ContasFinanceiro: operational,
      cliente: null,
    },
    ...extra,
  });
  const parcelas = [
    parcela(1, "DESPESA", 100, "2026-12-05"),
    parcela(2, "RECEITA", 250, "2026-12-20"),
    parcela(3, "DESPESA", 80, "2026-11-15"),
    parcela(4, "DESPESA", 777, "2026-12-10", { ContaFinanceira: reserve }),
    parcela(5, "DESPESA", 888, "2026-12-10", { ContaFinanceira: card }),
    parcela(6, "DESPESA", 999, "2026-12-10", {
      lancamento: { contaId: 99, ignorado: false, tipo: "DESPESA" },
    }),
    parcela(7, "DESPESA", 60, "2026-11-30", {
      pago: true,
      valorPago: new Decimal(55),
      dataPagamento: day("2026-12-08"),
    }),
    parcela(8, "DESPESA", 666, "2026-12-10", { ignorado: true }),
    parcela(9, "DESPESA", 50, "2026-12-10", {
      pago: true,
      dataPagamento: day("2026-12-10"),
    }),
    parcela(10, "RECEITA", 20, "2026-12-30", {
      contaFinanceira: null,
      ContaFinanceira: null,
    }),
  ];
  const vendas = [
    {
      id: 1,
      contaId: 10,
      Uid: "VEN1",
      data: day("2026-12-04"),
      status: "FATURADO",
      valor: new Decimal(200),
      cliente: { nome: "Maria" },
    },
    {
      id: 2,
      contaId: 10,
      Uid: "VEN2",
      data: day("2026-12-06"),
      status: "FINALIZADO",
      valor: new Decimal(100),
      cliente: null,
    },
    {
      id: 3,
      contaId: 10,
      Uid: "VEN3",
      data: day("2026-12-07"),
      status: "CANCELADO",
      valor: new Decimal(900),
      cliente: null,
    },
    {
      id: 4,
      contaId: 99,
      Uid: "VEN4",
      data: day("2026-12-07"),
      status: "FATURADO",
      valor: new Decimal(999),
      cliente: null,
    },
  ];
  const products = [
    {
      id: 1,
      contaId: 10,
      nome: "Anel de prata com descrição longa para conferir as quebras de linha",
      nomeVariante: "Tamanho 18",
      codigo: "ANEL-18",
      status: "ATIVO",
      estoque: new Decimal(2),
      minimo: new Decimal(5),
      preco: new Decimal("75.22"),
      controlaEstoque: true,
    },
    {
      id: 2,
      contaId: 10,
      nome: "Serviço sem controle de estoque",
      nomeVariante: "Padrão",
      codigo: "PRO2",
      status: "ATIVO",
      estoque: new Decimal(0),
      minimo: new Decimal(5),
      preco: new Decimal(30),
      controlaEstoque: false,
    },
    {
      id: 3,
      contaId: 10,
      nome: "Produto inativo",
      nomeVariante: "Padrão",
      codigo: "PRO3",
      status: "INATIVO",
      estoque: new Decimal(0),
      minimo: new Decimal(1),
      preco: new Decimal(30),
      controlaEstoque: true,
    },
    {
      id: 4,
      contaId: 99,
      nome: "Produto estrangeiro",
      status: "ATIVO",
      estoque: 0,
      minimo: 1,
      preco: 999,
      controlaEstoque: true,
    },
  ];
  const items = [
    {
      id: 1,
      produtoId: 1,
      itemName: products[0].nome,
      quantidade: 2,
      valor: new Decimal("75.22"),
      produto: products[0],
      venda: vendas[0],
    },
    {
      id: 2,
      produtoId: 1,
      itemName: products[0].nome,
      quantidade: 5,
      valor: new Decimal(900),
      produto: products[0],
      venda: vendas[2],
    },
  ];
  const queries: any[] = [];
  const match = (row: any, where: any): boolean =>
    !where ||
    Object.entries(where).every(([key, value]: any) => {
      if (key === "AND") return value.every((w: any) => match(row, w));
      if (key === "OR") return value.some((w: any) => match(row, w));
      const actual = row?.[key];
      if (value === null) return actual == null;
      if (typeof value !== "object" || value instanceof Date)
        return actual === value;
      if ("is" in value)
        return value.is === null
          ? actual == null
          : actual != null && match(actual, value.is);
      if ("not" in value && actual === value.not) return false;
      if ("in" in value && !value.in.includes(actual)) return false;
      if (
        "contains" in value &&
        !String(actual ?? "")
          .toLowerCase()
          .includes(value.contains.toLowerCase())
      )
        return false;
      for (const op of ["gte", "lte", "lt", "gt"])
        if (op in value) {
          const b = value[op] === "FIELD_MINIMO" ? row.minimo : value[op];
          if (actual == null) return false;
          if (
            (op === "gte" && !(actual >= b)) ||
            (op === "lte" && !(actual <= b)) ||
            (op === "lt" && !(actual < b)) ||
            (op === "gt" && !(actual > b))
          )
            return false;
        }
      if (
        ["not", "in", "contains", "gte", "lte", "lt", "gt"].some(
          (k) => k in value,
        )
      )
        return true;
      return match(actual, value);
    });
  const delegate = (name: string, rows: any[]) => ({
    fields: { minimo: "FIELD_MINIMO" },
    findMany: async (q: any) => {
      queries.push({ name, ...q });
      return rows
        .filter((r) => match(r, q.where))
        .slice(0, q.take ?? rows.length);
    },
    count: async (q: any) => {
      queries.push({ name, ...q });
      return rows.filter((r) => match(r, q.where)).length;
    },
    aggregate: async (q: any) => {
      queries.push({ name, ...q });
      const r = rows.filter((r) => match(r, q.where));
      return {
        _count: { _all: r.length },
        _sum: Object.fromEntries(
          Object.keys(q._sum ?? {}).map((k) => [
            k,
            r.reduce((n, row) => n.plus(row[k] ?? 0), new Decimal(0)),
          ]),
        ),
      };
    },
  });
  const db = {
    contas: {
      findUnique: async (q: any) => {
        if (q.where.id !== 10) throw Error("Conta incorreta");
        return {
          nome: "Empresa de teste",
          nomeFantasia: "Gestão Fácil · Homologação",
        };
      },
    },
    parcelaFinanceiro: delegate("parcelas", parcelas),
    vendas: delegate("vendas", vendas),
    produto: delegate("produtos", products),
    itensVendas: delegate("itens", items),
  } as unknown as PrismaClient;
  return { db, queries, parcelas, vendas, products };
}
