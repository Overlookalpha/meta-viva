// POST /assinatura/portal  (Authorization: Bearer <ID token do Firebase>)
// -> { url } do portal do cliente Stripe (cancelar, trocar cartão, faturas).
// NÃO publicada nesta fase.
import { criarHandlerAssinatura } from "../../lib/assinatura-api.mjs";
import { criarProvedorDeChaves } from "../../lib/firebase-id-token.mjs";
import { lerEnv, clienteFirestorePadrao, cabecalhosCors } from "../../lib/config.mjs";

export default criarHandlerAssinatura({
  acao: "portal", env: lerEnv, chaves: criarProvedorDeChaves(), firestore: clienteFirestorePadrao, cors: cabecalhosCors,
});

export const config = { path: "/assinatura/portal" };
