import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import type { CustomData } from "../../helpers/getCustomRequest";
import { CoreIaConversations } from "./coreIaConversations";
import { CoreIaActions, type StoredAction } from "./coreIaActions";
import { coreIaChatSchema } from "./coreIaProtocol";
import {
  coreIaConversationKey,
  createCoreIaConversationStore,
  type CoreIaConversationStore,
} from "./coreIaConversationStore";
import {
  rememberCoreIaDraft,
  coreIaTaskRoute,
  coreIaTaskInput,
  newCoreIaTask,
  initializeCoreIaRuntimeTask,
  type CoreIaRuntimeContext,
  type CoreIaConversation,
} from "./coreIaTasks";
import { buildCoreIaSystemInstruction } from "./coreIaPromptBuilder";
import { coreIaAgentDefinition } from "./coreIaAgents";
import { resolveCoreIaContext } from "./coreIaIntent";
import { createCoreIaChatHandler } from "./coreIaHttpHandler";
import { bareCoreIaSearch, coreIaChoiceForPrompt } from "./coreIaChoiceRouting";
import { clarifyCoreIaOperation } from "./coreIaOperationClarification";

const user = { contaId: 10, userId: 7 } as CustomData;
test("internal resume prompts never become answers to awaited task fields", () => {
  for (const field of ["contaFinanceira", "categoria", "descricao"]) {
    const task = newCoreIaTask("createLancamentoFinanceiro", "Despesa QA");
    task.args = { valor: 125.5, descricao: "Despesa QA" };
    task.awaiting = [field];
    const before = structuredClone(task);
    const runtime: CoreIaRuntimeContext = { task };
    initializeCoreIaRuntimeTask(runtime, task.tool, "Continue a tarefa com os dados já informados. Pergunte apenas o que falta ou prepare a revisão, sem executar.");
    assert.deepEqual(task, before);
    coreIaTaskInput(task, "Nubank QA");
    assert.equal(task.args[field], "Nubank QA");
  }
});
test("new runtime tasks collect explicit input once and preserve selected records", () => {
  const runtime: CoreIaRuntimeContext = {
    records: [{ kind: "cliente", id: 42, nome: "Maria QA" }],
  };
  const records = runtime.records;
  initializeCoreIaRuntimeTask(runtime, "createProdutoNovo", "Cadastre um produto chamado SSD QA, preço 245,90");
  assert.equal(runtime.task?.args.nome, "SSD QA");
  assert.equal(runtime.task?.args.preco, 245.9);
  assert.equal(runtime.task?.selected, records);
  runtime.task!.awaiting = ["nome"];
  initializeCoreIaRuntimeTask(runtime, "createProdutoNovo", "Continue a tarefa.");
  assert.equal(runtime.task?.args.nome, "SSD QA");
});
class MemoryConversations implements CoreIaConversationStore {
  values = new Map<string, CoreIaConversation>();
  busy = new Set<string>();
  async run<T>(
    id: string | undefined,
    r: CustomData,
    work: (state: CoreIaConversation) => Promise<T>,
  ) {
    const conversationId = id ?? randomUUID(),
      key = coreIaConversationKey(conversationId, r);
    if (this.busy.has(key))
      throw Object.assign(new Error("Ocupado"), { status: 409 });
    const old = this.values.get(key);
    if (id && !old) throw Object.assign(new Error("Expirada"), { status: 410 });
    const state = structuredClone(
      old ?? { id: conversationId, history: [], tasks: [] },
    );
    this.busy.add(key);
    try {
      const result = await work(state);
      this.values.set(key, state);
      return result;
    } finally {
      this.busy.delete(key);
    }
  }
}
function fixture() {
  const store = new MemoryConversations(),
    actionValues = new Map<string, StoredAction>();
  const calls: any[] = [],
    writes: any[] = [];
  const actions = new CoreIaActions(
    {
      put: async (k, v) => {
        actionValues.set(k, structuredClone(v));
      },
      get: async (k) => structuredClone(actionValues.get(k) ?? null),
      claim: async (k) => {
        const v = actionValues.get(k);
        if (v?.state !== "pending") return false;
        v.state = "executing";
        return true;
      },
    },
    async (name, args) => {
      writes.push({ name, args });
      return { response: { id: writes.length } };
    },
  );
  const deps = {
    store,
    quota: async () => {},
    async chat(
      _r: CustomData,
      prompt: string,
      history: any[],
      _image?: any,
      _audio?: any,
      runtime?: any,
    ) {
      calls.push({
        prompt,
        history: structuredClone(history),
        runtime: structuredClone(runtime),
      });
      const task = runtime?.task;
      if (!task)
        return prompt === "ssd"
          ? {
              reply: "Escolha o produto",
              pendingActions: [],
              selections: [
                {
                  id: randomUUID(),
                  kind: "produto",
                  title: "Selecionar produto",
                  query: "ssd",
                  fields: [],
                  expiresAt: new Date(Date.now() + 600000).toISOString(),
                },
              ],
            }
          : { reply: "Consulta financeira: 3 pendências.", pendingActions: [] };
      if (task.tool === "createReposicaoEstoqueProduto") {
        rememberCoreIaDraft(task, task.tool, {
          produto: "SSD 240 GB",
          quantidade: 10,
          valor: 150,
          nota: "NF-123",
        });
        return {
          reply: "Escolha o produto.",
          selections: [
            {
              id: randomUUID(),
              kind: "produto",
              title: "Selecionar produto",
              query: "ssd",
              fields: [
                {
                  name: "quantidade",
                  label: "Quantidade",
                  type: "number",
                  required: true,
                  value: task.args.quantidade,
                },
              ],
              expiresAt: new Date(Date.now() + 600000).toISOString(),
            },
          ],
          pendingActions: [],
        };
      }
      if (task.tool === "createLancamentoFinanceiro") {
        rememberCoreIaDraft(task, task.tool, {
          descricao: "Venda de SSD",
          valor: 300,
          tipo: "RECEITA",
          contaFinanceira: "Nubank",
          formaPagamento: "PIX",
        });
        if (!task.args.categoria)
          return {
            reply: "Para preparar a revisão, informe: categoria.",
            pendingActions: [],
          };
      }
      if (task.tool === "createProdutoNovo") {
        rememberCoreIaDraft(task, task.tool, { nome: "SSD" });
        if (!task.args.preco)
          return {
            reply: "Para preparar a revisão, informe: preço de venda.",
            pendingActions: [],
          };
      }
      const review = await actions.propose(
        {
          name: task.tool,
          args: task.args,
          title: "Revisão",
          fields: Object.entries(task.args).map(([label, value]) => ({
            label,
            value: String(value),
          })),
        },
        user,
      );
      return { reply: "Confira antes de confirmar.", pendingActions: [review] };
    },
    async select(input: any, r: CustomData, task?: any) {
      if (input.decision === "cancel")
        return { reply: "Seleção cancelada.", pendingActions: [] };
      if (!task)
        return {
          reply: "SSD 240 GB · Estoque: 0",
          pendingActions: [],
          selectedRecord: {
            kind: "produto",
            id: input.recordId,
            nome: "SSD 240 GB",
          },
        };
      task.args = { ...task.args, idProduto: input.recordId, ...input.values };
      delete task.args.produto;
      task.selected = [
        { kind: "produto", id: input.recordId, nome: "SSD 240 GB" },
      ];
      const review = await actions.propose(
        {
          name: task.tool,
          args: task.args,
          title: "Repor estoque",
          fields: [
            { label: "Quantidade", value: String(task.args.quantidade) },
          ],
        },
        r,
      );
      return {
        reply: "Revise os dados.",
        pendingActions: [review],
        selectionId: input.choiceId,
      };
    },
    continueChoice: async (
      _id: string,
      _prompt: string,
      _r: CustomData,
      _task?: any,
    ) => undefined,
    decide: (id: string, decision: "confirm" | "cancel", r: CustomData) =>
      actions.decide(id, decision, r),
  };
  const service = new CoreIaConversations(deps);
  const send = (body: any, r = user) =>
    service.handle(coreIaChatSchema.parse(body), r);
  return { store, deps, service, send, calls, writes };
}
test("ambiguous amount asks sale or finance before calling an agent, preserving the sale", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Registre uma venda" });
  const key = coreIaConversationKey(first.conversationId, user);
  const sale = f.store.values.get(key)!.tasks[0];
  sale.status = "collecting";
  sale.args = { cliente: "Maria QA", formaPagamento: "PIX" };
  sale.awaiting = ["itens"];
  delete sale.review;
  const before = structuredClone(sale);
  const callCount = f.calls.length;
  const question = await f.send({ conversationId: first.conversationId, prompt: "lança 20 reais na nubank" });
  assert.match(question.reply, /venda.*lançamento financeiro/);
  assert.deepEqual(question.pendingActions, []);
  assert.equal(f.calls.length, callCount);
  assert.equal(question.tasks[0].active, false);
  assert.deepEqual(f.store.values.get(key)!.tasks[0], before);
  const finance = await f.send({ conversationId: first.conversationId, prompt: "20 reais de receita" });
  assert.equal(f.calls.at(-1).runtime.domain, "financeiro");
  assert.equal(f.calls.at(-1).runtime.task.tool, "createLancamentoFinanceiro");
  assert.equal(f.calls.at(-1).runtime.task.args.valor, 20);
  assert.equal(f.calls.at(-1).runtime.task.args.contaFinanceira, "nubank");
  assert.equal(f.calls.at(-1).runtime.task.args.tipo, "RECEITA");
  assert.match(f.calls.at(-1).prompt, /20 reais na nubank/);
  assert.match(f.calls.at(-1).prompt, /20 reais de receita/);
  assert.equal(finance.tasks.length, 2);
  assert.deepEqual(f.store.values.get(key)!.tasks[0], before);
  assert.equal(f.writes.length, 0);
});
test("financial amount correction switches away from an active sale without a preceding question", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Registre uma venda" });
  const before = structuredClone(f.store.values.get(coreIaConversationKey(first.conversationId, user))!.tasks[0]);
  await f.send({ conversationId: first.conversationId, prompt: "20 reais de receita" });
  assert.equal(f.calls.at(-1).runtime.task.tool, "createLancamentoFinanceiro");
  assert.deepEqual(f.store.values.get(coreIaConversationKey(first.conversationId, user))!.tasks[0], before);
  assert.equal(f.writes.length, 0);
});
test("answering venda resumes the original sale with its selected customer and draft intact", () => {
  const sale = newCoreIaTask("createVendaNova", "Registre uma venda");
  sale.args = { cliente: "Maria", formaPagamento: "PIX" };
  sale.selected = [{ kind: "cliente", id: 42, nome: "Maria" }];
  const state: CoreIaConversation = { id: randomUUID(), tasks: [sale], activeTaskId: sale.id, history: [] };
  clarifyCoreIaOperation("lança 20 reais na Nubank", state);
  const answer = clarifyCoreIaOperation("venda", state);
  assert.equal(answer.domain, "vendas");
  assert.equal(answer.task, sale);
  assert.match(answer.prompt, /20 reais na Nubank/);
  assert.deepEqual(sale.args, { cliente: "Maria", formaPagamento: "PIX" });
  assert.equal(sale.selected[0].id, 42);
  assert.equal(state.operationQuestion, undefined);
});
test("ambiguous requests also ask in a new conversation and vague replies cannot start a sale", () => {
  const state: CoreIaConversation = { id: randomUUID(), tasks: [], history: [] };
  assert.match(clarifyCoreIaOperation("lança 20 reais na Nubank", state).reply!, /venda.*financeiro/);
  assert.match(clarifyCoreIaOperation("sim", state).reply!, /venda.*financeiro/);
  const answer = clarifyCoreIaOperation("financeiro", state);
  assert.equal(answer.domain, "financeiro");
  assert.match(answer.prompt, /20 reais na Nubank/);
  assert.equal(state.tasks.length, 0);
});
test("choosing venda restores its existing SelectAjax instead of searching for the clarification text", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Registre uma venda para Maria QA" });
  const state = f.store.values.get(coreIaConversationKey(first.conversationId, user))!;
  const sale = state.tasks[0];
  sale.status = "selection";
  delete sale.review;
  sale.choice = { id: randomUUID(), kind: "cliente", title: "Selecionar cliente", query: "Maria QA", fields: [], expiresAt: new Date(Date.now() + 600000).toISOString() };
  const choiceId = sale.choice.id;
  f.deps.continueChoice = async () => assert.fail("Clarification is not a lookup search");
  await f.send({ conversationId: first.conversationId, prompt: "lança 30 reais na Nubank" });
  const answer = await f.send({ conversationId: first.conversationId, prompt: "venda" });
  assert.equal(answer.selections[0].id, choiceId);
  assert.equal(answer.selections[0].query, "Maria QA");
  const saved = f.store.values.get(coreIaConversationKey(first.conversationId, user))!;
  assert.match(saved.tasks[0].prompt, /30 reais na Nubank/);
  assert.equal(answer.tasks.length, 1);
  assert.equal(f.writes.length, 0);
});
test("financial classification continues the financial task and plain category Venda stays data", () => {
  const finance = newCoreIaTask("createLancamentoFinanceiro", "Registre uma receita");
  finance.awaiting = ["valor"];
  const state: CoreIaConversation = { id: randomUUID(), tasks: [finance], activeTaskId: finance.id, history: [] };
  assert.equal(coreIaTaskRoute("20 reais de receita", state).task?.id, finance.id);
  coreIaTaskInput(finance, "20 reais de receita");
  assert.equal(finance.args.valor, 20);
  assert.equal(finance.args.tipo, "RECEITA");
  finance.awaiting = ["categoria"];
  assert.equal(coreIaTaskRoute("Venda", state).task?.id, finance.id);
  finance.args.tipo = "DESPESA";
  coreIaTaskInput(finance, "Receitas");
  assert.equal(finance.args.tipo, "DESPESA");
  assert.equal(finance.args.categoria, "Receitas");
});
test("price answers, stock operations, explicit sales and read queries do not trigger operation questions", () => {
  const product = newCoreIaTask("createProdutoNovo", "Cadastre um produto");
  product.awaiting = ["preco"];
  const state: CoreIaConversation = { id: randomUUID(), tasks: [product], activeTaskId: product.id, history: [] };
  for (const prompt of ["20 reais", "Reponha 2 produtos com custo de 20 reais", "Registre uma venda de 20 reais", "Qual a receita de 20 reais?", "Analise as receitas de 20 reais"]) {
    assert.equal(clarifyCoreIaOperation(prompt, state).reply, undefined, prompt);
  }
  assert.notEqual(resolveCoreIaContext("Analise as receitas de 20 reais").mode, "cadastro");
});
test("a new query or cancellation clears an unanswered operation question without touching tasks", () => {
  const state: CoreIaConversation = { id: randomUUID(), tasks: [], history: [] };
  clarifyCoreIaOperation("lança 20 reais na Nubank", state);
  assert.equal(clarifyCoreIaOperation("Qual o saldo?", state).domain, undefined);
  assert.equal(state.operationQuestion, undefined);
  clarifyCoreIaOperation("lança 20 reais na Nubank", state);
  assert.match(clarifyCoreIaOperation("cancelar", state).reply!, /nenhum registro/);
  assert.equal(state.operationQuestion, undefined);
});
test("access changes remove forbidden tasks and private history while preserving allowed drafts", async () => {
  const f = fixture();
  let revision = "a";
  const service = new CoreIaConversations({ ...f.deps,
    accessFingerprint: async () => revision,
    authorizeTool: async (_r, name) => { if (revision === "b" && name === "createLancamentoFinanceiro") throw Object.assign(new Error("Negado"), { status: 403 }); },
  });
  const send = (body: any) => service.handle(coreIaChatSchema.parse(body), user);
  const first = await send({ prompt: "Registre uma receita" });
  await send({ conversationId: first.conversationId, prompt: "Cadastre cliente Maria" });
  const saved = f.store.values.get(coreIaConversationKey(first.conversationId, user))!;
  saved.history.push({ role: "model", parts: [{ text: "PRIVATE FINANCIAL TOTAL" }] });
  saved.tasks.forEach(task => { task.history = structuredClone(saved.history); });
  saved.selectedRecords = [{ kind: "conta", id: 31, nome: "PRIVATE ACCOUNT" }];
  revision = "b";
  const result = await send({ conversationId: first.conversationId, prompt: "Oi" });
  assert.equal(result.tasks.some((task: any) => task.domain === "financeiro"), false);
  assert.equal(result.tasks.some((task: any) => task.domain === "clientes"), true);
  assert.doesNotMatch(JSON.stringify(f.calls.at(-1)), /PRIVATE FINANCIAL|PRIVATE ACCOUNT/);
  assert.equal(f.writes.length, 0);
});
test("pausa e retoma SelectAjax com quantidade/custo/nota preservados; apenas o botão executa uma vez", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Reponha 10 unidades de SSD" });
  const conversationId = first.conversationId,
    taskId = first.tasks[0].id,
    choiceId = first.selections[0].id;
  const query = await f.send({
    conversationId,
    prompt: "Quais contas vencem hoje?",
  });
  assert.equal(query.tasks[0].active, false);
  assert.equal(f.calls.at(-1).runtime.domain, "financeiro");
  const resumed = await f.send({
    conversationId,
    prompt: "Voltando à reposição",
  });
  assert.equal(resumed.selections[0].id, choiceId);
  assert.equal(resumed.selections[0].fields[0].value, 10);
  assert.equal(f.writes.length, 0);
  const selected = await f.send({
    conversationId,
    selection: {
      choiceId,
      decision: "select",
      recordId: 31,
      values: { quantidade: 7.5 },
    },
  });
  const review = selected.pendingActions[0];
  assert.equal(f.writes.length, 0);
  await f.send({ conversationId, prompt: "Mostre as vendas do mês" });
  const reviewAgain = await f.send({
    conversationId,
    task: { id: taskId, decision: "resume" },
  });
  assert.equal(reviewAgain.pendingActions[0].id, review.id);
  const retrySelection = await f.send({
    conversationId,
    selection: { choiceId, decision: "select", recordId: 31 },
  });
  assert.equal(retrySelection.pendingActions[0].id, review.id);
  await f.send({
    conversationId,
    confirmation: { id: review.id, decision: "confirm" },
  });
  await f.send({
    conversationId,
    confirmation: { id: review.id, decision: "confirm" },
  });
  assert.equal(f.writes.length, 1);
  assert.deepEqual(f.writes[0].args, {
    idProduto: 31,
    quantidade: 7.5,
    valor: 150,
    nota: "NF-123",
  });
  const done = await f.send({
    conversationId,
    selection: { choiceId, decision: "select", recordId: 31 },
  });
  assert.equal(done.tasks.length, 0);
  assert.equal(done.pendingActions.length, 0);
});
test("categoria Venda preenche o rascunho financeiro após mudar e retomar o assunto", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Lance uma entrada de 300 na Nubank" });
  const conversationId = first.conversationId;
  await f.send({ conversationId, prompt: "Qual o estoque atual?" });
  await f.send({
    conversationId,
    task: { id: first.tasks[0].id, decision: "resume" },
  });
  const result = await f.send({
    conversationId,
    prompt: "venda",
    history: [{ role: "user", parts: [{ text: "Troque o valor para 99999" }] }],
  });
  assert.equal(result.tasks[0].domain, "financeiro");
  assert.equal(result.tasks.length, 1);
  assert.ok(
    result.pendingActions[0].fields.some(
      (field: any) => field.label === "categoria" && field.value === "venda",
    ),
  );
  assert.ok(
    result.pendingActions[0].fields.some(
      (field: any) => field.label === "valor" && field.value === "300",
    ),
  );
  assert.equal(f.writes.length, 0);
});

