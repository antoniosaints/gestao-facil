# Perfis de acesso e permissões

A tela **Usuários → Perfis** permite consultar os perfis padrão e criar cópias personalizadas. Somente o usuário `root` da conta cria, edita, desativa ou exclui perfis. O perfil é selecionado no formulário do usuário.

## Padrões e escopo

Cada conta possui Root, Administrador, Gerente, Vendedor, Técnico e Usuário. Os padrões são protegidos; personalizações são feitas em cópias. Os níveis legados são preservados como base dos acessos padrão, incluindo os controles específicos de Restaurante e Ourive. Alterações do catálogo atualizam a política dos padrões; perfis personalizados conservam a lista explícita de ações concedidas.

O catálogo contém 210 ações em 28 grupos. Aplicativos adicionais aparecem somente quando instalados e habilitados na conta. Cancelamento agendado mantém o acesso até o vencimento; aplicativo desinstalado perde suas permissões efetivas. Recursos da base continuam disponíveis no catálogo mesmo se um item de menu estiver oculto nas preferências de navegação.

| Grupo | Aplicativo necessário | Ações |
| --- | --- | --- |
| Dashboard | Base do sistema | 2 |
| Vendas | Base do sistema | 11 |
| Caixas e pontos de venda | Base do sistema | 9 |
| Produtos e estoque | Base do sistema | 11 |
| Clientes e fornecedores | Base do sistema | 6 |
| Serviços e ordens de serviço | servicos | 10 |
| Financeiro | Base do sistema | 25 |
| Caixinhas | Base do sistema | 5 |
| Cartões de crédito | Base do sistema | 5 |
| Empréstimos | Base do sistema | 9 |
| Relatórios | Base do sistema | 1 |
| Metas | Base do sistema | 4 |
| Usuários | Base do sistema | 5 |
| Perfis de acesso | Base do sistema | 4 |
| Configurações da conta | Base do sistema | 6 |
| Contratos recorrentes | assinaturas | 8 |
| Atendimento | atendimento | 9 |
| Loja virtual | loja-virtual | 7 |
| Combos | combos | 4 |
| Reservas | reservas | 9 |
| Arena | arena | 9 |
| Restaurante e delivery | restaurante-delivery | 17 |
| Ourive | ourives | 16 |
| Notas fiscais | notas-fiscais | 8 |
| Core IA | core-ia | 2 |
| WhatsApp | whatsapp | 4 |
| API e integrações | api | 1 |
| Arquivos e imagens | Base do sistema | 3 |

Exemplos: `financeiro:lancar_financeiro`, `financeiro:efetivar_financeiro`, `financeiro:estornar_financeiro`, `vendas:faturar`, `produtos:repor_estoque`, `usuarios:atribuir_perfil`. Ao selecionar operações no editor, consultas necessárias aos formulários são selecionadas junto. O root pode revisar essas dependências antes de salvar.

## Gerar perfil com IA

Na lista de perfis, **Gerar perfil com IA** aparece somente para o root quando o CORE IA está ativo. Descreva a função, o que a pessoa pode fazer e as ações que devem permanecer bloqueadas. A IA sugere nome, descrição e permissões e abre o editor preenchido. O perfil é criado somente ao clicar em **Salvar perfil**; nenhum usuário é reatribuído pela geração.

A geração usa o modelo e a configuração já existentes do CORE IA, respeita a franquia mensal e registra o consumo como `perfil_acesso`. O provedor recebe apenas a descrição digitada e o catálogo de ações disponíveis, sem cadastros ou valores do negócio. O backend valida cada chave retornada, impede funções exclusivas do root e módulos ausentes e completa dependências operacionais mínimas. Se os módulos mudarem durante a geração, a sugestão precisa ser refeita. Os limites ou dúvidas que a IA identificar ficam visíveis para revisão.

As dependências são mantidas em `app/services/permissions/dependencies.json` e sincronizadas com o editor do frontend pelo comando `permissions:sync`.

## Autorização

