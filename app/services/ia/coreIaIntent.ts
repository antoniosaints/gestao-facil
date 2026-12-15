import type { Content } from "@google/generative-ai";
import { coreIaPeriodFromText } from "./coreIaPeriod";
import type { WriteToolName } from "./coreIaToolPolicy";
const normalized = (value: string) =>
  value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

// Indício de roteamento, nunca autorização para executar uma operação.
export function identifyCoreIaIntent(value: string) {
  const text = normalized(value);
  const help =
    /\b(como (?:cadastrar|criar|registrar|gerar|exportar|consultar|ver|listar|acessar|emitir|baixar|usar|funciona|faco|posso|lancar)|onde (?:fica|encontro|acesso)|ajuda|passo a passo)\b/.test(
      text,
    );
  const report =
    /\b(pdf|relatorios?|exportar|exporte|arquivo para baixar)\b/.test(text);
  const sale = /\b(vendi|vender|venda|vendas|faturamento|ticket medio)\b/.test(
    text,
  );
  const finance = /\bcontas?\b.*\bvenc|\bvenc\w*\b.*\bcontas?\b/.test(text) ||
    /\b(financeiro|financeiras?|lancamentos?|lancar|despesas?|receitas?|paguei|gastei|recebi|pendencias?|vencimentos?|inadimplencia|contas? a pagar|contas? a receber|saldo|dre(?:\s*\d{1,2})?|demonstrativo|lucro|margem)\b/.test(
      text,
    );
  const explicitFinancialEntry = /\b(?:lancamento financeiro|(?:lance|lancar|lanca|registre|registrar|registra|crie|criar|cria|nova?)\s+(?:(?:uma?|o|a)\s+)?(?:entrada|saida|receita|despesa|lancamento))\b/.test(text) &&
    !/\b(?:dar entrada|entrada (?:no|de) estoque)\b/.test(text);
  const financialAmount = /\b(receitas?|despesas?|entradas?|saidas?)\b/.test(text) &&
    /(?:r\$\s*\d|\d[\d.,]*\s*rea(?:l|is)\b)/.test(text) &&
    !/\?|\b(qual|quais|como|onde|quando|mostre|liste|consulte|busque|pesquise|analise|compare|evolucao|tendencia|saldo|resumo|relatorio|estoque|produto|servico)\b/.test(text) &&
    !/\b(?:cadastre|registre|crie|nova?)\s+(?:(?:um|uma|a)\s+)?venda\b/.test(text);
  const write =
    !cancelsWrite(value) &&
    (/\b(cadastre|cadastrar|cadastra|registre|registrar|registra|crie|criar|cria|adicione|adicionar|adiciona|inclua|incluir|lance|lancar|lanca|vendi|vender|paguei|gastei|recebi|comprei|reponha|repor)\b/.test(
      text,
    ) || financialAmount ||
      /\bdar entrada\b/.test(text) ||
      /\b(?:faca|faz|fazer|nova?|registre) (?:uma? |o |a )?(?:venda|despesa|receita|lancamento|cliente|produto|servico|reposicao)\b/.test(
        text,
      ));
  const soldProducts = report && /produt\w*.*vendid/.test(text);
  const entity = soldProducts
    ? "produto"
    : explicitFinancialEntry || financialAmount
      ? "lançamento financeiro"
      : sale
      ? "venda"
      : finance
        ? "lançamento financeiro"
        : /\b(client\w*|fornecedor\w*)\b/.test(text)
          ? "cliente"
          : /\b(servicos?|ordem de servico|os abertas)\b/.test(text) && !/\b(produtos?|estoque|reposicao)\b/.test(text)
            ? "serviço"
          : /\b(produt\w*|mercadoria|itens?|estoque|catalogo|reposicao|repor|reponha|reabastec\w*|dar entrada)\b/.test(
                text,
              )
            ? "produto"
            : /\b(servic\w*|ordem de servico|os abertas)\b/.test(text)
              ? "serviço"
              : /negocio|empresa|panorama/.test(text)
                ? "negócio"
                : "contexto da conversa";
  return {
    mode: help
      ? "autoajuda"
      : report
        ? "relatório"
        : write
          ? "cadastro"
          : /\b(analise|compare|por que|evolucao|tendencia|resumo|como foi|como esta)\b/.test(
                text,
              )
            ? "análise"
            : "consulta",
    entity,
  };
}

function writeToolFor(entity: string, text: string): WriteToolName | undefined {
  const tools: Record<string, WriteToolName> = {
    cliente: "createClienteNovo",
    produto: /\b(reponha|repor|reposicao|reabastec\w*|dar entrada|entrada (?:no|de) estoque)\b/.test(normalized(text))
      ? "createReposicaoEstoqueProduto"
      : "createProdutoNovo",
    serviço: "createServicoNovo",
    "lançamento financeiro": "createLancamentoFinanceiro",
    venda: "createVendaNova",
  };
  return tools[entity];
}

