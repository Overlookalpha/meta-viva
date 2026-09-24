// Testes do hotfix mínimo do webhook (sem rede: Google e Firestore simulados).
// Rodar: node --test test/   (Node >= 23.6, que executa .mts diretamente)
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { pathToFileURL } from "node:url";

const SEGREDO = "whsec_teste";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

export function ambiente() {
  const env = {
    STRIPE_WEBHOOK_SECRET: SEGREDO,
    FIREBASE_PROJECT_ID: "demo-projeto",
    FIREBASE_CLIENT_EMAIL: "sa@demo.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }),
  };
  globalThis.Netlify = { env: { get: (k) => env[k] } };
  const chamadas = [];
  let falhar = false;
  globalThis.fetch = async (url, op = {}) => {
    chamadas.push({ url: String(url), metodo: op.method || "GET", corpo: op.body ? String(op.body) : null });
    if (falhar) throw new Error("DETALHE-INTERNO projects/segredo");
    if (String(url).includes("oauth2")) return new Response(JSON.stringify({ access_token: "tok" }), { status: 200 });
    if (String(url).endsWith(":runQuery")) return new Response(JSON.stringify([{ document: { name: "projects/p/databases/(default)/documents/usuarios/ana" } }]), { status: 200 });
    return new Response("{}", { status: 200 });
  };
  return { chamadas, falharRede: () => { falhar = true; } };
}

export function requisicaoAssinada(evento) {
  const corpo = JSON.stringify(evento);
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac("sha256", SEGREDO).update(`${t}.${corpo}`, "utf8").digest("hex");
  return new Request("https://x/stripe-webhook", { method: "POST", body: corpo, headers: { "stripe-signature": `t=${t},v1=${v1}` } });
}

export async function carregar(caminho) {
  return (await import(pathToFileURL(caminho).href + "?v=" + Math.random())).default;
}

const hotfix = new URL("../netlify/functions/stripe-webhook.mts", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");

test("rota de diagnóstico não existe: qualquer GET dá 405 e não toca em Google/Firestore", async () => {
  const { chamadas } = ambiente();
  const handler = await carregar(hotfix);
  for (const q of ["", "?debug=qualquer", "?debug=" + "x".repeat(10)]) {
    const r = await handler(new Request("https://x/stripe-webhook" + q, { method: "GET" }));
    assert.equal(r.status, 405);
  }
  assert.equal(chamadas.length, 0);
});

test("assinatura inválida continua 400", async () => {
  ambiente();
  const handler = await carregar(hotfix);
  const r = await handler(new Request("https://x/stripe-webhook", { method: "POST", body: "{}", headers: { "stripe-signature": "t=1,v1=00" } }));
  assert.equal(r.status, 400);
});

test("evento válido grava os mesmos campos de antes no Firestore", async () => {
  const { chamadas } = ambiente();
  const handler = await carregar(hotfix);
  const r = await handler(requisicaoAssinada({ type: "checkout.session.completed", data: { object: { client_reference_id: "ana", customer: "cus_1" } } }));
  assert.equal(r.status, 200);
  const patch = chamadas.find((c) => c.metodo === "PATCH");
  assert.ok(patch.url.includes("/documents/usuarios/ana?updateMask.fieldPaths=assinaturaAtiva&updateMask.fieldPaths=stripeCustomerId"));
  assert.deepEqual(JSON.parse(patch.corpo), { fields: { assinaturaAtiva: { booleanValue: true }, stripeCustomerId: { stringValue: "cus_1" } } });
});

test("erro interno responde 500 genérico, sem detalhes", async () => {
  const { falharRede } = ambiente();
  falharRede();
  const handler = await carregar(hotfix);
  const originalError = console.error;
  console.error = () => {};
  const r = await handler(requisicaoAssinada({ type: "customer.subscription.deleted", data: { object: { customer: "cus_1" } } }));
  console.error = originalError;
  assert.equal(r.status, 500);
  assert.equal(await r.text(), "Erro interno");
});
