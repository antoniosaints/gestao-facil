import type { Content } from "@google/generative-ai";
import type { WriteToolName } from "./coreIaToolPolicy";

export type CoreIaChoiceKind = "produto" | "cliente" | "servico" | "conta";
export type CoreIaSelectedRecord = {
  kind: CoreIaChoiceKind;
  id: number;
  nome: string;
  nomeVariante?: string;
  codigo?: string;
};
export type CoreIaChoiceSpec = {
  kind: CoreIaChoiceKind;
  query?: string;
  action?: {
    name: WriteToolName;
    args: Record<string, any>;
    field: "produto" | "cliente" | "item" | "conta";
    index?: number;
  };
};
export type CoreIaChoiceSnapshot = {
  accessFingerprint?: string;
  prompt: string;
  history: Content[];
  readOnly: boolean;
  writeTool?: WriteToolName;
  selectedRecords?: CoreIaSelectedRecord[];
  task?: import("./coreIaTasks").CoreIaTask;
};
export type CoreIaChoice = {
  id: string;
  kind: CoreIaChoiceKind;
  title: string;
  query: string;
  expiresAt: string;
  fields: {
    name: "quantidade" | "valor" | "nota";
    label: string;
    type: "number" | "text";
    required: boolean;
    value?: string | number;
  }[];
};
export class CoreIaChoiceRequired extends Error {
  constructor(
    public spec: CoreIaChoiceSpec,
    message: string,
  ) {
    super(message);
  }
}
export function coreIaReadChoice(
  name: string,
  args: any,
): CoreIaChoiceSpec | undefined {
  const tools: Record<string, CoreIaChoiceSpec> = {
    getProdutosSistema: { kind: "produto", query: args?.product },
    getProdutoReposicao: { kind: "produto", query: args?.produto },
    getClientesSistema: { kind: "cliente", query: args?.cliente },
    buscarClientePorNomeParaOperacao: { kind: "cliente", query: args?.nome },
    getServicosSistema: { kind: "servico", query: args?.nome },
  };
  return tools[name];
}
