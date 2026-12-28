# Services

## Leitura financeira da Dashboard

Há duas bases deliberadamente distintas:

- **Saldo mensal**: `controllers/financeiro/graficos.ts` conserva `pago=true`, vencimento nos meses completos selecionados, `ignorado=false` na parcela/lançamento, tenant autenticado e `parcelaDeContaContabilizada`. Usa `valorPago ?? valor`, sem saldo inicial ou acumulação. `financeiro/saldoMensalPolicy.ts` agrega composição e comparação em `Decimal` sobre esses mesmos registros. Não muda para data de pagamento nem passa a usar o disponível em conta.
- **Saldo financeiro / participação por conta**: `financeiro/saldoOperacionalService.ts` usa o saldo inicial das contas de finalidade `OPERACIONAL` não ignoradas, mais/menos pagamentos efetivados até o fim de hoje em Brasília, pelo valor efetivamente pago quando informado. Mantém `parcelaDeContaOperacional`, inclusive a exclusão de baixas legadas de cartão e a precedência da conta da parcela sobre a do lançamento. Sem conta em ambos os níveis, o movimento continua no saldo geral. As partidas operacionais de depósitos, saques e pagamento de cartões permanecem, enquanto suas contas internas de reserva/controle ficam fora.

`GET /lancamentos/graficos/saldo-mensal?inicio=...&fim=...&detalhar=true` preserva `labels`/`datasets` dos meses selecionados e acrescenta `analise: { base: "PAGAS_POR_VENCIMENTO", inicio, fim, meses, total, comparacao }`. Cada mês contém `referencia`, `label`, `receitas`, `despesas`, `saldo`, `parcelasReceita` e `parcelasDespesa`. Valores monetários são números em reais. `comparacao` contém início/fim, meses, totais e variação absoluta do saldo; abrange a mesma quantidade de meses imediatamente anteriores. A consulta é ampliada uma vez para incluir esse intervalo, conservando as exclusões. Sem `detalhar`, o contrato e o intervalo consultado continuam os existentes. A checagem existente de permissão do gráfico permanece.

`GET /lancamentos/relatorios/totais?composicao=true` requer nível 3 e acrescenta `composicaoSaldo: { base: "SALDO_OPERACIONAL_ATUAL", referencia, saldoAtualCentavos, contas }`. A Dashboard chama sem filtro temporal, conciliando `saldo` ao saldo atual. `contas` usa os mesmos registros consultados para o consolidado; não chama a listagem de contas nem faz uma consulta por conta. Cada item contém `id`, `nome`, `icone`, `corDestaque`, `tipo` e `saldoAtualCentavos`, em centavos inteiros. `tipo=CONTA` identifica contas incluídas; `SEM_CONTA` conserva contribuições sem conta efetiva identificada e `ARREDONDAMENTO` explicita eventual diferença ao arredondar os itens. A soma dos itens confere ao saldo consolidado em centavos, inclusive com negativos e compensação a zero. Não altera nenhum saldo persistido.

A composição sempre representa o histórico até hoje. O contrato legado de `totais` com filtro temporal continua independente: `saldo` representa o resultado daquele intervalo quando os parâmetros antigos são usados; a Dashboard não envia esses parâmetros ao pedir a composição atual. Chamadas sem `composicao=true` não expõem os novos campos nem ganham restrição adicional de permissão. Não são necessárias migrations, dependências ou variáveis de ambiente novas.

Regressões sem banco: `node --import tsx --test app/controllers/financeiro/saldoDashboard.test.ts app/services/financeiro/saldoMensalPolicy.test.ts app/services/financeiro/saldoOperacionalService.test.ts`. Cobrem contratos opt-in/legados, permissão, tenant/exclusões, Brasília, virada do ano/bissexto, valor pago/zero, negativos, comparação de períodos iguais, conta efetiva, ausência de conta e conciliação de centavos.

## Indicadores de empréstimos

