ALTER TABLE `CobrancaClienteSelecao`
  MODIFY COLUMN `cobrancaId` INTEGER NULL,
  ADD COLUMN `contaId` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `clienteId` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `expiraEm` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ADD COLUMN `paymentLink` TEXT NULL,
  ADD COLUMN `preferenciaId` VARCHAR(191) NULL;

UPDATE `CobrancaClienteSelecao` s
JOIN `CobrancasFinanceiras` c ON c.id = s.cobrancaId
SET s.contaId=c.contaId,
    s.clienteId=COALESCE(JSON_UNQUOTE(JSON_EXTRACT(s.dados,'$.clienteId')),0),
    s.expiraEm=c.dataVencimento,
    s.paymentLink=c.externalLink;

CREATE INDEX `CobrancaClienteSelecao_contaId_clienteId_expiraEm_idx`
  ON `CobrancaClienteSelecao` (`contaId`,`clienteId`,`expiraEm`);
