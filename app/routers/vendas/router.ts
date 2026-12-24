import { listingOverviewController } from "../../controllers/listings/overview";
import { Router } from "express";
import { authenticateJWT } from "../../middlewares/auth";
import {
  deleteVenda,
  efetivarVenda,
  estornarVenda,
  getResumoVendasMensalChart,
  getVenda,
  getVendas,
  saveVenda,
} from "../../controllers/vendas/gerenciar";
import { gerarCupomNaoFiscal } from "../../controllers/vendas/cupomNaoFiscal";
import { gerarCupomPdf } from "../../controllers/vendas/cupomNaoFiscalPdf";
import { getLucroPorVendas, getResumoVendasPDF } from "../../controllers/vendas/relatorios";
import { tableVendas } from "../../controllers/vendas/table";
import { ListagemMobileVendas } from "../../controllers/vendas/mobile";
import { ResumoVendasController } from "../../controllers/vendas/resumo";
import { getFaturamentoDiario, getFaturamentoMensal, getPorMetodoPagamento, getPorStatusVenda, getTopProdutos } from "../../controllers/vendas/graficos";
import { addItemComanda, checkoutComanda, deleteComanda, getComanda, listComandas, removeItemComanda, saveComanda } from "../../controllers/vendas/comandas";
import { select2FiltrosVendas } from "../../controllers/vendas/hooks";
import {
  abrirCaixa,
  buscarCaixa,
  buscarPdv,
  criarPdv,
  deletarCaixa,
  entrarCaixa,
  fecharCaixa,
  fecharCaixaGerencial,
  finalizarVendaPdv,
  gerarCaixaPdf,
  reenviarCaixaWhatsapp,
  getContextoCaixa,
  movimentarCaixa,
  relatorioCaixa,
  resumoCaixa,
} from "../../controllers/vendas/caixas";
import { getResumoCaixas } from "../../controllers/vendas/caixasResumo";

const routerVendas = Router();
routerVendas.get("/indicadores/listagem", authenticateJWT, listingOverviewController("vendas"));

routerVendas.get("/", authenticateJWT, tableVendas);
routerVendas.get("/filtros/select2", authenticateJWT, select2FiltrosVendas);
routerVendas.get("/mobile/data", authenticateJWT, ListagemMobileVendas);
routerVendas.get("/comandas", authenticateJWT, listComandas);
routerVendas.get("/comandas/:id", authenticateJWT, getComanda);
routerVendas.post("/comandas", authenticateJWT, saveComanda);
routerVendas.delete("/comandas/:id", authenticateJWT, deleteComanda);
routerVendas.post("/comandas/:id/itens", authenticateJWT, addItemComanda);
routerVendas.delete("/comandas/:id/itens/:itemId", authenticateJWT, removeItemComanda);
routerVendas.post("/comandas/:id/checkout", authenticateJWT, checkoutComanda);
routerVendas.get("/resumo/dashboard", authenticateJWT, ResumoVendasController.getResumo);
routerVendas.get("/resumo/painel", authenticateJWT, ResumoVendasController.getPainel);
routerVendas.post("/criar", authenticateJWT, saveVenda);
routerVendas.get("/lista/geral", authenticateJWT, getVendas);
routerVendas.get("/resumo/mensal", authenticateJWT, getResumoVendasMensalChart);
routerVendas.get("/resumo/lucro", authenticateJWT, getLucroPorVendas);
routerVendas.get("/relatorios/resumo-pdf", authenticateJWT, getResumoVendasPDF);
routerVendas.get("/cupom/:id", authenticateJWT, gerarCupomNaoFiscal);
routerVendas.get("/cupom-pdf/:id", authenticateJWT, gerarCupomPdf);
routerVendas.post("/efetivar/:id", authenticateJWT, efetivarVenda);
routerVendas.get("/estornar/:id", authenticateJWT, estornarVenda);

// PDV / Caixas
routerVendas.get("/pdv/contexto", authenticateJWT, getContextoCaixa);
routerVendas.get("/pdv/resumo", authenticateJWT, getResumoCaixas);
routerVendas.post("/pdv/finalizarVenda", authenticateJWT, finalizarVendaPdv);
routerVendas.post("/pdv/abrirCaixa", authenticateJWT, abrirCaixa);
routerVendas.post("/pdv/entrarCaixa", authenticateJWT, entrarCaixa);
routerVendas.post("/pdv/movimentarCaixa", authenticateJWT, movimentarCaixa);
routerVendas.put("/pdv/fecharCaixa", authenticateJWT, fecharCaixa);
routerVendas.put("/pdv/fecharCaixaGerencial", authenticateJWT, fecharCaixaGerencial);
routerVendas.post("/pdv/criarPdv", authenticateJWT, criarPdv);
routerVendas.get("/pdv/buscarPdv", authenticateJWT, buscarPdv);
routerVendas.get("/pdv/buscarCaixa", authenticateJWT, buscarCaixa);
routerVendas.get("/pdv/resumoCaixa", authenticateJWT, resumoCaixa);
routerVendas.get("/pdv/relatorio", authenticateJWT, relatorioCaixa);
routerVendas.get("/pdv/caixa/:id/pdf", authenticateJWT, gerarCaixaPdf);
routerVendas.post("/pdv/caixa/:id/whatsapp", authenticateJWT, reenviarCaixaWhatsapp);
routerVendas.delete("/pdv/caixa/:id", authenticateJWT, deletarCaixa);

routerVendas.get("/:id", authenticateJWT, getVenda);
routerVendas.delete("/:id", authenticateJWT, deleteVenda);

//Graficos
routerVendas.get("/graficos/faturamento-diario", authenticateJWT, getFaturamentoDiario);
routerVendas.get("/graficos/faturamento-mensal", authenticateJWT, getFaturamentoMensal);
routerVendas.get("/graficos/metodo-pagamento", authenticateJWT, getPorMetodoPagamento);
routerVendas.get("/graficos/status-venda", authenticateJWT, getPorStatusVenda);
routerVendas.get("/graficos/top-produtos", authenticateJWT, getTopProdutos);

export { routerVendas };