`emprestimos/service.ts` fornece `resumoEmprestimos` pelo endpoint autenticado `GET /emprestimos/resumo`, com a mesma permissão de visualização (nível 3) da tabela. Usa o mesmo construtor de consulta da tabela para `search` (cliente/número), `situacao`, `inicioVencimento` e `fimVencimento`, sempre com o `contaId` da sessão. A situação mantém prioridade de comprovante em análise; datas seguem Brasília. O período seleciona contratos por qualquer parcela no intervalo e os totais abrangem os cronogramas completos dos contratos encontrados, sem paginação.

Sucesso: `{ data: { totalEmprestadoCentavos, recebidoCentavos, aReceberCentavos, emAtrasoCentavos, emprestimos, parcelasRecebidas, parcelasAbertas, parcelasVencidas } }`. São quatro agregações no banco, sem carregar contratos ou parcelas individualmente: principal original dos contratos; soma efetivamente recebida das parcelas com `recebidoEm`; principal + juros contratuais − desconto fixo das parcelas sem `recebidoEm`; e esse mesmo nominal das parcelas em aberto vencidas antes do início de hoje. Valores são centavos inteiros e somas vazias retornam zero. A receber/em atraso não são uma cotação de pagamento: não incluem mora/multa ou antecipação. Comprovante em análise não quita parcela.

Não modifica registros e não exige migration, dependência ou variável nova. Filtros inválidos seguem a validação existente de `filtrosTabelaSchema`. Testes sem banco: `node --import tsx --test app/services/emprestimos/resumo.test.ts app/services/emprestimos/policy.test.ts`; verificam contratos filtrados iguais aos da tabela, isolamento de tenant, valores em centavos, contagens e lista vazia.

## Previsão mensal de saldo por conta

`financeiro/saldoContaFinanceiraService.ts` mantém o cálculo atual e agrega pendências de contas em lote, sem uma consulta por conta. `financeiro/previsaoSaldoContaPolicy.ts` valida a referência e calcula as entradas/saídas em `Decimal`. Os endpoints autenticados `GET /lancamentos/contas` e `GET /lancamentos/contas/getDataTable` aceitam `previsaoMes=AAAA-MM` opcional; somente quando informado, cada conta recebe `previsaoMes` (string) e os campos numéricos `entradasPendentesMes`, `saidasPendentesMes` e `saldoPrevisto`. Formato inválido responde `400 MES_PREVISAO_INVALIDO` antes de consultar as contas.

Fórmula: `saldoPrevisto = saldoAtual + entradasPendentesMes - saidasPendentesMes`. O saldo atual mantém sua regra existente de parcelas pagas por data de pagamento. A projeção consulta exclusivamente parcelas não pagas com vencimento entre o primeiro e o último instante do mês civil em Brasília, incluindo atrasadas desse mês. Não acumula outros meses, não gera recorrências e não representa saldo histórico quando o mês é passado. Sem pendências, o previsto é igual ao atual. Nenhum registro é modificado.

Todas as consultas restringem o tenant por `customData.contaId`, ignoram parcelas e lançamentos marcados como ignorados e preservam `parcelaSemBaixaLegadaCartao`. A conta da parcela tem precedência, usando a conta do lançamento somente quando a primeira está ausente. A consulta de contas restringe `finalidade=OPERACIONAL`; contas fora dos cálculos continuam recebendo projeção individual, cabendo ao resumo geral excluí-las.

Na tabela, `sortBy=saldoPrevisto&order=asc|desc` ordena globalmente as contas filtradas antes da paginação, com desempate por ID crescente. Outros critérios continuam paginando antes da agregação quando não dependem de saldo. Chamadas sem a referência não consultam pendências nem acrescentam campos; a API de detalhes mantém seu contrato próprio.

