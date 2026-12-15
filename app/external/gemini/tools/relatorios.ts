import {
  SchemaType,
  type Schema,
  type FunctionDeclaration,
} from "@google/generative-ai";
import type { CustomData } from "../../../helpers/getCustomRequest";
import { hasPermission } from "../../../helpers/userPermission";
import { prisma } from "../../../utils/prisma";
import { exportarDrePdfModelo1, exportarDrePdfModelo2 } from "../../../controllers/financeiro/relatorios";
import { createDrePdfBufferRenderer } from "../../../services/financeiro/drePdfExport";
import { CoreIaReportService } from "../../../services/ia/coreIaReportService";

import { CORE_IA_CAPABILITIES, coreIaCapabilitiesFor } from "../../../services/ia/coreIaCapabilities";
import { coreIaAccess } from "../../../services/ia/coreIaAccess";

const service = new CoreIaReportService(prisma, createDrePdfBufferRenderer({
  1: exportarDrePdfModelo1,
  2: exportarDrePdfModelo2,
}));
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
  getCapacidadesCoreIa: async (_args: unknown, request: CustomData) => {
    const access = await coreIaAccess.allowed(request, CORE_IA_CAPABILITIES.map(c => c.name));
    return {
      capacidades: coreIaCapabilitiesFor(access),
      funcionamento: "Especialistas por domínio compartilham a conversa. Seleções usam SelectAjax; escritas exigem revisão e confirmação pelo botão.",
      limites: "Operações ausentes deste catálogo não são executadas pelo chat. Cadastro de serviço não cria OS. Venda finalizada não equivale a receber o pagamento. Não envia mensagens externas nem movimenta bancos.",
    };
  },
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
      "Gera e anexa ao chat um PDF dos lançamentos/parcelas em contas operacionais pelo VENCIMENTO, no período solicitado. Para pendências, contas a pagar ou a receber, use situacao PENDENTES e o tipo correspondente. Para lançamentos COMPETENCIA usa vencimento/valores previstos; CAIXA usa pagamentos/valores efetivados. Não é saldo bancário. Para DRE use visao DRE e modelo 1 ou 2 (padrão 1): entrega exatamente os modelos DRE 01/02 da tela financeira e API, pelo vencimento/valor das parcelas, regime COMPETENCIA, sem busca/tipo/situação. Não cria lançamento.",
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
            "COMPETENCIA por vencimento/valor previsto (padrão); CAIXA apenas para relatório de lançamentos por data de pagamento/valor efetivado. Pendências e PDFs DRE 01/02 usam competência.",
        },
        modelo: {
          type: SchemaType.STRING,
          format: "enum",
          enum: ["1", "2"],
          description: "Modelo padrão do PDF DRE: 1 (DRE 01, padrão) ou 2 (DRE 02). Use o solicitado pelo usuário. Sem período, mês vigente em Brasília.",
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
