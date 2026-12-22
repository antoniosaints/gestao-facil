CREATE TABLE `CobrancaClienteSelecao` (
  `chave` VARCHAR(191) NOT NULL,
  `dados` JSON NOT NULL,
  `cobrancaId` INTEGER NOT NULL,
  PRIMARY KEY (`chave`),
  UNIQUE INDEX `CobrancaClienteSelecao_cobrancaId_key` (`cobrancaId`),
  CONSTRAINT `CobrancaClienteSelecao_cobrancaId_fkey` FOREIGN KEY (`cobrancaId`) REFERENCES `CobrancasFinanceiras` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `CobrancaClienteParcela` (
  `cobrancaId` INTEGER NOT NULL,
  `parcelaId` INTEGER NOT NULL,
  `valor` DECIMAL(65,30) NOT NULL,
  `liquidadaEm` DATETIME(3) NULL,
  PRIMARY KEY (`cobrancaId`, `parcelaId`),
  INDEX `CobrancaClienteParcela_parcelaId_idx` (`parcelaId`),
  CONSTRAINT `CobrancaClienteParcela_cobrancaId_fkey` FOREIGN KEY (`cobrancaId`) REFERENCES `CobrancasFinanceiras` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT `CobrancaClienteParcela_parcelaId_fkey` FOREIGN KEY (`parcelaId`) REFERENCES `ParcelaFinanceiro` (`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