Regressões sem banco: `node --import tsx --test app/controllers/financeiro/contas.test.ts app/services/financeiro/previsaoSaldoContaPolicy.test.ts app/services/financeiro/saldoContaFinanceiraPolicy.test.ts`. Cobrem isolamento das consultas, conta efetiva, centavos, limites de mês/ano/bissexto, quitação/cartão, lista vazia, contrato legado, validação e ordenação antes da paginação.

## Dias financeiros em Brasília

Os serviços de `financeiro` usam `app/helpers/financialDate.ts` para operações de calendário em UTC-3. Normalize diretamente o valor recebido (inclusive `YYYY-MM-DD`) antes de calcular parcelas, recorrências, pagamentos, atrasos ou períodos. Evite passar dias civis por `new Date(valor)` ou usar `startOfDay` do fuso do processo: um lançamento noturno pode mudar de dia em um servidor UTC. A persistência mantém `Date`/ISO UTC com a meia-noite de Brasília representada por `03:00:00Z`; instantes técnicos e credenciais de gateway não são datas de negócio.


## Calendário das parcelas vinculadas ao cartão

Em `financeiro/planejamentoService.ts`, o vínculo posterior de uma despesa existente usa `cicloFaturaPorVencimento` com uma única âncora: o primeiro vencimento pendente original. O deslocamento das demais parcelas é a diferença entre os meses civis originais, em Brasília. A oscilação do dia (por exemplo, 25/02 → 26/03 → 25/04) não pode provocar saltos adicionais nem juntar março e abril. Vencimentos intencionalmente no mesmo mês e intervalos maiores permanecem preservados. A criação com `dataCompra` mantém `cicloFatura` e a regra de fechamento.

`recalcularVinculo` usa os snapshots de `CartaoParcela`, restaura/desvincula e reaplica o calendário na mesma transação, ajustando os totais por fatura. As parcelas já pagas fora do vínculo não mudam; faturas quitadas e parcelas vinculadas efetivadas continuam protegidas. Regressões cobrem dez parcelas, duas pagas, datas pendentes 25/26, vínculos antigos com abril/junho/agosto duplicados, contas, totais e ausência de novas baixas.

Validação: `node --import tsx --test --test-force-exit app/services/financeiro/planejamentoPolicy.test.ts app/services/financeiro/planejamentoService.test.ts app/services/financeiro/cartaoPagamentoPolicy.test.ts app/services/financeiro/cartaoLimitePolicy.test.ts`. O runner encerra após os testes para liberar os handles dos módulos importados; os cenários usam banco simulado.

## Exclusão de cobranças operacionais

`financeiro/chargeDeletionPolicy.ts` permite excluir links de checkout Mercado Pago pendentes sem PIX copia e cola. Referências legadas `CCP_`/`CCL_` são reconhecidas mesmo sem `externalLink`, para limpar também os vínculos restritivos dos checkouts cuja URL não foi persistida. Preferências `collector-uuid` exigem URL. Um URL de PIX/boleto com ID de pagamento numérico não recebe essa exceção. Efetivadas permanecem bloqueadas inclusive para root; canceladas/estornadas e a exceção anterior de root para pendentes são preservadas.

`financeiro/deleteOperationalCharge.ts` é chamado pelo endpoint autenticado existente `DELETE /api/lancamentos/cobrancas/deletar/:id`, sem corpo. Usa somente a conta e o usuário de `customData`, bloqueia a linha durante a transação e relê status e ID. Cobranças internas de plano/app e vínculos de parcelas já liquidadas são protegidos. Em toda cobrança cuja exclusão seja permitida, incluindo canceladas/estornadas com ID numérico de pagamento, verifica `liquidadaEm` e remove primeiro `CobrancaClienteSelecao` e `CobrancaClienteParcela` (relações restritivas), depois o registro local. A limpeza não depende de a cobrança ainda ser identificada como link de checkout. Isso evita P2003 ao excluir cobranças que conservaram reservas do checkout após cancelamento/estorno. Não exclui parcelas/lançamentos nem altera quitação. Usa campos já existentes na migração base desses vínculos; não exige a migração pendente de checkout/PIX manual.

