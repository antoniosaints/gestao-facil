import type { WriteToolName } from "./coreIaToolPolicy";

const normalized = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// O agente de conversa só consulta e prepara revisões. Uma execução nunca
// acontece aqui: seu resultado pertence exclusivamente ao endpoint de decisão.
export function claimsCoreIaWriteResult(
  value: string,
  consultedRecords = false,
) {
  const text = normalized(value);
  const outcomes =
    /\b(?:registrei|lancei|cadastrei|criei|salvei|gravei|efetivei|estornei|exclui|atualizei|adicionei|realizei|reabasteci|reposto|(?:foi|foram|esta|estao)\s+(?:(?:ja|devidamente|agora)\s+)?(?:registrad[oa]s?|lancad[oa]s?|cadastrad[oa]s?|criad[oa]s?|salv[oa]s?|gravad[oa]s?|efetivad[oa]s?|estornad[oa]s?|excluid[oa]s?|atualizad[oa]s?|adicionad[oa]s?|concluid[oa]s?|realizad[oa]s?)|(?:registrad[oa]|lancad[oa]|cadastrad[oa]|criad[oa]|salv[oa]|gravado|efetivad[oa]|concluid[oa]|realizad[oa])\s+com\s+sucesso)\b/g;
  for (const match of text.matchAll(outcomes)) {
    // Consultas podem descrever o estado de registros existentes. Isso não
    // autoriza a primeira pessoa nem um anúncio de gravação "com sucesso".
    if (
      consultedRecords &&
      /^(?:foi|foram|esta|estao)\b/.test(match[0]) &&
      !/com\s+sucesso/.test(text)
    )
      continue;
    const before = text.slice(Math.max(0, match.index! - 65), match.index);
    // Falha/negação e instruções condicionais não são anúncios de execução.
    if (
      /\b(?:nao|nunca|nenhum|nenhuma|ainda nao)\s+(?:\w+\s+){0,3}$/.test(before)
    )
      continue;
    if (/\b(?:se|caso|quando|apos|depois que)\s*$/.test(before)) continue;
    return true;
  }
  return /^(?:pronto|feito|concluido|registrado|lancado|cadastrado|operacao realizada)[.!\s]*$/.test(
    text.trim(),
  );
}

const fields: Record<WriteToolName, [string, RegExp][]> = {
  createClienteNovo: [
    ["nome", /\bnome\b/],
    ["telefone", /\b(telefone|whatsapp)\b/],
    ["e-mail", /\b(e-?mail)\b/],
    ["documento", /\b(documento|cpf|cnpj)\b/],
    ["endereço", /\bendereco\b/],
  ],
  createProdutoNovo: [
    ["nome do produto", /\b(nome|produto)\b/],
    ["preço de venda", /\b(preco|valor)\b/],
    ["estoque inicial", /\bestoque inicial\b/],
    ["estoque mínimo", /\b(minimo|estoque minimo)\b/],
  ],
  createServicoNovo: [
    ["nome do serviço", /\b(nome|servico|descricao)\b/],
    ["preço", /\b(preco|valor)\b/],
  ],
  createReposicaoEstoqueProduto: [
    ["produto ou variante", /\b(produto|variante|codigo)\b/],
    ["quantidade", /\bquantidade\b/],
    [
      "custo unitário (opcional)",
      /\b(custo|valor por unidade|valor unitario)\b/,
    ],
    ["nota fiscal (opcional)", /\b(nota|fiscal)\b/],
  ],
  createLancamentoFinanceiro: [
    ["descrição", /\bdescricao\b/],
    ["valor", /\bvalor\b/],
    [
      "tipo (receita ou despesa)",
      /\b(tipo|receita ou despesa|entrada ou saida)\b/,
    ],
    ["conta financeira", /\bconta\b/],
    ["categoria", /\bcategoria\b/],
    ["forma de pagamento", /\b(forma de pagamento|pix|dinheiro)\b/],
    ["data", /\b(data|vencimento)\b/],
    ["situação (pago ou pendente)", /\b(pago|pendente|recebido|situacao)\b/],
  ],
  createVendaNova: [
    ["cliente", /\bcliente\b/],
    ["produto ou serviço", /\b(produto|servico|item|itens)\b/],
    ["quantidade", /\bquantidade\b/],
    ["forma de pagamento", /\bpagamento\b/],
    ["desconto", /\bdesconto\b/],
  ],
};

// Não encaminha prosa arbitrária do modelo como resultado de uma escrita.
// Apenas os nomes de campos conhecidos viram uma pergunta gerada pelo servidor.
export function coreIaWriteClarification(
  tool: WriteToolName,
  value: string,
  known?: Record<string, any>,
) {
  const text = normalized(value);
  if (
    !/\?|\b(informe|me diga|preciso|falta|faltam|escolha|selecione)\b/.test(
      text,
    )
  )
    return;
  const questions = (
    text.match(
      /\b(?:qual|quais|informe|informar|me diga|preciso|falta|faltam|escolha|selecione)\b[^.!?]*/g,
    ) ?? []
  ).join(" ");
  const requested = fields[tool]
    .filter(([, pattern]) => pattern.test(questions))
    .filter(([label]) => {
      if (!known) return true;
      const keys: Record<string, string[]> = {
        nome: ["nome"],
        "nome do produto": ["nome"],
        "nome do serviço": ["servico"],
        preço: ["preco"],
        "preço de venda": ["preco"],
        descrição: ["descricao"],
        valor: ["valor"],
        "tipo (receita ou despesa)": ["tipo"],
        categoria: ["categoria"],
        "conta financeira": ["contaFinanceiraId", "contaFinanceira"],
        "forma de pagamento": ["formaPagamento", "pagamento"],
        "produto ou variante": ["idProduto", "produto"],
        cliente: ["clienteId", "cliente"],
        "produto ou serviço": ["itens"],
        quantidade: ["quantidade"],
        data: ["data"],
        "situação (pago ou pendente)": ["pago"],
      };
      if (
        [
          "estoque inicial",
          "estoque mínimo",
          "telefone",
          "e-mail",
          "documento",
          "endereço",
        ].includes(label) ||
        label.includes("(opcional)")
      )
        return false;
      return !(keys[label] ?? []).some(
        (key) => known[key] !== undefined && known[key] !== "",
      );
    })
    .map(([label]) => label);
  if (!requested.length) return;
  return `Para preparar a revisão, informe: ${requested.join(", ")}. Nada será gravado antes de você conferir os dados e clicar em Confirmar.`;
}

export const CORE_IA_NO_WRITE_REVIEW =
  "Não foi possível preparar a revisão desta operação. Nenhum registro foi gravado. Reenvie o pedido para conferir os dados e confirmar pela revisão.";
