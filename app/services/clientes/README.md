# Acompanhamento financeiro de clientes

`clienteFinanceiroPolicy.ts` concentra funções puras de resumo e score; `clienteScoreService.ts` consulta as receitas dos clientes da página em um lote. Os controllers de clientes usam o mesmo cálculo na listagem desktop, mobile e no detalhe. Todas as consultas são limitadas por `contaId` e `clienteId`, desconsiderando lançamentos/parcelas ignorados, contas fora dos cálculos e controles técnicos de cartão/caixinha conforme `parcelaDeContaContabilizada`.

## Score interno de 0 a 100

O score avalia somente **receitas**, sem atribuir ao cliente os atrasos de despesas que a empresa precisa pagar. É calculado na leitura, sem tabela, migration ou serviço externo.

| Componente | Pontos | Regra |
| --- | ---: | --- |
| Pontualidade | 35 | Proporção de parcelas quitadas no prazo, pela data do pagamento. Sem pagamentos avaliáveis, usa 50% deste componente. |
| Saldo em dia | 30 | `1 - saldo vencido / saldo total a receber`. Sem saldo aberto, este componente é integral. |
| Gravidade | 20 | Reduz linearmente com o maior atraso atual, até zerar aos 60 dias. |
| Constância dos atrasos | 15 | `1 - meses com atraso / meses avaliados`, limitado a 0–1. Mês é o do vencimento. |

Pagamentos quitados são avaliados nos últimos 12 meses civis, incluindo o atual, até o instante da consulta. Meses avaliados têm ao menos uma receita quitada nesse período ou ainda vencida; atrasos mais antigos em aberto são concentrados no primeiro mês da janela. Parcelas futuras não quitadas não criam histórico. Dívidas abertas de qualquer idade entram no saldo e na gravidade. Dias e meses seguem Brasília (UTC-3); vencer hoje não significa estar atrasado.

Sem pagamentos avaliáveis nem parcelas vencidas, retorna **50 / SEM_HISTORICO**, mesmo que existam valores futuros a receber. Demais faixas: **EXCELENTE ≥85**, **BOM ≥70**, **ATENCAO ≥40**, **CRITICO <40**. O score não bloqueia vendas nem altera limites de crédito.

## Contratos HTTP

`GET /clientes/getDataTable?sortBy=score&order=desc` ordena do maior para o menor; `order=asc` faz o inverso. A ordenação usa o score numérico, com ID crescente como desempate, e considera todos os clientes da conta que correspondem à busca/status/tipo antes de aplicar `page` e `pageSize`. Clientes sem histórico participam com 50. Os IDs e receitas são processados em lotes de até 500 clientes com um único instante de referência por requisição; somente os cadastros da página final são carregados completos. Esta ordenação derivada tem custo proporcional ao conjunto filtrado. As demais colunas continuam usando paginação e ordenação diretamente no banco.

- `GET /clientes/getDataTable` e `/clientes/mobile`: cada registro ganha `score`, com `valor`, `faixa`, `totalReceber`, `totalVencido`, `maiorAtrasoDias`, `parcelasVencidas`, `pagamentosAvaliados`, `pagamentosEmAtraso`, `mesesComAtraso`, `pontualidade` (percentual ou `null`) e `atualizadoEm`.
- `GET /clientes/:id/estatisticas`: preserva os grupos existentes e adiciona o mesmo `score`; `cliente` também inclui endereço, número, bairro, CEP e observações. `financeiro` preserva recebido/pago/pendentes e inclui `mes: { referencia, receber, pagar }`, `evolucao` e `proximosVencimentos`.
- `mes` representa apenas o saldo ainda aberto com vencimento no mês civil atual. Atrasos de meses anteriores ficam no total e no score, sem serem somados novamente ao mês.
- `evolucao` tem seis meses, incluindo o atual: `mes`, `previstoReceber`, `previstoPagar` por vencimento e `recebido`, `pago` por data de pagamento. Uma parcela encerrada por pagamento parcial contribui só com o valor baixado, pois o restante passa para outra parcela.
- `proximosVencimentos` tem até cinco parcelas abertas, ordenadas por vencimento e ID, com descrição, tipo, dia civil, saldo e indicação de atraso. Inclui atrasadas.

Os saldos descontam `valorPago` de parcelas ainda abertas e nunca reabrem uma parcela marcada como paga. Valores são retornados em reais com arredondamento a centavos.

Validação sem banco: `node --import tsx --test app/services/clientes/clienteFinanceiroPolicy.test.ts app/services/clientes/clienteScoreService.test.ts`.

## Cobrança por período

