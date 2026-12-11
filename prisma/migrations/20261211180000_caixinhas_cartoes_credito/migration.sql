-- AlterTable
ALTER TABLE `ContasFinanceiro` ADD COLUMN `finalidade` VARCHAR(20) NOT NULL DEFAULT 'OPERACIONAL';

-- AlterTable
ALTER TABLE `LancamentoFinanceiro` MODIFY `origemSistema` ENUM('MANUAL', 'ASSINATURA_PAGAR', 'RESERVA', 'EMPRESTIMO', 'CAIXINHA', 'CARTAO') NOT NULL DEFAULT 'MANUAL';

-- CreateTable
CREATE TABLE `Caixinha` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `contaId` INTEGER NOT NULL,
    `nome` VARCHAR(120) NOT NULL,
    `descricao` VARCHAR(500) NULL,
    `imagem` VARCHAR(500) NULL,
    `cor` VARCHAR(7) NOT NULL DEFAULT '#2563EB',
    `ativa` BOOLEAN NOT NULL DEFAULT true,
    `saldo` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `metaValor` DECIMAL(14, 2) NULL,
    `metaData` DATE NULL,
    `contaSaidaId` INTEGER NULL,
    `contaReservaId` INTEGER NOT NULL,
    `depositoMensal` DECIMAL(14, 2) NULL,
    `diaDeposito` INTEGER NULL,
    `agendamentoInicio` VARCHAR(7) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Caixinha_contaReservaId_key`(`contaReservaId`),
    INDEX `Caixinha_contaId_ativa_idx`(`contaId`, `ativa`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CaixinhaMovimento` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `contaId` INTEGER NOT NULL,
    `caixinhaId` INTEGER NOT NULL,
    `chaveOperacao` VARCHAR(36) NOT NULL,
    `tipo` VARCHAR(12) NOT NULL,
    `valor` DECIMAL(14, 2) NOT NULL,
    `data` DATE NOT NULL,
    `contaFinanceiraId` INTEGER NULL,
    `competencia` VARCHAR(7) NULL,
    `observacao` VARCHAR(500) NULL,
    `lancamentoId` INTEGER NOT NULL,
    `usuarioId` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CaixinhaMovimento_contaId_caixinhaId_data_idx`(`contaId`, `caixinhaId`, `data`),
    UNIQUE INDEX `CaixinhaMovimento_contaId_chaveOperacao_key`(`contaId`, `chaveOperacao`),
    UNIQUE INDEX `CaixinhaMovimento_caixinhaId_competencia_key`(`caixinhaId`, `competencia`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CartaoCredito` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `contaId` INTEGER NOT NULL,
    `nome` VARCHAR(120) NOT NULL,
    `bandeira` VARCHAR(40) NULL,
    `final` VARCHAR(4) NULL,
    `cor` VARCHAR(7) NOT NULL DEFAULT '#2563EB',
    `ativo` BOOLEAN NOT NULL DEFAULT true,
    `limite` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `diaFechamento` INTEGER NOT NULL,
    `diaVencimento` INTEGER NOT NULL,
    `diasLembrete` INTEGER NOT NULL DEFAULT 3,
    `lembrarVencimento` BOOLEAN NOT NULL DEFAULT true,
    `contaPagamentoId` INTEGER NULL,
    `contaControleId` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `CartaoCredito_contaControleId_key`(`contaControleId`),
    INDEX `CartaoCredito_contaId_ativo_idx`(`contaId`, `ativo`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `FaturaCartao` (
    `valor` DECIMAL(14, 2) NOT NULL DEFAULT 0,
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `contaId` INTEGER NOT NULL,
    `cartaoId` INTEGER NOT NULL,
    `referencia` VARCHAR(7) NOT NULL,
    `fechamento` DATE NOT NULL,
    `vencimento` DATE NOT NULL,
    `paga` BOOLEAN NOT NULL DEFAULT false,
    `pagaEm` DATETIME(3) NULL,
    `contaPagamentoId` INTEGER NULL,
    `pagamentoId` INTEGER NULL,
    `chavePagamento` VARCHAR(36) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `FaturaCartao_pagamentoId_key`(`pagamentoId`),
    UNIQUE INDEX `FaturaCartao_chavePagamento_key`(`chavePagamento`),
    INDEX `FaturaCartao_contaId_paga_vencimento_idx`(`contaId`, `paga`, `vencimento`),
    UNIQUE INDEX `FaturaCartao_cartaoId_referencia_key`(`cartaoId`, `referencia`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CartaoParcela` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `faturaId` INTEGER NOT NULL,
    `parcelaId` INTEGER NOT NULL,
    `vencimentoOriginal` DATETIME(3) NOT NULL,
    `contaOriginalId` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CartaoParcela_parcelaId_key`(`parcelaId`),
    INDEX `CartaoParcela_faturaId_idx`(`faturaId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Caixinha` ADD CONSTRAINT `Caixinha_contaId_fkey` FOREIGN KEY (`contaId`) REFERENCES `Contas`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Caixinha` ADD CONSTRAINT `Caixinha_contaReservaId_fkey` FOREIGN KEY (`contaReservaId`) REFERENCES `ContasFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CaixinhaMovimento` ADD CONSTRAINT `CaixinhaMovimento_caixinhaId_fkey` FOREIGN KEY (`caixinhaId`) REFERENCES `Caixinha`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CaixinhaMovimento` ADD CONSTRAINT `CaixinhaMovimento_lancamentoId_fkey` FOREIGN KEY (`lancamentoId`) REFERENCES `LancamentoFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CartaoCredito` ADD CONSTRAINT `CartaoCredito_contaId_fkey` FOREIGN KEY (`contaId`) REFERENCES `Contas`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CartaoCredito` ADD CONSTRAINT `CartaoCredito_contaControleId_fkey` FOREIGN KEY (`contaControleId`) REFERENCES `ContasFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `FaturaCartao` ADD CONSTRAINT `FaturaCartao_cartaoId_fkey` FOREIGN KEY (`cartaoId`) REFERENCES `CartaoCredito`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `FaturaCartao` ADD CONSTRAINT `FaturaCartao_pagamentoId_fkey` FOREIGN KEY (`pagamentoId`) REFERENCES `LancamentoFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CartaoParcela` ADD CONSTRAINT `CartaoParcela_faturaId_fkey` FOREIGN KEY (`faturaId`) REFERENCES `FaturaCartao`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CartaoParcela` ADD CONSTRAINT `CartaoParcela_parcelaId_fkey` FOREIGN KEY (`parcelaId`) REFERENCES `ParcelaFinanceiro`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

