import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createSign } from "node:crypto";
import { verificarAssinaturaStripe, assinarParaTeste, lerHeaderAssinatura } from "../lib/stripe-assinatura.mjs";
import { processarEvento } from "../lib/eventos.mjs";
import { criarHandlerWebhook } from "../lib/webhook.mjs";
import { codificar, decodificar, criarObtentorDeToken } from "../lib/firestore-rest.mjs";
import { verificarIdToken, TokenInvalidoError } from "../lib/firebase-id-token.mjs";
import { criarHandlerAssinatura, formularioStripe } from "../lib/assinatura-api.mjs";

const SEGREDO = "whsec_teste_123";
const AGORA = 1_790_000_000;

// ---------------- Assinatura HMAC ----------------

test("HMAC: aceita válida, recusa adulterada, velha, futura, sem header e malformada", () => {
  const p = '{"id":"evt_1"}';
  assert.equal(verificarAssinaturaStripe(p, assinarParaTeste(p, SEGREDO, AGORA), [SEGREDO], AGORA), true);
  assert.equal(verificarAssinaturaStripe(p + " ", assinarParaTeste(p, SEGREDO, AGORA), [SEGREDO], AGORA), false);
  assert.equal(verificarAssinaturaStripe(p, assinarParaTeste(p, SEGREDO, AGORA - 301), [SEGREDO], AGORA), false);
  assert.equal(verificarAssinaturaStripe(p, assinarParaTeste(p, SEGREDO, AGORA + 301), [SEGREDO], AGORA), false);
  assert.equal(verificarAssinaturaStripe(p, assinarParaTeste(p, "outro", AGORA), [SEGREDO], AGORA), false);
  assert.equal(verificarAssinaturaStripe(p, null, [SEGREDO], AGORA), false);
  assert.equal(verificarAssinaturaStripe(p, "lixo", [SEGREDO], AGORA), false);
  assert.equal(verificarAssinaturaStripe(p, `t=${AGORA}`, [SEGREDO], AGORA), false);
  assert.equal(lerHeaderAssinatura("t=abc,v1=x"), null);
});

test("HMAC: vários v1 no header e rotação de segredo", () => {
  const p = '{"id":"evt_2"}';
  const valido = assinarParaTeste(p, SEGREDO, AGORA).split(",")[1];
  assert.equal(verificarAssinaturaStripe(p, `t=${AGORA},v1=${"0".repeat(64)},${valido}`, [SEGREDO], AGORA), true);
  assert.equal(verificarAssinaturaStripe(p, assinarParaTeste(p, "whsec_antigo", AGORA), [SEGREDO, "whsec_antigo"], AGORA), true);
  assert.equal(verificarAssinaturaStripe(p, assinarParaTeste(p, SEGREDO, AGORA), [undefined, SEGREDO], AGORA), true);
});

// ---------------- Regras de evento ----------------

const agora = new Date(AGORA * 1000);
function deps(extra = {}) {
  return {
    agora,
    buscarUidPorCliente: async (c) => (c === "cus_ana" ? "ana" : null),
    lerAssinatura: async () => null,
    usuarioExiste: async (uid) => uid === "ana",
    ...extra,
  };
}
const evento = (type, object, extra = {}) => ({ id: "evt_x", type, created: AGORA, livemode: false, data: { object }, ...extra });

test("checkout concluído: assinatura, mapa do cliente e compatibilidade legada", async () => {
  const r = await processarEvento(evento("checkout.session.completed", {
    client_reference_id: "ana", customer: "cus_ana", subscription: "sub_1", mode: "subscription", payment_status: "paid",
  }), deps());
  assert.equal(r.estado, "processado");
  const porCaminho = Object.fromEntries(r.escritas.map((e) => [e.caminho, e]));
  assert.equal(porCaminho["assinaturas/ana"].campos.ativa, true);
  assert.equal(porCaminho["assinaturas/ana"].campos.stripeSubscriptionId, "sub_1");
  assert.deepEqual(porCaminho["stripeClientes/cus_ana"].campos.uid, "ana");
  assert.deepEqual(Object.keys(porCaminho["usuarios/ana"].campos).sort(), ["assinaturaAtiva", "stripeCustomerId"], "no legado só os mesmos campos de antes");
  assert.equal(porCaminho["usuarios/ana"].mesclar, true);
});

