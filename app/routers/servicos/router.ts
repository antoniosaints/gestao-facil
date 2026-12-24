import { listingOverviewController } from "../../controllers/listings/overview";
import { Router } from "express";
import { authenticateJWT } from "../../middlewares/auth";
import { deleteServico, getServico, getServicos, mobileServico, saveServico, tableServico } from "../../controllers/servicos/servicos";
import { select2Servicos } from "../../controllers/servicos/hooks";
import { addNovaMensagemOrdem, buscarOrdem, buscarOrdemDetalhe, buscarOrdens, deleteOrdemServico, efetivarOrdemServico, estornarOrdemServico, gerarCobrancaPixOrdem, saveOrdemServico } from "../../controllers/servicos/ordens";
import { ListagemMobileOrdens, tableOrdensServico } from "../../controllers/servicos/table_ordens";
import { gerarPdfOS } from "../../controllers/servicos/ordens_relatorios";
import { getEventosCalendario, painelOrdensServico, resumoOrdensServico } from "../../controllers/servicos/resumo_os";
import { resumoMensalOrdensServico } from "../../controllers/servicos/graficos/ordens";

const routerServicos = Router();
routerServicos.get("/indicadores/listagem", authenticateJWT, listingOverviewController("servicos"));
routerServicos.get("/ordens/indicadores/listagem", authenticateJWT, listingOverviewController("ordens"));

//API
routerServicos.get("/", authenticateJWT, getServicos);
routerServicos.get("/select2", authenticateJWT, select2Servicos);
routerServicos.post("/", authenticateJWT, saveServico);
routerServicos.delete("/:id", authenticateJWT, deleteServico);
//Ordens de serviço
routerServicos.get("/ordens", authenticateJWT, buscarOrdens);
routerServicos.post("/ordens", authenticateJWT, saveOrdemServico);
routerServicos.post("/ordens/:id/efetivar", authenticateJWT, efetivarOrdemServico);
routerServicos.post("/ordens/:id/cobranca-pix", authenticateJWT, gerarCobrancaPixOrdem);
routerServicos.get("/ordens/:id/estornar", authenticateJWT, estornarOrdemServico);
routerServicos.delete("/ordens/:id", authenticateJWT, deleteOrdemServico);
routerServicos.get("/ordens/:id", authenticateJWT, buscarOrdem);
routerServicos.get("/ordem-detalhe/:id", authenticateJWT, buscarOrdemDetalhe);
routerServicos.get("/ordens/relatorio/:id", authenticateJWT, gerarPdfOS);
routerServicos.get("/ordens/dashboard/resumo", authenticateJWT, resumoOrdensServico);
routerServicos.get("/ordens/dashboard/painel", authenticateJWT, painelOrdensServico);
routerServicos.get("/ordens/dashboard/graficoMensalOs", authenticateJWT, resumoMensalOrdensServico);
routerServicos.get("/ordens/dashboard/eventos", authenticateJWT, getEventosCalendario);
routerServicos.post("/ordens/mensagens/:id", authenticateJWT, addNovaMensagemOrdem);
//Tabela e Mobile
routerServicos.get("/lista/tabela", authenticateJWT, tableServico);
routerServicos.get("/lista/mobile", authenticateJWT, mobileServico);
routerServicos.get("/lista/ordens/tabela", authenticateJWT, tableOrdensServico);
routerServicos.get("/lista/ordens/mobile", authenticateJWT, ListagemMobileOrdens);

// Buscar serviço
routerServicos.get("/:id", authenticateJWT, getServico);
export { routerServicos };
