import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analisarSaldoMensal, periodoComparacaoSaldoMensal } from './saldoMensalPolicy';
const parcela = (dia: string, tipo: 'RECEITA' | 'DESPESA', valor: string, valorPago?: string | null, pago = true) => ({
  pago, vencimento: new Date(dia), valor, valorPago, lancamento: { tipo },
});

test('preserva parcelas pagas pelo vencimento e valor pago, com composição exata em centavos', () => {
  const resultado = analisarSaldoMensal([
    parcela('2026-11-10T03:00:00Z', 'RECEITA', '100'),
    parcela('2026-12-01T02:59:59.999Z', 'DESPESA', '40'), // Último instante de novembro em Brasília.
    parcela('2026-12-01T03:00:00Z', 'RECEITA', '200', '180.15'),
    parcela('2027-01-01T02:59:59.999Z', 'DESPESA', '60.10'),
    parcela('2027-01-01T03:00:00Z', 'RECEITA', '9999'),
    parcela('2026-12-20T03:00:00Z', 'RECEITA', '999', null, false),
  ], new Date('2026-12-10T03:00:00Z'), new Date('2026-12-12T03:00:00Z'));
  assert.deepEqual(resultado.total, { receitas: 180.15, despesas: 60.1, saldo: 120.05 });
  assert.deepEqual(resultado.comparacao.total, { receitas: 100, despesas: 40, saldo: 60 });
  assert.equal(resultado.comparacao.variacao, 60.05);
  assert.equal(resultado.inicio, '2026-12-01');
  assert.equal(resultado.fim, '2026-12-31');
  assert.equal(resultado.meses[0].parcelasReceita, 1);
  assert.equal(resultado.meses[0].parcelasDespesa, 1);
});

test('compara intervalos mensais de mesmo tamanho, inclusive virada de ano e fevereiro bissexto', () => {
  const inicio = new Date('2027-01-01T03:00:00Z'), fim = new Date('2027-03-31T03:00:00Z');
  const anterior = periodoComparacaoSaldoMensal(inicio, fim);
  assert.equal(anterior.inicio.toISOString(), '2026-10-01T03:00:00.000Z');
  assert.equal(anterior.fim.toISOString(), '2027-01-01T02:59:59.999Z');
  const result = analisarSaldoMensal([], inicio, fim);
  assert.equal(result.meses.length, 3);
  assert.equal(result.comparacao.meses.length, 3);
  assert.deepEqual(result.total, { receitas: 0, despesas: 0, saldo: 0 });
  assert.equal(analisarSaldoMensal([], new Date('2028-02-01T03:00:00Z'), new Date('2028-02-20T03:00:00Z')).fim, '2028-02-29');
});

test('não divide por zero ou troca sinais ao comparar resultados negativos e sem movimento', () => {
  const result = analisarSaldoMensal([
    parcela('2026-12-10T03:00:00Z', 'DESPESA', '100.25'),
    parcela('2026-12-11T03:00:00Z', 'RECEITA', '20', '0'),
  ], new Date('2026-12-01T03:00:00Z'), new Date('2026-12-31T03:00:00Z'));
  assert.equal(result.total.saldo, -100.25);
  assert.equal(result.comparacao.total.saldo, 0);
  assert.equal(result.comparacao.variacao, -100.25);
});