test("checkout: sem uid válido, pagamento pendente e usuário inexistente", async () => {
  assert.equal((await processarEvento(evento("checkout.session.completed", { client_reference_id: "../x", customer: "cus_1" }), deps())).estado, "ignorado_sem_uid");
  const pendente = await processarEvento(evento("checkout.session.completed", { client_reference_id: "ana", customer: "cus_ana", payment_status: "unpaid", mode: "subscription" }), deps());
  assert.equal(pendente.escritas[0].campos.ativa, false);
  const semDoc = await processarEvento(evento("checkout.session.completed", { client_reference_id: "fantasma", customer: "cus_f", payment_status: "paid", mode: "subscription" }), deps());
  assert.ok(!semDoc.escritas.some((e) => e.caminho.startsWith("usuarios/")), "não cria documento legado para uid inexistente");
});

test("assinatura: status, cancelamento, fora de ordem e cliente desconhecido", async () => {
  const sub = { id: "sub_1", customer: "cus_ana", status: "active", current_period_end: AGORA + 86400, cancel_at_period_end: true, items: { data: [{ price: { id: "price_1" } }] } };
  const ativo = await processarEvento(evento("customer.subscription.updated", sub), deps());
  const a = ativo.escritas.find((e) => e.caminho === "assinaturas/ana").campos;
  assert.deepEqual([a.ativa, a.status, a.cancelarNoFimDoPeriodo, a.precoId], [true, "active", true, "price_1"]);
  assert.equal(a.periodoAtualFim.toISOString(), new Date((AGORA + 86400) * 1000).toISOString());

  const atrasado = await processarEvento(evento("customer.subscription.updated", { ...sub, status: "past_due" }), deps());
  assert.equal(atrasado.escritas[0].campos.ativa, false);

  const cancelada = await processarEvento(evento("customer.subscription.deleted", sub), deps());
  assert.equal(cancelada.escritas[0].campos.ativa, false);
  assert.equal(cancelada.escritas.find((e) => e.caminho === "usuarios/ana").campos.assinaturaAtiva, false);

  const velho = await processarEvento(evento("customer.subscription.updated", sub, { created: AGORA - 10 }), deps({
    lerAssinatura: async () => ({ stripeSubscriptionId: "sub_1", ultimoEventoCriadoEm: AGORA }),
  }));
  assert.equal(velho.estado, "ignorado_evento_antigo");

  assert.equal((await processarEvento(evento("customer.subscription.updated", { ...sub, customer: "cus_x" }), deps())).estado, "ignorado_cliente_desconhecido");
  const viaMetadata = await processarEvento(evento("customer.subscription.updated", { ...sub, customer: "cus_x", metadata: { uid: "ana" } }), deps());
  assert.equal(viaMetadata.uid, "ana");
  assert.equal((await processarEvento(evento("invoice.paid", {}), deps())).estado, "ignorado_tipo");
});

// ---------------- Handler HTTP ----------------

function firestoreFalso() {
  const docs = new Map([["usuarios/ana", { nome: "Ana" }], ["stripeClientes/cus_ana", { uid: "ana" }]]);
  const commits = [];
  return {
    docs, commits,
    ler: async (c) => (docs.has(c) ? structuredClone(docs.get(c)) : null),
    buscarUm: async () => null,
    gravar: async (escritas) => {
      commits.push(escritas);
      for (const e of escritas) docs.set(e.caminho, { ...(e.mesclar ? docs.get(e.caminho) : {}), ...e.campos });
    },
  };
}

function montar({ live = false, fs = firestoreFalso(), segredos = [SEGREDO] } = {}) {
  const erros = [];
  const handler = criarHandlerWebhook({ segredos: () => segredos, liveLiberado: () => live, firestore: () => fs, agoraMs: () => AGORA * 1000, log: { error: (...a) => erros.push(a.join(" ")) } });
  return { handler, fs, erros };
}
const requisicao = (corpo, { assinatura, metodo = "POST", url = "https://x/stripe-webhook" } = {}) =>
  new Request(url, { method: metodo, body: metodo === "POST" ? corpo : undefined, headers: assinatura ? { "stripe-signature": assinatura } : {} });

test("handler: a porta de diagnóstico não existe mais (GET é recusado, sem tocar no banco)", async () => {
  const { handler, fs } = montar();
  for (const url of ["https://x/stripe-webhook", "https://x/stripe-webhook?debug=qualquer-coisa"]) {
    const r = await handler(requisicao(null, { metodo: "GET", url }));
    assert.equal(r.status, 405);
  }
  assert.equal(fs.commits.length, 0);
});

