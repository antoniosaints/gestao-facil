import { financialDateKey } from "../../helpers/financialDate";
import { systemFunctionsRelatoriosIA, toolsRelatorios } from "./tools/relatorios";
import { systemFunctionsVendasIA, toolsVendas } from "./tools/vendas";
import { SchemaType, Tool } from "@google/generative-ai";
import Decimal from "decimal.js";
import { parcelaDeContaOperacional } from "../../services/financeiro/contaFinanceiraCalculosPolicy";
import { prisma } from "../../utils/prisma";
import { gerarIdUnicoComMetaFinal } from "../../helpers/generateUUID";
import { CustomData } from "../../helpers/getCustomRequest";
import { hasPermission } from "../../helpers/userPermission";
import { systemFunctionsProdutosIA, toolsProducts } from "./tools/products";
import { systemFunctionsGestaoIA, toolsGestao } from "./tools/gestao";
import { resolverPeriodoIa, systemFunctionsAnaliseIA, toolsAnalise } from "./tools/analise";
import { buscarAjudaSistemaParaIa } from "../../services/ia/coreIaKnowledgeMapper";

const brlIa = (valor: number) =>
  Number(valor || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

// Funções reais do seu sistema
export const systemFunctionsIA = {
  ...systemFunctionsVendasIA,
  ...systemFunctionsProdutosIA,
  ...systemFunctionsGestaoIA,
  ...systemFunctionsAnaliseIA,
  ...systemFunctionsRelatoriosIA,
  buscarAjudaSistema: async (args: { consulta?: string }) => buscarAjudaSistemaParaIa(args),
  buscarClientePorNomeParaOperacao: async (args: { nome: string }, request: CustomData) => {
    const nome = String(args?.nome || "").trim();
    if (!nome) {
      return {
        encontrado: false,
        precisaConfirmacao: true,
        mensagem: "Informe o nome do cliente para buscar.",
        clientes: [],
      };
    }

    const clientes = await prisma.clientesFornecedores.findMany({
      where: {
        contaId: request.contaId,
        nome: { contains: nome },
      },
      select: {
        id: true,
        nome: true,
        status: true,
        documento: true,
        telefone: true,
        email: true,
      },
      orderBy: { nome: "asc" },
      take: 8,
    });

    const termo = nome.toLocaleLowerCase();
    const ordenados = clientes.sort((a, b) => {
      const an = a.nome.toLocaleLowerCase();
      const bn = b.nome.toLocaleLowerCase();
      const aExact = an === termo ? 0 : 1;
      const bExact = bn === termo ? 0 : 1;
      if (aExact !== bExact) return aExact - bExact;
      const aStarts = an.startsWith(termo) ? 0 : 1;
      const bStarts = bn.startsWith(termo) ? 0 : 1;
      if (aStarts !== bStarts) return aStarts - bStarts;
      return a.nome.localeCompare(b.nome);
    });

    if (!ordenados.length) {
      return {
        encontrado: false,
        precisaConfirmacao: true,
        mensagem: `Nenhum cliente encontrado com o nome "${nome}". Pergunte se deve cadastrar um novo cliente ou se o usuario quer tentar outro nome.`,
        clientes: [],
      };
    }

    return {
      encontrado: true,
      precisaConfirmacao: ordenados.length > 1,
      clienteId: ordenados.length === 1 ? ordenados[0].id : undefined,
      cliente: ordenados.length === 1 ? ordenados[0] : undefined,
      clientes: ordenados,
      mensagem: ordenados.length === 1
        ? "Cliente encontrado. Use clienteId internamente na proxima ferramenta; nao peca o ID ao usuario."
        : "Mais de um cliente encontrado. Peca ao usuario para confirmar qual cliente usando nome, documento, telefone ou email; nao peca o ID.",
    };
  },
  getClientesSistema: async (args: { cliente: string }, request: CustomData) => {
    const cliente = String(args?.cliente || "").trim();
    const response = await prisma.clientesFornecedores.findMany({
      where: {
        contaId: request.contaId,
        ...(cliente ? { nome: { contains: cliente } } : {}),
      },
      select: {
        id: true,
        nome: true,
        status: true,
        documento: true,
        endereco: true,
        email: true,
        telefone: true,
      },
      orderBy: { nome: "asc" },
      take: 20,
    });
    return {
      response,
      totalRetornado: response.length,
    };
  },
  // As três leituras abaixo devolvem TOTAIS já somados + uma amostra curta. Antes
  // retornavam 50 linhas cruas sem filtro de período, e o modelo tinha que somar
  // de cabeça — origem dos números errados em análises.
  getResumoFinanceiro: async (args: { inicio?: string; fim?: string; tipo?: string }, request: CustomData) => {
    const auth = await hasPermission(request, 3);
    if (!auth) return { response: { error: "Acesso negado, informe o usuario que ele não tem permissão!" } };

    const periodo = resolverPeriodoIa(args?.inicio, args?.fim);
    const tipo = String(args?.tipo || "").toUpperCase();

    const parcelasConsideradas = { ignorado: false, ...parcelaDeContaOperacional };
    const lancamentos = await prisma.lancamentoFinanceiro.findMany({
      where: {
        contaId: request.contaId,
        ignorado: false,
        dataLancamento: { gte: periodo.inicio, lte: periodo.fim },
        ...(tipo === "RECEITA" || tipo === "DESPESA" ? { tipo } : {}),
        parcelas: { some: parcelasConsideradas },
      },
      select: {
        descricao: true,
        tipo: true,
        status: true,
        dataLancamento: true,
        parcelas: { where: parcelasConsideradas, select: { valor: true } },
      },
    });
    const lancamentosComValor = lancamentos.map(({ parcelas, ...lancamento }) => ({
      ...lancamento,
      valor: parcelas.reduce((total, parcela) => total.plus(parcela.valor), new Decimal(0)),
    }));
    const somar = (tipo: "RECEITA" | "DESPESA") => lancamentosComValor
      .filter((item) => item.tipo === tipo)
      .reduce((total, item) => total.plus(item.valor), new Decimal(0));
    const receitas = somar("RECEITA");
    const despesas = somar("DESPESA");

    return {
      periodo: {
        inicio: financialDateKey(periodo.inicio),
        fim: financialDateKey(periodo.fim),
        assumido: periodo.assumido,
      },
      criterio: "Data de lançamento, somando as parcelas consideradas de contas operacionais. Não representa o saldo bancário nem as pendências por vencimento; para isso use a consulta de pendências.",
      totais: {
        receitas: brlIa(receitas.toNumber()),
        despesas: brlIa(despesas.toNumber()),
        saldo: brlIa(receitas.minus(despesas).toNumber()),
        quantidade: lancamentosComValor.length,
      },
      maioresLancamentos: lancamentosComValor.sort((a, b) => b.valor.comparedTo(a.valor)).slice(0, 15).map((l) => ({
        descricao: l.descricao,
        tipo: l.tipo,
        valor: brlIa(l.valor.toNumber()),
        status: l.status,
        data: l.dataLancamento ? financialDateKey(l.dataLancamento) : undefined,
      })),
    };
  },
  getResumoOrdensServicos: async (args: { inicio?: string; fim?: string }, request: CustomData) => {
    const periodo = resolverPeriodoIa(args?.inicio, args?.fim);
    const where = { contaId: request.contaId, data: { gte: periodo.inicio, lte: periodo.fim } };

    const [porStatus, ordens] = await Promise.all([
      prisma.ordensServico.groupBy({ by: ["status"], _count: { _all: true }, where }),
      prisma.ordensServico.findMany({
        where,
        select: {
          Uid: true,
          status: true,
          data: true,
          desconto: true,
          Cliente: { select: { nome: true } },
          ItensOrdensServico: { select: { valor: true, quantidade: true } },
        },
        orderBy: { data: "desc" },
        take: 15,
      }),
    ]);

    const valorOrdem = (o: (typeof ordens)[number]) =>
      o.ItensOrdensServico.reduce((acc, i) => acc + Number(i.valor || 0) * Number(i.quantidade || 0), 0) -
      Number(o.desconto || 0);

    return {
      periodo: {
        inicio: financialDateKey(periodo.inicio),
        fim: financialDateKey(periodo.fim),
        assumido: periodo.assumido,
      },
      totais: {
        quantidade: porStatus.reduce((acc, g) => acc + g._count._all, 0),
        porStatus: porStatus.map((g) => ({ status: g.status, quantidade: g._count._all })),
      },
      ordensRecentes: ordens.map((o) => ({
        numero: o.Uid,
        cliente: o.Cliente?.nome || "Sem cliente",
        status: o.status,
        valor: brlIa(valorOrdem(o)),
        data: o.data ? financialDateKey(o.data) : undefined,
      })),
    };
  },
  getResumoVendas: async (args: { inicio?: string; fim?: string }, request: CustomData) => {
    const periodo = resolverPeriodoIa(args?.inicio, args?.fim);
    const where = { contaId: request.contaId, data: { gte: periodo.inicio, lte: periodo.fim } };

    const [agregado, faturadas, porStatus, vendas] = await Promise.all([
      prisma.vendas.aggregate({ _sum: { valor: true }, _count: { _all: true }, where }),
      prisma.vendas.aggregate({
        _sum: { valor: true },
        _count: { _all: true },
        where: { ...where, status: { in: ["FATURADO", "FINALIZADO"] as any } },
      }),
      prisma.vendas.groupBy({ by: ["status"], _count: { _all: true }, where }),
      prisma.vendas.findMany({
        where,
        select: { Uid: true, valor: true, status: true, data: true, cliente: { select: { nome: true } } },
        orderBy: { valor: "desc" },
        take: 15,
      }),
    ]);

    const totalFaturado = Number(faturadas._sum.valor ?? 0);
    const qtdFaturada = faturadas._count._all;

    return {
      periodo: {
        inicio: financialDateKey(periodo.inicio),
        fim: financialDateKey(periodo.fim),
        assumido: periodo.assumido,
      },
      totais: {
        faturado: brlIa(totalFaturado),
        quantidadeFaturada: qtdFaturada,
        ticketMedio: brlIa(qtdFaturada > 0 ? totalFaturado / qtdFaturada : 0),
        quantidadeTotalRegistrada: agregado._count._all,
        valorTotalRegistrado: brlIa(Number(agregado._sum.valor ?? 0)),
        porStatus: porStatus.map((g) => ({ status: g.status, quantidade: g._count._all })),
      },
      maioresVendas: vendas.map((v) => ({
        numero: v.Uid,
        cliente: v.cliente?.nome || "Sem cliente",
        valor: brlIa(Number(v.valor || 0)),
        status: v.status,
        data: v.data ? financialDateKey(v.data) : undefined,
      })),
    };
  },
  createServicoNovo: async (args: { servico: string, preco: number }, request: CustomData) => {
    const auth = await hasPermission(request, 2);
    if (!auth) return { response: { error: "Acesso negado, informe o usuario que ele não tem permissão!" } };
    const response = await prisma.servicos.create({
      data: {
        contaId: request.contaId,
        nome: args.servico,
        preco: args.preco,
        Uid: gerarIdUnicoComMetaFinal("SER"),
      },
    });
    return {
      response,
    };
  },
  createClienteNovo: async (args: { nome: string, endereco?: string, telefone?: string, email?: string, documento?: string }, request: CustomData) => {
    const auth = await hasPermission(request, 2);
    if (!auth) return { response: { error: "Acesso negado, informe o usuario que ele não tem permissão!" } };
    const response = await prisma.clientesFornecedores.create({
      data: {
        contaId: request.contaId,
        nome: args.nome,
        Uid: gerarIdUnicoComMetaFinal("CLI"),
        endereco: args.endereco,
        telefone: args.telefone,
        email: args.email,
        documento: args.documento
      },
    });
    return {
      response,
    };
  },
};
// Declaração para a IA
export const toolsIA: Tool[] = [
  {
    functionDeclarations: [
      {
        name: "buscarAjudaSistema",
        description:
          "Busca no mapper compacto de conhecimento do Gestão Fácil para responder dúvidas de autoajuda, explicar funcionalidades, indicar menus, rotas e passos de operação. Use quando o usuário perguntar como fazer algo, onde fica uma função, o que um módulo faz ou como operar uma tela.",
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            consulta: {
              type: SchemaType.STRING,
              description: "Pergunta ou intenção do usuário sobre uso do sistema.",
            },
          },
          required: ["consulta"],
        },
      },
      {
        name: "buscarClientePorNomeParaOperacao",
        description:
          "Busca clientes por nome para resolver o ID interno antes de criar vendas, lancamentos, ordens de servico ou outras operacoes. Use esta ferramenta quando o usuario informar apenas o nome do cliente. Se encontrar um unico cliente, use clienteId internamente na proxima ferramenta e nao peca ID ao usuario. Se encontrar varios, peca confirmacao pelo nome/documento/telefone/email. Se nao encontrar, pergunte se deve cadastrar novo cliente ou tentar outro nome.",
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            nome: {
              type: SchemaType.STRING,
              description: "Nome ou parte do nome do cliente informado pelo usuario.",
            },
          },
          required: ["nome"],
        },
      },
      {
        name: "getClientesSistema",
        description: "Consulta os clientes e fornecedores do sistema. Responda em texto curto ou bullets, sem tabela, e não mostre o ID do cliente ao usuário.",
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            cliente: {
              type: SchemaType.STRING,
              description:
                "Nome do cliente, é opcional para casos de busca por nome",
            },
          },
        },
      },
      {
        name: "getResumoVendas",
        description:
          "Vendas de um periodo com TOTAIS JA CALCULADOS (faturado, quantidade, ticket medio, quebra por status) e as maiores vendas. Use para perguntas sobre vendas de um periodo especifico. Nao some os valores manualmente: use os totais retornados.",
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            inicio: { type: SchemaType.STRING, description: "Data inicial AAAA-MM-DD (opcional, padrao: mes atual)" },
            fim: { type: SchemaType.STRING, description: "Data final AAAA-MM-DD (opcional, padrao: mes atual)" },
          },
        },
      },
      {
        name: "getResumoFinanceiro",
        description:
          "Lancamentos financeiros de um periodo com TOTAIS JA CALCULADOS (receitas, despesas, saldo, quantidade) e os maiores lancamentos. Use para perguntas sobre entradas e saidas de um periodo. Nao some os valores manualmente. Para analise por categoria com margem e comparativo, prefira getDemonstrativoFinanceiro.",
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            inicio: { type: SchemaType.STRING, description: "Data inicial AAAA-MM-DD (opcional, padrao: mes atual)" },
            fim: { type: SchemaType.STRING, description: "Data final AAAA-MM-DD (opcional, padrao: mes atual)" },
            tipo: { type: SchemaType.STRING, description: "RECEITA ou DESPESA (opcional, sem filtro traz os dois)" },
          },
        },
      },
      {
        name: "getResumoOrdensServicos",
        description:
          "Ordens de servico de um periodo com quantidade total, quebra por status e as OS mais recentes com valor. Nao some os valores manualmente.",
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            inicio: { type: SchemaType.STRING, description: "Data inicial AAAA-MM-DD (opcional, padrao: mes atual)" },
            fim: { type: SchemaType.STRING, description: "Data final AAAA-MM-DD (opcional, padrao: mes atual)" },
          },
        },
      },
      {
        name: "createServicoNovo",
        description: `Cria um novo serviço no sistema. 
        formate de forma resumida e só mostre os dados essenciais. formate datas para o padrão brasileiro`,
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            servico: {
              type: SchemaType.STRING,
              description: "Nome do serviço",
            },
            preco: {
              type: SchemaType.NUMBER,
              description: "Preco do serviço",
            },
          },
          required: ["servico", "preco"],
        },
      },
      {
        name: "createClienteNovo",
        description: `Cria um novo cliente no sistema. 
        formate de forma resumida e só mostre os dados essenciais. formate datas para o padrão brasileiro, o endereço do cliente é opcional, mas peça caso o cliente tenha.`,
        parameters: {
          type: SchemaType.OBJECT,
          properties: {
            nome: {
              type: SchemaType.STRING,
              description: "Nome do cliente",
            },
            email: { type: SchemaType.STRING, description: "Email opcional" },
            telefone: { type: SchemaType.STRING, description: "Telefone opcional" },
            documento: { type: SchemaType.STRING, description: "CPF/CNPJ opcional" },
            endereco: {
              type: SchemaType.STRING,
              description: "Endereço do cliente",
            },
          },
          required: ["nome"],
        },
      },
      ...toolsVendas,
      ...toolsProducts,
      ...toolsGestao,
      ...toolsAnalise,
      ...toolsRelatorios,
    ],
  },
];
