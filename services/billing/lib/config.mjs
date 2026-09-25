// Configuração do backend de billing. Nenhum segredo no código: tudo vem das
// variáveis de ambiente do painel da Netlify (ver docs/v2/BILLING.md §10).
//
// Trava de produção: MP_AMBIENTE precisa ser "teste" ou "producao", e
// "producao" só funciona com MP_PERMITIR_PRODUCAO=sim. Sem isso, os endpoints
// respondem 503 e nada é cobrado nem gravado.

import { criarObtentorDeToken, criarClienteFirestore } from "../../stripe-webhook/lib/firestore-rest.mjs";

export function lerEnv(nome) {
  const netlify = globalThis.Netlify;
  const v = netlify && netlify.env && typeof netlify.env.get === "function" ? netlify.env.get(nome) : undefined;
  return v !== undefined ? v : process.env[nome];
}

/**
 * @param {(nome:string)=>string|undefined} env
 * @returns {{ok:true, ambiente:"teste"|"producao", accessToken:string, segredosWebhook:string[], userId:string|null, appUrl:string, origens:string[], projectId:string} | {ok:false, erro:string}}
 */
export function lerConfig(env = lerEnv) {
  const ambiente = env("MP_AMBIENTE");
  if (ambiente !== "teste" && ambiente !== "producao") return { ok: false, erro: "MP_AMBIENTE ausente ou inválido" };
  if (ambiente === "producao" && env("MP_PERMITIR_PRODUCAO") !== "sim") return { ok: false, erro: "produção bloqueada (MP_PERMITIR_PRODUCAO != sim)" };
  const accessToken = env("MP_ACCESS_TOKEN");
  if (!accessToken) return { ok: false, erro: "MP_ACCESS_TOKEN ausente" };
  const projectId = env("FIREBASE_PROJECT_ID");
  if (!projectId) return { ok: false, erro: "FIREBASE_PROJECT_ID ausente" };
  const appUrl = String(env("APP_URL") || "").replace(/\/+$/, "");
  if (!/^https:\/\/[^/]+/.test(appUrl) && !/^http:\/\/localhost(:\d+)?$/.test(appUrl)) return { ok: false, erro: "APP_URL ausente ou inválida" };
  return {
    ok: true,
    ambiente,
    accessToken,
    segredosWebhook: [env("MP_WEBHOOK_SECRET"), env("MP_WEBHOOK_SECRET_ANTERIOR")].filter(Boolean),
    userId: env("MP_USER_ID") || null,
    appUrl,
    origens: String(env("APP_ORIGENS") || "").split(",").map((s) => s.trim()).filter(Boolean),
    projectId,
  };
}

let clienteCache = null;
export function clienteFirestorePadrao() {
  if (!clienteCache) {
    clienteCache = criarClienteFirestore({
      projectId: lerEnv("FIREBASE_PROJECT_ID"),
      emuladorHost: lerEnv("FIRESTORE_EMULATOR_HOST") || null,
      obterToken: criarObtentorDeToken({ clientEmail: lerEnv("FIREBASE_CLIENT_EMAIL"), privateKey: lerEnv("FIREBASE_PRIVATE_KEY") }),
    });
  }
  return clienteCache;
}
