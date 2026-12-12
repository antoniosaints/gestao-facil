import { API_SCOPE_LABELS, type ApiScope } from "./policy";

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const decimal = { oneOf: [{ type: "number", minimum: 0 }, { type: "string", pattern: "^[0-9]+(\\.[0-9]+)?$" }], description: "Decimal sem agrupamento, com ponto. Valores monetários: até 2 casas; quantidades: até 3." };
const nullableId = { type: "integer", minimum: 1, nullable: true };
const id = { name: "id", in: "path", required: true, schema: { type: "integer", minimum: 1 }, description: "ID da variante do produto ou da venda, pertencente à conta do token." };
const key = { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 1, maxLength: 100, pattern: "^[a-zA-Z0-9._:-]+$" }, description: "Chave única por operação e token. Repita a mesma chave e os mesmos dados em uma tentativa posterior. Não reutilize com outros dados." };
const query = [
  { name: "page", in: "query", schema: { type: "integer", minimum: 1, maximum: 100000, default: 1 } },
  { name: "pageSize", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
  { name: "search", in: "query", schema: { type: "string", maxLength: 100 }, description: "Busca por nome/SKU em produtos, nome em categorias e código em vendas." },
];
const errorResponses = Object.fromEntries([
  [401, "Token ausente, inválido, revogado, ainda não válido ou expirado."],
  [403, "Permissão insuficiente, conta/administrador inativo ou app API desativado."],
  [404, "Registro não encontrado na conta do token."],
  [409, "Chave de idempotência reutilizada com dados diferentes ou conflito de cadastro."],
  [422, "Campos inválidos. Verifique a mensagem da resposta."],
  [429, "Limite de requisições excedido. Aguarde antes de tentar novamente."],
  [500, "Não foi possível concluir a operação."],
  [503, "Verificação de autenticação temporariamente indisponível."],
].map(([code, description]) => [String(code), { description, content: { "application/json": { schema: ref("Erro") } } }]));
function operation(summary: string, scope: ApiScope, options: { body?: string; result: string; parameters?: unknown[]; description?: string; created?: boolean; idempotent?: boolean }) {
  return {
    summary, operationId: summary.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]/g, ""),
    tags: [scope.startsWith("produtos") ? "Produtos" : scope.startsWith("vendas") ? "Vendas" : "Financeiro"],
    description: `**Permissão necessária:** \`${scope}\` (${API_SCOPE_LABELS[scope]}).\n\n${options.description || ""}`,
    "x-permissions": [scope],
    ...(options.parameters ? { parameters: options.parameters } : {}),
    ...(options.body ? { requestBody: { required: true, content: { "application/json": { schema: ref(options.body) } } } } : {}),
    responses: {
      ...(!options.created || options.idempotent ? { "200": { description: options.idempotent ? "Operação já processada (replay: true)." : "Operação concluída.", content: { "application/json": { schema: ref(options.result) } } } } : {}),
      ...(options.created ? { "201": { description: "Registro criado.", content: { "application/json": { schema: ref(options.result) } } } } : {}),
      ...errorResponses,
    },
  };
}
const envelope = (name: string) => ({ type: "object", required: ["data"], properties: { data: ref(name) } });
const page = (name: string) => ({ type: "object", required: ["data", "pagination"], properties: {
  data: { type: "array", items: ref(name) }, pagination: { type: "object", required: ["page", "pageSize", "total", "totalPages"], properties: Object.fromEntries(["page", "pageSize", "total", "totalPages"].map(key => [key, { type: "integer" }])) },
} });

