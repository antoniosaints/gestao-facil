import { listingOverviewController } from "../../controllers/listings/overview";
import { getCategoriaDetalhes } from "../../controllers/financeiro/categoriaDetalhes";
import { getCobrancaRapida, gerarPixInadimplencia, gerarPixManualInadimplencia } from "../../controllers/financeiro/inadimplenciaCobranca";
import { routerPlanejamento } from './planejamento';
import { Router } from "express";
import { authenticateJWT } from "../../middlewares/auth";
import { atualizarCalculosContaFinanceira } from "../../controllers/financeiro/contaCalculos";
import { hasPermission } from "../../helpers/userPermission";
import { sendFinanceiroUpdated } from "../../hooks/financeiro/socket";
import { prisma } from "../../utils/prisma";
import { adicionarParcela, atualizarIgnoradoLancamento, atualizarIgnoradoMultiplasParcelas, atualizarIgnoradoParcela, atualizarLancamentosEmMassa, converterTipoLancamento, criarLancamento, deletarLancamento, deletarMultiplasParcelas, deletarParcela, estornarMultiplasParcelas, estornarParcela, gerarReciboPdf, getLacamento, getLancamentosMensal, listarParcelas, pagarMultiplasParcelas, pagarParcela, updateLancamentoBasico, updateLancamentoNotificacaoClienteVencimento, updateLancamentoNotificacaoVencimento, updateParcela } from "../../controllers/financeiro/gerenciar";
import { gerarCobrancaLancamentoPdf } from "../../controllers/financeiro/cobrancaPdf";
import { gerarComprovanteLancamentoPdf, gerarComprovanteParcelaPdf } from "../../controllers/financeiro/comprovanteQuitacao";
import { tableFinanceiro } from "../../controllers/financeiro/table";
import { tableParcelasFinanceiro } from "../../controllers/financeiro/parcelasListing";
import { graficoByCategoria, graficoByContaFinanceira, graficoByStatus, graficoDespesasPorCategoria, graficoReceitaDespesaMensal, graficoSaldoMensal } from "../../controllers/financeiro/graficos";
import { getDRELancamentos, getDRELancamentosPDF, getDRELancamentosPDFV2, getLancamentosPorCategoria, getLancamentosPorConta, getLancamentosPorPagamento, getLancamentosPorStatus, getLancamentosTotaisGerais, getMediaMensalLancamentos, getParcelasAtrasadas, getResumoPorCliente } from "../../controllers/financeiro/relatorios";
import { ListagemMobileLancamentos } from "../../controllers/financeiro/mobile";
import { deleteCategoria, getArvoreCategorias, listCategorias, moverCategoria, saveCategoria, select2Categorias } from "../../controllers/financeiro/categorias";
import { ajustarSaldoContaFinanceira, deleteContaFinanceiro, getContaFinanceiroDetalhes, getContaFinanceiroSaldoAtual, listContasFinanceiro, previewTransferirContaFinanceira, saveContaFinanceiro, tableContasFinanceiro, tableMovimentacoesContaFinanceira, transferirContaFinanceira } from "../../controllers/financeiro/contas";
import { select2ContasFinanceiras } from "../../controllers/financeiro/hooks";
import { cancelarCobranca, cancelarMercadoPagoPagamento, deletarCobranca, estornarCobranca, generateCobranca, generateCobrancaPublico, getCobrancas } from "../../controllers/financeiro/cobrancas";
import { tableCobrancas } from "../../controllers/financeiro/table_cobrancas";
import { ListagemMobileCobrancas } from "../../controllers/financeiro/mobile_cobrancas";
import { getDashboardFinanceiroVisaoGeral } from "../../controllers/financeiro/dashboard";
import {
  getDemonstrativoCsv,
  getDemonstrativoFinanceiro,
  getDemonstrativoPdf,
} from "../../controllers/financeiro/demonstrativo";
import { getCsvBaseLancamentos, postImportarLancamentos } from "../../controllers/financeiro/lote/uploadcsv";
import {
  deleteAssinaturaPagar,
  efetivarAssinaturaPagarManual,
  gerarFinanceiroAssinaturaPagar,
  getAssinaturaPagarDetalhe,
  getAssinaturasPagar,
  getAssinaturasPagarMobile,
  getAssinaturasPagarTable,
  saveAssinaturaPagar,
  updateAssinaturaPagarNotificacaoVencimento,
  updateAssinaturaPagarStatus,
} from "../../controllers/financeiro/assinaturasPagar";
import {
  enviarLembreteAgora,
  getInadimplenciaConfigController,
  getInadimplenciaLista,
  getInadimplenciaResumoController,
  removerLembreteLancamento,
  salvarInadimplenciaConfig,
  salvarLembreteCliente,
  salvarLembreteLancamento,
  salvarLembretesEmMassa,
} from "../../controllers/financeiro/inadimplencia";
import {
  atualizarStatusRecorrenciaLancamento,
  gerarProximaOcorrenciaRecorrencia,
  salvarRecorrenciaLancamento,
} from "../../controllers/financeiro/recorrencias";
import multer from "multer";
import { criarReceitaDespesa } from "../../controllers/financeiro/contrapartida";

