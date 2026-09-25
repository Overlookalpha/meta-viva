// Laboratório da Fase C: Mercado Pago em MODO TESTE + Firestore EMULADOR.
//
//   cd firebase && npm run sandbox      (Java 21 no PATH; credenciais em services/billing/.env.teste)
//
// Travas:
//  - só inicia com FIRESTORE_EMULATOR_HOST e projeto demo-* (nunca o Firestore de produção);
//  - lê services/billing/.env.teste (fora do Git) e NUNCA imprime valores;
//  - antes de tudo, pergunta ao Mercado Pago de quem é o Access Token (GET /users/me) e
//    RECUSA iniciar se a conta não for um usuário de teste (TESTUSER...);
//  - dois servidores:
//      PUBLICO  127.0.0.1:5190 -> exposto pelo túnel; responde SÓ ao webhook e à página de retorno;
//      LOCAL    127.0.0.1:5191 -> comandos do laboratório; NUNCA exposto.

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { criarClienteFirestore } from "../../stripe-webhook/lib/firestore-rest.mjs";
import { criarClienteMercadoPago } from "../lib/mp-api.mjs";
import { criarHandlerBilling } from "../lib/api.mjs";
import { criarHandlerWebhookMercadoPago } from "../lib/webhook.mjs";
import { aplicarOrder, aplicarAssinatura, aplicarPagamentoAutorizado, recalcularDireito } from "../lib/processar.mjs";
import { reconciliar } from "../lib/tarefas.mjs";
import { chavesTeste, tokenDe } from "../test/apoio.mjs";

const PROJETO = "demo-metaviva";
const PORTA_PUBLICA = 5190;
const PORTA_LOCAL = 5191;
const ARQ_ENV = fileURLToPath(new URL("../.env.teste", import.meta.url));

// ---------------- travas ----------------
const hostFirestore = process.env.FIRESTORE_EMULATOR_HOST;
if (!hostFirestore) { console.error("Recusado: rode dentro do emulador (cd firebase && npm run sandbox)."); process.exit(2); }
if (process.env.GCLOUD_PROJECT && !process.env.GCLOUD_PROJECT.startsWith("demo-")) { console.error("Recusado: projeto não é demo-*."); process.exit(2); }
if (!existsSync(ARQ_ENV)) { console.error("Faltando services/billing/.env.teste (modelo: services/billing/sandbox/env-teste.exemplo)."); process.exit(2); }