export function buildOpenApi() {
  return {
    openapi: "3.0.3",
    info: {
      title: "Gestão Fácil · API de integrações", version: "1.0.0",
      description: `Conecte seu sistema ao Gestão Fácil.\n\n## Comece em três passos\n1. Ative o app **API** na App Store da sua conta.\n2. Como administrador, crie um token com validade e somente as permissões necessárias. Copie o segredo: ele é exibido uma única vez.\n3. Envie o cabeçalho \`Authorization: Bearer gf_…\` nas chamadas abaixo. Use HTTPS em produção.\n\n## Isolamento e validade\nTodos os registros são limitados à conta do token. Tokens de API não autenticam sessões do ERP. Desativar o app, revogar o token ou desativar/rebaixar seu administrador bloqueia novas requisições. Requisições já em andamento podem concluir.\n\n## Repetir uma criação com segurança\nPOST /produtos e POST /vendas exigem \`Idempotency-Key\`. Uma repetição dos mesmos dados retorna HTTP 200 e \`replay: true\`; novos registros retornam HTTP 201 e \`replay: false\`. Reutilizar a chave com outros dados retorna 409. Reposição e descarte não têm replay automático: confira o resultado antes de repetir.\n\n## Convenções\nIDs de produtos identificam **variantes**. Valores decimais retornam como strings. A data da venda usa \`YYYY-MM-DD\` no calendário de Brasília. Listagens aceitam paginação de até 100 registros. Não envie contaId, vendedorId ou campos internos.\n\n## Escopo inicial\nCadastro e controle de produtos/estoque, registro de vendas de produtos e financeiro (receitas, despesas, lançamentos, saldo e previsão). A venda segue as regras de estoque do ERP, inclusive para orçamento/andamento, e é registrada com pagamento pendente. Esta API não efetiva recebimentos, não emite documentos fiscais nem cria cobranças em gateways.`,
    },
    servers: [{ url: "/api/integracao/v1", description: "API de integrações · versão 1" }],
    tags: [{ name: "Produtos", description: "Catálogo, cadastro e movimentações de estoque." }, { name: "Vendas", description: "Consulte e registre vendas com baixa de estoque transacional." }, { name: "Financeiro", description: "Registre receitas e despesas, consulte lançamentos, saldo por conta e previsão até o fim do mês." }],
    security: [{ ApiToken: [] }],
    paths: {
      "/produtos/categorias": { get: operation("Listar categorias", "produtos:ler", { result: "CategoriasPaginadas", parameters: query }) },
      "/produtos": {
        get: operation("Listar produtos", "produtos:ler", { result: "ProdutosPaginados", parameters: query }),
        post: operation("Criar produto", "produtos:criar", { body: "NovoProduto", result: "ProdutoCriado", created: true, idempotent: true, parameters: [key], description: "Cria um produto base e sua variante padrão. O SKU é gerado automaticamente." }),
      },
      "/produtos/{id}": {
        get: operation("Consultar produto", "produtos:ler", { result: "ProdutoResposta", parameters: [id] }),
        patch: operation("Editar produto", "produtos:editar", { body: "EditarProduto", result: "ProdutoEditado", parameters: [id], description: "Nome, descrição e categoria são compartilhados entre variantes. Preço, custo, unidade e mínimo alteram apenas a variante indicada. Estoque muda somente por reposição, descarte ou venda." }),
      },
      "/produtos/{id}/situacao": { patch: operation("Alterar situação do produto", "produtos:editar", { body: "SituacaoProduto", result: "SituacaoResposta", parameters: [id], description: "Ativa ou desativa o produto base e **todas as suas variantes**. Preserva histórico e movimentações." }) },
      "/produtos/{id}/reposicoes": { post: operation("Repor estoque", "produtos:estoque", { body: "Reposicao", result: "MovimentacaoResposta", created: true, parameters: [id], description: "Incrementa o estoque e registra uma entrada. Não possui idempotência: repetir executa uma nova reposição." }) },
      "/produtos/{id}/descartes": { post: operation("Descartar estoque", "produtos:estoque", { body: "Descarte", result: "ProdutoResposta", created: true, parameters: [id], description: "Reduz o estoque disponível e registra o motivo. Não possui idempotência: repetir executa um novo descarte." }) },
      "/vendas": {
        get: operation("Listar vendas", "vendas:ler", { result: "VendasPaginadas", parameters: query }),
        post: operation("Criar venda", "vendas:criar", { body: "NovaVenda", result: "VendaCriada", created: true, idempotent: true, parameters: [key], description: "Aceita produtos ativos da conta. Cada produto deve aparecer uma única vez, com quantidade inteira. O preço unitário é informado pela integração. O vendedor é o administrador responsável pelo token. Registra a venda e a baixa de estoque; não confirma o recebimento." }),
      },
      "/vendas/{id}": { get: operation("Consultar venda", "vendas:ler", { result: "VendaResposta", parameters: [id] }) },
      "/financeiro/categorias": { get: operation("Listar categorias financeiras", "financeiro:ler", { result: "CategoriasFinanceirasPaginadas", parameters: query }) },
      "/financeiro/contas": { get: operation("Listar contas financeiras e saldos", "financeiro:saldo", { result: "ContasFinanceirasResposta", description: "Contas operacionais da conta do token, com saldo atual e previsão até o fim do mês." }) },
      "/financeiro/lancamentos": {
        get: operation("Listar lançamentos", "financeiro:ler", { result: "LancamentosPaginados", parameters: [...query, { name: "tipo", in: "query", schema: { type: "string", enum: ["RECEITA", "DESPESA"] } }, { name: "status", in: "query", schema: { type: "string", enum: ["PENDENTE", "PAGO", "ATRASADO", "PARCIAL"] } }, { name: "inicio", in: "query", schema: { type: "string", format: "date" } }, { name: "fim", in: "query", schema: { type: "string", format: "date" } }, { name: "contaFinanceiraId", in: "query", schema: { type: "integer", minimum: 1 } }, { name: "categoriaId", in: "query", schema: { type: "integer", minimum: 1 } }], description: "Filtros por tipo, status, período da data de lançamento, conta financeira e categoria." }),
        post: operation("Registrar lançamento", "financeiro:criar", { body: "NovoLancamento", result: "LancamentoResposta", created: true, description: "Informe tipo RECEITA ou DESPESA. Sem contaFinanceiraId, usa a conta padrão do ERP. Status PAGO efetiva as parcelas; PENDENTE deixa a vencer. Não possui idempotência: repetir cria outro lançamento." }),
      },
      "/financeiro/lancamentos/{id}": { get: operation("Consultar lançamento", "financeiro:ler", { result: "LancamentoResposta", parameters: [id] }) },
      "/financeiro/receitas": { post: operation("Registrar receita", "financeiro:criar", { body: "NovoLancamentoSemTipo", result: "LancamentoResposta", created: true, description: "Mesmas regras de POST /financeiro/lancamentos, com tipo fixo RECEITA." }) },
      "/financeiro/despesas": { post: operation("Registrar despesa", "financeiro:criar", { body: "NovoLancamentoSemTipo", result: "LancamentoResposta", created: true, description: "Mesmas regras de POST /financeiro/lancamentos, com tipo fixo DESPESA." }) },
      "/financeiro/saldo": { get: operation("Consultar saldo por conta", "financeiro:saldo", { result: "SaldoResposta", description: "Saldo atual geral das contas operacionais e o detalhamento por conta, com a receber, a pagar e previsão até o fim do mês." }) },
      "/financeiro/previsao": { get: operation("Previsão até o fim do mês", "financeiro:saldo", { result: "PrevisaoResposta", description: "Saldo atual mais receitas pendentes menos despesas pendentes com vencimento até o último dia do mês, incluindo atrasados." }) },
    },
    components: {
      securitySchemes: { ApiToken: { type: "http", scheme: "bearer", bearerFormat: "gf_<64 caracteres hexadecimais>", description: "Token criado pelo administrador no app API do Gestão Fácil." } },
      schemas: {
        Erro: { type: "object", properties: { status: { type: "integer" }, title: { type: "string" }, message: { type: "string" }, error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" } } } } },
        Categoria: { type: "object", properties: { id: { type: "integer" }, nome: { type: "string" } } },
        CategoriasPaginadas: page("Categoria"), ProdutosPaginados: page("Produto"), VendasPaginadas: page("Venda"),
        Produto: { type: "object", properties: {
          id: { type: "integer" }, produtoBaseId: { type: "integer" }, nome: { type: "string" }, nomeVariante: { type: "string", nullable: true },
          descricao: { type: "string", nullable: true }, codigo: { type: "string", nullable: true }, unidade: { type: "string" },
          preco: { type: "string" }, precoCompra: { type: "string", nullable: true }, estoque: { type: "string" }, minimo: { type: "string" },
          status: { type: "string", enum: ["ATIVO", "INATIVO", "BLOQUEADO"] }, controlaEstoque: { type: "boolean", nullable: true }, categoria: { type: "string", nullable: true },
        } },
        ProdutoResposta: envelope("Produto"),
        NovoProduto: { type: "object", additionalProperties: false, required: ["nome", "preco"], properties: {
          nome: { type: "string", minLength: 2, maxLength: 191 }, descricao: { type: "string", nullable: true }, unidade: { type: "string", default: "UN" },
          categoriaId: nullableId, preco: decimal, precoCompra: { ...decimal, nullable: true }, estoque: { ...decimal, default: 0 }, minimo: { ...decimal, default: 0 },
        }, example: { nome: "Camiseta básica", preco: "59.90", precoCompra: "25.00", unidade: "UN", estoque: 10, minimo: 2 } },
        EditarProduto: { type: "object", additionalProperties: false, minProperties: 1, properties: {
          nome: { type: "string", minLength: 2, maxLength: 191 }, descricao: { type: "string", nullable: true }, categoriaId: nullableId,
          unidade: { type: "string" }, preco: decimal, precoCompra: { ...decimal, nullable: true }, minimo: decimal,
        }, example: { preco: "64.90" } },
        ProdutoBase: { type: "object", description: "Produto base com suas variantes.", properties: { id: { type: "integer" }, nome: { type: "string" }, variantes: { type: "array", items: ref("Produto") } } },
        ProdutoEditado: { type: "object", properties: { data: { type: "object", properties: { produtoBaseId: { type: "integer" }, varianteId: { type: "integer" }, produto: ref("ProdutoBase") } } } },
        ProdutoCriado: { type: "object", properties: { data: { type: "object", properties: { produtoBaseId: { type: "integer" }, varianteId: { type: "integer" }, produto: ref("ProdutoBase") } }, replay: { type: "boolean" } } },
        SituacaoProduto: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "string", enum: ["ATIVO", "INATIVO"] } } },
        SituacaoResposta: { type: "object", properties: { data: { type: "object", properties: { id: { type: "integer", description: "ID do produto base." }, status: { type: "string" } } } } },
        Reposicao: { type: "object", additionalProperties: false, required: ["quantidade", "custo"], properties: {
          quantidade: decimal, custo: decimal, frete: { ...decimal, nullable: true }, desconto: { ...decimal, nullable: true }, fornecedor: nullableId,
          notaFiscal: { type: "string", nullable: true, maxLength: 191 }, data: { type: "string", format: "date-time" },
        }, example: { quantidade: 5, custo: "25.00", notaFiscal: "Compra de reposição" } },
        Descarte: { type: "object", additionalProperties: false, required: ["quantidade", "motivo"], properties: { quantidade: decimal, motivo: { type: "string", minLength: 1, maxLength: 191 } }, example: { quantidade: 1, motivo: "Produto avariado" } },
        MovimentacaoResposta: { type: "object", properties: { data: { type: "object", properties: { movimentacao: { type: "object", properties: { id: { type: "integer" }, quantidade: { type: "string" }, tipo: { type: "string" } } }, produto: ref("Produto") } } } },
        NovaVenda: { type: "object", additionalProperties: false, required: ["data", "itens"], properties: {
          data: { type: "string", format: "date", description: "Dia civil de Brasília (YYYY-MM-DD)." }, clienteId: nullableId,
          observacoes: { type: "string", maxLength: 4000 }, desconto: { ...decimal, default: 0 },
          status: { type: "string", enum: ["ORCAMENTO", "ANDAMENTO", "FINALIZADO", "PENDENTE"], default: "FINALIZADO" },
          pagamento: { type: "string", enum: ["PIX", "DINHEIRO", "CARTAO", "TRANSFERENCIA", "CHEQUE", "CREDITO", "DEBITO", "BOLETO", "OUTRO"], default: "OUTRO" },
          itens: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", additionalProperties: false, required: ["produtoId", "quantidade", "preco"], properties: { produtoId: { type: "integer", minimum: 1 }, quantidade: { type: "integer", minimum: 1, maximum: 1000000 }, preco: decimal } } },
        }, example: { data: "2026-12-11", pagamento: "PIX", itens: [{ produtoId: 123, quantidade: 2, preco: "59.90" }], desconto: "0.00" } },
        Venda: { type: "object", properties: { id: { type: "integer" }, Uid: { type: "string" }, clienteId: nullableId, data: { type: "string", format: "date-time" }, status: { type: "string" }, valor: { type: "string" }, desconto: { type: "string", nullable: true }, observacoes: { type: "string", nullable: true }, itens: { type: "array", items: { type: "object", properties: { produtoId: nullableId, itemName: { type: "string" }, quantidade: { type: "integer" }, valor: { type: "string" } } } } } },
        VendaResposta: envelope("Venda"),
        VendaCriada: { type: "object", properties: { data: ref("Venda"), replay: { type: "boolean" } } },
        CategoriaFinanceira: { type: "object", properties: { id: { type: "integer" }, nome: { type: "string" }, parentId: nullableId } },
        CategoriasFinanceirasPaginadas: page("CategoriaFinanceira"),
        Parcela: { type: "object", properties: { id: { type: "integer" }, numero: { type: "integer" }, valor: { type: "number" }, vencimento: { type: "string", format: "date-time" }, pago: { type: "boolean" }, valorPago: { type: "number", nullable: true }, dataPagamento: { type: "string", format: "date-time", nullable: true } } },
        Lancamento: { type: "object", properties: { id: { type: "integer" }, Uid: { type: "string" }, descricao: { type: "string" }, tipo: { type: "string", enum: ["RECEITA", "DESPESA"] }, status: { type: "string" }, valorTotal: { type: "number" }, desconto: { type: "number" }, formaPagamento: { type: "string" }, dataLancamento: { type: "string", format: "date-time" }, clienteId: nullableId, categoriaId: { type: "integer" }, contasFinanceiroId: nullableId, categoria: ref("CategoriaFinanceira"), parcelas: { type: "array", items: ref("Parcela") } } },
        LancamentosPaginados: page("Lancamento"), LancamentoResposta: envelope("Lancamento"),
        NovoLancamentoSemTipo: { type: "object", additionalProperties: false, required: ["descricao", "valor", "categoriaId"], properties: { descricao: { type: "string", minLength: 2, maxLength: 191 }, valor: decimal, categoriaId: { type: "integer", minimum: 1 }, contaFinanceiraId: nullableId, clienteId: nullableId, dataLancamento: { type: "string", format: "date", description: "Dia civil de Brasília (YYYY-MM-DD). Padrão: hoje." }, formaPagamento: { type: "string", enum: ["PIX", "DINHEIRO", "DEBITO", "CREDITO", "BOLETO", "TRANSFERENCIA", "CHEQUE"], default: "PIX" }, status: { type: "string", enum: ["PENDENTE", "PAGO"], default: "PENDENTE" }, parcelas: { type: "integer", minimum: 1, maximum: 120, default: 1 } }, example: { descricao: "Aluguel", valor: "1500.00", categoriaId: 12, formaPagamento: "PIX", status: "PENDENTE" } },
        NovoLancamento: { allOf: [ref("NovoLancamentoSemTipo"), { type: "object", required: ["tipo"], properties: { tipo: { type: "string", enum: ["RECEITA", "DESPESA"] } } }] },
        ContaFinanceiraSaldo: { type: "object", properties: { id: { type: "integer" }, Uid: { type: "string" }, nome: { type: "string" }, ignorarNosCalculos: { type: "boolean" }, saldoInicial: { type: "number" }, saldoAtual: { type: "number" }, aReceberAteFimDoMes: { type: "number" }, aPagarAteFimDoMes: { type: "number" }, saldoPrevistoFimDoMes: { type: "number" } } },
        ContasFinanceirasResposta: { type: "object", properties: { data: { type: "array", items: ref("ContaFinanceiraSaldo") }, referencia: { type: "string", format: "date" } } },
        SaldoResposta: { type: "object", properties: { data: { type: "object", properties: { referencia: { type: "string", format: "date" }, fimDoMes: { type: "string", format: "date" }, geral: { type: "object", properties: { saldoAtual: { type: "number" }, saldoPrevistoFimDoMes: { type: "number" } } }, contas: { type: "array", items: ref("ContaFinanceiraSaldo") } } } } },
        PrevisaoResposta: { type: "object", properties: { data: { type: "object", properties: { referencia: { type: "string", format: "date" }, fimDoMes: { type: "string", format: "date" }, saldoAtual: { type: "number" }, saldoPrevistoFimDoMes: { type: "number" }, contas: { type: "array", items: ref("ContaFinanceiraSaldo") } } } } },
      },
    },
  };
}
