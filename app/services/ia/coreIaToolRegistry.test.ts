import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { CORE_IA_CAPABILITIES, coreIaAgentTools } from "./coreIaCapabilities";
import { CORE_IA_KNOWLEDGE_BASE } from "./coreIaKnowledgeMapper";

test("declarações de ferramentas correspondem às implementações, sem carregar serviços externos", () => {
  const files = [
    "gemini.ts",
    "tools/products.ts",
    "tools/vendas.ts",
    "tools/gestao.ts",
    "tools/analise.ts",
    "tools/relatorios.ts",
  ];
  const names: string[] = [],
    implementations: string[] = [];
  for (const file of files) {
    const source = readFileSync(`app/external/gemini/${file}`, "utf8");
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function visit(node: ts.Node) {
      if (
        ts.isPropertyAssignment(node) &&
        node.name.getText(ast) === "name" &&
        ts.isStringLiteral(node.initializer)
      )
        names.push(node.initializer.text);
      if (
        ts.isVariableDeclaration(node) &&
        node.name.getText(ast).startsWith("systemFunctions") &&
        node.initializer &&
        ts.isObjectLiteralExpression(node.initializer)
      ) {
        for (const p of node.initializer.properties)
          if (ts.isPropertyAssignment(p))
            implementations.push(p.name.getText(ast));
      }
      ts.forEachChild(node, visit);
    }
    visit(ast);
    assert.doesNotMatch(
      source,
      /properties:\s*\{\s*\}/,
      "Ferramentas sem argumentos devem omitir parameters",
    );
  }
  assert.equal(names.length, new Set(names).size, "Ferramentas duplicadas");
  assert.deepEqual(
    [...names].sort(),
    implementations.sort(),
    "Declarações e implementações divergem",
  );
  assert.deepEqual(CORE_IA_CAPABILITIES.map(c => c.name).sort(), [...names].sort(), "O catálogo deve cobrir exatamente as ferramentas implementadas");
  for (const chunk of CORE_IA_KNOWLEDGE_BASE) for (const name of chunk.tools ?? [])
    assert.ok(names.includes(name), `Documentação ${chunk.id} cita ferramenta ausente: ${name}`);
});

test("cada agente recebe só suas ferramentas e consultas não recebem escritas", () => {
  for (const domain of ["financeiro", "vendas", "produtos", "clientes", "servicos", "ajuda", "analise"] as const) {
    const tools = coreIaAgentTools(domain, false);
    assert.ok(tools.length);
    assert.ok(tools.every(name => !CORE_IA_CAPABILITIES.find(c => c.name === name)!.write));
  }
  assert.ok(coreIaAgentTools("vendas", true, "createVendaNova").includes("getProdutosSistema"));
  assert.ok(!coreIaAgentTools("vendas", true, "createVendaNova").includes("createProdutoNovo"));
  assert.ok(!coreIaAgentTools("financeiro", true, "createLancamentoFinanceiro").includes("createVendaNova"));
});