O contrato privado, aditivo e autenticado por JWT está em [cobrancaPeriodo.openapi.yaml](cobrancaPeriodo.openapi.yaml). Todas as operações validam nível mínimo 2, conta da sessão e vínculo do cliente.

- `GET /clientes/:id/dividas-periodo?inicio=YYYY-MM-DD&fim=YYYY-MM-DD&page=1&pageSize=10`: receitas abertas por vencimento inclusivo UTC-3, não ignoradas, com conta contabilizada. Máximo 100 por página, busca por descrição e resposta `{data,total,page,pageSize,totalPages}`. `valor` é o saldo restante.
- `POST /clientes/:id/cobrancas-periodo`: `{inicio,fim,parcelaIds,chave}` com UUID e até 500 IDs. Calcula valores no servidor e retorna 201 `{data:{selecaoChave,paymentLink,total,vencimento}}`. Gera somente uma preferência do **Checkout Pro**, permitindo os meios disponíveis na conta Mercado Pago. Não chama `payment.create` e não cria `CobrancasFinanceiras` nem `CobrancaClienteParcela` antes da escolha do cliente.
- `POST /clientes/:id/dividas-periodo/pdf`: `{inicio,fim,parcelaIds,selecaoChave?,incluirPixManual?,chavePixEsperada?,cobrancaId?}`. Retorna PDF A4 paginado com empresa, cliente, descrições, referências, vencimentos e saldos. `selecaoChave` inclui checkout vigente da mesma conta e seleção. `cobrancaId` mantém compatibilidade com cobranças PIX diretas anteriores.

**PIX manual:** `incluirPixManual=true` substitui o checkout no documento pelo QR Code PIX com o total e pela chave de `ParametrosConta.chavePix`. O backend relê a configuração, exige correspondência com `chavePixEsperada` conferida na interface e gera o payload em `clientePixManual.ts`, sem aceitar uma chave substituta enviada pelo navegador. Não exige gateway, não cria cobrança e não confirma pagamento automaticamente. Falta de chave retorna 422; chave alterada retorna 409.

Datas/seleção inválidas retornam 422, ausência do cliente 404, acesso/configuração bloqueados 403, conflitos 409 e retorno inválido do gateway 502. `handleError` mantém o contrato de erros do sistema. As demais rotas permanecem compatíveis.

### Intenção de checkout e confirmação

`CobrancaClienteSelecao` persiste somente a intenção: chave idempotente, conta, cliente, expiração, snapshot, preferência e link. A referência do gateway é `CCL_<uuid>` com tipo `link`. Locks nas parcelas e transação `ReadCommitted` protegem a seleção; a mesma seleção recupera a preferência e uma sobreposição diferente é recusada até expiração. Uma falha de rede pode ser repetida sem gerar outra intenção.

O webhook consulta o `payment` no gateway da conta e usa `clienteCheckoutPagamento.ts` para validar conta, moeda BRL, total e parcelas. Somente nesse momento cria `CobrancasFinanceiras` e seus vínculos `CobrancaClienteParcela`. PIX/boleto pendente é registrado sem baixa; `approved` liquida a seleção usando o método escolhido, enquanto `authorized` não liquida. Callbacks repetidos são idempotentes. Outra tentativa de pagamento do mesmo checkout não sobrescreve um ID já vinculado e exige revisão. Não há lançamento duplicado do recebível.

`clienteCobrancaPagamento.ts` verifica saldo e identificação da baixa sob lock. Estorno restaura apenas a própria baixa e preserva pagamentos parciais anteriores. Alterações manuais posteriores impedem conciliação automática e ficam registradas como erro para revisão. O prefixo anterior `CCP_` continua compatível para cobranças PIX já existentes.

### Instalação e validação

Aplicar em ambiente aprovado as migrations `20261222010000_cobranca_cliente_periodo` e `20261222020000_checkout_cliente_pix_manual`, depois `npx prisma generate`. A segunda torna o vínculo de cobrança opcional e adiciona metadados da intenção, preservando os registros anteriores. Revisar migrations pendentes antes de `npx prisma migrate deploy`; não usar `db push`/`migrate dev` em banco compartilhado. Não há novas variáveis nem dependências.

Testes sem banco/gateway: `node --import tsx --test app/services/clientes/clienteCobranca*.test.ts app/services/clientes/clienteCheckoutPagamento.test.ts app/services/clientes/clientePixManual.test.ts`. Cobrem ausência de cobrança antecipada, checkout, webhook, métodos de pagamento, seleção, centavos, replay, estorno, saldo parcial e chave PIX salva. O gerador PDF é validado com fixtures de checkout e PIX manual, incluindo múltiplas páginas.
