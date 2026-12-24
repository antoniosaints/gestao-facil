-- Vínculo direto para cobranças avulsas criadas no perfil do cliente.
ALTER TABLE `CobrancasFinanceiras` ADD COLUMN `clienteId` INTEGER NULL;
CREATE INDEX `CobrancasFinanceiras_contaId_clienteId_idx` ON `CobrancasFinanceiras` (`contaId`, `clienteId`);
ALTER TABLE `CobrancasFinanceiras` ADD CONSTRAINT `CobrancasFinanceiras_clienteId_fkey` FOREIGN KEY (`clienteId`) REFERENCES `ClientesFornecedores` (`id`) ON DELETE SET NULL ON UPDATE CASCADE;
