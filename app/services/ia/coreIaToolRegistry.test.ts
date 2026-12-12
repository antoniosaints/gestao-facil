import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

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
});
