// POST /billing/cartao/cancelar  (Authorization: Bearer <ID token do Firebase>). NÃO publicada nesta fase.
import { criarHandlerBilling } from "../../lib/api.mjs";
import { config as lerCfg, firestore, mercadoPago, chaves } from "../../lib/dependencias.mjs";

export default criarHandlerBilling({ acao: "cartao_cancelar", config: lerCfg, firestore, mercadoPago, chaves });

export const config = { path: "/billing/cartao/cancelar" };
