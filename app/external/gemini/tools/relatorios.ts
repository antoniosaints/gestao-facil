import {
  SchemaType,
  type Schema,
  type FunctionDeclaration,
} from "@google/generative-ai";
import type { CustomData } from "../../../helpers/getCustomRequest";
import { hasPermission } from "../../../helpers/userPermission";
import { prisma } from "../../../utils/prisma";
import { montarDemonstrativo } from "../../../services/financeiro/demonstrativoService";
import { CoreIaReportService } from "../../../services/ia/coreIaReportService";

const service = new CoreIaReportService(prisma, montarDemonstrativo);
const read =
  (level: number, action: (contaId: number, args: unknown) => Promise<any>) =>
  async (args: unknown, request: CustomData) => {
    if (!(await hasPermission(request, level)))
      return { error: "Você não tem permissão para este relatório." };
    return action(request.contaId, args);
  };
export const systemFunctionsRelatoriosIA = {
  consultarPendenciasFinanceiras: read(3, (id, args) =>
    service.pendencias(id, args),
  ),
  gerarRelatorioProdutosPdf: read(3, (id, args) => service.produtos(id, args)),
  gerarRelatorioVendasPdf: read(2, (id, args) => service.vendas(id, args)),
  gerarRelatorioFinanceiroPdf: read(3, (id, args) =>
    service.financeiro(id, args),
  ),
  getCapacidadesCoreIa: async () => ({
    consultas: [
      "Clientes, produtos, serviços e estoque",
      "Vendas e ordens de serviço",
      "Panorama do negócio e DRE",
      "Pendências financeiras pelo vencimento e período",
    ],
    pdfNoChat: [
      "Catálogo, estoque baixo ou produtos vendidos",
      "Vendas por período/status/cliente",
      "Lançamentos financeiros, pendências por vencimento ou DRE em caixa/competência",
    ],
    cadastrosComRevisao: [
      "Cliente",
      "Produto",
      "Serviço do catálogo",
      "Venda de produtos/serviços",
      "Receita ou despesa em conta operacional",
      "Reposição de estoque",
    ],
    funcionamento:
      "Interpreta o pedido atual e referências recentes, permite mudar de assunto e gera arquivos PDF anexados ao chat. Escritas exigem revisão e confirmação pelo botão.",
    limites:
      "Não altera/exclui registros existentes, não liquida contas bancárias, não envia e-mail/WhatsApp e não cadastra OS, contratos ou recursos de outros módulos por estas ferramentas. Para essas operações, orienta a tela correta. Dados dependem das permissões do usuário.",
  }),
};
const common: Record<string, Schema> = {
  inicio: {
    type: SchemaType.STRING,
    description:
      "Data inicial AAAA-MM-DD; use o período do pedido ou contexto recente. Padrão: início do mês atual.",
  },
  fim: {
    type: SchemaType.STRING,
    description: "Data final AAAA-MM-DD. Padrão: fim do mês.",
  },
  busca: {
    type: SchemaType.STRING,
    description:
      "Filtro de nome, descrição, código ou cliente, conforme o relatório (opcional).",
  },
};
export const toolsRelatorios: FunctionDeclaration[] = [
  {
    name: "getCapacidadesCoreIa",
    description:
      "Explica as capacidades reais, exemplos de consultas, cadastros disponíveis e PDFs suportados pelo Core IA. Use quando perguntarem o que consegue fazer.",
  },
  {
    name: "consultarPendenciasFinanceiras",
    description:
      "Consulta contas a pagar/receber pendentes pelo VENCIMENTO no período, inclusive parcelas de lançamentos antigos que vencem neste mês. Totais e atrasos já calculados. Exclui ignorados e controles internos de caixinhas/cartões. Padrão: mês atual. Não usa data de criação nem presume que o usuário deseja cadastrar uma despesa.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        ...common,
        tipo: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["TODOS", "RECEITA", "DESPESA"],
          description:
            "RECEITA para a receber, DESPESA para a pagar; TODOS por padrão.",
        },
      },
    },
  },
  {
    name: "gerarRelatorioProdutosPdf",
    description:
      "Gera um arquivo PDF REAL anexado ao próprio chat. Produtos: catálogo/estoque ATUAL, estoque baixo ou itens vendidos no período. Não invente link nem diga que precisa abrir outra tela. Os arquivos são retornados pelo servidor e não precisam de confirmação de cadastro.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        ...common,
        visao: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["CATALOGO", "ESTOQUE_BAIXO", "VENDIDOS"],
          description:
            "CATALOGO por padrão. VENDIDOS usa o período. CATALOGO/ESTOQUE_BAIXO são a posição atual, não um estoque histórico.",
        },
        status: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["ATIVO", "INATIVO", "TODOS"],
          description: "Filtro do catálogo. Padrão ATIVO.",
        },
      },
    },
  },
  {
    name: "gerarRelatorioVendasPdf",
    description:
      "Gera e anexa ao chat um PDF de vendas por período, situação e busca por cliente/número. EFETIVADAS inclui FATURADO e FINALIZADO. Os totais são de vendas, não de recebimentos. Use esta ferramenta quando pedirem relatório/exportação de vendas, sem criar venda.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        ...common,
        situacao: {
          type: SchemaType.STRING,
          format: "enum",
          enum: [
            "EFETIVADAS",
            "TODAS",
            "ORCAMENTO",
            "FATURADO",
            "ANDAMENTO",
            "FINALIZADO",
            "PENDENTE",
            "CANCELADO",
          ],
          description: "Padrão EFETIVADAS; use TODAS apenas quando solicitado.",
        },
      },
    },
  },
  {
    name: "gerarRelatorioFinanceiroPdf",
    description:
      "Gera e anexa ao chat um PDF dos lançamentos/parcelas em contas operacionais pelo VENCIMENTO, no período solicitado. Para pendências, contas a pagar ou a receber, use situacao PENDENTES e o tipo correspondente. Para lançamentos COMPETENCIA usa vencimento/valores previstos; CAIXA usa pagamentos/valores efetivados. Não é saldo bancário. Para DRE use visao DRE e regime CAIXA ou COMPETENCIA, sem busca/tipo/situação; reutiliza os critérios do Demonstrativo do sistema. Não cria lançamento.",
    parameters: {
      type: SchemaType.OBJECT,
      properties: {
        ...common,
        visao: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["LANCAMENTOS", "DRE"],
          description:
            "LANCAMENTOS por padrão; DRE para demonstrativo/resultado por categoria.",
        },
        regime: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["COMPETENCIA", "CAIXA"],
          description:
            "COMPETENCIA por vencimento/valor previsto (padrão); CAIXA por data de pagamento/valor efetivado. Pendências usam competência.",
        },
        tipo: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["TODOS", "RECEITA", "DESPESA"],
        },
        situacao: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["TODOS", "PENDENTES", "PAGOS"],
          description:
            "TODOS por padrão. PENDENTES para pendências/contas em aberto. PAGOS para parcelas com pagamento registrado.",
        },
      },
    },
  },
];
