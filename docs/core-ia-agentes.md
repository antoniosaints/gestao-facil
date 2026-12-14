# Core IA: agentes por domínio e tarefas

Atualizado em 14/12/2026.

O runtime usa um catálogo único (`coreIaCapabilities.ts`) com as 25 ferramentas efetivamente implementadas, seus domínios, permissões e efeito de leitura/escrita. A consulta de capacidades deriva desse catálogo e filtra permissões. O teste de registro compara catálogo, declarações, implementações e referências da documentação.

Os especialistas de financeiro, vendas, produtos/estoque, serviços/OS, clientes, ajuda e análise compartilham o orquestrador e a confirmação. Cada chamada recebe instruções e documentação do domínio, somente as ferramentas pertinentes e autorizadas; consultas não recebem ferramentas de escrita. Vendas pode consultar clientes, produtos e serviços sem transferir a responsabilidade da venda. Cadastro de serviço não substitui criar/faturar/estornar OS: essas escritas continuam indisponíveis no catálogo do chat.

Uma conversa nova retorna `conversationId`. O cliente envia esse identificador nas mensagens, seleções e confirmações seguintes. Com ele, o histórico e as tarefas vêm do servidor; o histórico reenviado pelo navegador não altera o rascunho. Clientes antigos que enviam histórico sem identificador mantêm o fluxo textual anterior, sem as novas tarefas persistidas.

O Redis isola conversas por empresa/usuário e as retém por 24 horas de inatividade. Uma trava com posse validada no commit impede atualizações concorrentes da conversa; falhas não confirmam operações. Cada tarefa guarda domínio, ferramenta, pedido original, campos coletados, cadastros selecionados, campos aguardados, histórico próprio e identificadores de seleção/revisão. Há até oito tarefas abertas. O estado pode ser coleta, seleção, revisão, concluída ou cancelada. A interface mantém o identificador em memória e compartilha as tarefas entre página e balão; esta etapa não adiciona uma caixa de entrada de conversas após recarregar a aplicação.

Áudio passa pela transcrição isolada antes de identificar o domínio ou a tarefa, preservando complementos digitados. Produto e serviço sem preço informado ficam aguardando esse campo no servidor; o modelo não define um preço para preencher a ausência.

Uma consulta nova pausa a tarefa. Retomar pelo botão ou por referência explícita recupera a mesma seleção/revisão; referências ambíguas pedem escolha. Respostas curtas preenchem o campo aguardado, por exemplo categoria “Venda” ou preço “245,90”. Perguntas por campos já preenchidos ou opcionais com padrão não bloqueiam a preparação da revisão. Seleção e confirmação repetidas não reabrem uma tarefa concluída. Seletores e revisões continuam com validade de dez minutos; após expirar, o rascunho permanece, mas precisa preparar outra seleção/revisão validada.

O protocolo aceita `{ "conversationId": "UUID", "task": { "id": "UUID da tarefa", "decision": "resume" } }`; cancelar usa `decision: "cancel"`. Decisões de tarefa são enviadas separadamente de mensagens, anexos e confirmações. A confirmação final continua usando `confirmation.id` e o botão; retomar, selecionar um cadastro, mudar de domínio ou escrever “sim” nunca executa uma escrita.

Os componentes mostram tarefas em andamento/pausadas e permitem retomar/cancelar. O SelectAjax preserva seleção e campos locais ao pausar e mover o cartão para a resposta de retomada, sem duplicar controles com o mesmo identificador. Os testes cobrem isolamento entre tarefas/empresas/usuários, histórico truncado, coleta por etapas, busca sem escrita, falhas, expiração, concorrência e confirmações repetidas.
