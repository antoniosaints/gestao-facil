import { identifyCoreIaIntent } from "./coreIaIntent";
import { coreIaTaskOpen, type CoreIaConversation } from "./coreIaTasks";

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
const question =
  "Você quer registrar uma venda de produto/serviço ou apenas um lançamento financeiro de receita/despesa? Responda “venda” ou “financeiro”. Vou manter o valor e a conta que você já informou. Nada será gravado sem a revisão e o botão Confirmar.";
export const coreIaHasMoney = (text: string) =>
  /(?:r\$\s*\d|\d[\d.,]*\s*rea(?:l|is)\b)/i.test(text);
export const coreIaFinancialAmount = (prompt: string) => {
  const text = normalize(prompt);
  const intent = identifyCoreIaIntent(prompt);
  return (
    intent.mode === "cadastro" &&
    intent.entity === "lançamento financeiro" &&
    coreIaHasMoney(text) &&
    /\b(receitas?|despesas?|entradas?|saidas?)\b/.test(text)
  );
};

// Resolve the operation before a generic amount can be consumed by another task.
export function clarifyCoreIaOperation(
  prompt: string,
  state: CoreIaConversation,
) {
  const text = normalize(prompt);
  const intent = identifyCoreIaIntent(prompt);
  const pending = state.operationQuestion;
  const active = state.tasks.find(
    (task) => task.id === state.activeTaskId && coreIaTaskOpen(task),
  );
  const query =
    intent.mode !== "cadastro" &&
    /\?|\b(qual|quais|como|onde|quando|mostre|liste|consulte|busque|pesquise|saldo|relatorio|resumo)\b/.test(
      text,
    );
  if (pending) {
    const finance =
      !query &&
      ((intent.mode === "consulta" &&
        intent.entity === "lançamento financeiro" &&
        text.length <= 180) ||
        /^(?:(?:e|quero|apenas|so)\s+)*(?:(?:um|uma)\s+)?(?:lancamento\s+)?financeir[oa][.!]*$/.test(
          text,
        ) ||
        coreIaFinancialAmount(prompt) ||
        /^(?:receita|despesa|entrada|saida)[.!]*$/.test(text));
    const sale =
      /^(?:(?:e|quero|registrar|uma|um)\s+)*venda(?: de (?:produto|servico))?[.!]*$/.test(
        text,
      );
    if (finance || sale) {
      delete state.operationQuestion;
      const previous = state.tasks.find(
        (task) =>
          task.id === pending.taskId &&
          task.domain === "vendas" &&
          coreIaTaskOpen(task),
      );
      return {
        prompt: `${pending.prompt}\n${prompt}`,
        domain: finance ? ("financeiro" as const) : ("vendas" as const),
        task: sale ? previous : undefined,
      };
    }
    if (
      /^(?:cancelar|cancele|esqueca)(?: (?:isso|esse pedido|o pedido))?[.!]*$/.test(
        text,
      )
    ) {
      delete state.operationQuestion;
      return {
        prompt,
        reply:
          "Pedido descartado. As outras tarefas foram preservadas e nenhum registro foi gravado.",
      };
    }
    // A new subject supersedes this question; vague replies must not revive a sale.
    if (
      query ||
      intent.entity !== "contexto da conversa" ||
      intent.mode !== "consulta"
    )
      delete state.operationQuestion;
    else return { prompt, reply: question };
  }
  const genericAction =
    /\b(lance|lanca|lancar|registre|registra|registrar|adicione|adiciona|adicionar)\b/.test(
      text,
    );
  const unqualified =
    intent.entity === "contexto da conversa" ||
    (intent.entity === "lançamento financeiro" &&
      !/\b(financeir[oa]|receita|despesa|entrada|saida)\b/.test(text));
  const saleAwaitingItem =
    active?.domain === "vendas" &&
    active.status !== "review" &&
    active.awaiting.some((field) => ["itens", "produto"].includes(field));
  if (
    !query &&
    coreIaHasMoney(text) &&
    unqualified &&
    (genericAction || saleAwaitingItem)
  ) {
    state.operationQuestion = { prompt, taskId: active?.id };
    state.activeTaskId = undefined;
    return { prompt, reply: question };
  }
  return { prompt };
}