test("handler: assinatura inválida 400; evento válido grava de forma atômica e é idempotente", async () => {
  const { handler, fs } = montar();
  const corpo = JSON.stringify(evento("checkout.session.completed", { client_reference_id: "ana", customer: "cus_ana", subscription: "sub_9", payment_status: "paid", mode: "subscription" }, { id: "evt_abc" }));
  assert.equal((await handler(requisicao(corpo, { assinatura: assinarParaTeste(corpo, "errado", AGORA) }))).status, 400);
  const r1 = await handler(requisicao(corpo, { assinatura: assinarParaTeste(corpo, SEGREDO, AGORA) }));
  assert.equal(r1.status, 200);
  assert.equal(fs.commits.length, 1, "uma única escrita atômica");
  assert.ok(fs.commits[0].some((e) => e.caminho === "stripeEventos/evt_abc"));
  assert.equal(fs.docs.get("assinaturas/ana").ativa, true);
  assert.equal(fs.docs.get("usuarios/ana").nome, "Ana", "mescla sem apagar outros campos do legado");
  const r2 = await handler(requisicao(corpo, { assinatura: assinarParaTeste(corpo, SEGREDO, AGORA) }));
  assert.deepEqual(await r2.json(), { recebido: true, duplicado: true });
  assert.equal(fs.commits.length, 1, "reentrega do Stripe não grava de novo");
});

test("handler: evento LIVE recusado enquanto live não é liberado; erro interno não vaza detalhes", async () => {
  const corpo = JSON.stringify(evento("checkout.session.completed", { client_reference_id: "ana" }, { id: "evt_live", livemode: true }));
  const { handler, fs } = montar();
  assert.equal((await handler(requisicao(corpo, { assinatura: assinarParaTeste(corpo, SEGREDO, AGORA) }))).status, 503);
  assert.equal(fs.commits.length, 0);

  const quebrado = { ler: async () => { throw new Error("SEGREDO-INTERNO projects/meta-viva token xyz"); } };
  const { handler: h2, erros } = montar({ fs: quebrado });
  const corpo2 = JSON.stringify(evento("invoice.paid", {}, { id: "evt_err" }));
  const r = await h2(requisicao(corpo2, { assinatura: assinarParaTeste(corpo2, SEGREDO, AGORA) }));
  assert.equal(r.status, 500);
  const texto = await r.text();
  assert.ok(!texto.includes("SEGREDO-INTERNO"), "mensagem interna não vai para a resposta");
  assert.ok(erros.some((e) => e.includes("SEGREDO-INTERNO")), "mas fica no log do servidor");
});

test("handler: sem segredo configurado responde 500 genérico", async () => {
  const { handler } = montar({ segredos: [undefined] });
  const r = await handler(requisicao("{}", { assinatura: "t=1,v1=x" }));
  assert.equal(r.status, 500);
  assert.equal(await r.text(), "Configuração incompleta");
});

// ---------------- Firestore REST ----------------

test("codificação de valores do Firestore REST", () => {
  assert.deepEqual(codificar(12), { integerValue: "12" });
  assert.deepEqual(codificar(1.5), { doubleValue: 1.5 });
  assert.deepEqual(codificar(new Date(0)), { timestampValue: "1970-01-01T00:00:00.000Z" });
  assert.deepEqual(codificar({ a: [true, null] }), { mapValue: { fields: { a: { arrayValue: { values: [{ booleanValue: true }, { nullValue: null }] } } } } });
  assert.deepEqual(decodificar(codificar({ x: 1, y: "s", z: [1.5] })), { x: 1, y: "s", z: [1.5] });
});

test("token do Google em cache (não pede um novo a cada evento)", async () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let pedidos = 0;
  const obter = criarObtentorDeToken({
    clientEmail: "sa@x.iam.gserviceaccount.com", privateKey: privateKey.export({ type: "pkcs8", format: "pem" }),
    fetch: async () => { pedidos++; return { ok: true, json: async () => ({ access_token: "tok", expires_in: 3600 }) }; },
  });
  assert.equal(await obter(), "tok");
  assert.equal(await obter(), "tok");
  assert.equal(pedidos, 1);
});

// ---------------- ID token do Firebase ----------------

