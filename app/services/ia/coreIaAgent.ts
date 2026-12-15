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
import { CoreIaChoiceRequired, coreIaReadChoice, type CoreIaChoiceSpec } from "./coreIaChoiceSpec";
import { claimsCoreIaWriteResult, coreIaWriteClarification, CORE_IA_NO_WRITE_REVIEW } from "./coreIaWriteResponse";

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
  authorizeTool?(request: CustomData, name: string, args?: unknown): Promise<void>;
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
  writeTool?: WriteToolName;
  draft?(): Record<string, any>;
  choose?(spec: CoreIaChoiceSpec): Promise<any>;
  shouldChoose?(spec: CoreIaChoiceSpec): boolean;
};
// Only this orchestrator consumes model calls. Writes are proposals, never executions.
export async function runCoreIaAgent(
  message: string | Part[],
  request: CustomData,
  deps: AgentDependencies,
) {
  const initialHistory = textOnlyHistory(await deps.chat.getHistory());
  const userParts = typeof message === "string" ? [{ text: message }] : message.filter(part => part.text);
  // Só a resposta efetivamente entregue volta para o cliente. Rascunhos e
  // alegações descartadas durante a recuperação não contaminam a conversa.
  const replyHistory = (reply: string) => textOnlyHistory([
    ...initialHistory,
    { role: "user", parts: userParts },
    { role: "model", parts: [{ text: reply }] },
  ]);
  const textReply = (reply: string) => ({ reply, pendingActions: [] as ActionPreview[], history: replyHistory(reply) });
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
  let repairedEmptyReply = false;
  let verifiedProductSearch: { produtos: any[]; buscaIncompleta?: boolean } | undefined;
  let repairedProductSearch = false;
  let reportAttempted = false;
  let reportError = "";
  let writeError = "";
  let consultedRecords = false;
  const expectsWrite = deps.readOnly === false || Boolean(deps.writeTool);
  async function reportReply() {
    const partial = expectedReports.some((name) => !generatedReports.has(name));
    const reply = `${attachments.length === 1 ? "Relatório gerado. O PDF está anexado abaixo para baixar." : "Relatórios gerados. Os PDFs estão anexados abaixo para baixar."}${partial ? ` Alguns relatórios não foram gerados. ${reportError || "Peça os relatórios restantes novamente."}` : ""}`;
    return {
      reply,
      attachments,
      pendingActions: [],
      history: replyHistory(reply),
    };
  }
  for (let round = 0; round < 8; round++) {
    const calls = result.response.functionCalls();
    if (!calls?.length) {
      const text = result.response.text().trim();
      if (attachments.length) return reportReply();
      const claimsMissingProduct = /n[aã]o (?:encontrei|encontramos|localizei|achei|existe|h[aá])[^.!?\n]{0,100}produt|produt[^.!?\n]{0,100}(?:n[aã]o (?:foi |est[aá] )?(?:encontrad|localizad|cadastrad)|inexistente)/i.test(text);
      if (deps.readOnly && !proposals.length && claimsMissingProduct && !verifiedProductSearch && deps.knownTools.has("getProdutosSistema")) {
        if (!repairedProductSearch) {
          repairedProductSearch = true;
          result = await deps.chat.sendMessage(
            "Antes de afirmar que um produto não existe, consulte getProdutosSistema com o nome ou código solicitado na mensagem atual. Não trate estoque zero como inexistência e não sugira outro cadastro sem verificar o catálogo.",
            "getProdutosSistema",
          );
          continue;
        }
        return textReply("Não foi possível confirmar esse produto no catálogo. Tente novamente informando o nome ou código.");
      }
      // Resultados reais prevalecem quando o modelo omite ou contradiz a consulta.
      if (deps.readOnly && verifiedProductSearch && (!text || claimsMissingProduct) &&
        (verifiedProductSearch.produtos.length || verifiedProductSearch.buscaIncompleta)) {
        const rows = verifiedProductSearch.produtos.slice(0, 5).map(product => {
          const price = Number(product.preco);
          return `${product.nome}${product.nomeVariante && product.nomeVariante !== "Padrão" ? ` / ${product.nomeVariante}` : ""}${product.codigo ? ` (${product.codigo})` : ""} — ${Number.isFinite(price) ? price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" }) : "Preço não informado"}. Estoque: ${product.estoque}.`;
        });
        const reply = [
          ...rows,
          verifiedProductSearch.buscaIncompleta ? "Há mais resultados. Informe nome, variante ou código mais específico para refinar a busca."
            : verifiedProductSearch.produtos.length > 1 ? "Qual desses produtos deseja consultar?" : "",
        ].filter(Boolean).join("\n");
        return textReply(reply);
      }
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
          return textReply(reportError
              ? `Não foi possível gerar o PDF: ${reportError}`
              : "Não foi possível gerar o PDF. Nenhum arquivo foi anexado. Tente novamente ou refine os filtros.");
      }
      // A model may imitate an earlier server preview instead of calling a tool.
      // Repair once; never present that prose as an actionable/successful write.
      const invalidWriteReply = claimsCoreIaWriteResult(text, deps.readOnly === true && consultedRecords) || /revis[aã]o pendente/i.test(text);
      const clarification = deps.writeTool ? coreIaWriteClarification(deps.writeTool, text, deps.draft?.()) : undefined;
      if (!proposals.length && (invalidWriteReply || (expectsWrite && !clarification && !writeError))) {
        if (!repairedPreview && deps.readOnly !== true) {
          repairedPreview = true;
          result = await deps.chat.sendMessage(
            "Nenhuma operação foi executada e nenhuma ferramenta preparou uma revisão para este pedido. Chame a ferramenta da operação solicitada com os dados já informados para preparar a revisão. Se faltar um dado essencial, pergunte apenas por esse dado. Não reproduza revisões anteriores nem afirme que houve gravação, pagamento ou conclusão: somente o botão Confirmar pode executar.",
            deps.writeTool ?? true,
          );
          continue;
        }
        return {
          reply: CORE_IA_NO_WRITE_REVIEW,
          pendingActions: [],
          history: replyHistory(CORE_IA_NO_WRITE_REVIEW),
        };
      }
      if (expectsWrite && !proposals.length) {
        const reply = clarification ?? (writeError ? `Não foi possível preparar a revisão: ${writeError} Nenhum registro foi gravado.` : CORE_IA_NO_WRITE_REVIEW);
        return { reply, pendingActions: [], history: replyHistory(reply) };
      }
      // O provedor pode terminar sem texto mesmo após uma consulta válida.
      // Peça uma síntese uma única vez, reaproveitando os resultados já obtidos.
      if (!text && !proposals.length && !repairedEmptyReply) {
        repairedEmptyReply = true;
        result = await deps.chat.sendMessage(
          "A resposta anterior veio vazia. Responda ao pedido atual usando os resultados das ferramentas já consultadas, sem repetir chamadas nem inventar dados. Se um produto foi encontrado, informe o nome, preço e estoque retornados; estoque zero não significa inexistência. Se faltarem dados, faça uma pergunta objetiva.",
        );
        continue;
      }
      const reply = proposals.length
          ? "Revise os dados abaixo. O cadastro será realizado ao confirmar."
          : text ||
            "Não consegui concluir a resposta. Tente reformular o pedido.";
      return {
        reply,
        pendingActions: proposals,
        history: replyHistory(reply),
      };
    }
    if (calls.length > 12)
      return textReply("Há muitas operações no mesmo pedido. Divida em partes menores.");
    const responses: Part[] = [];
    let choiceReply: any;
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
        await deps.authorizeTool?.(request, call.name, call.args);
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
          if (deps.writeTool && call.name !== deps.writeTool)
            throw new Error("Prepare somente a operação solicitada pelo usuário, preservando os campos informados na conversa.");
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
          if (response && !response.error && !response.response?.error) consultedRecords = true;
          const spec = coreIaReadChoice(call.name, call.args);
          if (deps.choose && spec && deps.shouldChoose?.(spec) !== false && !response?.error && !response?.response?.error) {
            choiceReply = await deps.choose(spec);
            break;
          }
          if (call.name === "getProdutosSistema" && Array.isArray(response?.produtos))
            verifiedProductSearch = response;
          else if (call.name === "getProdutoReposicao" && Array.isArray(response?.response))
            verifiedProductSearch = { produtos: response.response, buscaIncompleta: response.buscaIncompleta };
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
        if (deps.choose && error instanceof CoreIaChoiceRequired) {
          choiceReply = await deps.choose(error.spec);
          break;
        }
        response = {
          error:
            error?.name === "ZodError"
              ? "Dados inválidos ou incompletos. Confira os campos obrigatórios e os valores antes de preparar o cadastro."
              : /Prisma|Database/i.test(error?.name || "")
                ? "Não foi possível consultar os dados. Tente novamente."
                : error?.message || "Falha na operação.",
        };
        if (isWriteTool(call.name)) writeError = response.error;
      }
      if (CORE_IA_PDF_TOOLS.has(call.name) && response?.error)
        reportError = String(response.error).slice(0, 300);
      responses.push({ functionResponse: { name: call.name, response } });
    }
    if (choiceReply) return choiceReply;
    // A preview is terminal: no additional model round can hide it or fail after it was stored.
    if (proposals.length)
      return {
        reply:
          "Revise os dados abaixo. O cadastro será realizado ao confirmar.",
        pendingActions: proposals,
        attachments,
        history: replyHistory(`Revisão pendente, sem gravação: ${proposals[0].title}. ${proposals[0].fields.map((field) => `${field.label}: ${field.value}`).join("; ")}`),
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
    history: replyHistory("A consulta atingiu o limite de etapas. Divida o pedido em partes."),
  };
}
