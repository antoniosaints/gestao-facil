# Backend do Gestão Fácil

## Leitura financeira da Dashboard

`/lancamentos/graficos/saldo-mensal` aceita `detalhar=true` para incluir composição mensal e comparação com o mesmo número de meses anteriores, mantendo a série legada e sua base por vencimento. `/lancamentos/relatorios/totais?composicao=true` acrescenta a composição do saldo atual por conta na mesma leitura do saldo consolidado, com permissão de nível 3. Valores sem conta e arredondamentos permanecem explícitos para conciliar a soma. Não há migration ou configuração nova. Contratos, bases e regressões em [app/services/README.md](app/services/README.md#leitura-financeira-da-dashboard).

## Indicadores de empréstimos

`GET /emprestimos/resumo` entrega total emprestado, recebido real, a receber nominal e parcelas em atraso, em centavos, junto das contagens de contratos e parcelas. Compartilha os filtros da tabela e considera todos os resultados da conta autenticada, com a permissão existente de visualização. Contrato e validação em [app/services/README.md](app/services/README.md#indicadores-de-empréstimos).

## Previsão mensal das contas financeiras

`GET /lancamentos/contas` e `GET /lancamentos/contas/getDataTable` aceitam `previsaoMes=AAAA-MM` opcional. Retornam saldo previsto com as pendências do mês de Brasília, preservando o saldo atual e o contrato de chamadas sem esse parâmetro. A ordenação por previsão ocorre antes da paginação. Contrato e testes em [app/services/README.md](app/services/README.md#previsão-mensal-de-saldo-por-conta). Não exige migration, dependência ou configuração nova.

## Score e acompanhamento do cliente

O detalhe também permite selecionar dívidas por mês/período, exportar PDF e gerar checkout Mercado Pago, com escolha de PIX/boleto/cartão pelo cliente. A cobrança financeira só nasce no webhook após a escolha. O PDF também oferece PIX manual com a chave das configurações, sem baixa automática. Esse fluxo exige as migrations `20261222010000_cobranca_cliente_periodo` e `20261222020000_checkout_cliente_pix_manual`, e cliente Prisma atualizado. Para instalar em outro ambiente aprovado, revise as migrations pendentes, aplique `npx prisma migrate deploy` e execute `npx prisma generate`. Não há variáveis ou dependências novas. Regras e contrato em [app/services/clientes/README.md](app/services/clientes/README.md#cobrança-por-período).

A listagem desktop aceita `sortBy=score&order=asc|desc` em `/clientes/getDataTable`, com ranking global dos clientes filtrados antes da paginação e desempate por ID crescente.

As listagens de clientes (desktop/mobile) e `/clientes/:id/estatisticas` incluem score financeiro interno de 0 a 100. O detalhe também fornece saldos a receber/a pagar no mês, evolução por vencimento e pagamento nos últimos seis meses e próximos vencimentos. O cálculo considera pontualidade, proporção do saldo vencido, dias e constância dos atrasos; clientes sem histórico recebem 50 com indicação própria. Não exige migration nem variáveis novas. Fórmula, faixas, contratos e testes em [app/services/clientes/README.md](app/services/clientes/README.md).

## App API · integrações externas

Ative o app gratuito **API** na App Store. Administradores (`root` e `admin`) de contas ativas gerenciam tokens em **API**, na rota do frontend `/integracoes/api`. Sessões de suporte não podem gerenciar credenciais. Na criação, informe nome, início opcional, validade obrigatória e as permissões desejadas de produtos/estoque, vendas, financeiro, serviços e ordens de serviço (listadas no Scalar e na tela de criação do token). Nenhuma permissão é implícita. O segredo aleatório `gf_…` aparece uma única vez; o banco guarda apenas SHA-256 e prefixo de identificação. Não compartilhe nem coloque o segredo em aplicações frontend.

Documentação interativa **Scalar**: `/api/integracao/docs`. Contrato **OpenAPI 3.0.3**, compatível com ferramentas Swagger: `/api/integracao/openapi.json`. O JavaScript do Scalar é servido pelo próprio backend, com telemetria e persistência de autenticação desabilitadas. Requer Node.js 22.12 ou superior; o Dockerfile usa Node 22.

Base pública versionada: `/api/integracao/v1`. Todas as operações exigem `Authorization: Bearer <token>` e são isoladas pela conta da credencial. Verificamos validade, revogação, conta ativa, vínculo/papel ativo do administrador e app API ativo a cada chamada, independentemente de `REQUIRED_JWT`. Tokens de integração não concedem sessões do ERP. Revogação, desativação do app ou rebaixamento/inativação do administrador bloqueiam novas chamadas; operações em andamento podem concluir. A gestão pode listar e revogar tokens mesmo após desativar o app.

```bash
curl "$API_BASE/api/integracao/v1/produtos?page=1&pageSize=20" \
  -H "Authorization: Bearer $GESTAO_API_TOKEN"
```

POST `/produtos`, `/vendas`, `/servicos`, `/servicos/ordens` e ações de efetivação/estorno exigem `Idempotency-Key` (1–100 caracteres alfanuméricos, ponto, hífen, dois-pontos ou sublinhado). Repita a chave com os mesmos dados em uma tentativa posterior: a API devolve `200` e `replay: true`; uma criação nova retorna `201` e `replay: false`. Outros dados com a mesma chave retornam `409`. A operação e a reserva da chave são gravadas na mesma transação. Reposição e descarte não possuem replay automático: não repita uma operação sem conferir o resultado.

IDs de produto referem-se à variante. Edição compartilha nome/descrição/categoria entre as variantes do mesmo produto base; situação ativa/desativa todas elas. Estoque só é alterado pelas movimentações de estoque, vendas ou ordens. Produtos legados sem produto base precisam ser regularizados no ERP antes de editar/situar pela API. As vendas aceitam produtos e serviços ativos, quantidade inteira, preço informado pela integração e data civil `YYYY-MM-DD` de Brasília; identificam o vendedor pelo administrador do token. Mantêm a baixa de estoque do fluxo atual, inclusive em orçamento/andamento, e registram pagamento pendente. Combos, cobranças/reembolsos em gateways e emissão fiscal permanecem nos módulos próprios do ERP.

A API também oferece:

- Financeiro: receitas, despesas, lançamentos, categorias, contas, saldo e previsão. Os filtros de situação usam as parcelas, e PENDENTE inclui lançamentos parcialmente quitados e atrasados. `GET /financeiro/parcelas`, `GET /financeiro/parcelas/:id` e `GET /financeiro/lancamentos/:id/parcelas` permitem localizar e consultar as parcelas.
- `POST /financeiro/parcelas/:id/efetivar` exige `financeiro:efetivar`, `dataPagamento`, `metodoPagamento` e uma chave de idempotência. Aceita `contaFinanceiraId` e `valorRecebido`. Pagamento parcial cria uma parcela para o saldo, exigindo `novoVencimento` (cartões seguem o vencimento da fatura). Usa os lançamentos existentes. `POST /financeiro/parcelas/:id/estornar`, com corpo `{}`, exige `financeiro:estornar`. Ambos sincronizam lançamento e venda e respeitam as regras dos cartões, datas e recorrência. Movimentações técnicas, ignoradas ou com cobranças ativas são bloqueadas.
- Serviços: `GET/POST /servicos`, `GET/PATCH /servicos/:id` e `PATCH /servicos/:id/situacao`. Escopos `servicos:ler`, `servicos:criar` e `servicos:editar`. Desativação preserva o histórico.
- Ordens: `GET/POST /servicos/ordens`, `GET/PATCH /servicos/ordens/:id`, `POST /servicos/ordens/:id/efetivar` e `POST /servicos/ordens/:id/estornar`. Escopos próprios `ordens-servico:ler/criar/editar/efetivar/estornar`. Abertura baixa estoque transacionalmente. Faturamento cria uma única receita quitada; estorno desfaz esse faturamento e reabre a OS como APROVADA, preservando itens e estoque. Bloqueia movimentação de OS com combos ou cobranças ativas. PATCH não permite OS faturada/cancelada nem alteração arbitrária do operador ou da conta.
- `GET /produtos/:id/movimentacoes` consulta o histórico de estoque. `GET /vendas/:id/lancamentos` consulta os lançamentos vinculados, exigindo tanto `vendas:ler` quanto `financeiro:ler`. Detalhe da venda inclui serviços e pagamentos.

As novas permissões aparecem na tela de tokens; tokens antigos não recebem permissões adicionais automaticamente. Exemplos, formatos e respostas estão no Scalar/OpenAPI. Esta ampliação reutiliza as tabelas existentes e não exige uma nova migração.

Para instalar em um ambiente aprovado, aplique `20261211140000_api_integracoes` com `npx prisma migrate deploy` e gere o cliente (`npm run build`). A migration adiciona somente `ApiToken` e `ApiOperacao` com índices e chaves estrangeiras; não reescreve produtos, vendas ou credenciais existentes. Não execute `migrate dev`, `db push` ou `seed` em banco compartilhado para instalar este app.

Validação: `npm run test:api`, `npm run type-check` e `npm run build`. Os testes de política não usam banco de dados e verificam permissões, expiração, revogação, vínculo à conta, falhas de autenticação, schemas, idempotência e contrato OpenAPI. `PUBLIC_API_OPERATIONS_QA=1 node --import tsx scripts/validatePublicApiOperations.ts` valida SQL e HTTP reais, repetição/concorrência, isolamento entre contas e rollback. O script exige uma conexão MySQL com autorização para criar um banco descartável: não copia dados, usa somente fixtures sintéticas, desliga notificações e remove esse banco ao terminar.

## Painel financeiro e planejamento

O painel `/lancamentos/dashboard/visao-geral` resume apenas contas de finalidade `OPERACIONAL`. Contas técnicas `CAIXINHA` e `CARTAO` não aparecem em `contas` nem entram no saldo inicial, indicadores ou gráficos. O saldo reservado é consultado separadamente em caixinhas. Depósitos/saques entre uma conta e uma caixinha e pagamentos de fatura continuam contabilizando o lado operacional; a contrapartida técnica não duplica valores. Contas operacionais com `ignorarNosCalculos` permanecem no resumo individual, fora dos totais gerais. A conta da parcela prevalece sobre a do lançamento, inclusive ao excluir controles técnicos.

`/lancamentos/cartoes/lancamentos-disponiveis` pagina todas as despesas avulsas ou parceladas elegíveis da conta autenticada, sem recorte de período, com busca por descrição ou `Uid`. O vínculo usa somente as parcelas pendentes, ativas e sem vínculo de cartão; as já pagas preservam vencimento, valor e histórico. Recorrências e movimentações gerenciadas de empréstimos, caixinhas e pagamentos de cartão não são oferecidas para vínculo.

Ao vincular uma despesa existente, o primeiro vencimento pendente define o ciclo inicial do cartão. As demais parcelas mantêm a distância em meses dos vencimentos originais, sem recalcular o avanço pelo dia de cada uma. Assim, originais de 25/01, 25/02, 26/03 e 25/04 num cartão com vencimento dia 25 ficam em janeiro, fevereiro, março e abril; março não é empurrado para abril. Parcelas originalmente no mesmo mês continuam no mesmo ciclo, intervalos maiores e parcelas já pagas no meio da série preservam o espaçamento, e faturas quitadas são puladas com adiamento das seguintes. Compras novas continuam usando a data de compra e o fechamento.

Para vínculos antigos com meses pulados/repetidos, **Cartão de crédito → Recalcular faturas** (`POST /lancamentos/cartoes/lancamentos/:id/recalcular-vinculo`) restaura os snapshots originais e reaplica a regra na mesma transação. Redistribui os valores das faturas abertas, preserva parcelas pagas fora do vínculo e não gera pagamento nem movimentação extra. Parcelas vinculadas efetivadas ou faturas pagas continuam impedindo o recálculo. A correção não altera automaticamente vínculos existentes nem exige migration.

Regressões: `node --import tsx --test app/controllers/financeiro/dashboard.test.ts app/services/financeiro/planejamentoService.test.ts app/services/financeiro/planejamentoPolicy.test.ts` (dados simulados, sem banco).

## Datas dos lançamentos financeiros

As listagens desktop (`/lancamentos/getDataTable`) e mobile (`/lancamentos/mobile/data`) selecionam o lançamento quando qualquer parcela tiver `vencimento` dentro de `inicio`/`fim`, incluindo os limites. O filtro não usa `dataLancamento` do cabeçalho nem reduz as parcelas retornadas. É combinado via `AND` com status, modalidade, conta, categoria, cliente e parcelas ignoradas, preservando `contaId`. Parcelados, parciais, valores fixos e recorrências já geradas seguem a mesma regra; a entrada de número zero também conta. Os cards de resumo preservam seus critérios próprios de vencimento/data de pagamento.

`POST /lancamentos/alterar-em-massa` aceita também `contasFinanceiroId` (ID inteiro positivo de conta operacional do tenant), além de categoria/cliente. Para conta padrão, `services/financeiro/contaPadraoLancamentosLoteService.ts` valida a seleção de 1 a 500 lançamentos e altera somente `LancamentoFinanceiro.contasFinanceiroId` em transação: nenhuma parcela paga ou aberta é gravada. O lote é atômico; IDs indisponíveis, conta externa/técnica, movimentos protegidos e quitação legada sem conta própria que mudaria de conta por herança recusam o lote. Bloqueios de cabeçalhos/parcelas e revalidação preservam esse contrato.

As próximas efetivações, inclusive em lote e na API integrada, priorizam conta explicitamente escolhida no pagamento, conta padrão do lançamento e conta da parcela, nessa ordem; os dados das quitações existentes e o cálculo da conta efetiva são preservados. O acompanhamento retorna `contaFinanceiraPadrao` separado de `contaFinanceiraId` para sugerir a conta sem mudar a classificação da movimentação. Testes unitários: `node --import tsx --test --test-force-exit app/services/financeiro/contaPadraoLancamentosLoteService.test.ts`. Validação SQL opt-in: `FINANCEIRO_QA_CONTA_PADRAO=1 npx tsx scripts/validateContaPadraoLancamentosLote.ts`; cria somente dados sintéticos e reverte tudo ao terminar. Não requer migration.

**Comprovantes de quitação:** POST `/lancamentos/:id/comprovante-pdf` e `/lancamentos/parcelas/:id/comprovante-pdf`, com JWT, recebem `{ formato: "A4" | "80mm", mensagem?: string }` (A4 por padrão; mensagem de até 2.000 caracteres). Retornam um PDF para download, com identificação/logo da empresa, cliente/fornecedor, referência, valores efetivamente quitados e datas em Brasília. O comprovante do lançamento inclui somente parcelas pagas e sinaliza quitação parcial se houver abertas; o individual exige a parcela quitada. Não grava dados nem chama gateways. O endpoint legado `/lancamentos/parcelas/:id/recibo` usa o mesmo fluxo. Contrato e testes em [Services](app/services/README.md).

A exclusão local de cobranças operacionais (`DELETE /lancamentos/cobrancas/deletar/:id`) limpa transacionalmente reservas e vínculos restritivos em todas as cobranças elegíveis, incluindo pagamentos numéricos cancelados/estornados. Parcelas liquidadas, cobranças efetivadas e origens internas continuam protegidas. Não altera parcelas/lançamentos nem chama o gateway. Regressão SQL: defina `FINANCEIRO_QA_EXCLUSAO_COBRANCA=1` e execute `npx tsx scripts/validateOperationalChargeDeletion.ts`; usa dados sintéticos com rollback. Detalhes em [Services](app/services/README.md).

`GET /lancamentos/parcelas/tabela` atende à visão por parcelas no desktop e no mobile com JWT e isolamento por `contaId`. Aceita `page`, `pageSize`, `search`, `sortBy`, `order` e os filtros financeiros existentes. Retorna `{ data, total, page, pageSize, totalPages }`; `id` identifica a parcela e `lancamentoId` o lançamento de origem. A descrição é do lançamento, `descricaoParcela` preserva o complemento, e valor/datas/status são individuais. Cada linha inclui `cliente: { id, nome } | null` do lançamento de origem para exibir o nome abaixo da descrição, selecionando apenas esses campos na mesma consulta. Período, pago/pendente/atrasado, conta efetiva e flag ignorado correspondem à mesma parcela. Parcial seleciona lançamentos com parcelas pagas e abertas; modalidade/categoria/cliente/busca e limites de valor total continuam no lançamento. Ordenação permite descrição, categoria, tipo, número, valor, vencimento, dataPagamento e id, com desempate por id. A linha também retorna `modalidade: "AVISTA" | "PARCELADO" | "RECORRENTE"` do lançamento de origem: existência de recorrência (inclusive pausada) prevalece; sem ela, `recorrente=true` indica parcelado e `false` indica à vista. A classificação coincide com os filtros e independe do recorte/paginação das parcelas. A consulta seleciona apenas o ID da recorrência para essa classificação. A paginação consulta `ParcelaFinanceiro` diretamente, sem expandir cabeçalhos já paginados. Não altera os contratos das listagens agrupadas nem exige migração.

**Lotes de parcelas:** os endpoints POST `/lancamentos/parcelas/pagar-multiplas`, `/estornar-multiplas`, `/excluir-multiplas` e `/ignorar-multiplas` (os três últimos também sob `/lancamentos/parcelas`) recebem `{ parcelas: number[] }`. Efetivação aceita `dataPagamento`, `metodoPagamento` e `contaPagamento`; ignorar exige `ignorado: boolean`. Os caminhos e o envelope `{ status, message, data }` são preservados. A implementação fica em `controllers/financeiro/parcelasLote.ts`, reexportada pelo controller anterior.

Cada resposta contém a contagem real (`efetivadas`, `estornadas`, `excluidas` ou `atualizadas`) e `ignoradas: [{ id, motivo }]`. Um lote válido sem elegíveis retorna **200 com zero e os motivos**, permitindo tratar lotes parciais e inteiramente pulados da mesma forma. IDs ausentes ou de outra conta recebem um motivo genérico, sem dados de terceiros. Movimentos de empréstimos, caixinhas e técnicos de cartão são pulados; compras vinculadas ao cartão continuam passando pelos serviços próprios na efetivação/estorno. Pagas são puladas na efetivação; pendentes no estorno. Data, método, conta de pagamento e efetivação futura continuam validados no backend antes de iniciar os pagamentos.

Efetivação, estorno e ignorado usam uma transação por item para desfazer integralmente a parcela bloqueada sem desfazer as anteriores permitidas. Erros operacionais conhecidos são relatados por parcela; falha técnica interrompe as restantes, com `interrompido: true`, preservando a contagem do que foi concluído e informando quais não foram processadas. Exclusão usa uma transação única com bloqueios de cabeçalhos/parcelas em ordem estável, compartilhada com a exclusão individual: recarrega status/vínculos, conta todo o cronograma e preserva ao menos uma parcela por lançamento, inclusive quando toda a seleção contém suas parcelas. Pagas, cobranças operacionais ou de cliente, cartões protegidos e a única/última parcela são pulados. O cursor de recorrência e a propagação de status/vendas/socket usam somente os registros efetivamente alterados. Não há migração.

Validação dos lotes: `node --import tsx --test --test-force-exit app/controllers/financeiro/parcelasLote.test.ts app/services/financeiro/parcelasLoteService.test.ts app/services/financeiro/parcelaFinanceiraPolicy.test.ts`. `FINANCEIRO_QA_LOTE=1 node --import tsx scripts/validateParcelasLote.ts` executa 13 verificações SQL em duas contas sintéticas com rollback obrigatório, incluindo lote misto, cobranças, movimentações protegidas, isolamento de conta e preservação da última parcela. A flag é exclusiva de QA e não é necessária ao runtime.
O DTO da visão por parcelas também inclui `pago`, `contaFinanceira`, `contasFinanceiroId` do cabeçalho, `clienteId`, o flag individual `ignoradoParcela`, `cartaoVinculo.fatura` e `CobrancasFinanceiras` (somente id/link). Esses campos permitem executar as ações existentes diretamente na listagem e preencher os formulários com conta, cliente e contexto de cartão. `ignorado` preserva a indicação efetiva (parcela ou cabeçalho), enquanto `ignoradoParcela` é usado para editar/alternar somente a parcela. Efetivação, estorno, edição, exclusão, ignorado e geração de cobrança reutilizam os endpoints já existentes, mantendo suas validações.

Validação: `node --import tsx --test --test-force-exit app/controllers/financeiro/queryFilters.test.ts app/controllers/financeiro/tablePeriod.test.ts app/controllers/financeiro/parcelasListingPolicy.test.ts app/modofacil/tests/financeSummaryTable.test.ts app/services/financeiro/financialDatePolicy.test.ts`. `FINANCEIRO_QA_FILTROS=1 node --import tsx scripts/validateFinancialFilters.ts` executa 70 verificações SQL com dados sintéticos em transação sempre revertida, inclusive cronograma completo, precisão do instante `createdAt` e paginação/status/conta/isolamento da visão por parcelas.

O financeiro usa dias de Brasília em **UTC-3**, independentemente do fuso do servidor. `app/helpers/financialDate.ts` concentra início/fim de dia e mês, aritmética de parcelas/recorrências, agrupamentos e formatação. Criação, edição, entrada, vencimento, pagamento, filtros, status e relatórios reutilizam essa regra. Um instante `2026-12-08T02:30:00Z` pertence ao dia **07/12/2026** e é normalizado para `2026-12-07T03:00:00.000Z` (meia-noite UTC-3).

Os endpoints financeiros aceitam `YYYY-MM-DD` como dia civil e preservam a compatibilidade com ISO contendo fuso; o Modo Fácil aplica o mesmo contrato aos lançamentos, parcelas e recorrências. Strings ISO sem fuso são interpretadas como horário de Brasília nos helpers financeiros. Datas técnicas como `createdAt` continuam sendo instantes. Não é necessário configurar `TZ` nem alterar o schema do banco. Esta correção não reescreve registros históricos: lançamentos já gravados no dia errado exigem conferência individual da data pretendida.

Regressão de fuso (UTC, Brasília, Los Angeles e Tóquio), gravação e políticas: `node --import tsx --test --test-force-exit app/services/financeiro/financialDatePolicy.test.ts`. O encerramento forçado permite finalizar o runner após os testes, pois imports dos serviços inicializam conexões de filas.


API principal do sistema, workers assíncronos, integrações externas e partes legadas renderizadas no servidor.

## Pagamento do cliente no Ourive

Ordens de conserto e encomendas armazenam `antecipacaoCliente` (total já pago, em reais) e `formaPagamentoCliente` (enum `MetodoPagamento`, como PIX, dinheiro e cartão). A forma é obrigatória quando há antecipação positiva. Ambos podem ser informados no cadastro, na edição geral ou em `PATCH /api/v1/ourive/ordens/:id/pagamento-cliente`, que exige a capacidade `RECEBER` e os dois campos no corpo. Essa ação substitui o total antecipado, registra os valores anterior e atual no histórico e bloqueia ordens faturadas. O saldo do cliente continua sendo o valor aprovado menos a antecipação, limitado a zero; a receita na entrega usa a forma escolhida, com `OUTRO` para ordens legadas sem método.

Antes de publicar esta versão, execute `npx prisma migrate deploy` para aplicar `20261013010000_ourive_forma_pagamento_cliente` e gere o cliente Prisma com o build. Ordens existentes preservam o valor antecipado e iniciam com método nulo; ao registrar ou editar uma antecipação positiva, selecione a forma de pagamento. Validação local do domínio: `node --import tsx --test app/services/ourive/*.test.ts`.

## Homologação fiscal

O app Notas Fiscais integra NFS-e, NF-e e NFC-e à Geranet por padrão; São Mateus do Maranhão ainda pode usar o legado D2TI para NFS-e. A configuração por conta precisa de dados legais, município IBGE, parâmetros fiscais e certificado A1; NFC-e também exige CSC. A emissão NFS-e Geranet atual envia `padraoNacional: "sim"`, portanto a cobertura e a adesão do município precisam ser confirmadas antes da implantação. Em `/api/v1/notas-fiscais/homologacao/geranet`, a API verifica a credencial Geranet sem emitir documento. As rotas de emissão de teste em `/homologacao/nfs-e/emitir` e `/homologacao/vendas/:vendaId/documentos` recusam chamadas se o ambiente salvo não for `HOMOLOGACAO`. NFS-e avulsa usa um tomador cadastrado e retorna o resultado síncrono; NF-e/NFC-e usam venda faturada e passam pelo worker fiscal. A autorização final depende da Geranet e da autoridade fiscal, portanto o status deve ser acompanhado no histórico.

### Chave de criptografia fiscal

Antes de salvar um certificado A1, token D2TI, CSC ou CSRT, configure `FISCAL_CERTIFICATE_ENC_KEY` com 64 caracteres hexadecimais (32 bytes aleatórios) no ambiente da API. O `env.example` mostra como gerar o valor. Em produção, configure a mesma chave no gerenciador de segredos de todas as instâncias da API e do worker fiscal e reinicie os processos para carregá-la. Mantenha um backup seguro: trocar ou perder a chave impede a leitura das credenciais já cifradas. Se já existirem credenciais salvas, restaure a chave original em vez de gerar outra; sem ela, será necessário cadastrar novamente as credenciais afetadas.

`GET /api/v1/notas-fiscais/configuracao` informa `criptografiaFiscalDisponivel` sem expor a chave. A aba Integração bloqueia o envio do A1 e do token D2TI enquanto a chave estiver ausente e distingue um certificado salvo de um certificado utilizável. A API responde `503` com `certificate_encryption_unavailable` ou `credential_encryption_unavailable` caso seja chamada diretamente sem a chave. A existência da chave não prova que ela é a chave original nem que o certificado e sua senha são válidos; faça uma emissão de homologação para validar o fluxo completo.

`GET /api/v1/notas-fiscais/vendas/sem-documento` mantém a resposta simples com `limit` para clientes existentes e, quando recebe `pageSize`, devolve `page`, `pageSize`, `total` e `totalPages` para a tabela de NF-e/NFC-e. Aceita `search` por código da venda, nome ou documento do cliente e ordenação limitada a código, data e valor. `GET /api/v1/notas-fiscais/vendas/sem-documento/select2` devolve `{ results: [{ id, label, caminho }] }` para o seletor de homologação; aceita `search` e `id` para recuperar a opção selecionada. Ambas as consultas são limitadas à conta autenticada e a vendas faturadas sem documento fiscal ativo.

Para NF-e, o CPF/CNPJ precisa ser válido e pertencer ao cliente **vinculado à venda**; um cliente apenas cadastrado não basta. A API distingue venda sem cliente, cadastro sem documento e documento inválido, aceitando CPF/CNPJ com ou sem pontuação. `GET /api/v1/notas-fiscais/vendas/:vendaId/cliente` consulta esse vínculo e `PATCH` no mesmo caminho com `{ "clienteId": 123 }` permite associar um cliente com documento válido a uma venda faturada sem nota ativa. O cadastro de clientes normaliza CPF/CNPJ e CEP para dígitos, valida CPF/CNPJ pelos dígitos verificadores e CEP com 8 dígitos, e persiste número e bairro do endereço para NFS-e.
As emissões NFS-e Geranet e D2TI também rejeitam CPF/CNPJ inválido do tomador antes de transmitir; `GET /clientes/:id` expõe `documentoValido` para a conferência visual do cadastro. O payload de NF-e/NFC-e envia telefone sem pontuação à Geranet mesmo quando o formulário o exibe com máscara.

### Relatório de notas fiscais

`GET /api/v1/notas-fiscais/documentos` mantém o contrato legado `{ data, pagination }`. Quando recebe `pageSize`, também retorna `page`, `pageSize`, `total` e `totalPages` para a `DataTable`. A consulta aceita `tipo`, `status`, `ambiente`, `inicio`, `fim`, `search`, `sortBy` e `order`, sempre limitada ao `contaId` autenticado. Datas no formato `AAAA-MM-DD` consideram o dia fiscal inteiro no fuso de Brasília; `fim` é inclusivo na interface. A busca alcança número, RPS, chave, venda e cliente. `GET /documentos/resumo` agrupa autorizadas, homologadas, em andamento, incertas, com falha e canceladas, além do valor autorizado; usa os mesmos filtros de tipo, ambiente, período e busca, ignorando `status` para manter o panorama. A resposta de cada nota indica `xmlDisponivel` e `pdfDisponivel`; o detalhe continua em `GET /documentos/:id`. O reprocessamento só aceita NF-e/NFC-e `PENDENTE` ou `FALHA_REPROCESSAVEL`; estados incertos exigem conferência no provedor antes de uma nova tentativa.

`GET /api/v1/notas-fiscais/documentos/painel` alimenta o painel de notas. Exige `inicio` e `fim` em `AAAA-MM-DD`, aceita até 366 dias e limita tudo ao `contaId` autenticado. Retorna KPIs e valores autorizados comparados ao período anterior de igual duração, taxa de autorização, distribuição por tipo/status, série diária de registros e autorizações e seis documentos em andamento ou com problema mais antigos no período. O relatório operacional mostra filtros em painel lateral e deixa os indicadores no painel.

## Validação da W-API — 18/11/2026

Revisão restrita aos 24 endpoints já usados pelo `WApiClient`, comparados com a [documentação oficial](https://docs.w-api.app/api-integration/create-instance) e a coleção `W-API.postman_collection.json` fornecida. Nenhuma ação ou rota de produto foi adicionada.

| Grupo | Endpoints existentes conferidos |
| --- | --- |
| Criação | `POST /v1/client/create-instance` |
| Instância | `GET /v1/instance/{qr-code,pairing-code,restart,disconnect,status-instance,device,fetch-instance}` |
| Mensagens | `POST /v1/message/{send-text,send-image,send-audio,send-video,send-document,send-location,send-contact,read-message}` |
| Webhooks | `PUT /v1/webhook/update-webhook-{connected,disconnected,delivery,received,message-status,chat-presence}` |
| Pagamentos | `POST /v1/payment/pix/create` e `POST /v1/payment/card/subscribe` |

- Criação continua com `apiKey` no corpo, sem Bearer ou `instanceId`; mantém LITE e sete dias de teste. A coleção inclui Bearer e `instanceId` indevidos nesse exemplo; a documentação e seu snippet de criação são a referência.
- As operações de instância continuam com Bearer e um único `instanceId` na query. O pareamento exige `phoneNumber`. O retorno de `device` usa `connectedPhone`; seu `status` é o recado do perfil e não deve alterar a conexão.
- `messageId` nos envios é reservado à mensagem citada; o ID interno permanece local. Documentos exigem extensão, preenchida pelo campo explícito, nome ou caminho da URL, sem usar a query da URL.
- Erros de negócio em HTTP 200 são rejeitados também nas consultas e na configuração dos webhooks. `webhookDelivery` confirma envio; `RECEIVED` confirma entrega e `READ`, leitura. Esses dois status têm identidades de evento distintas para não perder a leitura na deduplicação. Mídia em `msgContent.message` é preservada no envelope compacto.
- PIX e cartão mantêm os campos `payerEmail` e `webhookPaymentUrl`. Não copiar a query duplicada dos exemplos de pagamento da coleção.

Validação: `npm run test:whatsapp-webhook` cobre contratos de requisição com adapter HTTP simulado e regressões de interpretação dos callbacks; `npm run type-check` confere os tipos do backend. Esta revisão não executa ações na conta W-API: não cria instâncias, cobra pagamentos, envia mensagens ou modifica webhooks reais. O funcionamento com credenciais reais depende da instância e da disponibilidade do provedor.

A sincronização existente consulta `status-instance` e `fetch-instance` em paralelo: a conexão tem prioridade sobre os metadados e um retorno válido continua sendo persistido mesmo se a outra consulta falhar. Instância desconectada limpa `numeroConectado`; se nenhuma consulta informar conexão válida, o status anterior é preservado e a falha fica em `ultimoErro`. A sincronização não depende de `device`.

O erro HTTP 400 de `device` com a mensagem “não possui IP ou porta configurados” retorna `result.available: false`, motivo `INSTANCE_NOT_PROVISIONED` e um aviso legível. A ação existente sincroniza o status, limpa os dados antigos do aparelho e continua retornando a instância; as telas exibem um aviso. Outros erros (inclusive autenticação, servidor e outros HTTP 400) continuam sendo propagados.

Validação real em 18/11/2026: `syncAllInstances` e a ação `device` existente foram executados com chamadas externas limitadas aos três GETs de consulta. “Numero Principal” passou de `CONECTADA` para `DESCONECTADA` e “Entrada” permaneceu `DESCONECTADA`; ambas retornaram o aviso de aparelho indisponível sem interromper a consulta. Tokens e segredos foram preservados. Evidência sanitizada: `output/wapi-readonly/2026-11-18-sync-validation.json` na raiz do projeto.

## Stack

- Node.js + TypeScript
- Express 5
- Prisma + MySQL
- Redis + BullMQ
- Socket.IO
- JWT
- Express Handlebars
- Web Push, email, Mercado Pago, AbacatePay, Asaas, Gemini, W-API/WhatsApp e armazenamento S3/R2 compatível

## Estrutura principal

```text
backend/
├── app/
│   ├── controllers/
│   ├── middlewares/
│   ├── queues/
│   ├── routers/
│   ├── schemas/
│   ├── services/
│   ├── utils/
│   ├── workers/
│   └── server.ts
├── prisma/
├── public/
├── views/
├── generated/
├── Dockerfile
├── docker-compose.yml
├── ecosystem.config.js
└── package.json
```

Leituras complementares:

- `ARCHITECTURE.md`
- `app/README.md`
- `prisma/README.md`
- `app/controllers/README.md`
- `app/routers/README.md`
- `app/services/README.md`
- `app/workers/README.md`

## Como a aplicação sobe

Entrada principal:

- `app/server.ts`

Esse bootstrap:

- registra o motor Handlebars;
- habilita CORS;
- monta a rota `/api/printer`;
- serve arquivos estáticos de `public/`;
- preserva o corpo bruto em `req.rawBody` durante o parse JSON para validação de webhooks assinados;
- registra `RouterMain`;
- inicializa Socket.IO;
- escuta a porta definida em `PORT`.

## Cobrança da mensalidade SaaS

- A renovação da mensalidade da conta usa o endpoint `GET /api/contas/assinatura/checkout`.
- O gateway dessa renovação vem de `Contas.gateway`, sincronizado globalmente pelo painel do superadmin em `GET/POST /api/admin/configuracoes/gateway`.
- No fluxo AbacatePay da mensalidade SaaS, o backend usa `ABACATEPAY_API_KEY` e `ABACATEPAY_WEBHOOK_SECRET` do ambiente, cria checkout hospedado com métodos `PIX` e `CARD`, grava a fatura pendente em `FaturasContas` e espera confirmação por webhook.
- O mesmo endpoint público `POST /abacatepay/webhook` também trata cobranças operacionais das contas, mas nesse caso valida a assinatura HMAC com o `AbacatePaySecret` salvo em `ParametrosConta` e atualiza `CobrancasFinanceiras`, vendas, parcelas e ciclos recorrentes da conta.
- Em cobranças operacionais vinculadas a venda ou ordem de serviço, a confirmação do webhook só fatura a origem quando o valor daquela cobrança cobre seu total. Uma cobrança menor permanece como recebimento parcial efetivado, sem faturar automaticamente a venda ou a OS.
- As credenciais da AbacatePay informadas na App Store da conta (app gratuito `AbacatePay`) pertencem ao tenant e servem apenas para cobranças internas da conta; quando `BASE_URL` é HTTPS, o backend também tenta sincronizar automaticamente a webhook dessa conta na AbacatePay.
- O fluxo legado do Mercado Pago continua disponível no mesmo endpoint genérico como fallback.

## Loja Virtual

- A API pública usa `/api/loja/publica/:slug`; o endpoint legado `/api/produtos/publico/catalogo` continua disponível para `/catalogo/:hash`.
- O slug resolve o tenant no servidor. Payloads públicos nunca aceitam `contaId`; rotas internas usam apenas a conta do JWT do ERP.
- `PedidoLoja` é separado de `Vendas`. Criar um pedido reserva estoque, confirmar pagamento torna a reserva permanente e apenas `despachar` debita o estoque e cria Venda, PagamentoVenda e Movimentação de Estoque em uma transação.
- Reservas de gateway vencem em 30 minutos e reservas de WhatsApp em 24 horas. `npm run cron` executa o job idempotente a cada minuto para liberar expiradas.
- A autenticação do comprador usa access token curto assinado com audiência JWT `loja-cliente` e refresh token opaco em cookie `HttpOnly`; não reutiliza `Usuarios` nem o JWT do ERP.
- A personalização visual fica no JSON versionado `themeConfig`; `bgColor`, `headerColor` e `footerColor` controlam de forma independente o fundo do conteúdo, do cabeçalho e do rodapé, com validação hexadecimal no endpoint interno de configuração.
- `GET /api/loja/publica/:slug/auth/me` retorna também telefone e endereços do comprador para identificação da sessão e preenchimento do checkout no frontend.
- O contrato HTTP está em `openapi/loja.yaml`.

## Restaurante e Delivery

- O app pago `restaurante-delivery` custa R$ 49,90/mês e usa o ciclo existente da App Store; o gate privado consulta o módulo ativo da conta e o cancelamento não apaga dados.
- A API v1 fica em `/api/v1/restaurante`: configuração, catálogo vinculado a `Produto`, fila unificada de pedidos, salão, sessões de mesa, comandas e KDS. `GET /pedidos` aceita paginação, uma lista de status separada por vírgulas e o intervalo ISO opcional `inicio`/`fim`, para que a operação consulte períodos controlados. `POST /pedidos` cria um pedido manual de retirada, sem mesa ou comanda, e reaplica a cotação, o débito de estoque e o roteamento obrigatório do KDS; o `clienteId` opcional deve pertencer à conta e preenche os snapshots de nome e telefone quando esses dados não forem informados manualmente. `POST /pedidos/:id/imprimir` aceita os IDs dos conectores escolhidos e só enfileira reimpressões nas saídas configuradas para os tickets do pedido. Todas as consultas privadas obtêm `contaId` do JWT.
- A administração do catálogo expõe produtos ativos da conta, CRUD de itens e grupos de sabores/complementos. Cada grupo valida limites mínimo/máximo, opções ativas e vínculos opcionais com produtos antes de ser associado ao item público.
- Quando a conta ainda não possui `RestauranteConfig`, a consulta interna devolve nome e slug iniciais derivados da conta, sem publicar automaticamente o cardápio; o primeiro salvamento persiste essa configuração.
- O cardápio público usa `/api/v1/restaurante/publico/:slug/cardapio` e entrega a referência da logo, o `temaPersonalizado` configurado na conta e o estado atual de atendimento. A criação exige `Idempotency-Key`, recalcula preços, adicionais, pedido mínimo e frete no servidor e devolve um token opaco de acompanhamento. `GET /api/v1/restaurante/publico/pedidos/:token` usa esse token como capacidade e retorna status, valores e itens necessários ao acompanhamento/histórico local, sem expor busca pública por telefone ou dados pessoais do cliente.
- O cliente do restaurante pode criar conta e entrar por telefone e senha em `/api/v1/restaurante/publico/:slug/conta`. A sessão usa a audiência JWT `restaurante-cliente` e cada token é limitado ao `contaId` resolvido pelo slug; perfil, endereços e histórico só retornam pedidos ligados àquela identidade no mesmo tenant. O checkout aceita o token opcional e vincula novos pedidos à conta, mantendo o preenchimento manual disponível.
- O acompanhamento público também abre uma conexão Socket.IO temporária autenticada apenas pelos hashes dos tokens opacos recebidos no checkout. Alterações emitidas pelo pedido, KDS ou webhook são entregues somente à sala daquele pedido, sem reutilizar a autenticação do ERP.
- `RestauranteConfig.whatsappNotificacoesJson` guarda os textos e as flags por etapa (`PEDIDO_FEITO`, `EM_PREPARO`, `SAIU_ENTREGA`, `PRONTO`, `ENTREGUE` e `POS_PEDIDO`). Os textos podem usar `{cliente}`, `{primeiroNome}` (ou `{nomeAbreviado}`), `{empresa}`, `{pedido}`, `{idPedido}` (UID/código público), `{numeroPedido}` (número interno), `{itens}`, `{endereco}`, `{pagamento}`, `{entrega}`, `{frete}` e `{total}`; itens, endereço, frete e método de pagamento são renderizados exclusivamente com os snapshots persistidos do pedido. Cada etapa é enfileirada no máximo uma vez por pedido, usando a fila Redis/BullMQ `whatsapp-notifications`, e só é criada quando o pedido tem telefone, o módulo WhatsApp da conta está ativo e a instância principal de notificações está conectada. O worker WhatsApp existente faz as tentativas e o envio externo.
- `POST /api/v1/restaurante/publico/:slug/checkout/previa` calcula subtotal, cobertura, pedido mínimo, zona prioritária, frete e total sem criar o pedido. Prévia e criação pública são recusadas com `restaurant_closed` fora dos horários configurados, avaliados no fuso `America/Sao_Paulo` (inclusive faixas que atravessam a meia-noite). Em modo `ZONAS`, a correspondência combina cidade, bairros e intervalo de CEP; sem zona, usa a taxa de contingência configurada ou recusa o endereço.
- Pagamentos online usam as credenciais tenant do app Mercado Pago: Pix retorna código/link e Checkout Pro retorna redirecionamento. A cobrança fica vinculada ao pedido e o webhook operacional atualiza `pagamentoStatus` de forma idempotente; pagamento aprovado confirma o pedido.
- Pedidos guardam snapshots imutáveis de nome, preço, tamanho, seleções e regra de sabores. No delivery, o endereço pode incluir latitude/longitude opcional, validada e mantida apenas no pedido privado para abrir a rota da equipe; a localização não substitui o endereço necessário para calcular frete. Os estados de pedido, produção, pagamento e entrega são persistidos separadamente.
- `RestauranteConfig` também guarda a localização opcional da empresa e os horários dos sete dias da semana. As coordenadas são retornadas apenas para a operação privada de pedidos, para montar a rota entre a origem do delivery e o destino do cliente.
- A operação de salão abre uma `RestauranteSessaoMesa` e uma `ComandaOperacao` principal. O catálogo privado entrega as opções ativas dos grupos para o lançamento interno. Pedidos de mesa só são confirmados quando todos os itens possuem categoria associada a um ponto KDS ativo; cada categoria pode pertencer a somente um ponto produtor ativo. Sem roteamento, a transação inteira é revertida com `production_route_missing`; configurações antigas ambíguas são recusadas com `production_route_conflict`, impedindo tickets duplicados. A confirmação devolve a existência dos tickets recém-criados para que a operação siga diretamente ao KDS; o pedido só fica pronto quando todos os tickets obrigatórios terminam.
- A confirmação de um pedido debita, na mesma transação, o produto principal e cada sabor/complemento que possua `produtoId` e controle de estoque. Cada saída fica ligada a `RestaurantePedidoEstoque` e a uma `MovimentacoesEstoque`; cancelamento, estorno ou exclusão da comanda reivindicam o débito uma única vez antes de devolver as unidades. Quantidades fracionadas são recusadas para produtos controlados por unidade.
- A gestão de `ComandaOperacao` em `/api/comandas` pertence ao app Restaurante e exige o módulo ativo. Ao excluir uma comanda ligada ao salão, a transação cancela pedidos ainda ativos, devolve seus débitos, remove os vínculos e, se era a última comanda da sessão, cancela a sessão e envia a mesa para limpeza.
- O acesso privado usa papéis próprios e combináveis: `GESTOR`, `CAIXA`, `GARCOM`, `COZINHA` e `EXPEDICAO`. `/api/v1/restaurante/acesso` retorna as capacidades efetivas e `/usuarios-papeis` permite ao gestor configurá-las. Enquanto a conta não possui nenhum papel salvo, as permissões gerais anteriores são usadas como fallback; `admin`, `root` e `superAdmin` mantêm acesso de gestor.
- Cada ponto produtor pode ter várias saídas simultâneas de impressão térmica, cada uma com impressora, contingência, papel, vias e escolha entre itens do ponto ou pedido completo. O despacho cria um trabalho persistente e idempotente por saída; a contingência substitui apenas a impressora da sua saída depois das retentativas e não representa uma cópia adicional. Balcão e expedição que apenas recebem cupons devem ser saídas de impressão, não pontos KDS. Estações pareadas por token opaco usam lease e confirmação; o token só é retornado na criação ou regeneração.
- As migrations aditivas são `prisma/migrations/20260804000000_restaurante_foundation`, `prisma/migrations/20260804010000_restaurante_zones_checkout`, `prisma/migrations/20260804020000_restaurante_salao_kds`, `prisma/migrations/20260804030000_restaurante_qz_print_queue`, `prisma/migrations/20260804040000_restaurante_inventory_roles` e `prisma/migrations/20260805000000_restaurante_print_destinations`; devem ser aplicadas na ordem antes do código e não removem dados na desativação do app.
- O contrato implementado nesta fundação está em `openapi/restaurante-v1.yaml`.

## Scripts disponíveis

```bash
npm run dev              # API em modo watch
npm run build            # Prisma generate -> type-check obrigatório -> tsup
npm start                # roda dist/server.js
npm run initialize       # prisma migrate dev
npm run seed             # prisma db seed
npm run test:restaurante # catálogo, preço, frete, estoque, papéis, produção e impressão

npm run email:dev        # worker de email em watch
npm run notification:dev # worker de notificações em watch
npm run cron:dev         # worker de jobs agendados em watch

npm run email            # worker de email em produção
npm run notification     # worker de notificações em produção
npm run cron             # worker de jobs agendados em produção
```

## Dependências de infraestrutura

Para desenvolvimento local, normalmente você precisa de:

- MySQL
- Redis

O projeto inclui `docker-compose.yml` com Redis como apoio operacional, mas a configuração final ainda depende do seu banco e das variáveis de ambiente.

## Variáveis de ambiente

Arquivo de referência inicial:

- `env.example`

Fonte de verdade validada em runtime:

- `app/utils/dotenv.ts`

Atualmente, o backend exige na inicialização variáveis como:

- `DATABASE_URL`
- `BASE_URL`
- `PORT`
- `BASE_URL_FRONTEND`
- `JWT_SECRET`
- `LOJA_CUSTOMER_JWT_SECRET` — obrigatório em produção e diferente do segredo do ERP.
- `LOJA_CORS_ALLOWLIST` — origens adicionais separadas por vírgula; `BASE_URL_FRONTEND` já é permitida.
- `NODE_ENV`
- `REQUIRED_JWT`
- `VAPID_PUBLIC_KEY`
- `VAPID_PRIVATE_KEY`
- `REDIS_HOST`
- `REDIS_PORT`
- `REDIS_PASSWORD`
- `ASAAS_API_KEY`
- `ASAAS_WEBHOOK_SECRET`
- `MP_ACCESS_TOKEN`
- `EMAIL_SENDER`
- `EMAIL_PASSWORD`
- `GEMINI_API_KEY`
- `R2_SECRET_ACCESS_KEY`
- `R2_ACCESS_KEY_ID`
- `R2_ENDPOINT`
- `R2_BUCKET`

Variáveis opcionais usadas quando a plataforma habilita mensalidade SaaS via AbacatePay:

- `ABACATEPAY_API_KEY`
- `ABACATEPAY_WEBHOOK_SECRET`
- `WHATSAPP_WAPI_BASE_URL` — base URL externa da W-API. Quando ausente, o cadastro e o inbox continuam acessíveis, mas ações que chamam QR Code, pairing code, status, device, webhooks e envio externo retornam erro operacional.

> Importante: nem todas as variáveis exigidas pelo validador estão listadas no `env.example`. Se surgir erro de inicialização, consulte `app/utils/dotenv.ts`.

## Setup local

### 1. Instalar dependências

```bash
cd backend
npm install
```

### 2. Configurar `.env`

Preencha as variáveis necessárias com base em `env.example` e em `app/utils/dotenv.ts`.

### 3. Preparar banco

```bash
npm run initialize
npm run seed
```

O repositório agora inclui a migration `prisma/migrations/20260419110000_assinaturas_modulo_inicial`, que cria o domínio recorrente de planos, assinaturas, ciclos e comodatos.
Também foi adicionada a migration `prisma/migrations/20260422213000_financeiro_flags_sessao_notificacoes`, que estende `ParametrosConta` com flags globais do financeiro e novas preferências de notificação.
A migration `prisma/migrations/20260809010000_parametros_estilo_ui` adiciona `ParametrosConta.estiloUi`, a preferência compartilhada da conta para navegação `PADRAO` ou `CARDS`; aplique-a antes de liberar o seletor de aparência no frontend.
A migration `prisma/migrations/20260809020000_restaurante_cliente_conta` adiciona as contas por telefone, endereços salvos e o vínculo opcional do pedido público ao cliente do Restaurante; aplique-a antes de liberar login e histórico persistente do cardápio.
A migration `prisma/migrations/20260430011000_whatsapp_atendimento` cria a base multi-tenant do atendimento WhatsApp (`WhatsAppInstancia`, `WhatsAppContato`, `WhatsAppConversa`, `WhatsAppMensagem` e `WhatsAppWebhookEvento`).
A migration `prisma/migrations/20260718220000_add_informativos_sistema` cria a central de informativos da plataforma (`InformativoSistema`, segmentação por conta e leitura/dispensa por usuário). Ela deve ser aplicada antes de publicar a tela `/admin/informativos`.
A migration `prisma/migrations/20260808020000_restaurante_whatsapp_notificacoes` adiciona as preferências de mensagens por etapa do Restaurante e o registro de etapas já enfileiradas por pedido; aplique-a antes de ativar essas mensagens em produção.

### 4. Subir a API

```bash
npm run dev
```

### 5. Subir workers, se necessário

```bash
npm run email:dev
npm run notification:dev
npm run cron:dev
```

## Uploads e visualização de arquivos

O backend agora centraliza uploads públicos em `app/services/uploads/fileStorageService.ts`.

Padrão atual:

- `POST /api/uploads/profile` usa o mesmo service e salva a referência retornada em `Contas.profile`;
- `POST /api/uploads/cloud/r2` usa o mesmo service para uploads públicos genéricos;
- se não houver configuração `R2_*`, o arquivo fica local em `public/uploads/...`;
- se houver configuração `R2_*`, o arquivo é publicado no storage remoto e a referência pública passa a ser baseada em `R2_ENDPOINT`;
- quando `R2_ENDPOINT` for um domínio customizado de leitura, use `R2_API_ENDPOINT` para o SDK continuar enviando/removendo arquivos;
- renderização no frontend deve tratar a referência como caminho relativo local **ou** URL absoluta remota;
- relatórios PDF, certificados e outros consumidores server-side não devem montar `./public/...` manualmente: devem usar o service de storage para resolver buffer/caminho renderizável.

### Build

```bash
npm run build
```

### Início manual

```bash
npm start
npm run email
npm run notification
npm run cron
```

### PM2

O arquivo `ecosystem.config.js` já define processos para:

- app principal;
- worker de email;
- worker de notificações.
- worker da inbox durável de webhooks do WhatsApp (`worker-whatsapp-webhook`).

Exemplo:

```bash
pm2 start ecosystem.config.js
```

O app principal roda em **cluster (`instances: max`)**, então o Socket.IO precisa de suporte a múltiplos processos, já configurado em `app/utils/socket.ts`:

- **Redis adapter** (`@socket.io/redis-adapter` sobre o `redisConnecion` do `app/utils/redis.ts`): propaga `emit`/broadcast entre todas as instâncias. Sem ele, um webhook atendido por um worker não alcança clientes conectados em outro worker (realtime intermitente). Requer `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD` válidos.
- **`transports: ["websocket"]`** (servidor e cliente): evita o handshake multi-request do long-polling, que quebraria sem sticky session no cluster. O reverse proxy (nginx etc.) deve permitir o `Upgrade` de WebSocket.

## Observações arquiteturais

- A arquitetura é **híbrida**: controllers concentram parte relevante dos casos de uso.
- `services/` existe, mas não é uma camada única obrigatória para toda regra de negócio.
- `views/` e `public/` ainda atendem fluxos ativos.
- `generated/` é gerado pelo Prisma e não deve ser editado manualmente.
- O schema Prisma é grande e multi-tenant via `contaId`.
- O backend agora expõe um domínio dedicado `/api/whatsapp`, separado dos parâmetros legados de conta, para atendimento por conversa via W-API. As rotas autenticadas gerenciam instâncias, status, QR Code/pairing code, device, restart/disconnect, prévia e sincronização de webhooks na W-API, inbox (a listagem `GET /api/whatsapp/conversas` aceita `instanciaId` para filtrar por caixa/instância e `status` para as abas ESPERA/ABERTA/FINALIZADA), mensagens, vínculo com cliente, leitura e status da conversa, `POST /api/whatsapp/conversas/:id/atender` (assume o atendimento: grava `atendenteId` e move de PENDENTE para ABERTA — o fluxo é ESPERA→ABERTA→FINALIZADA, sendo que mensagem recebida deixa em ESPERA, responder/assumir marca ABERTA), as ferramentas de ação rápida `GET /api/whatsapp/conversas/:id/ferramentas/vendas` (lista as vendas do cliente vinculado à conversa) e `POST /api/whatsapp/conversas/:id/ferramentas/vendas` (envia o resumo de uma venda ao cliente pela instância da conversa) — ambas exigem que o contato esteja vinculado a um cliente do sistema e só operam sobre vendas desse cliente, além de `POST /api/whatsapp/conversas/iniciar` que cria/reabre uma conversa a partir de um `clienteId` (resolve o telefone do cliente, faz upsert de contato/conversa e escolhe automaticamente uma instância conectada quando `instanciaId` não é informado); a rota pública `POST /api/whatsapp/webhooks/:instanceId` identifica a instância pelo caminho e persiste o evento antes de responder, e `GET /api/whatsapp/instances/:id/eventos` retorna os eventos e estados da inbox para diagnóstico e replay.
- No envio autenticado `POST /api/clientes/:id/whatsapp/enviar`, o payload `COMPROVANTE_VENDA` aceita `telefone` opcional. Quando informado, esse número é normalizado e usado somente como destino daquele comprovante, sem atualizar o cadastro; na ausência dele, o serviço mantém o fallback para WhatsApp/telefone do cliente.
- Os cinco tipos desse envio aceitam `instanciaId` opcional. A tela de detalhes exige escolher uma instância conectada da própria conta, permite enviar sem instância principal e não altera a configuração das notificações. Chamadores antigos sem esse campo continuam usando a principal. O módulo WhatsApp precisa estar ativo.
- `GET /api/clientes/:id/estatisticas` também retorna o contexto `whatsapp` (`ativo`, `instanciaPadraoId`, `instancias`), sem tokens. As quatro listagens de `detalhes-operacionais` aceitam `pageSize`, `sortBy` e `order`, retornando o contrato do DataTable; chamadas legadas com `limit` mantêm o envelope anterior.
- A migration `20261118170000_whatsapp_notification_events` deve ser aplicada antes de publicar esta versão da API e do worker WhatsApp. Ela acrescenta as preferências independentes de conclusão de venda no PDV, estoque baixo, alteração de produto, sangria e vencimento financeiro. A conclusão no PDV herda a preferência anterior de nova venda; estoque, produto e sangria iniciam desligados. Os 12 eventos administrativos usam preferências WhatsApp próprias, sem depender do push. Avisos de vencimento também dependem da agenda financeira. As configurações WhatsApp só aparecem com o app ativo; quando inativo, o botão leva à revisão de ativação na loja, sem ativação automática.
- O processamento de webhooks do WhatsApp aceita somente eventos relevantes ao Atendimento: mensagens 1:1, delivery/status de mensagens rastreadas e mudanças de conexão. Grupos, canais, status/stories e presença são descartados antes da gravação. Os eventos persistidos em `WhatsAppWebhookEvento` usam payload reduzido ao necessário para texto, mídia, citações, reações, revogação e atualização de status; a mesma representação é guardada na mensagem, sem reter o envelope bruto da W-API.
- A migration `20260730143000_whatsapp_webhook_durable_inbox` transforma o log em inbox durável no MySQL. O `worker-whatsapp-webhook` processa cada partição em ordem, grava efeitos e estado do evento na mesma transação, recupera locks vencidos, tenta novamente com backoff e mantém falhas disponíveis para replay manual. Eventos concluídos (`PROCESSADO`, `IGNORADO` ou `FALHOU`) são removidos após dois dias; pendentes/em processamento não são apagados para não perder mensagens durante indisponibilidades. Redis acelera apenas o realtime; a persistência e o retry não dependem dele.
- Nos envios pelo atendimento e pelo agente, `WhatsAppMensagem.externalMessageId` deve ser substituído pelo `messageId` retornado pela W-API antes de correlacionar eventos `delivery`/`status`. O worker recupera registros antigos cujo ID real exista apenas em `rawPayload`; deliveries de saídas que não criam mensagem no atendimento são encerrados imediatamente como ignorados, sem retry ou falha operacional.
- A migration `20260730223000_whatsapp_delivery_sem_retry` normaliza deliveries antigos que ainda estejam pendentes/processando/falhos com o erro legado de mensagem não persistida: preserva o log, marca como ignorado e limpa erro, lock e próxima tentativa.
- Tokens da W-API ficam em `WhatsAppInstancia.token` e não são retornados pela API de listagem/detalhe; o frontend recebe apenas `tokenConfigurado`.
- A configuração de webhooks do WhatsApp tem contrato próprio: `GET /api/whatsapp/instances/:id/webhooks` retorna as URLs preenchidas com `BASE_URL`, `instanceId`, segredo da instância e evento; `POST /api/whatsapp/instances/:id/webhooks` envia os seis callbacks da coleção W-API (`connected`, `disconnected`, `delivery`, `received`, `status`, `presence`) e retorna resultado por callback para feedback operacional. Os endpoints reais de registro na W-API vivem em `services/whatsapp/wApiClient.ts` (`WAPI_WEBHOOK_ENDPOINTS`) e usam o caminho `/v1/webhook/update-webhook-*` (com `message-status` para `status` e `chat-presence` para `presence`); caminhos incorretos fazem o PUT retornar 404 e a W-API nunca passa a enviar os eventos, então essa lista deve espelhar a coleção oficial da W-API.
- O backend agora expõe um domínio dedicado `/api/assinaturas`, separado das rotas `/api/contas/assinatura`: as rotas antigas continuam cobrindo a assinatura da própria conta do ERP, enquanto o novo domínio gerencia planos recorrentes de clientes, contratos, ciclos/cobranças, histórico e comodatos.
- Esse mesmo domínio passou a expor endpoints dedicados para listagem tabular e mobile de contratos e planos, mantendo busca, paginação e ordenação compatíveis com o padrão `DataTable` do frontend.
- O fluxo recorrente agora cobre exclusão controlada de planos e assinaturas, geração de cobrança no gateway por ciclo, cancelamento e estorno para PIX/boleto, exclusão segura da cobrança vinculada ao ciclo com exceção operacional para links de pagamento e reajuste com cancelamento da cobrança pendente anterior + recriação automática da nova cobrança.
- Em ciclos recorrentes, a referência do gateway e o link retornado agora ficam vinculados ao próprio ciclo/cobrança financeira, permitindo exibição posterior no detalhe da assinatura e nas listagens operacionais.
- O worker `cronJobsWorker.ts` é executado como processo separado (`npm run cron`/`cron:dev`, `worker-cron` no PM2/Docker Compose) e inicializa recorrência financeira de assinaturas, vencimentos financeiros/inadimplência e expiração de reservas da loja. A recorrência usa o scheduler `recurrencyFinance` com cron `*/10 * * * *` (10 minutos); schedulers legados com padrão diferente são removidos na inicialização do worker.
- O domínio de administração agora também expõe controle de apps por conta em `/api/admin/assinantes/:id/apps`, permitindo ao superadmin ativar ou desativar manualmente módulos da App Store — pagos ou gratuitos — como CORE IA, WhatsApp, Atendimento, Contratos, Mercado Pago e AbacatePay enquanto a recorrência da conta mantém sincronizado apenas o que impacta cobrança. O catálogo padrão desses apps é semeado por `services/contas/storeModulesService.ts` (`DEFAULT_MODULES`); o app técnico `assinaturas` é exibido comercialmente como **Contratos**, e o app `atendimento` reaproveita o domínio `/api/whatsapp` de conversas/mensagens, apenas como camada de UI paga e separada.
- O superadmin pode solicitar a recuperação de senha do usuário root pelo endpoint `POST /api/admin/assinantes/:id/enviar-recuperacao-senha-root`. A rota seleciona o primeiro root da conta, gera o mesmo token de uso único e validade de 30 minutos usado no fluxo público e enfileira o e-mail transacional; ela não redefine a senha nem invalida sessões até que o cliente conclua o link.
- A central de informativos é gerenciada pelo superadmin em `/api/admin/informativos`: permite rascunhar, editar, publicar, resolver e arquivar avisos globais, segmentados por app ativo ou por contas específicas. Clientes autenticados consultam `GET /api/informativos/ativos`, registram leitura/dispensa e recebem apenas o sinal Socket.IO `informativos:updated` para refazer a consulta segmentada. Publicações respeitam janela programada; itens resolvidos permanecem disponíveis por 24 horas e falhas nessa consulta não devem bloquear o ERP.
- No módulo financeiro, os endpoints de acompanhamento, dashboard, contas financeiras, resumos analíticos legados (`totais`, `valor-status`, `valor-conta`, `valor-pagamento`, `resumo-clientes`, `media-mensal`, `categoria`) e DRE devem calcular saldo, previsto, atraso e agregações por categoria a partir das parcelas financeiras, respeitando as datas operacionais (`vencimento` e `dataPagamento`) e sempre filtrando pelo `contaId` autenticado. O saldo atual por conta segue a mesma regra do resumo: soma o valor nominal somente de parcelas pagas com `dataPagamento` até a data de referência; para registros legados sem conta na parcela, usa em tempo de consulta a conta já vinculada ao lançamento, sem alterar os dados persistidos. Isso também vale para gráficos de saldo mensal exibidos em dashboards transversais.
- Os templates de lembrete de inadimplência aceitam os placeholders `{cliente}`, `{descricao}`, `{valor}` (total pendente), `{valorParcela}`, `{vencimento}`, `{parcela}`, `{totalParcelas}` e `{situacao}` (relação entre hoje e o vencimento); a UI deve oferecer inserção por clique, carregar no campo o modelo efetivo da conta (ou o texto completo de fábrica) e o backend mantém placeholders desconhecidos intactos.
- `POST /api/lancamentos/inadimplencia/lancamento/:id/enviar-agora` aceita uma mensagem opcional com esses placeholders e um `parcelaId` opcional, que deve pertencer ao lançamento e continuar pendente; sem `parcelaId`, usa a próxima parcela pendente. O endpoint responde `202` depois de adicionar o envio à fila `whatsapp-notifications` sem delay. O job valida cliente, telefone, módulo e instância principal conectada antes de entrar na fila, e o worker aplica até três tentativas com backoff; esse envio manual não depende da hora configurada para a agenda de inadimplência.
- A migration `20261120120000_contas_financeiras_ignorar_calculos` adiciona `ContasFinanceiro.ignorarNosCalculos` com padrão `false` para contas novas e existentes. Aplique-a antes de publicar a API. O cadastro padrão e o Modo Fácil aceitam o booleano opcional. Omiti-lo na edição preserva a configuração atual. `PATCH /lancamentos/contas/:id/calculos-gerais` atualiza somente esse booleano com sessão autenticada e permissão financeira ou com uma sessão de suporte validada. A gravação usa a conta do assinante autenticado.
- Quando `ignorarNosCalculos` está ativo, o saldo inicial e as parcelas vinculadas ficam fora dos totais, gráficos e previsões gerais, inclusive no histórico. Vale a conta da própria parcela e, quando ausente, a conta do lançamento. Parcelas sem conta em ambos os níveis continuam nos totais. O saldo individual e as operações com a conta continuam disponíveis. A exclusão individual de lançamentos e parcelas mantém sua regra própria.
- A listagem principal de lançamentos (`/lancamentos/getDataTable` e `/lancamentos/mobile/data`) agora aceita filtros avançados estruturados por período, tipo, status, conta financeira, categoria e cliente/fornecedor, além da busca textual.
- O mesmo domínio também expõe edição restrita de lançamentos já registrados, permitindo ajustar apenas descrição, categoria, conta financeira, cliente/fornecedor e forma de pagamento padrão, além de um endpoint de detalhe de conta financeira com resumo e movimentações filtráveis por período, tipo, status e busca, uma operação de transferência entre contas com modo de geração financeira ou remanejamento direto dos lançamentos filtrados com prévia de impacto e um ajuste manual de saldo que pode gerar lançamento financeiro ou apenas recalibrar internamente o saldo base da conta.
- Os dois modelos de PDF do DRE financeiro usam esse mesmo consolidado por parcelas e renderizam o cabeçalho com a foto/logo da conta quando disponível, mantendo fallback para a logo padrão.
- O domínio financeiro também expõe criação de lançamentos com parcelamento configurável por período, atualização em cascata de parcelas por escopo e importação em lote por CSV com download de modelo.
- O módulo de ordens de serviço agora expõe faturamento da OS, estorno operacional do faturamento, geração de cobrança vinculada à ordem, bloqueio de exclusão quando existirem cobranças ativas ou status faturado e bloqueio de edição quando a OS já estiver faturada.
- No módulo de produtos, há endpoints que respondem tanto na visão de produto base quanto na visão de variante, dependendo do caso de uso da interface.
- O mesmo domínio também mantém exportações separadas para catálogo/estoque, movimentações de variante, vendas por produto e lucro por produto, com filtros opcionais de período.

## Domínios principais encontrados no código

- autenticação;
- administração e assinantes;
- contas e parâmetros;
- clientes;
- produtos e estoque;
- vendas e comandas;
- financeiro;
- serviços e ordens de serviço;
- assinaturas da conta, assinaturas recorrentes de clientes e integrações com gateways;
- atendimento WhatsApp via W-API;
- arena;
- impressão;
- notificações;
- IA/Gemini;
- integrações com gateways.

## Presença de assinantes no modo CEO

- A migration `prisma/migrations/20260802140000_usuario_ultimo_login` adiciona `Usuarios.ultimoLoginEm`; o login por senha atualiza esse campo após autenticação bem-sucedida.
- `GET /api/admin/assinantes` retorna `usuariosOnline`, `temUsuarioOnline` e `ultimoLoginEm`. A presença usa usuários únicos das salas Socket.IO, não duplica várias abas e ignora sessões de suporte impersonadas.
ros opcionais de período.

## Domínios principais encontrados no código

- autenticação;
- administração e assinantes;
- contas e parâmetros;
- clientes;
- produtos e estoque;
- vendas e comandas;
- financeiro;
- serviços e ordens de serviço;
- assinaturas da conta, assinaturas recorrentes de clientes e integrações com gateways;
- arena;
- impressão;
- notificações;
- IA/Gemini;
- integrações com gateways.

## Cadastro guiado de novos assinantes

As rotas públicas `GET /api/v1/contas/onboarding/config` e `POST /api/v1/contas/onboarding/preview` retornam `{ data: ... }`, sem criar catálogo nem modificar contas. O catálogo lê somente campos públicos dos módulos conhecidos do banco; preço/status configurados prevalecem e um catálogo vazio não é semeado por essas rotas.

Config retorna `version: 1`, `catalogVersion` (SHA-256 do catálogo público), `questions: [{key,label}]`, `baseMenuKeys`, `modules: [{codigo,nome,menuKey,precoMensal,status,ativacaoNoCadastro}]`, `themePresets: [{id,nome,tema}]` e `fonts: string[]`. `menuKey` é null para gateways sem menu próprio. Os presets iniciais são azul, verde e violeta.

Preview recebe `version: 1`, `respostas` com os 12 booleanos `vendeProdutos`, `prestaServicos`, `usaAgendamento`, `gerenciaQuadras`, `atuaOurivesaria`, `operaRestauranteDelivery`, `usaCombos`, `possuiContratosRecorrentes`, `vendeOnline`, `usaAtendimentoWhatsapp`, `usaNotificacoesWhatsapp`, `emiteNotas`; também aceita `modulosSelecionados`, `menusSelecionados` e `catalogVersion` opcionais. Retorna `version`, `catalogVersion`, `menusSugeridos`, `menusEfetivos`, `modulos: [{codigo,motivo,precoMensal,selecionado,acao}]` e `avisos`. A ação é `ATIVAR_GRATUITO`, `RECOMENDAR_CONTRATACAO` ou `NAO_SELECIONADO`. Seleções explícitas substituem sugestões. Sugestões indisponíveis não são selecionadas automaticamente; seleção explícita desconhecida/desabilitada retorna 409.

`POST /api/v1/contas/cadastro` preserva o cadastro legado quando `onboarding` está ausente. No fluxo guiado, `onboarding` exige `version`, `respostas`, `modulosSelecionados: string[]`, `menusSelecionados: string[]`, `temaPersonalizado` e **`catalogVersion` devolvido pela prévia revisada**. Esse campo adicional é necessário para distinguir um módulo pago apenas recomendado de um módulo que era gratuito e ficou pago entre a revisão e o envio. Mudança no catálogo devolve HTTP 409 `{message,code:'ONBOARDING_CATALOG_CHANGED'}` antes de inserir a conta; refaça config/prévia e peça nova revisão. Dados inválidos retornam 400 `{message,fieldErrors}`. Preço, status e permissões não são aceitos no objeto onboarding. O envelope de sucesso existente continua `{status,message,data:{created,user,onboarding?}}`; `user` contém somente `id`, `nome` e `email`.

Tema exige as seis cores `primariaLight`, `primariaDark`, `sidebarLight`, `sidebarDark`, `fundoLight`, `fundoDark` em `#RRGGBB`; `fonte` em Inter/Roboto/Poppins/Montserrat/Sora; `radius` em 0rem/0.375rem/0.5rem/0.75rem/1rem/1.5rem; `tamanhoFonte` em 100%/112.5%/125%/137.5%; `bordaBadgeCell` booleano.

A transação Serializable do cadastro guiado recalcula o catálogo e grava conta, root, parâmetros, perfil, tema, menus e vínculos gratuitos ATIVO com valor zero e vencimento da conta. Apps pagos ficam apenas no perfil/resumo como recomendações: não há cobrança, gateway ou contrato criado. Plano base R$70, trial de sete dias, indicação e envio de boas-vindas mantêm o fluxo existente. Contas atuais não são reconfiguradas. O perfil guarda versão, respostas, módulos selecionados, menus confirmados e data de conclusão, sem senha ou preços como autoridade.

Menus de topo são whitelist e submenus `pai:filho` continuam blacklist. Dashboard, financeiro, clientes, configurações, perfil, App Store e utilitários básicos ficam acessíveis ao proprietário; isso não concede permissões. Ourives mapeia para `ourive`, restaurante-delivery para `restaurante`; combos depende de `produtos` e remove `produtos:combos` da blacklist quando selecionado. Questionário não cancela contratos nem configura credenciais de integração.

Migration aditiva pendente: `prisma/migrations/20261024120000_add_onboarding_perfil/migration.sql` adiciona `ParametrosConta.onboardingPerfil JSON NULL`, sem backfill ou alteração de contas atuais. Aplicar pelo processo normal de migrations antes de liberar o novo fluxo; nenhum banco real foi migrado nesta implementação.

Testes locais sem conexão com banco/gateways: `npx tsx --test app/services/contas/onboardingService.test.ts app/services/contas/createAccountWithOnboarding.test.ts`. Cobrem regras, validação, catálogo alterado antes da criação, DTO seguro, fluxo legado, gravações no mesmo cliente transacional e propagação de falhas. Rollback físico MySQL e E2E autenticado requerem ambiente de integração isolado; os testes não aplicam migration.


## Checagem de tipos e Core IA

`npm run type-check` valida a API, os workers, os testes, os scripts e `tsup.config.ts`, sem emitir JavaScript. `npm run build` executa, em sequência, `prisma generate`, `npm run type-check` e `tsup --config tsup.config.ts`: qualquer erro interrompe a geração dos artefatos de produção. O Dockerfile usa esse mesmo comando. Não é necessário aplicar migrations para executar essa validação. No Windows, se o servidor local estiver usando o motor Prisma e a geração retornar `EPERM` ao substituir a DLL, libere o processo que usa o cliente antes de executar o build; esse erro não deve ser ignorado nem contornar a checagem de tipos.

`npm run test:core-ia` executa os contratos de interpretação, revisão, confirmação e isolamento. A homologação real é opt-in: `CORE_IA_QA_LIVE=1 npm run test:core-ia:live`; ela cria uma conta temporária inativa, usa dados fictícios e remove somente os registros dessa conta ao terminar. `CORE_IA_QA_AUDIO_PATH=/caminho/sintetico.wav` inclui a transcrição de áudio. Detalhes e evidências em [Core IA](../docs/core-ia-integracao.md).


### Acesso aos apps na interface e nas APIs

As APIs privadas de instâncias WhatsApp, Arena e Loja Virtual validam o módulo na conta autenticada usando `requireStoreApp`. A autenticação e a permissão mínima vêm antes da verificação comercial; indisponibilidade de consulta retorna `503` com `app_access_unavailable`, enquanto módulo inativo retorna `403` com código específico. Os controles de permissão existentes dos controllers continuam aplicados. Rotas públicas e callbacks de webhooks mantêm seus controles próprios.

As respostas de Reservas, Contratos e CORE IA agora identificam o app inativo por código. Credenciais ausentes de Mercado Pago/AbacatePay e instância WhatsApp pendente também retornam erros operacionais identificáveis, que a interface encaminha à configuração correspondente. Não há novos endpoints nem mudanças nos registros de webhooks neste fluxo.

Validação do middleware: `node --import tsx -e "require('./app/middlewares/appModuleAccessPolicy.test.ts')"`.