O contrato mantém `200 {message}` no sucesso, valida ID positivo (`400`), retorna `404` fora da conta/inexistente, `403` para acesso ou origem interna e `409` para status bloqueado, parcela liquidada ou registro alterado. Falhas passam por `handleError`; sucesso emite `financeiro:updated`. A operação não consulta, expira nem cancela checkout/pagamento no gateway. Se o link compartilhado for usado depois da exclusão, pode ser necessária conciliação manual; o frontend esclarece que a remoção é local.

Testes sem banco/gateway: `node --import tsx --test app/services/financeiro/chargeDeletionPolicy.test.ts app/services/financeiro/deleteOperationalCharge.test.ts`. Para a regressão SQL, defina `FINANCEIRO_QA_EXCLUSAO_COBRANCA=1` e execute `npx tsx scripts/validateOperationalChargeDeletion.ts`: reproduz a FK restritiva e valida a exclusão, preservação das parcelas, bloqueio de liquidadas e isolamento, sempre com dados sintéticos e rollback.

## Comprovantes de quitação financeira

`financeiro/comprovanteQuitacaoService.ts` valida ID positivo, formato A4/80mm e mensagem opcional de até 2.000 caracteres; consulta o lançamento com `contaId` do JWT, também quando recebe um ID de parcela. `controllers/financeiro/comprovanteQuitacao.ts` atende POST `/lancamentos/:id/comprovante-pdf` e `/lancamentos/parcelas/:id/comprovante-pdf`; o POST legado `/parcelas/:id/recibo` delega ao mesmo controller. Corpo: `{ formato?: "A4" | "80mm", mensagem?: string }`, padrão A4. Sucesso: `application/pdf`, attachment e `Cache-Control: private, no-store`. Retorna 400 para entrada inválida, 404 para registro ausente/fora da conta e 409 para parcela não quitada ou lançamento sem pagamentos. O servidor não aceita valores, empresa ou datas informados pelo cliente.

O comprovante de lançamento contém exclusivamente parcelas com `pago=true`, incluindo entrada e quitações ignoradas nos cálculos. Soma com Decimal `valorPago ?? valor`, preservando valor zero e o fallback de registros antigos. O individual contém somente a parcela solicitada. Valores, método e data vêm da parcela, com fallback do método para o lançamento; datas ausentes aparecem como não informadas. Lançamentos com parcelas abertas mostram **quitação parcial** e a quantidade em aberto, sem afirmar quitação integral. A consulta é somente de leitura; estornos posteriores impedem novas emissões da parcela.

`financeiro/comprovanteQuitacaoPdf.ts` reutiliza PDFKit, com cabeçalho da empresa (nome fantasia/nome, documento, endereço, contato e logo quando disponível), cliente/fornecedor, referência, total, discriminação das quitações e mensagem livre. A4 usa paginação; o papel de 80 mm tem largura física de 80 mm e altura conforme o conteúdo, com continuação para comprovantes extensos. Textos e mensagens quebram por largura; emissão registra horário de Brasília e as datas financeiras usam o mesmo fuso do módulo. Logo inacessível não bloqueia a exportação. O PDF é concluído antes de enviar os cabeçalhos, permitindo erros normais da API. Sem migration, dependência ou variável nova.

O layout separa empresa, identificação, resumo do valor, pagamentos e mensagem/rodapé por espaçamentos e divisores. Em 80 mm, cada parcela agrupa identificação e valor na mesma linha, quitação/método juntos e vencimento secundário, com cabeçalho compacto. Em A4, as parcelas usam tabela com colunas Parcela, Vencimento, Quitação, Método e Valor, cabeçalho repetido nas continuações e valores alinhados à direita. A situação de quitação parcial fica junto do total, com a quantidade em aberto, sem repetir o aviso ao final. O horário de emissão fica no rodapé. Mensagens e textos longos quebram por largura e são medidos antes da paginação.