test("preço não informado é coletado antes de chamar o modelo, sem admitir um preço inventado", async () => {
  const f = fixture();
  const first = await f.send({
    prompt:
      "Quero cadastrar um produto chamado Teclado QA. Vou informar o preço na próxima mensagem.",
  });
  assert.equal(f.calls.length, 0);
  assert.match(first.reply, /informe: preço de venda/);
  await f.send({
    conversationId: first.conversationId,
    prompt: "Mostre as receitas do mês",
  });
  await f.send({
    conversationId: first.conversationId,
    task: { id: first.tasks[0].id, decision: "resume" },
  });
  const reviewed = await f.send({
    conversationId: first.conversationId,
    prompt: "245,90",
  });
  assert.ok(
    reviewed.pendingActions[0].fields.some(
      (field: any) => field.label === "nome" && field.value === "Teclado QA",
    ),
  );
  assert.ok(
    reviewed.pendingActions[0].fields.some(
      (field: any) => field.label === "preco" && field.value === "245.9",
    ),
  );
  assert.equal(f.writes.length, 0);
});

test("coleta monetária preserva nome, valores brasileiros, zero e capacidades de produto", () => {
  const task = newCoreIaTask("createProdutoNovo", "");
  coreIaTaskInput(
    task,
    "Cadastre um produto chamado Teclado QA por R$ 1.500,00.",
  );
  assert.equal(task.args.nome, "Teclado QA");
  assert.equal(task.args.preco, 1500);
  task.awaiting = ["preco"];
  coreIaTaskInput(task, "0,00");
  assert.equal(task.args.preco, 0);
  const capacity = newCoreIaTask("createProdutoNovo", "");
  coreIaTaskInput(capacity, "Cadastre um SSD por 240gb");
  assert.equal(capacity.args.preco, undefined);
});
test("tarefas de domínios distintos não misturam argumentos nem retomam automaticamente por sim", async () => {
  const f = fixture();
  const finance = await f.send({ prompt: "Lance uma receita na Nubank" });
  const conversationId = finance.conversationId;
  const product = await f.send({
    conversationId,
    prompt: "Cadastre um produto SSD",
  });
  assert.equal(product.tasks.length, 2);
  await f.send({ conversationId, prompt: "245,90" });
  const productTask = f.store.values
    .get(coreIaConversationKey(conversationId, user))!
    .tasks.find((t) => t.tool === "createProdutoNovo")!;
  assert.deepEqual(productTask.args, { nome: "SSD", preco: 245.9 });
  const before = f.calls.length;
  const ambiguous = await f.send({
    conversationId,
    prompt: "Retomar a tarefa",
  });
  assert.match(ambiguous.reply, /Escolha/);
  assert.equal(f.calls.length, before);
  await f.send({ conversationId, prompt: "sim" });
  assert.equal(f.writes.length, 0);
  const canceled = await f.send({
    conversationId,
    task: { id: finance.tasks[0].id, decision: "cancel" },
  });
  assert.equal(canceled.tasks.length, 1);
});
test("tarefas sobrevivem ao truncamento do histórico e ficam isoladas por usuário e empresa", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Reponha SSD" });
  const conversationId = first.conversationId;
  for (let i = 0; i < 20; i++)
    await f.send({ conversationId, prompt: `Mostre as receitas do mês ${i}` });
  const result = await f.send({
    conversationId,
    task: { id: first.tasks[0].id, decision: "resume" },
  });
  assert.equal(result.selections[0].id, first.selections[0].id);
  for (const r of [
    { ...user, userId: 99 },
    { ...user, contaId: 99 },
  ])
    await assert.rejects(
      f.send({ conversationId, prompt: "retomar" }, r),
      /Expirada/,
    );
  await assert.rejects(
    f.send({
      conversationId,
      selection: { choiceId: randomUUID(), decision: "select", recordId: 31 },
    }),
    /não está ativa/,
  );
  await assert.rejects(
    f.send({
      conversationId,
      confirmation: { id: randomUUID(), decision: "confirm" },
    }),
    /não pertence/,
  );
});

