-- Mantém o histórico e as contas internas dos registros removidos da listagem.
ALTER TABLE `Caixinha` ADD COLUMN `excluidaEm` DATETIME(3) NULL;
ALTER TABLE `CartaoCredito` ADD COLUMN `excluidoEm` DATETIME(3) NULL;
