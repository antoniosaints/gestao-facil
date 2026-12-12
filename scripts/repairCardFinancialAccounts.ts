import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '../generated/client'
import { prisma } from '../app/utils/prisma'
import { resumoSaldoOperacional } from '../app/services/financeiro/saldoOperacionalService'

// Só repara contas que ainda estão no controle do MESMO cartão e cujo snapshot
// aponta para uma conta operacional do MESMO cliente. Nenhum valor/baixa é alterado.
type Candidate = { id: number; contaId: number; anterior: number; correta: number; vinculoId: number }
const apply = process.argv.includes('--apply')
const expected = Number(process.argv.find(arg => arg.startsWith('--expected='))?.split('=')[1])

async function main() {
  if (apply) assert(Number.isSafeInteger(expected) && expected >= 0, 'Informe --expected=N ao aplicar.')
  const result = await prisma.$transaction(async tx => {
    const candidates = await tx.$queryRaw<Candidate[]>`
      SELECT p.id, l.contaId, p.contaFinanceira AS anterior, a.id AS correta, v.id AS vinculoId
      FROM CartaoParcela v
      JOIN ParcelaFinanceiro p ON p.id = v.parcelaId
      JOIN LancamentoFinanceiro l ON l.id = p.lancamentoId
      JOIN FaturaCartao f ON f.id = v.faturaId AND f.contaId = l.contaId
      JOIN CartaoCredito c ON c.id = f.cartaoId AND c.contaId = l.contaId
      JOIN ContasFinanceiro a ON a.id = v.contaOriginalId AND a.contaId = l.contaId AND a.finalidade = 'OPERACIONAL'
      WHERE p.contaFinanceira = c.contaControleId
      ORDER BY p.id
      FOR UPDATE
    `
    if (!apply) return { dryRun: true, encontradas: candidates.length }
    assert.equal(candidates.length, expected, 'A quantidade mudou desde a conferência. Nenhuma alteração aplicada.')
    if (!candidates.length) return { dryRun: false, encontradas: 0, corrigidas: 0 }
    const backup = join(tmpdir(), `gestaofacil-contas-cartoes-${randomUUID()}.json`)
    await writeFile(backup, JSON.stringify({ createdAt: new Date().toISOString(), candidates }, null, 2), { mode: 0o600, flag: 'wx' })
    const agora = new Date()
    const contas = [...new Set(candidates.map(c => c.contaId))]
    const saldos = new Map<number, string>()
    const saldo = async (id: number) => {
      const resumo = await resumoSaldoOperacional(tx as unknown as PrismaClient, id, null, agora)
      return JSON.stringify([resumo.saldo.toString(), resumo.saldoPrevistoMes.toString(), resumo.receitas.toString(), resumo.despesas.toString()])
    }
    for (const id of contas) saldos.set(id, await saldo(id))
    for (const item of candidates) {
      const updated = await tx.parcelaFinanceiro.updateMany({
        where: {
          id: item.id, contaFinanceira: item.anterior,
          lancamento: { contaId: item.contaId },
          cartaoVinculo: { is: { id: item.vinculoId, contaOriginalId: item.correta } },
        },
        data: { contaFinanceira: item.correta },
      })
      assert.equal(updated.count, 1, 'Vínculo alterado por outra sessão. Operação revertida.')
    }
    for (const id of contas) assert.equal(await saldo(id), saldos.get(id), 'Saldos mudaram. Operação revertida.')
    return { dryRun: false, encontradas: candidates.length, corrigidas: candidates.length, saldosPreservados: true, backup }
  }, { isolationLevel: 'Serializable', timeout: 30000, maxWait: 5000 })
  console.log(JSON.stringify(result))
}

main().catch(error => { console.error(error.message); process.exitCode = 1 }).finally(() => prisma.$disconnect())