const { privateKey: chavePrivada, publicKey: chavePublica } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = chavePublica.export({ type: "spki", format: "pem" });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
function tokenFirebase(corpo, { kid = "k1", alg = "RS256", chave = chavePrivada } = {}) {
  const cab = b64({ alg, kid, typ: "JWT" });
  const c = b64(corpo);
  const s = createSign("RSA-SHA256");
  s.update(`${cab}.${c}`);
  return `${cab}.${c}.${s.sign(chave).toString("base64url")}`;
}
const claimsValidos = (extra = {}) => ({ aud: "meta-viva", iss: "https://securetoken.google.com/meta-viva", sub: "ana", iat: AGORA - 10, exp: AGORA + 3000, auth_time: AGORA - 100, email: "ana@example.test", ...extra });
const opcoesToken = { projectId: "meta-viva", chaves: async () => ({ k1: PEM }), agoraMs: AGORA * 1000 };

test("ID token: válido aceito; aud, iss, exp, kid, alg e assinatura errados recusados", async () => {
  assert.deepEqual(await verificarIdToken(tokenFirebase(claimsValidos()), opcoesToken), { uid: "ana", email: "ana@example.test", emailVerificado: false });
  const ruins = [
    tokenFirebase(claimsValidos({ aud: "outro-projeto" })),
    tokenFirebase(claimsValidos({ iss: "https://securetoken.google.com/outro" })),
    tokenFirebase(claimsValidos({ exp: AGORA - 1000 })),
    tokenFirebase(claimsValidos({ sub: "" })),
    tokenFirebase(claimsValidos(), { kid: "desconhecida" }),
    tokenFirebase(claimsValidos(), { chave: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey }),
    `${b64({ alg: "none", kid: "k1" })}.${b64(claimsValidos())}.`,
    "abc",
    null,
  ];
  for (const t of ruins) await assert.rejects(verificarIdToken(t, opcoesToken), TokenInvalidoError);
});

// ---------------- API de checkout/portal ----------------

function montarApi(acao, env = {}) {
  const chamadas = [];
  const handler = criarHandlerAssinatura({
    acao,
    env: (n) => ({ STRIPE_SECRET_KEY: "sk_test_x", STRIPE_PRICE_ID: "price_1", FIREBASE_PROJECT_ID: "meta-viva", ...env })[n],
    chaves: async () => ({ k1: PEM }),
    firestore: () => ({ ler: async (c) => (c === "assinaturas/ana" ? { ativa: false, stripeCustomerId: "cus_ana" } : null) }),
    cors: () => ({}),
    fetch: async (url, op) => { chamadas.push({ url, corpo: op.body.toString() }); return { ok: true, json: async () => ({ url: "https://checkout.stripe.com/s" }) }; },
  });
  return { handler, chamadas };
}

test("checkout: uid vem do token (nunca do corpo); sem token 401; chave live bloqueada", async () => {
  // o relógio real é usado pela API: gera token com datas atuais
  const agoraReal = Math.floor(Date.now() / 1000);
  const token = tokenFirebase(claimsValidos({ iat: agoraReal - 10, exp: agoraReal + 3000, auth_time: agoraReal - 10 }));
  const { handler, chamadas } = montarApi("checkout");
  const r = await handler(new Request("https://x/assinatura/checkout", { method: "POST", headers: { authorization: "Bearer " + token }, body: JSON.stringify({ uid: "bob" }) }));
  assert.equal(r.status, 200);
  const form = new URLSearchParams(chamadas[0].corpo);
  assert.equal(form.get("client_reference_id"), "ana");
  assert.equal(form.get("metadata[uid]"), "ana");
  assert.equal(form.get("customer"), "cus_ana");
  assert.equal(form.get("line_items[0][price]"), "price_1");

  assert.equal((await handler(new Request("https://x", { method: "POST" }))).status, 401);
  const live = montarApi("checkout", { STRIPE_SECRET_KEY: "sk_live_x" });
  assert.equal((await live.handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer " + token } }))).status, 503);
  assert.equal(live.chamadas.length, 0);

  const portal = montarApi("portal");
  const rp = await portal.handler(new Request("https://x", { method: "POST", headers: { authorization: "Bearer " + token } }));
  assert.equal(rp.status, 200);
  assert.ok(portal.chamadas[0].url.endsWith("/billing_portal/sessions"));
});

test("formulário do Stripe com campos aninhados", () => {
  assert.equal(formularioStripe({ a: 1, b: [{ c: "x" }], d: { e: true }, f: null }).toString(), "a=1&b%5B0%5D%5Bc%5D=x&d%5Be%5D=true");
});