function lerEnvArquivo(caminho) {
  const env = {};
  for (const linha of readFileSync(caminho, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(linha);
    if (m && !linha.trim().startsWith("#")) env[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return env;
}
const ENV = lerEnvArquivo(ARQ_ENV);
if (!ENV.MP_ACCESS_TOKEN) { console.error("MP_ACCESS_TOKEN vazio em .env.teste."); process.exit(2); }

const mpBruto = async (rota) => {
  const r = await fetch(`https://api.mercadopago.com${rota}`, { headers: { Authorization: `Bearer ${ENV.MP_ACCESS_TOKEN}` } });
  return { status: r.status, json: r.ok ? await r.json() : null };
};

const eu = await mpBruto("/users/me");
if (eu.status !== 200 || !eu.json) { console.error(`Recusado: /users/me respondeu HTTP ${eu.status} (token inválido?).`); process.exit(2); }
const ehTeste = /^TESTUSER/i.test(String(eu.json.nickname || "")) || (Array.isArray(eu.json.tags) && eu.json.tags.includes("test_user"));
if (!ehTeste) { console.error("Recusado: o Access Token NÃO é de uma conta de teste do Mercado Pago. Nada foi chamado."); process.exit(3); }
const USER_ID = String(eu.json.id);
if (ENV.MP_USER_ID && ENV.MP_USER_ID !== USER_ID) { console.error("Recusado: MP_USER_ID do .env.teste não bate com a conta do token."); process.exit(3); }
console.log(`✔ Conta de TESTE confirmada (user_id ${USER_ID}). Firestore: emulador ${PROJETO}.`);

// ---------------- dependências ----------------
const fs = criarClienteFirestore({ projectId: PROJETO, emuladorHost: hostFirestore, obterToken: async () => "owner" });
const mp = criarClienteMercadoPago({ accessToken: ENV.MP_ACCESS_TOKEN });
let urlPublica = ENV.SANDBOX_URL_PUBLICA || null; // https://....trycloudflare.com (definida pelo comando /url)
const config = () => ({
  ok: true, ambiente: "teste", accessToken: ENV.MP_ACCESS_TOKEN,
  segredosWebhook: [ENV.MP_WEBHOOK_SECRET, ENV.MP_WEBHOOK_SECRET_ANTERIOR].filter(Boolean),
  userId: USER_ID, appUrl: urlPublica || "https://localhost.invalid", origens: [], projectId: PROJETO,
  pagadorTeste: { email: "test_user_br@testuser.com", first_name: "APRO" }, // documentação: Orders API > Teste de Pix
  notificationUrl: urlPublica ? `${urlPublica}/billing/webhook/mercadopago` : null,
});
const ctx = () => ({ fs, mp, agora: new Date(), log: console });
const log = [];
const registrar = (tipo, dados) => { log.push({ em: new Date().toISOString(), tipo, ...dados }); if (log.length > 500) log.shift(); };
const logSeguro = { error: (m) => { console.error(m); registrar("erro", { mensagem: String(m).slice(0, 300) }); } };
const webhook = criarHandlerWebhookMercadoPago({ config, firestore: () => fs, mercadoPago: () => mp, log: logSeguro });
const api = (acao) => criarHandlerBilling({ acao, config, chaves: chavesTeste, firestore: () => fs, mercadoPago: () => mp, log: logSeguro });

async function chamarApi(acao, uid, email, corpo = {}) {
  const req = new Request("https://sandbox.local/x", {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenDe(uid, { email, projectId: PROJETO })}`, "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const r = await api(acao)(req);
  return { status: r.status, corpo: await r.json() };
}

async function lerCorpo(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  return Buffer.concat(partes);
}

// ---------------- servidor PÚBLICO (túnel) ----------------
createServer(async (req, res) => {
  const url = new URL(req.url, "http://publico");
  try {
    if (req.method === "POST" && url.pathname === "/billing/webhook/mercadopago") {
      const corpo = await lerCorpo(req);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
      const r = await webhook(new Request(`https://publico${url.pathname}${url.search}`, { method: "POST", headers, body: corpo }));
      const texto = await r.text();
      let campos = null; try { const j = JSON.parse(corpo.toString("utf8") || "{}"); campos = { type: j.type, topic: j.topic, action: j.action, dataId: j.data && j.data.id, id: j.id, resource: typeof j.resource === "string" ? j.resource.slice(0, 120) : undefined, live_mode: j.live_mode, user_id: j.user_id, chaves: Object.keys(j) }; } catch { campos = { corpoNaoJson: true }; }
      registrar("webhook", { query: url.search.slice(0, 200), corpo: campos, status: r.status, resposta: texto.slice(0, 200), assinado: Boolean(req.headers["x-signature"]), requestId: Boolean(req.headers["x-request-id"]), userAgent: String(req.headers["user-agent"] || "").slice(0, 60) });
      res.writeHead(r.status, { "Content-Type": r.headers.get("content-type") || "text/plain" });
      return res.end(texto);
    }
    if (req.method === "GET" && (url.pathname === "/retorno" || url.pathname === "/")) { // back_url = APP_URL/?assinatura=retorno
      registrar("retorno", { query: url.search.slice(0, 200) });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end("<!doctype html><meta charset=utf-8><body style='font-family:sans-serif;text-align:center;margin-top:60px'><h2>🧪 Laboratório Meta Viva — retorno do checkout de TESTE</h2><p>Pode fechar esta aba e avisar no chat.</p>");
    }
    res.writeHead(404); res.end();
  } catch (e) {
    registrar("erro", { mensagem: String(e && e.message).slice(0, 300) });
    res.writeHead(500); res.end("erro");
  }
}).listen(PORTA_PUBLICA, "127.0.0.1", () => console.log(`Público (só webhook/retorno): http://127.0.0.1:${PORTA_PUBLICA}`));

// ---------------- servidor LOCAL (comandos) ----------------
const COMANDOS = {
  // define a URL pública do túnel (o back_url dos checkouts usa /retorno nela)
  async url({ url }) { if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url || "")) throw new Error("URL do túnel inválida"); urlPublica = url; return { urlPublica }; },
  async pix({ uid, email }) { return chamarApi("pix_criar", uid, email); },
  async pixVerificar({ uid, email, pagamentoId }) { return chamarApi("pix_verificar", uid, email, { pagamentoId }); },
  async cartao({ uid, email }) { return chamarApi("cartao_iniciar", uid, email); },
  async cancelar({ uid, email }) { return chamarApi("cartao_cancelar", uid, email); },
  async cartaoVerificar({ uid, email }) { return chamarApi("cartao_verificar", uid, email); },
  async reconciliar() { return reconciliar(ctx()); },
  async recalcular({ uid }) { return recalcularDireito(ctx(), uid); },
  async ler({ caminho }) { if (!/^(assinaturas|billing[A-Za-z]+)\/[A-Za-z0-9_-]+$/.test(caminho || "")) throw new Error("caminho"); return fs.ler(caminho); },
  async listar({ colecao, uid }) { return fs.buscar(colecao, uid ? [["uid", "==", uid]] : [], { limite: 100 }); },
  async mp({ rota }) { if (!/^\/(preapproval|authorized_payments|v1\/orders|v1\/payments)[A-Za-z0-9_\-/?=&.]*$/.test(rota || "")) throw new Error("rota MP não permitida"); return mpBruto(rota); },
  async aplicar({ tipo, id }) {
    if (tipo === "order") return aplicarOrder(ctx(), await mp.lerOrder(id));
    if (tipo === "preapproval") return aplicarAssinatura(ctx(), await mp.lerAssinatura(id));
    if (tipo === "authorized_payment") return aplicarPagamentoAutorizado(ctx(), await mp.lerPagamentoAutorizado(id));
    throw new Error("tipo");
  },
  async log() { return log.slice(-100); },
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  const nome = url.pathname.replace(/^\//, "");
  try {
    if (req.method !== "POST" || !COMANDOS[nome]) { res.writeHead(404); return res.end(); }
    const corpo = JSON.parse((await lerCorpo(req)).toString("utf8") || "{}");
    const r = await COMANDOS[nome](corpo);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(r, null, 1));
  } catch (e) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ erro: String(e && e.message) }));
  }
}).listen(PORTA_LOCAL, "127.0.0.1", () => console.log(`Local (comandos, NÃO exposto): http://127.0.0.1:${PORTA_LOCAL}`));
