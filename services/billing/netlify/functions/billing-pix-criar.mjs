// POST /billing/pix/criar  (Authorization: Bearer <ID token do Firebase>). NÃO publicada nesta fase.
import { criarHandlerBilling } from "../../lib/api.mjs";
import { config as lerCfg, firestore, mercadoPago, chaves } from "../../lib/dependencias.mjs";

export default criarHandlerBilling({ acao: "pix_criar", config: lerCfg, firestore, mercadoPago, chaves });

export const config = { path: "/billing/pix/criar" };
