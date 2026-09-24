// POST /assinatura/checkout  (Authorization: Bearer <ID token do Firebase>)
// -> { url } da sessão de checkout do Stripe. NÃO publicada nesta fase.
// Variáveis extras: STRIPE_SECRET_KEY, STRIPE_PRICE_ID, APP_URL, APP_ORIGENS.
import { criarHandlerAssinatura } from "../../lib/assinatura-api.mjs";
import { criarProvedorDeChaves } from "../../lib/firebase-id-token.mjs";
import { lerEnv, clienteFirestorePadrao, cabecalhosCors } from "../../lib/config.mjs";

export default criarHandlerAssinatura({
  acao: "checkout", env: lerEnv, chaves: criarProvedorDeChaves(), firestore: clienteFirestorePadrao, cors: cabecalhosCors,
});

export const config = { path: "/assinatura/checkout" };
