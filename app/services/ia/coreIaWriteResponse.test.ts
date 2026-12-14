import test from "node:test";
import assert from "node:assert/strict";
import type { Content } from "@google/generative-ai";
import type { CustomData } from "../../helpers/getCustomRequest";
import { CoreIaActions, type StoredAction } from "./coreIaActions";
import { runCoreIaAgent } from "./coreIaAgent";
import {
  claimsCoreIaWriteResult,
  coreIaWriteClarification,
} from "./coreIaWriteResponse";
import { writeSchemas, type WriteToolName } from "./coreIaToolPolicy";

const user = { contaId: 10, userId: 7 } as CustomData;
const falseSuccess =
  'A entrada de R$ 300,00 referente à venda de SSD na conta Nubank foi registrada com sucesso na categoria "Venda".';

test("barra os anúncios de execução do incidente e de outros tipos de escrita", () => {
  for (const text of [
    falseSuccess,
    "Registrei sua receita.",
    "Lançamento criado com sucesso!",
    "A venda foi criada.",
    "O estoque foi atualizado.",
    "As parcelas foram efetivadas.",
    "Pronto!",
    "Feito.",
    "Cadastro concluído com sucesso.",
  ])
    assert.equal(claimsCoreIaWriteResult(text), true, text);
  for (const text of [
    "A entrada não foi registrada.",
    "Nenhuma venda foi criada.",
    "Não registrei o lançamento.",
    "O lançamento será registrado após confirmar.",
    "Qual a categoria?",
    "Encontrei 3 lançamentos no período.",
  ])
    assert.equal(claimsCoreIaWriteResult(text), false, text);
});

function fixture(
  steps: { text: string; call?: { name: string; args: any } }[],
  writeTool?: WriteToolName,
  readOnly = false,
) {
  const history: Content[] = [
    {
      role: "user",
      parts: [{ text: "Lance uma entrada de 300 reais na Nubank" }],
    },
  ];
  const sent: any[] = [],
    prepared: any[] = [],
    executed: any[] = [];
  const stored = new Map<string, StoredAction>();
  const actions = new CoreIaActions(
    {
      put: async (key, value) => {
        stored.set(key, structuredClone(value));
      },
      get: async (key) => stored.get(key) ?? null,
      claim: async (key) => {
        const value = stored.get(key);
        if (value?.state !== "pending") return false;
        value.state = "executing";
        return true;
      },
    },
    async (...args) => {
      executed.push(args);
      return { response: { id: 1 } };
    },
  );
  const deps = {
    chat: {
      getHistory: async () => history,
      sendMessage: async (message: any, requireTool?: boolean | string) => {
        sent.push([message, requireTool]);
        const step = steps.shift()!;
        history.push({ role: "model", parts: [{ text: step.text }] });
        return {
          response: {
            text: () => step.text,
            functionCalls: () => (step.call ? [step.call] : undefined),
          },
        };
      },
    },
    actions,
    authorize: async () => true,
    knownTools: new Set(Object.keys(writeSchemas)),
    prepare: async (name: WriteToolName, args: any) => {
      prepared.push([name, args]);
      return {
        name,
        args,
        title: "Registrar lançamento",
        fields: [{ label: "Categoria", value: "Venda" }],
      };
    },
    read: async () => ({}),
    readOnly,
    writeTool,
  };
  return { deps, actions, sent, prepared, executed, stored };
}

test("recupera sucesso inventado para uma revisão real, limpa o histórico e só grava após a decisão", async () => {
  const f = fixture(
    [
      { text: falseSuccess },
      {
        text: "Criei!",
        call: {
          name: "createLancamentoFinanceiro",
          args: { categoria: "Venda", valor: 300 },
        },
      },
    ],
    "createLancamentoFinanceiro",
  );
  const r = await runCoreIaAgent("venda", user, f.deps);
  assert.equal(f.sent[1][1], "createLancamentoFinanceiro");
  assert.equal(f.executed.length, 0);
  assert.equal(f.prepared.length, 1);
  assert.equal(r.pendingActions.length, 1);
  assert.match(r.reply, /Revise/);
  assert.doesNotMatch(
    JSON.stringify(r.history),
    /registrada com sucesso|Criei!/,
  );
  const id = r.pendingActions[0].id;
  assert.match(
    (await f.actions.decide(id, "confirm", user)).reply!,
    /concluído com sucesso/,
  );
  await f.actions.decide(id, "confirm", user);
  assert.equal(f.executed.length, 1);
});

test("falha sem sucesso falso nem revisão fictícia quando o modelo insiste, inclusive após erro de preparo", async () => {
  for (const failPrepare of [false, true]) {
    const f = fixture(
      [
        {
          text: falseSuccess,
          ...(failPrepare
            ? { call: { name: "createLancamentoFinanceiro", args: {} } }
            : {}),
        },
        { text: falseSuccess },
        { text: falseSuccess },
      ],
      "createLancamentoFinanceiro",
    );
    if (failPrepare)
      f.deps.prepare = async () => {
        throw new Error("Conta indisponível.");
      };
    const r = await runCoreIaAgent("venda", user, f.deps);
    assert.equal(r.pendingActions.length, 0);
    assert.equal(f.executed.length, 0);
    assert.match(r.reply, /Nenhum registro foi gravado/);
    assert.doesNotMatch(JSON.stringify(r), /registrada com sucesso/);
    assert.equal(f.sent.length, failPrepare ? 3 : 2);
  }
});

