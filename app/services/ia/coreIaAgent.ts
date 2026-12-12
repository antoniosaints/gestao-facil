import {
  CORE_IA_PDF_TOOLS,
  coreIaReportAttachment,
} from "./coreIaReportsPolicy";
import type { CoreIaReportAttachment } from "./coreIaReportPdf";
import type { Content, Part } from "@google/generative-ai";
import type { CustomData } from "../../helpers/getCustomRequest";
import type {
  ActionPreview,
  CoreIaActions,
  PreparedAction,
} from "./coreIaActions";
import {
  isWriteTool,
  requiredToolPermission,
  type WriteToolName,
} from "./coreIaToolPolicy";
import { textOnlyHistory } from "./coreIaProtocol";

type ModelReply = {
  response: {
    functionCalls(): { name: string; args: any }[] | undefined;
    text(): string;
  };
};
export type AgentDependencies = {
  chat: {
    sendMessage(
      message: string | Part[],
      requireTool?: boolean | string,
    ): Promise<ModelReply>;
    getHistory(): Promise<Content[]>;
  };
  actions: CoreIaActions;
  authorize(request: CustomData, level: number): Promise<boolean>;
  prepare(
    name: WriteToolName,
    args: unknown,
    request: CustomData,
  ): Promise<PreparedAction>;
  read(name: string, args: unknown, request: CustomData): Promise<any>;
  knownTools: Set<string>;
  requiredReadTool?: string;
  requiredReadTools?: string[];
  initialReadTool?: string;
  readOnly?: boolean;
};
// Only this orchestrator consumes model calls. Writes are proposals, never executions.
export async function runCoreIaAgent(
  message: string | Part[],
  request: CustomData,
  deps: AgentDependencies,
) {
  let result = await deps.chat.sendMessage(
    message,
    deps.requiredReadTools?.length && deps.requiredReadTools.length > 1
      ? deps.requiredReadTools[0]
      : Boolean(deps.initialReadTool ?? deps.requiredReadTool),
  );
  const attachments: CoreIaReportAttachment[] = [];
  const attemptedReports = new Set<string>();
  const generatedReports = new Set<string>();
  const expectedReports =
    deps.requiredReadTools ??
    (deps.requiredReadTool ? [deps.requiredReadTool] : []);
  const proposals: ActionPreview[] = [];
  const seen = new Set<string>();
  let count = 0;
  let repairedPreview = false;
  let repairedReport = false;
  let reportAttempted = false;
  let reportError = "";
  async function reportReply() {
    const partial = expectedReports.some((name) => !generatedReports.has(name));
    return {
      reply: `${attachments.length === 1 ? "Relatório gerado. O PDF está anexado abaixo para baixar." : "Relatórios gerados. Os PDFs estão anexados abaixo para baixar."}${partial ? ` Alguns relatórios não foram gerados. ${reportError || "Peça os relatórios restantes novamente."}` : ""}`,
      attachments,
      pendingActions: [],
      history: textOnlyHistory([
        ...(await deps.chat.getHistory()),
        {
          role: "model",
          parts: [
            {
              text: `Relatórios gerados: ${attachments.map((a) => a.title).join(", ")}. Os arquivos foram anexados ao chat.${partial ? " Nem todos os relatórios solicitados foram gerados." : ""}`,
            },
          ],
        },
      ]),
    };
  }
  for (let round = 0; round < 8; round++) {
    const calls = result.response.functionCalls();
    if (!calls?.length) {
      const text = result.response.text().trim();
      if (attachments.length) return reportReply();
      if (deps.requiredReadTool && !attachments.length) {
        if (!reportAttempted && !repairedReport && !/[?]/.test(text)) {
          repairedReport = true;
          result = await deps.chat.sendMessage(
            "Nenhum arquivo foi gerado. Use a ferramenta de relatório para gerar e anexar o PDF real; não invente links nem afirme que já enviou um arquivo.",
            true,
          );
          continue;
        }
        if (
          /anexei|anexad|pdf.*(?:gerado|pronto)|(?:gerado|pronto).*pdf|baixe|arquivo.*(?:gerado|pronto)|https?:\/\//i.test(
            text,
          ) ||
          (!reportAttempted && repairedReport)
        )
          return {
            reply: reportError
              ? `Não foi possível gerar o PDF: ${reportError}`
              : "Não foi possível gerar o PDF. Nenhum arquivo foi anexado. Tente novamente ou refine os filtros.",
            pendingActions: [],
            history: textOnlyHistory(await deps.chat.getHistory()),
          };
      }
      // A model may imitate an earlier server preview instead of calling a tool.
      // Repair once; never present that prose as an actionable/successful write.
      if (
        !proposals.length &&
        /revis[aã]o pendente|cadastro conclu[ií]do|cadastrad[oa] com sucesso/i.test(
          text,
        )
      ) {
        if (!repairedPreview) {
          repairedPreview = true;
          result = await deps.chat.sendMessage(
            "Nenhuma ferramenta preparou uma revisão para este pedido. Chame a ferramenta de cadastro com os dados informados para preparar a revisão. Não reproduza revisões anteriores nem afirme que houve gravação.",
            true,
          );
          continue;
        }
        return {
          reply:
            "Não foi possível preparar a revisão deste cadastro. Nenhum registro foi gravado. Reenvie o pedido com os dados que deseja cadastrar.",
          pendingActions: [],
          history: textOnlyHistory(await deps.chat.getHistory()),
        };
      }
      return {
        reply: proposals.length
          ? "Revise os dados abaixo. O cadastro será realizado ao confirmar."
          : text ||
            "Não consegui concluir a resposta. Tente reformular o pedido.",
        pendingActions: proposals,
        history: textOnlyHistory(await deps.chat.getHistory()),
      };
    }
    if (calls.length > 12)
      return {
        reply: "Há muitas operações no mesmo pedido. Divida em partes menores.",
        pendingActions: [],
        history: textOnlyHistory(await deps.chat.getHistory()),
      };
    const responses: Part[] = [];
    for (const call of calls) {
      let response: any;
      if (CORE_IA_PDF_TOOLS.has(call.name)) {
        reportAttempted = true;
        attemptedReports.add(call.name);
      }
      const signature = JSON.stringify([call.name, call.args]);
      try {
        if (++count > 20)
          throw new Error(
            "Limite de consultas atingido. Divida o pedido em partes.",
          );
        if (!deps.knownTools.has(call.name))
          throw new Error("Ferramenta não disponível.");
        if (!(await deps.authorize(request, requiredToolPermission(call.name))))
          throw new Error("Você não tem permissão para esta operação.");
        if (seen.has(signature))
          throw new Error(
            "Esta chamada já foi realizada. Use o resultado anterior ou peça esclarecimento.",
          );
        seen.add(signature);
        if (isWriteTool(call.name)) {
          if (deps.readOnly)
            throw new Error(
              "O pedido atual é uma consulta, análise, autoajuda ou relatório. Não prepare um cadastro a partir do contexto anterior. Responda ao assunto atual.",
            );
          if (proposals.length)
            throw new Error(
              "Já há uma operação para revisão. Aguarde a confirmação antes de preparar outra.",
            );
          const prepared = await deps.prepare(call.name, call.args, request);
          const preview = await deps.actions.propose(prepared, request);
          proposals.push(preview);
          response = {
            status: "aguardando_confirmacao",
            mensagem:
              "Nenhum cadastro foi realizado. A interface exibirá a revisão com botão Confirmar. Não peça confirmação em texto.",
            resumo: preview.fields,
          };
        } else {
          if (/^(create|update|delete|save|remove)/i.test(call.name))
            throw new Error("Escrita sem revisão não permitida.");
          if (
            expectedReports.length &&
            CORE_IA_PDF_TOOLS.has(call.name) &&
            !expectedReports.includes(call.name)
          )
            throw new Error(
              "Gere o relatório do módulo solicitado no pedido atual, sem repetir o assunto anterior.",
            );
          if (CORE_IA_PDF_TOOLS.has(call.name) && attachments.length >= 3)
            throw new Error(
              "Gere até três relatórios por mensagem. Divida o pedido em partes.",
            );
          response = await deps.read(call.name, call.args, request);
          if (!CORE_IA_PDF_TOOLS.has(call.name) && response?.attachment)
            throw new Error("Esta ferramenta não pode anexar arquivos.");
          if (CORE_IA_PDF_TOOLS.has(call.name) && response?.attachment) {
            const attachment = coreIaReportAttachment(response.attachment);
            attachments.push(attachment);
            generatedReports.add(call.name);
            // O binário pertence à resposta HTTP, nunca ao prompt/histórico do modelo.
            response = {
              documentoGerado: {
                nome: attachment.name,
                tamanho: attachment.size,
                titulo: attachment.title,
              },
              resumo: response.resumo,
            };
          }
        }
      } catch (error: any) {
        response = {
          error:
            error?.name === "ZodError"
              ? "Dados inválidos ou incompletos. Confira os campos obrigatórios e os valores antes de preparar o cadastro."
              : /Prisma|Database/i.test(error?.name || "")
                ? "Não foi possível consultar os dados. Tente novamente."
                : error?.message || "Falha na operação.",
        };
      }
      if (CORE_IA_PDF_TOOLS.has(call.name) && response?.error)
        reportError = String(response.error).slice(0, 300);
      responses.push({ functionResponse: { name: call.name, response } });
    }
    // A preview is terminal: no additional model round can hide it or fail after it was stored.
    if (proposals.length)
      return {
        reply:
          "Revise os dados abaixo. O cadastro será realizado ao confirmar.",
        pendingActions: proposals,
        attachments,
        history: textOnlyHistory([
          ...(await deps.chat.getHistory()),
          {
            role: "model",
            parts: [
              {
                text: `Revisão pendente, sem gravação: ${proposals[0].title}. ${proposals[0].fields.map((field) => `${field.label}: ${field.value}`).join("; ")}`,
              },
            ],
          },
        ]),
      };
    if (attachments.length) {
      const missing = expectedReports.find(
        (name) => !attemptedReports.has(name),
      );
      if (missing) {
        result = await deps.chat.sendMessage(responses, missing);
        continue;
      }
      return reportReply();
    }
    result = await deps.chat.sendMessage(responses);
  }
  if (attachments.length) return reportReply();
  return {
    reply: "A consulta atingiu o limite de etapas. Divida o pedido em partes.",
    pendingActions: proposals,
    history: textOnlyHistory(await deps.chat.getHistory()),
  };
}
