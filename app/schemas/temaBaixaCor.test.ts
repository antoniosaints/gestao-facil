import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateParametrosContaSchema } from './contas';
import { onboardingThemeSchema } from './onboarding';
const tema = {
  primariaLight: '#2563EB', primariaDark: '#1D4ED8', sidebarLight: '#1D4ED8', sidebarDark: '#172554',
  fundoLight: '#F8FAFC', fundoDark: '#020617', radius: '0.5rem', fonte: 'Inter', tamanhoFonte: '100%', bordaBadgeCell: true,
};
test('salva e desativa baixa cor sem descartar a preferência no schema da conta', () => {
  for (const baixaCor of [true, false]) {
    const parsed = updateParametrosContaSchema.parse({ temaPersonalizado: { ...tema, baixaCor } });
    assert.equal(parsed.temaPersonalizado?.baixaCor, baixaCor);
    assert.equal(onboardingThemeSchema.parse({ ...tema, baixaCor }).baixaCor, baixaCor);
  }
});
test('aceita temas anteriores e rejeita tipos inválidos', () => {
  assert.ok(updateParametrosContaSchema.safeParse({ temaPersonalizado: tema }).success);
  assert.ok(onboardingThemeSchema.safeParse(tema).success);
  assert.equal(updateParametrosContaSchema.safeParse({ temaPersonalizado: { ...tema, baixaCor: 'true' } }).success, false);
});