Testes: `node --import tsx --test --test-force-exit app/services/financeiro/comprovanteQuitacao.test.ts`.

## Papel da pasta
`services` concentra integrações, enfileiramento e regras especializadas que precisam ser reaproveitadas fora de um único controller.

## O que existe hoje
- Integrações financeiras e gateways.
- Regras reutilizáveis de lançamentos financeiros, parcelamento configurável, atualização em cascata de parcelas, cálculo compartilhado do saldo realizado por conta e suporte à geração financeira de transferências/ajustes operacionais entre contas.
- `services/metas/metaCalculationService.ts` calcula metas por período; metas financeiras podem limitar o cálculo a várias categorias do próprio tenant e, na métrica de quantidade com categorias, contam lançamentos quitados uma única vez.
- Push notifications e filas.
- QR Code e barcode.
- Importação em lote de produtos.
- Importação em lote de lançamentos financeiros por CSV.
- Cache Redis.
- Integrações S3/R2 e storage público com fallback local.
- Integração W-API/WhatsApp, incluindo cliente HTTP, gestão de instâncias, prévia/sincronização de webhooks por callback, envio de mensagens e processamento idempotente de webhooks.
- Serviços específicos de `arena`.
- O serviço de reservas também consolida, por período e `contaId`, KPIs de volume, confirmação, receita recebida, ticket médio, pendências, distribuição por status, série diária, rankings e próximas reservas para o painel do módulo.
- A configuração pública de reservas inclui `bookingWindow.minimumNoticeMinutes` e `bookingWindow.horizonDays`, permitindo que o frontend limite o seletor de data sem substituir as validações de antecedência, horizonte e disponibilidade executadas pelo backend.
- Fachada da Loja Virtual em `services/loja`: política de módulo, tema público, autenticação/sessões de clientes, reserva e consumo transacional de estoque, idempotência, checkout e ciclo de pedidos.
- `services/restaurante/pricing.ts` concentra sabores e frete fixo; `deliveryZone.ts` resolve cobertura; `payment.ts` integra Pix/Checkout Pro; `catalogQuery.ts` mantém o contrato de grupos com opções ativas usado pelo catálogo privado. `customerAuth.ts` emite e valida JWT de audiência `restaurante-cliente`, normaliza telefone e resolve a conta publicada antes de autenticar o cliente. `production.ts` despacha cada categoria para um único ponto produtor ativo, rejeita roteamento ambíguo, pode exigir destino para todos os itens internos e deriva o estado global apenas dos pontos obrigatórios. `printing.ts` renderiza o ticket térmico, cria um trabalho deduplicado por saída simultânea e controla lease, retentativa e fallback individual. `catalogPolicy.ts` valida os grupos.
- A política `services/contas/menuVisibilityPolicy.ts` deve espelhar as chaves do frontend; o Restaurante persiste `restaurante`, `restaurante:salao`, `restaurante:comandas`, `restaurante:kds`, `restaurante:impressao`, `restaurante:cardapio`, `restaurante:pedidos` e `restaurante:configuracoes` para não perder a seleção ao salvar a visibilidade da sidebar. O app fiscal também persiste `notas-fiscais:painel`, `notas-fiscais:relatorio` e `notas-fiscais:homologacao`. `services/comandas/restaurantCommandLinks.ts` desfaz vínculos do salão antes da exclusão de uma comanda.
- Em `services/ourive`, o snapshot de preços do material preserva exatamente custo e valor confirmados na versão do orçamento, inclusive zero, sem reaplicar o cadastro atual do produto.
- Builders utilitários como `prismaDatatables.ts`.
- `services/notasFiscais/fiscalReportFilters.ts` valida e monta os filtros compartilhados entre a listagem e o resumo de notas fiscais, inclusive o limite inclusivo do dia final.

