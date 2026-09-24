// Netlify Function: webhook do Stripe -> Firestore (Meta Viva).
// Versão versionada do webhook que hoje só existe no deploy da Netlify
// (projeto mv-webhook-isaias-2026). NÃO publicada — ver docs/v2/ASSINATURA.md.
//
// Variáveis de ambiente (painel da Netlify, nunca no código):
//   STRIPE_WEBHOOK_SECRET            "Signing secret" do endpoint (whsec_...)
//   STRIPE_WEBHOOK_SECRET_ANTERIOR   (opcional) segredo antigo durante rotação
//   STRIPE_PERMITIR_LIVE             "sim" para aceitar eventos de produção (hoje: não definir)
//   FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY

import { criarHandlerWebhook } from "../../lib/webhook.mjs";
import { lerEnv, liveLiberado, clienteFirestorePadrao } from "../../lib/config.mjs";

export default criarHandlerWebhook({
  segredos: () => [lerEnv("STRIPE_WEBHOOK_SECRET"), lerEnv("STRIPE_WEBHOOK_SECRET_ANTERIOR")],
  liveLiberado,
  firestore: clienteFirestorePadrao,
});

export const config = { path: "/stripe-webhook" };