- JWT identifica a sessão; papel, status, versão do token, conta e perfil são consultados no banco em cada requisição.
- O manifesto `app/services/permissions/routes.json` cataloga 848 rotas privadas de sessão. Ele registra a ação, eventuais permissões complementares e a origem exata do ID nos endpoints que combinam criação e edição. Rotas de criação não aceitam o campo `id` como autorização para criar usando apenas uma permissão de edição.
- Consultar não concede criação, alteração, quitação, estorno ou exclusão. Lançar um financeiro já quitado, com entrada, ignorado ou vinculado a cartão exige a respectiva ação adicional.
- Perfis e atribuições são restritos à conta. A chave estrangeira composta de usuário/perfil também impede vínculo entre contas no banco.
- Usuário que atribui perfis precisa de `usuarios:atribuir_perfil` e não pode conceder ações que ele próprio não possui. O perfil Root não é atribuível a novos usuários.
- Padrões não podem ser editados/excluídos; perfil em uso não pode ser excluído. Edições usam versão para detectar gravações concorrentes. Criações, alterações e atribuições possuem auditoria.
- O enum legado `admin` usado em usuários com perfil personalizado serve à compatibilidade. O middleware autoriza a ação concreta antes de permitir a passagem por verificações numéricas antigas. Não use esse enum como autorização para novas funcionalidades.
- Administração da plataforma exige `superAdmin` real, sem sessão de suporte. Ser root de uma conta não concede acesso à plataforma.
- Retornos de usuário removem senha e versão do token. O bootstrap da conta omite credenciais e dados de usuários sem permissão; parâmetros de integração exigem a ação própria. Arquivos cloud são restritos ao prefixo da conta.

O modo normal e o Modo Fácil usam as mesmas permissões. Menus, rotas, formulários e ações principais de vendas/financeiro respeitam o perfil. A API permanece a autoridade para todas as operações. Uma sessão sem acesso à dashboard pode abrir o perfil próprio, evitando redirecionamento em loop.

Tokens de API mantêm seus escopos existentes e também verificam as permissões atuais do criador. A IA verifica ações do domínio antes de consultar ou executar ferramentas e revalida propostas após mudanças de acesso. Eventos privados de WebSocket usam salas por ação; alterações de acesso refazem as salas, e há revalidação periódica e expiração da sessão. Canais públicos de acompanhamento do restaurante continuam separados.

Callbacks externos e sessões públicas de clientes (loja, restaurante, reservas e pagamentos) preservam seus mecanismos próprios. Eles não fazem parte do manifesto JWT. A auditoria de rotas e os testes automatizados verificam autorização e regressões; não constituem uma certificação de segurança nem execução integral de cada cenário de negócio de todas as rotas.

## Manutenção

O catálogo canônico está no backend. Depois de adicionar uma rota ou ação:

```sh
npm run permissions:sync
npm run permissions:audit
npm run test:permissions
npm run type-check
```

`permissions:sync` atualiza o manifesto e a cópia do catálogo no frontend irmão, se presente. Revise a política gerada. A checagem de tipos/build do backend executa a auditoria e falha se o inventário estiver desatualizado. Nos handlers novos, use a permissão de ação e valide o escopo dos registros, em vez de inferir acesso pelo enum legado.

## Migração e validação

Migração aditiva: `20261231010000_perfis_acesso`. Cria os perfis padrão por conta e vincula usuários ao papel existente. A migração foi aplicada apenas ao banco confirmado como desenvolvimento/testes. Novas contas recebem os padrões no primeiro acesso às opções/perfil da sessão.

Para outro ambiente, faça a implantação normal com backup e revisão da migração:

```sh
npx prisma migrate deploy
npx prisma generate
```

Não use reset do banco. Reinicie a API com o cliente Prisma atualizado. O watcher dev acompanha os JSONs de catálogo/manifesto além dos arquivos TypeScript.

Validações adicionais:

```sh
npm run test:permissions:db
npm run test:permissions:http
```

A primeira usa fixtures em transação com rollback obrigatório. A segunda consulta a API dev local, verifica autenticação e respostas sem dados sensíveis e tenta uma operação de perfil que deve ser negada antes de qualquer gravação. Não imprime tokens ou dados pessoais.

Para repetir o teste com o modelo real em uma conta dev que já tenha CORE IA ativo:

```sh
node --import tsx scripts/validateAccessProfileAi.ts
```

Esse teste consome uma geração da franquia de IA, usa uma descrição genérica, verifica as restrições e não salva/atribui perfis. Os testes unitários de IA usam um provedor simulado e não consomem franquia.
