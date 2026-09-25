// POST /billing/webhook/mercadopago — notificações do Mercado Pago. NÃO publicada nesta fase.
// Variáveis: MP_AMBIENTE, MP_PERMITIR_PRODUCAO, MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET,
// MP_WEBHOOK_SECRET_ANTERIOR, MP_USER_ID, APP_URL, FIREBASE_PROJECT_ID/CLIENT_EMAIL/PRIVATE_KEY.
import { criarHandlerWebhookMercadoPago } from "../../lib/webhook.mjs";
import { config as lerCfg, firestore, mercadoPago } from "../../lib/dependencias.mjs";

export default criarHandlerWebhookMercadoPago({ config: lerCfg, firestore, mercadoPago });

export const config = { path: "/billing/webhook/mercadopago" };