function cancelsWrite(value: string) {
  return /\b(cancele|cancelar|pare|esqueca|outro assunto|nova conversa|nao (?:cadastre|crie|registre|lance|reponha)|sem (?:cadastrar|criar|registrar|gravar|repor)|nao (?:quero|preciso)(?: mais)? (?:cadastrar|criar|registrar|lancar|repor|dar entrada))\b/.test(normalized(value)) ||
    /^(?:confirmar|cancelar) operacao revisada\b/.test(normalized(value).trim());
}

function interruptsWrite(value: string) {
  const text = normalized(value).trim();
  const mode = identifyCoreIaIntent(value).mode;
  return ["autoajuda", "relatório", "análise"].includes(mode) ||
    /\?|\b(mostre|mostrar|liste|listar|consulte|consultar|busque|buscar|pesquise|pesquisar|veja|quais|quantos?|quantas?|como|onde|quando|por que|pendencias?|resumo|saldo|dre(?:\s*\d{1,2})?|demonstrativo)\b/.test(text) ||
    /^(?:(?:meu|o) )?(?:estoque(?: atual)?|catalogo atual)[.!]*$/.test(text) ||
    cancelsWrite(value);
}

// Herda escrita somente enquanto a IA aguarda dados de um pedido explícito.
// Um cadastro concluído/revisado ou uma nova consulta encerra essa continuação.
function pendingWriteContinuation(prompt: string, history: Content[]) {
  const current = identifyCoreIaIntent(prompt);
  const text = normalized(prompt).trim();
  if (current.mode !== "consulta" || interruptsWrite(prompt) ||
    /^(?:sim|nao|ok|certo|confirmo|pode(?: confirmar| continuar)?)[.!\s]*$/.test(text)) return;
  const turns = history.slice(-16);
  const last = turns.at(-1);
  const question = normalized(last?.parts.map(part => part.text ?? "").join(" ") ?? "");
  if (last?.role !== "model" || !/\?|\b(informe|me diga|preciso (?:do|da|dos|das)|falta|faltam)\b/.test(question)) return;
  const terminal = /revisao pendente|aguardando.confirmacao|cadastro concluido|cadastrad[oa] com sucesso|operacao cancelada|operacao ja esta em processamento/;
  if (terminal.test(question)) return;
  const fields: Record<string, RegExp> = {
    produto: /\b(nome|produto|preco|valor|estoque|quantidade|minimo|custo|codigo)\b/,
    cliente: /\b(nome|cliente|telefone|whatsapp|email|e-mail|documento|cpf|cnpj|endereco)\b/,
    serviço: /\b(nome|servico|descricao|preco|valor)\b/,
    "lançamento financeiro": /\b(descricao|valor|conta|categoria|pagamento|vencimento|data|pago|receita|despesa)\b/,
    venda: /\b(produto|itens|quantidade|cliente|preco|pagamento|desconto|venda)\b/,
  };
  const restockQuestion = (value: string) =>
    /\b(repor|reposicao|reabastec\w*|dar entrada|entrada (?:no|de) estoque)\b/.test(value) &&
    /\?|\b(informe|preciso|quantidade)\b/.test(value);
  let awaitingRestock = restockQuestion(question);
  for (const turn of turns.slice(0, -1).reverse()) {
    const value = turn.parts.map(part => part.text ?? "").join(" ");
    if (turn.role === "model") {
      if (terminal.test(normalized(value))) return;
      // Uma quantidade em resposta à oferta de reposição também é um pedido
      // para preparar a revisão; não depende de repetir "reponha".
      awaitingRestock ||= restockQuestion(normalized(value));
      continue;
    }
    if (turn.role !== "user") continue;
    const intent = identifyCoreIaIntent(value);
    if (cancelsWrite(value)) return;
    if (intent.mode !== "cadastro" && interruptsWrite(value)) {
      // A consulta imediatamente anterior pode ter originado a oferta de
      // reposição. A resposta atual aceita a oferta, sem herdar uma escrita antiga.
      if (awaitingRestock) break;
      return;
    }
    if (intent.mode !== "cadastro") continue;
    const tool = writeToolFor(intent.entity, value);
    if (!tool || !fields[intent.entity]?.test(question)) return;
    if (current.entity !== "contexto da conversa" && current.entity !== intent.entity) {
      // "Preço/valor de venda" descreve o preço do produto solicitado, não outra operação.
      const productPrice = intent.entity === "produto" && current.entity === "venda" &&
        /\d/.test(text) && /\b(preco|valor|(?:de|para) venda)\b/.test(text);
      // Nomes de categoria como "Venda", "Serviços" e "Produtos" são dados
      // do lançamento aguardado, não uma troca de módulo. Uma nova ação ou
      // consulta explícita já foi excluída acima.
      const financialCategory = intent.entity === "lançamento financeiro" &&
        /\bcategoria\b/.test(question) && text.length <= 180 &&
        text.split(/\s+/).length <= 8;
      if (!productPrice && !financialCategory) return;
    }
    return { entity: intent.entity, tool: awaitingRestock && intent.entity === "produto" ? "createReposicaoEstoqueProduto" as const : tool };
  }
  if (awaitingRestock && fields.produto.test(question) &&
    ["produto", "contexto da conversa"].includes(current.entity))
    return { entity: "produto", tool: "createReposicaoEstoqueProduto" as const };
}