const routerLancamentos = Router();
routerLancamentos.get("/indicadores/listagem", authenticateJWT, listingOverviewController("lancamentos"));
routerLancamentos.use(routerPlanejamento);
const upload = multer({ dest: "uploads/" });

routerLancamentos.post("/", authenticateJWT, criarLancamento);
routerLancamentos.post("/receita-despesa", authenticateJWT, criarReceitaDespesa);
routerLancamentos.get("/download/csv", authenticateJWT, getCsvBaseLancamentos);
routerLancamentos.post("/importar/csv", authenticateJWT, upload.single("arquivo"), postImportarLancamentos);
routerLancamentos.get("/getDataTable", authenticateJWT, tableFinanceiro);
routerLancamentos.get("/parcelas/tabela", authenticateJWT, tableParcelasFinanceiro);
routerLancamentos.get("/lancamentosMes", authenticateJWT, getLancamentosMensal);
routerLancamentos.get("/mobile/data", authenticateJWT, ListagemMobileLancamentos);
routerLancamentos.post("/alterar-em-massa", authenticateJWT, atualizarLancamentosEmMassa);
routerLancamentos.post("/parcelas/:id/pagar", authenticateJWT, pagarParcela);
routerLancamentos.post("/parcelas/pagar-multiplas", authenticateJWT, pagarMultiplasParcelas);
routerLancamentos.post("/parcelas/ignorar-multiplas", authenticateJWT, atualizarIgnoradoMultiplasParcelas);
routerLancamentos.post("/parcelas/estornar-multiplas", authenticateJWT, estornarMultiplasParcelas);
routerLancamentos.post("/parcelas/excluir-multiplas", authenticateJWT, deletarMultiplasParcelas);
routerLancamentos.post("/parcelas/:id/estornar", authenticateJWT, estornarParcela);
routerLancamentos.post("/parcelas/:id/atualizar", authenticateJWT, updateParcela);
routerLancamentos.post("/parcelas/:id/ignorar", authenticateJWT, atualizarIgnoradoParcela);
routerLancamentos.delete("/parcelas/:id", authenticateJWT, deletarParcela);
routerLancamentos.post("/:id/atualizar-basico", authenticateJWT, updateLancamentoBasico);
routerLancamentos.post("/:id/ignorar", authenticateJWT, atualizarIgnoradoLancamento);
routerLancamentos.post("/:id/converter-tipo", authenticateJWT, converterTipoLancamento);
routerLancamentos.post("/:id/parcelas", authenticateJWT, adicionarParcela);
routerLancamentos.post("/parcelas/cliente", authenticateJWT, listarParcelas);
routerLancamentos.post("/parcelas/:id/recibo", authenticateJWT, gerarReciboPdf);
routerLancamentos.post("/parcelas/:id/comprovante-pdf", authenticateJWT, gerarComprovanteParcelaPdf);
routerLancamentos.post("/:id/comprovante-pdf", authenticateJWT, gerarComprovanteLancamentoPdf);
routerLancamentos.get("/categorias", authenticateJWT, listCategorias);
routerLancamentos.get("/contas", authenticateJWT, listContasFinanceiro);
routerLancamentos.get("/contas/:id/detalhes", authenticateJWT, getContaFinanceiroDetalhes);
routerLancamentos.get("/contas/:id/movimentacoes/tabela", authenticateJWT, tableMovimentacoesContaFinanceira);
routerLancamentos.get("/contas/:id/saldo-atual", authenticateJWT, getContaFinanceiroSaldoAtual);
routerLancamentos.post("/contas/transferir/preview", authenticateJWT, previewTransferirContaFinanceira);
routerLancamentos.post("/contas/transferir", authenticateJWT, transferirContaFinanceira);
routerLancamentos.post("/contas/ajustar-saldo", authenticateJWT, ajustarSaldoContaFinanceira);
routerLancamentos.get("/assinaturas-pagar", authenticateJWT, getAssinaturasPagar);
routerLancamentos.get("/assinaturas-pagar/tabela", authenticateJWT, getAssinaturasPagarTable);
routerLancamentos.get("/assinaturas-pagar/mobile", authenticateJWT, getAssinaturasPagarMobile);
routerLancamentos.get("/assinaturas-pagar/:id", authenticateJWT, getAssinaturaPagarDetalhe);
routerLancamentos.post("/assinaturas-pagar", authenticateJWT, saveAssinaturaPagar);
routerLancamentos.post("/assinaturas-pagar/:id/status", authenticateJWT, updateAssinaturaPagarStatus);
routerLancamentos.post("/assinaturas-pagar/:id/notificacao-vencimento", authenticateJWT, updateAssinaturaPagarNotificacaoVencimento);
routerLancamentos.post("/assinaturas-pagar/:id/gerar-financeiro", authenticateJWT, gerarFinanceiroAssinaturaPagar);
routerLancamentos.post("/assinaturas-pagar/:id/efetivar-manual", authenticateJWT, efetivarAssinaturaPagarManual);
routerLancamentos.delete("/assinaturas-pagar/:id", authenticateJWT, deleteAssinaturaPagar);
routerLancamentos.get("/dashboard/visao-geral", authenticateJWT, getDashboardFinanceiroVisaoGeral);
// Inadimplência (registrado antes do "/:id" para não colidir com a rota curinga)
routerLancamentos.get("/inadimplencia/lancamento/:id/cobranca", authenticateJWT, getCobrancaRapida);
routerLancamentos.post("/inadimplencia/lancamento/:id/pix", authenticateJWT, gerarPixInadimplencia);
routerLancamentos.post("/inadimplencia/lancamento/:id/pix-manual", authenticateJWT, gerarPixManualInadimplencia);
routerLancamentos.get("/inadimplencia", authenticateJWT, getInadimplenciaLista);
routerLancamentos.get("/inadimplencia/resumo", authenticateJWT, getInadimplenciaResumoController);
routerLancamentos.get("/inadimplencia/config", authenticateJWT, getInadimplenciaConfigController);
routerLancamentos.post("/inadimplencia/config", authenticateJWT, salvarInadimplenciaConfig);
routerLancamentos.post("/inadimplencia/cliente/:clienteId/lembrete", authenticateJWT, salvarLembreteCliente);
routerLancamentos.post("/inadimplencia/lancamento/:id/lembrete", authenticateJWT, salvarLembreteLancamento);
routerLancamentos.delete("/inadimplencia/lancamento/:id/lembrete", authenticateJWT, removerLembreteLancamento);
routerLancamentos.post("/inadimplencia/lancamento/:id/enviar-agora", authenticateJWT, enviarLembreteAgora);
routerLancamentos.post("/inadimplencia/lembretes/massa", authenticateJWT, salvarLembretesEmMassa);
routerLancamentos.post("/:id/recorrencia", authenticateJWT, salvarRecorrenciaLancamento);
routerLancamentos.post("/:id/recorrencia/status", authenticateJWT, atualizarStatusRecorrenciaLancamento);
routerLancamentos.post("/:id/recorrencia/gerar", authenticateJWT, gerarProximaOcorrenciaRecorrencia);
routerLancamentos.post("/:id/notificacao-vencimento", authenticateJWT, updateLancamentoNotificacaoVencimento);
routerLancamentos.post("/:id/notificacao-cliente-vencimento", authenticateJWT, updateLancamentoNotificacaoClienteVencimento);
routerLancamentos.post("/:id/cobranca-pdf", authenticateJWT, gerarCobrancaLancamentoPdf);
routerLancamentos.get("/:id", authenticateJWT, getLacamento);
routerLancamentos.delete("/:id", authenticateJWT, deletarLancamento);
// graficos
routerLancamentos.get("/graficos/categorias", authenticateJWT, graficoByCategoria);
routerLancamentos.get("/graficos/contas", authenticateJWT, graficoByContaFinanceira);
routerLancamentos.get("/graficos/despesas-categoria", authenticateJWT, graficoDespesasPorCategoria);
routerLancamentos.get("/graficos/status", authenticateJWT, graficoByStatus);
routerLancamentos.get("/graficos/saldo-mensal", authenticateJWT, graficoSaldoMensal);
routerLancamentos.get("/graficos/receita-despesa-mensal", authenticateJWT, graficoReceitaDespesaMensal);
// relatorios
routerLancamentos.get("/relatorios/demonstrativo", authenticateJWT, getDemonstrativoFinanceiro);
routerLancamentos.get("/relatorios/demonstrativo/csv", authenticateJWT, getDemonstrativoCsv);
routerLancamentos.get("/relatorios/demonstrativo/pdf", authenticateJWT, getDemonstrativoPdf);
routerLancamentos.get("/relatorios/dre-pdf", authenticateJWT, getDRELancamentosPDF);
routerLancamentos.get("/relatorios/dre-pdf-2", authenticateJWT, getDRELancamentosPDFV2);
routerLancamentos.get("/relatorios/dre", authenticateJWT, getDRELancamentos);
routerLancamentos.get("/relatorios/categoria", authenticateJWT, getLancamentosPorCategoria);
routerLancamentos.get("/relatorios/parcelas-atrasadas", authenticateJWT, getParcelasAtrasadas);
routerLancamentos.get("/relatorios/resumo-clientes", authenticateJWT, getResumoPorCliente);
routerLancamentos.get("/relatorios/media-mensal", authenticateJWT, getMediaMensalLancamentos);
routerLancamentos.get("/relatorios/valor-conta", authenticateJWT, getLancamentosPorConta);
routerLancamentos.get("/relatorios/valor-status", authenticateJWT, getLancamentosPorStatus);
routerLancamentos.get("/relatorios/valor-pagamento", authenticateJWT, getLancamentosPorPagamento);
routerLancamentos.get("/relatorios/totais", authenticateJWT, getLancamentosTotaisGerais);
// Categorias
routerLancamentos.get("/categorias/arvore", authenticateJWT, getArvoreCategorias);
routerLancamentos.get("/categorias/select2", authenticateJWT, select2Categorias);
routerLancamentos.get("/categorias/:id/detalhes", authenticateJWT, getCategoriaDetalhes);
routerLancamentos.post("/categorias/:id/mover", authenticateJWT, moverCategoria);
routerLancamentos.delete("/categorias/:id", authenticateJWT, deleteCategoria);
routerLancamentos.post("/categorias", authenticateJWT, saveCategoria);
// Contas
routerLancamentos.get("/contas/getDataTable", authenticateJWT, tableContasFinanceiro);
routerLancamentos.get("/contas/select2", authenticateJWT, select2ContasFinanceiras);
routerLancamentos.delete("/contas/:id", authenticateJWT, deleteContaFinanceiro);
routerLancamentos.post("/contas", authenticateJWT, saveContaFinanceiro);
routerLancamentos.patch(
  "/contas/:id/calculos-gerais",
  authenticateJWT,
  atualizarCalculosContaFinanceira(prisma, hasPermission, (contaId, contaFinanceiraId) =>
    sendFinanceiroUpdated(contaId, { reason: "conta-financeira-atualizada", contaFinanceiraId }),
  ),
);
// Cobrancas
routerLancamentos.get("/cobrancas/lista", authenticateJWT, getCobrancas);
routerLancamentos.get("/cobrancas/lista/table", authenticateJWT, tableCobrancas);
routerLancamentos.get("/cobrancas/lista/mobile", authenticateJWT, ListagemMobileCobrancas);
routerLancamentos.post("/cobrancas/cobrar", authenticateJWT, generateCobranca);
routerLancamentos.post("/cobrancas/cobrarPublico", generateCobrancaPublico);
routerLancamentos.post("/cobrancas/cancelar", authenticateJWT, cancelarCobranca);
routerLancamentos.post("/cobrancas/estornar", authenticateJWT, estornarCobranca);
routerLancamentos.delete("/cobrancas/deletar/:id", authenticateJWT, deletarCobranca);
routerLancamentos.post("/cobrancas/cancelarMercadoPago", authenticateJWT, cancelarMercadoPagoPagamento);


export {
    routerLancamentos
}