test("qualquer escrita sem ferramenta retorna esclarecimento controlado ou falha, nunca prosa de execução", async () => {
  for (const tool of Object.keys(writeSchemas) as WriteToolName[]) {
    for (const text of [
      "Tudo certo, acabei de fazer sua solicitação!",
      "✅ Está tudo resolvido.",
      "Resolvido. Preciso saber o nome e a categoria?",
      falseSuccess,
    ]) {
      const f = fixture([{ text }, { text }], tool);
      const r = await runCoreIaAgent("Dados complementares", user, f.deps);
      assert.equal(f.executed.length, 0);
      assert.equal(r.pendingActions.length, 0);
      assert.notEqual(r.reply, text);
      assert.doesNotMatch(
        JSON.stringify(r.history),
        /Tudo certo|resolvido|Resolvido|registrada com sucesso/,
      );
    }
  }
});

test("consulta não passa a executar escrita para reparar uma afirmação falsa", async () => {
  const f = fixture([{ text: falseSuccess }], undefined, true);
  const r = await runCoreIaAgent("venda", user, f.deps);
  assert.equal(f.sent.length, 1);
  assert.equal(f.executed.length, 0);
  assert.equal(f.prepared.length, 0);
  assert.match(r.reply, /Nenhum registro foi gravado/);
});

test("consulta verificada pode descrever registros existentes, sem anunciar uma gravação nova", async () => {
  const text = "Foram registradas 3 receitas no período consultado.";
  const f = fixture(
    [{ text: "", call: { name: "getResumoFinanceiro", args: {} } }, { text }],
    undefined,
    true,
  );
  f.deps.knownTools.add("getResumoFinanceiro");
  const r = await runCoreIaAgent(
    "Quantas receitas foram registradas?",
    user,
    f.deps,
  );
  assert.equal(r.reply, text);
  assert.equal(r.pendingActions.length, 0);
  assert.equal(f.executed.length, 0);
  assert.equal(claimsCoreIaWriteResult(falseSuccess, true), true);
  assert.equal(
    claimsCoreIaWriteResult("Registrei uma nova receita.", true),
    true,
  );
});

test("esgotar etapas na recuperação também descarta alegações falsas do histórico", async () => {
  const f = fixture(
    [
      { text: falseSuccess },
      ...Array.from({ length: 8 }, (_, index) => ({
        text: falseSuccess,
        call: { name: "ferramentaInexistente", args: { index } },
      })),
    ],
    "createLancamentoFinanceiro",
  );
  const r = await runCoreIaAgent("venda", user, f.deps);
  assert.match(r.reply, /limite de etapas/);
  assert.equal(f.executed.length, 0);
  assert.equal(r.pendingActions.length, 0);
  assert.doesNotMatch(JSON.stringify(r.history), /registrada com sucesso/);
});

test("pedido de categoria vira esclarecimento seguro sem executar nem pedir confirmação textual", async () => {
  const text = "Por favor, me informe a categoria correta para essa entrada.";
  const f = fixture([{ text }], "createLancamentoFinanceiro");
  const r = await runCoreIaAgent("Entrada de SSD", user, f.deps);
  assert.match(r.reply, /informe: categoria/);
  assert.equal(f.sent.length, 1);
  assert.equal(f.executed.length, 0);
  assert.equal(
    r.reply,
    coreIaWriteClarification("createLancamentoFinanceiro", text),
  );
});

test("esclarecimentos preservam só os campos perguntados, sem pedir novamente a conta já informada", () => {
  for (const question of [
    "Qual é a categoria?",
    "Para registrar R$ 300,00 na conta Nubank, preciso que você confirme a categoria. Por favor, informe a categoria correta.",
  ]) {
    const reply = coreIaWriteClarification(
      "createLancamentoFinanceiro",
      question,
    )!;
    assert.match(reply, /informe: categoria\./);
    assert.doesNotMatch(reply, /conta financeira|valor,/);
  }
  assert.match(
    coreIaWriteClarification(
      "createProdutoNovo",
      "Qual o nome do produto e o preço?",
    )!,
    /nome do produto, preço de venda/,
  );
});

test("pedido de escrita sem roteamento conhecido também não pode devolver um sucesso em texto", async () => {
  const f = fixture([
    { text: "Tudo certo, resolvido!" },
    { text: "Tudo certo, resolvido!" },
  ]);
  const r = await runCoreIaAgent("Adicione esses dados", user, f.deps);
  assert.match(r.reply, /Nenhum registro foi gravado/);
  assert.doesNotMatch(JSON.stringify(r.history), /Tudo certo|resolvido/);
  assert.equal(f.executed.length, 0);
});

test("campos já coletados e opcionais com padrão não causam outra pergunta em vez da revisão", async () => {
  const repeated = "Qual o preço de venda, estoque inicial e estoque mínimo?";
  assert.equal(
    coreIaWriteClarification("createProdutoNovo", repeated, { preco: 245.9 }),
    undefined,
  );
  const f = fixture(
    [
      { text: repeated },
      {
        text: "",
        call: {
          name: "createProdutoNovo",
          args: { nome: "Teclado QA", preco: 245.9 },
        },
      },
    ],
    "createProdutoNovo",
  );
  const r = await runCoreIaAgent("245,90", user, {
    ...f.deps,
    draft: () => ({ preco: 245.9 }),
  });
  assert.equal(r.pendingActions.length, 1);
  assert.equal(f.sent[1][1], "createProdutoNovo");
  assert.equal(f.executed.length, 0);
});

test("categoria Venda não permite propor venda em lugar do lançamento solicitado", async () => {
  const f = fixture(
    [
      { text: "", call: { name: "createVendaNova", args: {} } },
      { text: "A venda foi criada." },
      { text: falseSuccess },
    ],
    "createLancamentoFinanceiro",
  );
  const r = await runCoreIaAgent("venda", user, f.deps);
  assert.equal(f.prepared.length, 0);
  assert.equal(f.executed.length, 0);
  assert.equal(r.pendingActions.length, 0);
});
