import type { Content } from "@google/generative-ai";
import { coreIaPeriodFromText } from "./coreIaPeriod";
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
  const finance =
    /\b(financeiro|financeiras?|lancamentos?|lancar|despesas?|receitas?|paguei|gastei|recebi|pendencias?|vencimentos?|inadimplencia|contas? a pagar|contas? a receber|saldo|dre|demonstrativo|lucro|margem)\b/.test(
      text,
    );
  const write =
    !/\b(nao (?:cadastre|crie|registre|lance)|sem (?:cadastrar|criar|registrar|gravar))\b/.test(
      text,
    ) &&
    (/\b(cadastre|cadastrar|cadastra|registre|registrar|registra|crie|criar|cria|adicione|adicionar|adiciona|inclua|incluir|lance|lancar|lanca|vendi|vender|paguei|gastei|recebi|comprei|reponha|repor)\b/.test(
      text,
    ) ||
      /\b(?:faca|faz|fazer|nova?|registre) (?:uma? |o |a )?(?:venda|despesa|receita|lancamento|cliente|produto|servico|reposicao)\b/.test(
        text,
      ));
  const soldProducts = report && /produt\w*.*vendid/.test(text);
  const entity = soldProducts
    ? "produto"
    : sale
      ? "venda"
      : finance
        ? "lançamento financeiro"
        : /\b(client\w*|fornecedor\w*)\b/.test(text)
          ? "cliente"
          : /\b(produt\w*|mercadoria|itens?|estoque|catalogo|reposicao)\b/.test(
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
  const entity =
    current.entity === "contexto da conversa" && prior
      ? prior.entity
      : current.entity;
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
  const mode = inheritedReport ? "relatório" : current.mode;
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
    /\b(financeiro|financeiras?|pendencias?|despesas?|receitas?|dre|demonstrativo)\b/.test(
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
  const finance = (text: string) => ({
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
    ...(/\bdre\b|demonstrativo/.test(text) ? { visao: "DRE" } : {}),
    ...(/competencia/.test(text) ? { regime: "COMPETENCIA" } : {}),
    ...(/regime (?:de )?caixa|\bdre (?:em )?caixa|data de pagamento|pelo pagamento/.test(
      text,
    )
      ? { regime: "CAIXA" }
      : {}),
  });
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
