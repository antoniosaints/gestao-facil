import { Router } from "express";
import { authenticateJWT } from "../../../middlewares/auth";
import { deleteUsuario, getMinhaConexao, getUsuario, listagemMobileUsuarios, saveUsuario, tableUsuarios, toggleModeGerencial, updatePerfil, updateSenha } from "../../../controllers/administracao/usuarios";
import { select2Usuarios } from "../../../controllers/administracao/hooks";
import { listProfiles, saveProfile, deleteProfile, generateProfile } from "../../../controllers/administracao/perfisAcesso";

import { coreIaGate } from "../../../middlewares/coreIaGate";

const routerUsuarios = Router();

routerUsuarios.post("/perfis/gerar-ia", authenticateJWT, coreIaGate, generateProfile);
routerUsuarios.get("/perfis", authenticateJWT, listProfiles);
routerUsuarios.post("/perfis", authenticateJWT, saveProfile);
routerUsuarios.put("/perfis/:id", authenticateJWT, saveProfile);
routerUsuarios.delete("/perfis/:id", authenticateJWT, deleteProfile);

routerUsuarios.get("/", authenticateJWT, tableUsuarios);
routerUsuarios.get("/toggleModeGerencial", authenticateJWT, toggleModeGerencial);
routerUsuarios.post("/salvar", authenticateJWT, saveUsuario);
routerUsuarios.post("/updatePerfil", authenticateJWT, updatePerfil);
routerUsuarios.post("/updateSenha", authenticateJWT, updateSenha);
routerUsuarios.get("/select2", authenticateJWT, select2Usuarios);
routerUsuarios.get("/whoami", authenticateJWT, getMinhaConexao);
routerUsuarios.get("/get/:id", authenticateJWT, getUsuario);
routerUsuarios.delete("/delete/:id", authenticateJWT, deleteUsuario);
routerUsuarios.get("/mobile/data", authenticateJWT, listagemMobileUsuarios);

export {
    routerUsuarios
}