export function resolveCoreIaContext(
  prompt: string,
  history: Content[] = [],
  now = new Date(),
) {
  const current = identifyCoreIaIntent(prompt);
  const reset = /esqueca (?:isso|o anterior)|outro assunto|nova conversa/.test(
    normalized(prompt),
  );
  const userTurns = reset
    ? []
    : history
        .filter((h) => h.role === "user")
        .map((h) => h.parts.map((p) => p.text ?? "").join(" "))
        .slice(-8);
  const previous = [...userTurns]
    .reverse()
    .find((t) => identifyCoreIaIntent(t).entity !== "contexto da conversa");
  const prior = previous ? identifyCoreIaIntent(previous) : undefined;
  const continuation = reset ? undefined : pendingWriteContinuation(prompt, history);
  const entity =
    continuation?.entity ?? (current.entity === "contexto da conversa" && prior
      ? prior.entity
      : current.entity);
  const referential =
    /^(?:e\b|agora\b|o mesmo|a mesma|gere|envie|mande|exporte|em pdf|desse|dessa|isso)/.test(
      normalized(prompt).trim(),
    );
  const inheritedReport =
    current.entity === "contexto da conversa" &&
    referential &&
    prior?.mode === "relatório" &&
    current.mode !== "autoajuda" &&
    current.mode !== "cadastro";
  const mode = continuation ? "cadastro" : inheritedReport ? "relatório" : current.mode;
  let period: { inicio: string; fim: string } | undefined;
  let periodError: string | undefined;
  try {
    period = coreIaPeriodFromText(prompt, now);
    if (!period && referential)
      for (const turn of [...userTurns].reverse()) {
        period = coreIaPeriodFromText(turn, now);
        if (period) break;
      }
  } catch (e: any) {
    periodError = e.message;
  }
  const reporting =
    mode !== "autoajuda" &&
    (mode === "relatório" || /\bpdf\b/.test(normalized(prompt)));
  const mentioned = [
    /\b(produtos?|estoque|catalogo)\b/.test(normalized(prompt))
      ? "gerarRelatorioProdutosPdf"
      : "",
    /\b(vendas|faturamento)\b/.test(normalized(prompt))
      ? "gerarRelatorioVendasPdf"
      : "",
    /\b(financeiro|financeiras?|pendencias?|despesas?|receitas?|dre(?:\s*\d{1,2})?|demonstrativo)\b/.test(
      normalized(prompt),
    )
      ? "gerarRelatorioFinanceiroPdf"
      : "",
  ].filter(Boolean);
  const reportTools = reporting
    ? mentioned.length
      ? mentioned
      : [
          (
            {
              produto: "gerarRelatorioProdutosPdf",
              venda: "gerarRelatorioVendasPdf",
              "lançamento financeiro": "gerarRelatorioFinanceiroPdf",
            } as Record<string, string>
          )[entity],
        ].filter(Boolean)
    : [];
  const reportTool = reportTools.length === 1 ? reportTools[0] : undefined;
  const priorSame =
    previous && prior?.entity === entity ? normalized(previous) : "";
  const filterText = normalized(prompt);
  const inheritedFilterText = referential ? priorSame : "";
  const finance = (text: string) => {
    const model = text.match(/\bmodelo\s*0?(\d{1,2})\b|\bdre\s*0?(\d{1,2})\b/);
    const isDre = /\bdre\b|demonstrativo/.test(text) || Boolean(model);
    return {
      ...(/\b(despesas?|a pagar|saidas?)\b/.test(text) &&
      !/\b(receitas?|a receber|entradas?)\b/.test(text)
        ? { tipo: "DESPESA" }
        : /\b(receitas?|a receber|entradas?)\b/.test(text) &&
            !/\b(despesas?|a pagar|saidas?)\b/.test(text)
          ? { tipo: "RECEITA" }
          : {}),
      ...(/pendencias?|pendentes?|em aberto|a pagar|a receber|vencid|atrasad/.test(
        text,
      )
        ? { situacao: "PENDENTES" }
        : /\b(pagos?|pagas|recebidos?|efetivados?)\b/.test(text)
          ? { situacao: "PAGOS" }
          : {}),
      ...(isDre ? { visao: "DRE", modelo: model ? Number(model[1] ?? model[2]) : 1, regime: "COMPETENCIA" } : {}),
      ...(/competencia/.test(text) ? { regime: "COMPETENCIA" } : {}),
      ...(/regime (?:de )?caixa|\bdre (?:em )?caixa|data de pagamento|pelo pagamento/.test(
        text,
      )
        ? { regime: "CAIXA" }
        : {}),
    };
  };
  const financeDefaults = {
    ...(finance(filterText).visao === "DRE"
      ? {}
      : finance(inheritedFilterText)),
    ...finance(filterText),
  };
  const product = (text: string) => ({
    ...(/catalogo|estoque atual/.test(text)
      ? { visao: "CATALOGO" }
      : /estoque baixo|sem estoque|estoque minimo/.test(text)
        ? { visao: "ESTOQUE_BAIXO" }
        : /vendid/.test(text)
          ? { visao: "VENDIDOS" }
          : {}),
    ...(/inativ/.test(text)
      ? { status: "INATIVO" }
      : /ativ/.test(text)
        ? { status: "ATIVO" }
        : /todos os produtos|todas as situacoes/.test(text)
          ? { status: "TODOS" }
          : {}),
  });
  const productDefaults = {
    ...product(inheritedFilterText),
    ...product(filterText),
  };
  const sales = (text: string) => {
    const status = /todas as vendas|todos os status|todas as situacoes/.test(
      text,
    )
      ? "TODAS"
      : /cancelad/.test(text)
        ? "CANCELADO"
        : /orcamento/.test(text)
          ? "ORCAMENTO"
          : /finalizad/.test(text)
            ? "FINALIZADO"
            : /faturad/.test(text)
              ? "FATURADO"
              : /andamento/.test(text)
                ? "ANDAMENTO"
                : /pendent/.test(text)
                  ? "PENDENTE"
                  : undefined;
    return status ? { situacao: status } : {};
  };
  const salesDefaults = { ...sales(inheritedFilterText), ...sales(filterText) };

  const queryTool =
    mode !== "cadastro" &&
    mode !== "autoajuda" &&
    mode !== "relatório" &&
    entity === "lançamento financeiro" &&
    financeDefaults.situacao === "PENDENTES"
      ? "consultarPendenciasFinanceiras"
      : /o que (?:voce )?(?:consegue|pode) fazer|suas capacidades|funcionalidades do (?:chat|core)/.test(
            normalized(prompt),
          )
        ? "getCapacidadesCoreIa"
        : undefined;
  return {
    mode,
    entity,
    continuingWrite: Boolean(continuation),
    writeTool: mode === "cadastro" ? continuation?.tool ?? writeToolFor(entity, prompt) : undefined,
    period,
    periodError,
    reportTool,
    queryTool,
    reportTools,
    financeDefaults,
    productDefaults,
    salesDefaults,
    inherited: entity !== current.entity,
    switched: Boolean(prior && entity !== prior.entity),
  };
}

