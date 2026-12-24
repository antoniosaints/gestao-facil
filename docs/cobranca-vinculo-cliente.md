# Vínculo direto da cobrança com o cliente

A criação avulsa recebia `clienteId`, mas o registro financeiro não tinha esse campo. Apenas os vínculos indiretos com venda, parcela e OS permitiam localizar uma cobrança no perfil.

A migration `20261224180000_cobranca_vinculo_cliente` acrescenta `CobrancasFinanceiras.clienteId` opcional, FK com `ON DELETE SET NULL` e índice por conta/cliente. Não modifica valores, status ou pagamentos. A consulta mantém as origens legadas e inclui vínculo direto e seleção do cliente.

PIX e boleto salvam o cliente no registro local. O link de checkout transporta o ID na referência retornada pelo Mercado Pago e só materializa a cobrança quando houver payment, mantendo o comportamento existente. A geração e o webhook conferem o cliente dentro da conta. O checkout agrupado também salva seu cliente diretamente. As consultas de cobrança e lembretes reconhecem o vínculo.

Os registros anteriores continuam sendo encontrados pelas origens/seleção disponíveis. Cobranças avulsas antigas que não guardaram o cliente não podem ser reatribuídas com segurança apenas pela observação.

Aplicar a migration antes de gerar o cliente Prisma e executar a versão nova da API. O banco configurado neste workspace é remoto. Schema e tipos foram validados primeiro com um Prisma Client gerado numa cópia em `/tmp`. Após autorização do usuário, somente esta migration (a única pendente) foi aplicada ao banco e o cliente Prisma do workspace foi regenerado.

Verificações: `prisma validate`; `prisma migrate diff` entre os schemas antes/depois, comparado ao SQL da migration; checagem de tipos da API com o client atualizado; testes abaixo sem chamadas a gateway real:

```bash
node --import tsx --test --test-isolation=none app/services/financeiro/chargeClientBinding.test.ts app/services/financeiro/chargeVisibilityService.test.ts app/services/financeiro/mercadoPagoChargeReference.test.ts app/services/clientes/clienteCheckoutPagamento.test.ts app/services/clientes/clienteCobrancaService.test.ts
```
