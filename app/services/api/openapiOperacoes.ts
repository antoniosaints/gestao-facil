import { ref, decimal, nullableId, id, key, query, operation, envelope, page } from "./openapiCommon";

const date = { type: "string", format: "date", description: "Dia civil de Brasília, YYYY-MM-DD." };
const positiveId = { type: "integer", minimum: 1 };
const methods = { type: "string", enum: ["PIX", "DINHEIRO", "DEBITO", "CREDITO", "BOLETO", "TRANSFERENCIA", "CHEQUE"] };
const serviceFields = { nome: { type: "string", minLength: 2, maxLength: 191 }, preco: decimal, descricao: { type: "string", nullable: true, maxLength: 65535 }, status: { type: "boolean" } };
const orderFields = {
  data: date, clienteId: positiveId, status: { type: "string", enum: ["ABERTA", "ORCAMENTO", "APROVADA", "ANDAMENTO"], default: "ABERTA" },
  descricao: { type: "string", nullable: true, maxLength: 4000 }, descricaoCliente: { type: "string", nullable: true, maxLength: 4000 },
  garantia: { type: "integer", minimum: 0, maximum: 36500, default: 0 }, desconto: { ...decimal, default: 0 },
  itens: { type: "array", minItems: 1, maxItems: 100, items: { type: "object", additionalProperties: false, required: ["id", "tipo", "quantidade", "valor"], properties: { id: positiveId, tipo: { type: "string", enum: ["PRODUTO", "SERVICO"] }, quantidade: { type: "integer", minimum: 1, maximum: 1000000 }, valor: decimal } } },
};
const paymentFields = { dataPagamento: date, metodoPagamento: methods, contaFinanceiraId: positiveId };
const orderResult = "OrdemServicoResposta";
export const operacoesPaths = {
  "/produtos/{id}/movimentacoes": { get: operation("Consultar movimentações de estoque", "produtos:ler", { result: "EstoquePaginado", parameters: [id, ...query], description: "Histórico de entradas, saídas e descartes do produto. Busca por nota fiscal. Ordenação por data e ID." }) },
  "/vendas/{id}/lancamentos": { get: operation("Consultar financeiro da venda", "vendas:ler", { scopes: ["vendas:ler", "financeiro:ler"], result: "LancamentosDaVenda", parameters: [id], description: "Retorna os lançamentos existentes vinculados à venda e suas parcelas. Não cria recebimento. Pode retornar uma lista vazia." }) },
  "/financeiro/parcelas": { get: operation("Listar parcelas", "financeiro:ler", { result: "ParcelasPaginadas", parameters: [...query, ...["lancamentoId", "clienteId", "contaFinanceiraId"].map(name => ({ name, in: "query", schema: positiveId })), { name: "tipo", in: "query", schema: { type: "string", enum: ["RECEITA", "DESPESA"] } }, { name: "status", in: "query", schema: { type: "string", enum: ["PAGO", "PENDENTE", "ATRASADO"] } }, ...["inicio", "fim"].map(name => ({ name, in: "query", schema: date }))], description: "Período filtra vencimento. PENDENTE inclui atrasadas. Exclui parcelas e lançamentos ignorados. Usa a conta efetiva da parcela. Ordenação estável por vencimento e ID." }) },
  "/financeiro/parcelas/{id}": { get: operation("Consultar parcela", "financeiro:ler", { result: "ParcelaResposta", parameters: [id] }) },
  "/financeiro/lancamentos/{id}/parcelas": { get: operation("Consultar parcelas do lançamento", "financeiro:ler", { result: "ParcelasDoLancamento", parameters: [id], description: "Inclui o histórico das parcelas ignoradas, identificadas por ignorado. Não é um demonstrativo." }) },
  "/financeiro/parcelas/{id}/efetivar": { post: operation("Efetivar parcela", "financeiro:efetivar", { body: "EfetivarParcela", result: "ParcelaMovimentada", parameters: [id, key], description: "Efetiva receita ou despesa existente, sem criar outro lançamento. Se valorRecebido for menor que a parcela, cria uma parcela com o restante e exige novoVencimento (cartões mantêm o vencimento da fatura). Não aceita valor maior que o saldo. Usa a conta informada, a da parcela, a do lançamento ou a padrão. Respeita restrições de data, cartão e recorrência. Bloqueia parcelas ignoradas, lançamentos técnicos/emprestimos e cobranças ativas. Retorna replay: true ao repetir a mesma chave e dados." }) },
  "/financeiro/parcelas/{id}/estornar": { post: operation("Estornar parcela", "financeiro:estornar", { body: "Estorno", result: "ParcelaMovimentada", parameters: [id, key], description: "Reabre a parcela e recalcula o status do lançamento e da venda. Em cartões, atualiza também a fatura conforme as regras do ERP. Não realiza reembolso em gateway. Após pagamento parcial, cada parcela conserva seu valor; estornar não exclui automaticamente a parcela de saldo. Exige uma nova chave para uma nova operação." }) },
  "/servicos": {
    get: operation("Listar serviços", "servicos:ler", { result: "ServicosPaginados", parameters: [...query, { name: "status", in: "query", schema: { type: "string", enum: ["true", "false"] } }] }),
    post: operation("Cadastrar serviço", "servicos:criar", { body: "NovoServico", result: "ServicoCriado", created: true, idempotent: true, parameters: [key] }),
  },
  "/servicos/{id}": {
    get: operation("Consultar serviço", "servicos:ler", { result: "ServicoResposta", parameters: [id] }),
    patch: operation("Editar serviço", "servicos:editar", { body: "EditarServico", result: "ServicoResposta", parameters: [id] }),
  },
  "/servicos/{id}/situacao": { patch: operation("Alterar situação do serviço", "servicos:editar", { body: "SituacaoServico", result: "ServicoResposta", parameters: [id], description: "Ativa ou desativa preservando o histórico. Novas vendas e ordens só aceitam serviços ativos." }) },
  "/servicos/ordens": {
    get: operation("Listar ordens de serviço", "ordens-servico:ler", { result: "OrdensServicoPaginadas", parameters: [...query, { name: "clienteId", in: "query", schema: positiveId }, { name: "status", in: "query", schema: { type: "string", enum: ["ABERTA", "ORCAMENTO", "APROVADA", "ANDAMENTO", "FATURADA", "CANCELADA"] } }, ...["inicio", "fim"].map(name => ({ name, in: "query", schema: date }))] }),
    post: operation("Criar ordem de serviço", "ordens-servico:criar", { body: "NovaOrdemServico", result: "OrdemServicoCriada", created: true, idempotent: true, parameters: [key], description: "Exige cliente e itens ativos da conta. PRODUTO identifica variante; SERVICO identifica cadastro de serviço. Preço unitário informado pela integração. O operador é o administrador do token. Produtos têm baixa transacional de estoque na abertura, como no ERP. Sem faturamento antecipado, gateway ou documento fiscal." }),
  },
  "/servicos/ordens/{id}": {
    get: operation("Consultar ordem de serviço", "ordens-servico:ler", { result: orderResult, parameters: [id] }),
    patch: operation("Editar ordem de serviço", "ordens-servico:editar", { body: "EditarOrdemServico", result: orderResult, parameters: [id], description: "Envia apenas os campos alterados. itens, quando informado, substitui o conjunto completo, devolvendo o estoque antigo e baixando o novo na mesma transação. Não permite ordens faturadas, canceladas ou com combos." }),
  },
  "/servicos/ordens/{id}/efetivar": { post: operation("Faturar ordem de serviço", "ordens-servico:efetivar", { body: "FaturarOrdemServico", result: "OrdemServicoCriada", parameters: [id, key], description: "Fatura a OS e cria uma única receita efetivada com a categoria e a conta operacional informadas. Respeita restrições de datas. Não permite OS cancelada, faturada, com combos ou cobranças ativas. Repetir a mesma chave retorna o resultado original, sem duplicar receita." }) },
  "/servicos/ordens/{id}/estornar": { post: operation("Estornar faturamento da ordem", "ordens-servico:estornar", { body: "Estorno", result: "OrdemServicoCriada", parameters: [id, key], description: "Apenas OS faturada sem cobranças ativas. Desfaz o lançamento de faturamento manual e retorna a OS a APROVADA, conforme o ERP. Preserva itens e saída de estoque. Não realiza reembolso externo; faturamentos com outros vínculos são bloqueados." }) },
};
export const operacoesSchemas = {
  Estorno: { type: "object", additionalProperties: false, example: {} },
  EfetivarParcela: { type: "object", additionalProperties: false, required: ["dataPagamento", "metodoPagamento"], properties: { ...paymentFields, valorRecebido: decimal, novoVencimento: date }, example: { dataPagamento: "2026-12-14", metodoPagamento: "PIX", contaFinanceiraId: 1 } },
  ParcelaMovimentada: { type: "object", properties: { data: { type: "object", properties: { parcelaId: positiveId, lancamento: ref("Lancamento") } }, replay: { type: "boolean" } } },
  ParcelaResposta: envelope("Parcela"), ParcelasPaginadas: page("Parcela"), ParcelasDoLancamento: { type: "object", properties: { data: { type: "array", items: ref("Parcela") } } },
  LancamentosDaVenda: { type: "object", properties: { data: { type: "array", items: ref("Lancamento") } } },
  EstoquePaginado: page("MovimentacaoEstoque"), MovimentacaoEstoque: { type: "object", properties: { id: positiveId, Uid: { type: "string" }, tipo: { type: "string" }, quantidade: { type: "string" }, custo: { type: "string" }, data: { type: "string", format: "date-time" }, status: { type: "string" }, notaFiscal: { type: "string", nullable: true }, vendaId: nullableId, ordemId: nullableId } },
  Servico: { type: "object", properties: { id: positiveId, Uid: { type: "string" }, ...serviceFields, preco: { type: "string" } } },
  ServicosPaginados: page("Servico"), ServicoResposta: envelope("Servico"), ServicoCriado: { type: "object", properties: { data: ref("Servico"), replay: { type: "boolean" } } },
  NovoServico: { type: "object", additionalProperties: false, required: ["nome", "preco"], properties: serviceFields, example: { nome: "Manutenção", preco: "150.00", status: true } },
  EditarServico: { type: "object", additionalProperties: false, minProperties: 1, properties: serviceFields },
  SituacaoServico: { type: "object", additionalProperties: false, required: ["status"], properties: { status: { type: "boolean" } } },
  NovaOrdemServico: { type: "object", additionalProperties: false, required: ["data", "clienteId", "itens"], properties: orderFields, example: { data: "2026-12-14", clienteId: 1, itens: [{ id: 1, tipo: "SERVICO", quantidade: 1, valor: "150.00" }] } },
  EditarOrdemServico: { type: "object", additionalProperties: false, minProperties: 1, properties: orderFields },
  FaturarOrdemServico: { type: "object", additionalProperties: false, required: ["dataPagamento", "metodoPagamento", "contaFinanceiraId", "categoriaId"], properties: { ...paymentFields, categoriaId: positiveId }, example: { dataPagamento: "2026-12-14", metodoPagamento: "PIX", contaFinanceiraId: 1, categoriaId: 1 } },
  OrdemServico: { type: "object", properties: { id: positiveId, Uid: { type: "string" }, clienteId: nullableId, operadorId: positiveId, data: { type: "string", format: "date-time" }, status: { type: "string" }, descricao: { type: "string", nullable: true }, descricaoCliente: { type: "string", nullable: true }, garantia: { type: "string" }, desconto: { type: "number" }, valorTotal: { type: "number" }, possuiCombos: { type: "boolean" }, itens: { type: "array", items: { type: "object", properties: { id: positiveId, produtoId: nullableId, servicoId: nullableId, tipo: { type: "string" }, itemName: { type: "string" }, quantidade: { type: "integer" }, valor: { type: "number" } } } } } },
  OrdemServicoResposta: envelope("OrdemServico"), OrdensServicoPaginadas: page("OrdemServico"), OrdemServicoCriada: { type: "object", properties: { data: ref("OrdemServico"), replay: { type: "boolean" } } },
};
