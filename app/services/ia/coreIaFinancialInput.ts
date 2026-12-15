// Only explicit user facts; account names are still resolved to scoped records
// by the existing SelectAjax/review flow before confirmation can execute.
export function coreIaFinancialInput(prompt: string) {
  const fields: {
    valor?: number;
    contaFinanceira?: string;
    tipo?: "RECEITA" | "DESPESA";
  } = {};
  const money =
    /(?:R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?!\d|[.,]\d)|\b(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*rea(?:l|is)\b)/gi;
  const amounts = [...prompt.matchAll(money)].map((match) => {
    const value = match[1] ?? match[2];
    return Number(
      value.includes(",")
        ? value.replace(/\./g, "").replace(",", ".")
        : /^\d{1,3}(?:\.\d{3})+$/.test(value)
          ? value.replace(/\./g, "")
          : value,
    );
  });
  if (new Set(amounts).size === 1) fields.valor = amounts[0];
  const account = prompt.match(
    /\b(?:na|no|conta(?:\s+financeira)?)\s+(?:conta\s+)?(.+?)(?=[,;\n.!?]|\s+(?:com|categoria|pagamento|hoje|ontem|amanh[ãa])\b|$)/i,
  );
  if (account) fields.contaFinanceira = account[1].trim();
  const normalized = prompt
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  const income = /\b(receitas?|entradas?)\b/.test(normalized);
  const expense = /\b(despesas?|saidas?)\b/.test(normalized);
  if (income !== expense) fields.tipo = income ? "RECEITA" : "DESPESA";
  return fields;
}
