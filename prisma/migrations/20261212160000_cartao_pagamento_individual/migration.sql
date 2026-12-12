-- Histórico financeiro dos abatimentos por parcela. Campos opcionais preservam faturas antigas.
ALTER TABLE `CartaoParcela`
  ADD COLUMN `pagamentoIndividualId` INTEGER NULL,
  ADD COLUMN `contrapartidaIndividualId` INTEGER NULL;
CREATE UNIQUE INDEX `CartaoParcela_pagamentoIndividualId_key` ON `CartaoParcela`(`pagamentoIndividualId`);
CREATE UNIQUE INDEX `CartaoParcela_contrapartidaIndividualId_key` ON `CartaoParcela`(`contrapartidaIndividualId`);
ALTER TABLE `CartaoParcela` ADD CONSTRAINT `CartaoParcela_pagamentoIndividualId_fkey`
  FOREIGN KEY (`pagamentoIndividualId`) REFERENCES `LancamentoFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `CartaoParcela` ADD CONSTRAINT `CartaoParcela_contrapartidaIndividualId_fkey`
  FOREIGN KEY (`contrapartidaIndividualId`) REFERENCES `LancamentoFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