export function applyCoreIaReadContext(
  name: string,
  args: unknown,
  context: ReturnType<typeof resolveCoreIaContext>,
) {
  if (
    ![
      "getResumoFinanceiro",
      "getResumoVendas",
      "getResumoOrdensServicos",
      "getPanoramaNegocio",
      "getDemonstrativoFinanceiro",
      "consultarPendenciasFinanceiras",
      "gerarRelatorioProdutosPdf",
      "gerarRelatorioVendasPdf",
      "gerarRelatorioFinanceiroPdf",
    ].includes(name)
  )
    return args;
  if (context.periodError) throw new Error(context.periodError);
  const data =
    args && typeof args === "object" && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {};
  const period =
    name === "gerarRelatorioProdutosPdf" &&
    (context.productDefaults.visao ?? data.visao) !== "VENDIDOS"
      ? {}
      : (context.period ?? {});
  return {
    ...data,
    ...period,
    ...(name === "gerarRelatorioFinanceiroPdf" ||
    name === "consultarPendenciasFinanceiras"
      ? context.financeDefaults
      : {}),
    ...(name === "gerarRelatorioProdutosPdf" ? context.productDefaults : {}),
    ...(name === "gerarRelatorioVendasPdf" ? context.salesDefaults : {}),
  };
}
