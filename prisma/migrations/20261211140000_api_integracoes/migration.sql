-- CreateTable
CREATE TABLE `ApiToken` (
    `id` VARCHAR(36) NOT NULL,
    `contaId` INTEGER NOT NULL,
    `criadoPorId` INTEGER NOT NULL,
    `nome` VARCHAR(100) NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `prefixo` VARCHAR(16) NOT NULL,
    `permissoes` JSON NOT NULL,
    `inicioEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `expiraEm` DATETIME(3) NOT NULL,
    `revogadoEm` DATETIME(3) NULL,
    `ultimoUsoEm` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ApiToken_hash_key`(`hash`),
    INDEX `ApiToken_contaId_createdAt_idx`(`contaId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ApiOperacao` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `tokenId` VARCHAR(36) NOT NULL,
    `chave` VARCHAR(128) NOT NULL,
    `hash` CHAR(64) NOT NULL,
    `resultado` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `ApiOperacao_tokenId_chave_key`(`tokenId`, `chave`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ApiToken` ADD CONSTRAINT `ApiToken_contaId_fkey` FOREIGN KEY (`contaId`) REFERENCES `Contas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApiToken` ADD CONSTRAINT `ApiToken_criadoPorId_fkey` FOREIGN KEY (`criadoPorId`) REFERENCES `Usuarios`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ApiOperacao` ADD CONSTRAINT `ApiOperacao_tokenId_fkey` FOREIGN KEY (`tokenId`) REFERENCES `ApiToken`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

