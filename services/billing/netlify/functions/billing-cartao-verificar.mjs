// POST /billing/cartao/verificar  (Authorization: Bearer <ID token do Firebase>). NÃO publicada nesta fase.
// "Já paguei" do cartão: o backend consulta o Mercado Pago e aplica.
import { criarHandlerBilling } from "../../lib/api.mjs";
import { config as lerCfg, firestore, mercadoPago, chaves } from "../../lib/dependencias.mjs";

export default criarHandlerBilling({ acao: "cartao_verificar", config: lerCfg, firestore, mercadoPago, chaves });

export const config = { path: "/billing/cartao/verificar" };