## Convenção real
- Esta pasta não é a única dona da regra de negócio.
- Ela é mais usada para:
  - integrações externas;
  - processamento assíncrono;
  - utilidades operacionais;
  - regras reutilizadas por vários fluxos.

## Regras
- Criar service quando a lógica for compartilhada, operacional ou ligada a integração externa.
- Não forçar extrações artificiais só para obedecer uma arquitetura que o projeto não usa por completo.
- Quando houver side effects externos, preferir mantê-los concentrados aqui.
- Webhooks de gateway da loja apenas confirmam pagamento/reserva; o débito físico, a Venda e a Movimentação de Estoque pertencem exclusivamente ao despacho idempotente.
rquitetura que o projeto não usa por completo.
- Quando houver side effects externos, preferir mantê-los concentrados aqui.

## Personalização inicial de contas

`contas/onboardingService.ts` calcula recomendações pelo catálogo real sem semeá-lo: apenas status habilitado e preço exatamente zero são elegíveis para ativação gratuita. Hash público catalogVersion detecta mudança desde a prévia. `contas/createAccountWithOnboarding.ts` valida catálogo antes de chamar a criação dos registros e usa o mesmo cliente transacional para parâmetros e apps, propagando falhas. O controller abre transação Serializable no fluxo guiado. Apps pagos só são recomendados, sem contratos ou cobranças; visibilidade de menus não substitui autorização. `schemas/onboarding.ts` valida respostas, menus, tema e allowlist de fontes. Contrato e comando de teste no README do backend.


## Core IA

`ia/coreIaAgent.ts` prepara escritas sem executá-las; `coreIaActions` confirma revisões vinculadas a conta/usuário, com exclusão mútua no Redis. Áudio é transcrito sem ferramentas antes de interpretar o pedido. Vendas reutilizam `vendas/vendaCriacaoService.ts`. Contrato, limites e validação em [docs/core-ia-integracao.md](../../../docs/core-ia-integracao.md).


## Receita e despesa na mesma operação

`financeiro/lancamentoContrapartidaService.ts` cria receita e despesa reutilizando `criarLancamentoFinanceiro`. `POST /lancamentos/receita-despesa` exige o mesmo JWT do cadastro financeiro e uma `chaveOperacao` UUID. Valor, desconto, entrada, parcelas, datas, cliente, categoria, conta, método de pagamento, situação e flags são compartilhados; notificações ao cliente permanecem exclusivas da receita. A validação resolve referências no tenant autenticado.

A reserva idempotente existente em `ModoFacilOperacao` e os dois registros são gravados na mesma transação: falhas revertem também parcelas e recorrências. Repetir a chave com os mesmos dados retorna o resultado; com outros dados, retorna 409. Não há nova migração. As políticas de datas usam a conexão da transação para evitar esgotar o pool em repetições concorrentes. Notificações e websocket ocorrem após o commit, sem transformar uma gravação concluída em erro.

No formulário, a opção **Criar receita e despesa juntas** começa desligada e não aparece na edição. **Efetivar ambos** marca receita recebida e despesa paga; desligado, cria as pendências. O cadastro comum continua em `POST /lancamentos`. À vista, parcelamento e recorrência usam os cálculos existentes. Após a criação, edições, baixas e gerações recorrentes são individuais; não existe sincronização permanente entre os registros.

Homologação opt-in: `cd api && FINANCEIRO_QA_PAR=1 npm run test:financeiro:contrapartida:live`. O roteiro usa JWT, controllers e MySQL reais em conta inativa com dados fictícios e notificações desabilitadas, valida o cadastro individual, seis pedidos concorrentes, parcelas com centavos, recorrência, rollback e saldo realizado líquido zero, e remove exclusivamente o tenant criado pela execução. Evidências em `output/financeiro-contrapartida/validation.json` na raiz do projeto.
