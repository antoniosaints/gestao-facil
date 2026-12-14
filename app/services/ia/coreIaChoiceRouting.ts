import type { Content } from "@google/generative-ai";
import type { CoreIaChoiceSpec } from "./coreIaChoiceSpec";
import type { resolveCoreIaContext } from "./coreIaIntent";
const normalized = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
export function bareCoreIaSearch(prompt: string) {
  const text = normalized(prompt);
  return (
    text.length >= 3 &&
    text.length <= 120 &&
    text.split(/\s+/).length <= 6 &&
    /[a-z]/.test(text) &&
    !/^(?:busque|buscar|pesquise|pesquisar|procure|procurar|consulte|consultar|liste|listar|mostre|mostrar)\b/.test(
      text,
    ) &&
    !/[?!\n]/.test(text) &&
    !/^(?:tudo bem|e ai|beleza|valeu)[.!]*$/.test(text) &&
    !/\b(oi|ola|bom dia|boa tarde|boa noite|obrigad[oa]|sim|nao|ok|certo|cancele|cancelar|confirmar|esqueca|quero|preciso|posso|como|qual|quais|quanto|quantos|quando|onde|por que|ajuda|vendas|saldo|resumo|relatorio|pdf|estoque atual|cadastre|cadastrar|registrar|criar|repor|reponha|entrada)\b/.test(
      text,
    )
  );
}
export function coreIaChoiceForPrompt(
  prompt: string,
  context: ReturnType<typeof resolveCoreIaContext>,
  history: Content[],
): CoreIaChoiceSpec | undefined {
  if (
    context.mode === "cadastro" &&
    context.writeTool === "createReposicaoEstoqueProduto"
  ) {
    const quantity = (value: string) => {
      const raw = normalized(value);
      const match =
        raw.match(/^(?:sim[, ]*)?(-?\d+(?:[.,]\d{1,3})?)(?:\s*unidades?)?$/) ??
        raw.match(
          /(?:^|\s)(-?\d+(?:[.,]\d{1,3})?)\s*(?:unidades?|un|pecas?)\b/,
        ) ??
        raw.match(/\bquantidade\s*(?:de|:)?\s*(-?\d+(?:[.,]\d{1,3})?)\b/);
      return match ? Number(match[1].replace(",", ".")) : undefined;
    };
    const turns = [
      ...history
        .filter((h) => h.role === "user")
        .map((h) => h.parts.map((p) => p.text ?? "").join(" "))
        .slice(-6),
      prompt,
    ];
    const operationTurns = context.continuingWrite ? turns : [prompt];
    const quantidade = [...operationTurns]
      .reverse()
      .map(quantity)
      .find((v) => v !== undefined);
    let query = prompt
      .replace(
        /\b(?:custo|valor)(?: unit[aá]rio)?\s*[:=]?\s*(?:R\$\s*)?[\d.,]+.*$/i,
        "",
      )
      .replace(/\b(?:nota(?: fiscal)?|nf)\b.*$/i, "")
      .replace(
        /\b(?:quero|preciso|gostaria de|por favor|dar entrada|no estoque|nesse produto|neste produto|repor|reponha|reabastecer|estoque|produto|produtos)\b/gi,
        " ",
      )
      .replace(/\b\d+(?:[.,]\d{1,3})?\s*(?:unidades?|un|pe[cç]as?)\b/gi, " ")
      .replace(/\b(?:do|de|da|no|na|o|a|em|para)\b/gi, " ")
      .trim()
      .replace(/\s+/g, " ");
    if (!bareCoreIaSearch(query))
      query = [...turns].reverse().find((t) => bareCoreIaSearch(t)) ?? "";
    const value = operationTurns
      .join("\n")
      .match(
        /\b(?:custo(?: unit[aá]rio)?|valor unit[aá]rio)\s*[:=]?\s*(?:R\$\s*)?(\d+(?:[.,]\d{1,2})?)/i,
      );
    const nota = operationTurns
      .join("\n")
      .match(/\b(?:nota(?: fiscal)?|nf)\s*[:#]?\s*([\d][\w./-]*)/i);
    return {
      kind: "produto",
      query,
      action: {
        name: "createReposicaoEstoqueProduto",
        field: "produto",
        args: {
          ...(quantidade !== undefined ? { quantidade } : {}),
          ...(value ? { valor: Number(value[1].replace(",", ".")) } : {}),
          ...(nota ? { nota: nota[1] } : {}),
        },
      },
    };
  }
  if (context.mode !== "consulta") return;
  if (
    bareCoreIaSearch(prompt) &&
    ["contexto da conversa", "produto", "cliente", "serviço"].includes(
      context.entity,
    )
  )
    return {
      kind:
        context.entity === "cliente"
          ? "cliente"
          : context.entity === "serviço"
            ? "servico"
            : "produto",
      query: prompt.trim(),
    };
  if (
    ["produto", "cliente", "serviço"].includes(context.entity) &&
    /^(?:busque|buscar|pesquise|procur[ae]|consulte|liste|mostre)\b/i.test(
      prompt.trim(),
    )
  )
    return {
      kind:
        context.entity === "cliente"
          ? "cliente"
          : context.entity === "serviço"
            ? "servico"
            : "produto",
      query: prompt
        .replace(
          /^(?:busque|buscar|pesquise|procur[ae]|consulte|liste|mostre)\s*(?:(?:todos|todas) (?:os|as) |o |os |a |as |um |uma )?(?:(?:produtos?|clientes?|servi[cç]os?)\s*)?/i,
          "",
        )
        .trim()
        .replace(/^(?:cadastrad[oa]s?|dispon[ií]veis|do sistema)[.!]*$/i, ""),
    };
}