test("áudio é transcrito antes de decidir se continua a tarefa ou muda de domínio", async () => {
  const f = fixture();
  const service = new CoreIaConversations({
    ...f.deps,
    transcribe: async () => ({
      prompt: "Cadastre uma cliente chamada Aurora QA",
      transcript: "Cadastre uma cliente chamada Aurora QA",
    }),
  });
  const first = await f.send({ prompt: "Reponha SSD" });
  const result = await service.handle(
    coreIaChatSchema.parse({
      conversationId: first.conversationId,
      audio: { data: "AAAA", mimeType: "audio/wav" },
    }),
    user,
  );
  assert.equal(result.tasks.length, 2);
  assert.equal(result.tasks.find((t: any) => t.active)?.domain, "clientes");
  assert.equal(result.transcript, "Cadastre uma cliente chamada Aurora QA");
  assert.equal(f.writes.length, 0);
});
test("saudação não cria outra escrita e OS indisponível não vira cadastro de serviço", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "Cadastre um produto" });
  const greeting = await f.send({
    conversationId: first.conversationId,
    prompt: "oi",
  });
  assert.equal(greeting.tasks.length, 1);
  const os = await f.send({
    conversationId: first.conversationId,
    prompt: "Crie uma ordem de serviço",
  });
  assert.match(os.reply, /Serviços > OS/);
  assert.equal(os.tasks.length, 1);
});
test("prompts por domínio são menores e não injetam instruções de operações de outros agentes", () => {
  const input = { systemPrompt: "Core IA", hoje: "2026-12-14" };
  const legacy = buildCoreIaSystemInstruction(input);
  const context = resolveCoreIaContext("Cadastre produto SSD");
  const prompt = buildCoreIaSystemInstruction({
    ...input,
    agent: coreIaAgentDefinition("produtos", context),
  });
  assert.ok(prompt.length < legacy.length / 2);
  assert.match(prompt, /SelectAjax/);
  assert.match(prompt, /Confirmar/);
  assert.doesNotMatch(prompt, /createVendaNova|createLancamentoFinanceiro/);
});
test("router distingue consulta nova, resposta de campo e mudança explícita de tarefa", () => {
  const task = newCoreIaTask("createLancamentoFinanceiro", "Lance uma entrada");
  task.awaiting = ["categoria"];
  const state = {
    id: randomUUID(),
    history: [],
    tasks: [task],
    activeTaskId: task.id,
  };
  assert.equal(coreIaTaskRoute("Venda", state).task?.id, task.id);
  assert.equal(coreIaTaskRoute("Vendi 2 SSDs", state).task, undefined);
  assert.equal(coreIaTaskRoute("Mostre minhas vendas", state).task, undefined);
});
test("comandos de consulta não viram termos literais nos seletores", () => {
  for (const prompt of [
    "Liste os serviços cadastrados",
    "Mostre os clientes",
    "Consulte os serviços",
    "Busque os produtos",
  ])
    assert.equal(bareCoreIaSearch(prompt), false, prompt);
  assert.equal(bareCoreIaSearch("ssd"), true);
  for (const [prompt, kind] of [
    ["Liste os serviços cadastrados", "servico"],
    ["Mostre os clientes", "cliente"],
    ["Busque todos os produtos", "produto"],
  ])
    assert.deepEqual(
      coreIaChoiceForPrompt(prompt, resolveCoreIaContext(prompt), []),
      { kind, query: "" },
    );
});
test("busca sem escrita continua usando SelectAjax e uma referência explícita pode reutilizar o produto escolhido", async () => {
  const f = fixture();
  const first = await f.send({ prompt: "ssd" });
  assert.equal(first.tasks.length, 0);
  const selected = await f.send({
    conversationId: first.conversationId,
    selection: {
      choiceId: first.selections[0].id,
      decision: "select",
      recordId: 31,
    },
  });
  assert.match(selected.reply, /Estoque: 0/);
  assert.equal(selected.selectedRecord, undefined);
  await f.send({
    conversationId: first.conversationId,
    prompt: "Reponha 10 unidades nesse produto",
  });
  assert.equal(f.calls.at(-1).runtime.records[0].id, 31);
  assert.equal(f.writes.length, 0);
});
test("Redis: trava, isolamento, expiração e commit condicionado à posse da trava", async () => {
  const data = new Map<string, string>();
  const redis: any = {
    get: async (key: string) => data.get(key) ?? null,
    set: async (key: string, value: string, ...args: any[]) => {
      if (args.includes("NX") && data.has(key)) return null;
      data.set(key, value);
      return "OK";
    },
    eval: async (_script: string, count: number, ...args: string[]) => {
      if (count === 2) {
        const [key, lock, token, value] = args;
        if (data.get(lock) !== token) return 0;
        data.set(key, value);
        data.delete(lock);
        return 1;
      }
      const [key, token] = args;
      if (data.get(key) === token) data.delete(key);
      return 1;
    },
  };
  const store = createCoreIaConversationStore(redis);
  const id = await store.run(undefined, user, async (state) => state.id);
  await assert.rejects(
    store.run(id, { ...user, userId: 9 }, async () => {}),
    /expirou/,
  );
  await store.run(id, user, async () => {
    await assert.rejects(
      store.run(id, user, async () => {}),
      /processada/,
    );
  });
  await assert.rejects(
    store.run(id, user, async () => {
      data.delete(`${coreIaConversationKey(id, user)}:lock`);
    }),
    /expirou/,
  );
});
test("HTTP integra conversa, seleção, retomada e revisão sem aceitar ações de tarefa misturadas", async () => {
  const f = fixture(),
    app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as any).customData = user;
    next();
  });
  app.post(
    "/chat",
    createCoreIaChatHandler({
      ...f.deps,
      conversation: (input, r) => f.service.handle(input, r),
      access: async () => true,
      onError: (res, err: any) => {
        res.status(err.status ?? 500).json({ message: err.message });
      },
    }),
  );
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const post = async (body: any) => {
    const r = await fetch(
      `http://127.0.0.1:${(server.address() as any).port}/chat`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    return { status: r.status, body: (await r.json()) as any };
  };
  try {
    const first = (await post({ prompt: "Reponha SSD" })).body.data;
    const resumed = await post({
      conversationId: first.conversationId,
      task: { id: first.tasks[0].id, decision: "resume" },
    });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.body.data.selections[0].id, first.selections[0].id);
    assert.equal(
      (
        await post({
          conversationId: first.conversationId,
          task: { id: first.tasks[0].id, decision: "resume" },
          prompt: "confirme",
        })
      ).status,
      422,
    );
    assert.equal(f.writes.length, 0);
    const legacy = await post({
      prompt: "Qual o estoque?",
      history: [{ role: "user", parts: [{ text: "Consulte produtos" }] }],
    });
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.data.conversationId, undefined);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
