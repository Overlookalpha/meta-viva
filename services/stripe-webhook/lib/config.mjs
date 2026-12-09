// Leitura de configuração: Netlify.env (runtime da Netlify) ou process.env.
// Nenhum segredo fica no código — todos vêm do painel da Netlify.

import { criarObtentorDeToken, criarClienteFirestore } from "./firestore-rest.mjs";

export function lerEnv(nome) {
  const netlify = globalThis.Netlify;
  const v = netlify && netlify.env && typeof netlify.env.get === "function" ? netlify.env.get(nome) : undefined;
  return v !== undefined ? v : process.env[nome];
}

/** Stripe em modo LIVE só com STRIPE_PERMITIR_LIVE=sim (fase atual: só teste). */
export function liveLiberado() {
  return lerEnv("STRIPE_PERMITIR_LIVE") === "sim";
}

let clienteCache = null;
export function clienteFirestorePadrao() {
  if (!clienteCache) {
    const projectId = lerEnv("FIREBASE_PROJECT_ID");
    clienteCache = criarClienteFirestore({
      projectId,
      emuladorHost: lerEnv("FIRESTORE_EMULATOR_HOST") || null,
      obterToken: criarObtentorDeToken({ clientEmail: lerEnv("FIREBASE_CLIENT_EMAIL"), privateKey: lerEnv("FIREBASE_PRIVATE_KEY") }),
    });
  }
  return clienteCache;
}

/** CORS: só as origens listadas em APP_ORIGENS (separadas por vírgula). */
export function cabecalhosCors(req) {
  const permitidas = String(lerEnv("APP_ORIGENS") || "").split(",").map((s) => s.trim()).filter(Boolean);
  const origem = req.headers.get("origin");
  if (origem && permitidas.includes(origem)) {
    return { "Access-Control-Allow-Origin": origem, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
  }
  return {};
}

// Public app addresses only. Secrets never receive defaults.
export function lerEnvApp(nome){
 return lerEnv(nome)??({APP_URL:'https://overlookalpha.github.io/meta-viva/',APP_ORIGENS:'https://overlookalpha.github.io'})[nome];
}
