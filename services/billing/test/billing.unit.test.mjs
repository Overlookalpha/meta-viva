import test from "node:test";
import assert from "node:assert/strict";
import { lerConfig } from "../lib/config.mjs";
import { verificarAssinaturaMercadoPago, assinarParaTeste, manifestoMercadoPago, lerXSignature } from "../lib/mp-assinatura.mjs";
import { criarClienteMercadoPago, ErroMercadoPago } from "../lib/mp-api.mjs";
import { criarHandlerBilling } from "../lib/api.mjs";
import { criarHandlerWebhookMercadoPago } from "../lib/webhook.mjs";
import { proximoEstadoPagamento } from "../lib/processar.mjs";
import { reconciliar, gerarLembretes, lembreteDevido } from "../lib/tarefas.mjs";
import { FirestoreFalso, MercadoPagoFalso, chavesTeste, tokenDe, CONFIG_TESTE, logMudo } from "./apoio.mjs";

const SEGREDO = CONFIG_TESTE.segredosWebhook[0];
const DIA = 86_400_000;

// ---------------- montagem ----------------

function sistema({ agoraMs = Date.parse("2026-10-10T12:00:00Z"), cfg = CONFIG_TESTE, inicial = {} } = {}) {
  const fs = new FirestoreFalso(inicial);
  const mp = new MercadoPagoFalso();
  const relogio = { ms: agoraMs };
  let seq = 0;
  const gerarId = (p) => `${p}_${String(++seq).padStart(20, "0")}`;
  const api = (acao) => criarHandlerBilling({ acao, config: () => cfg, chaves: chavesTeste, firestore: () => fs, mercadoPago: () => mp, agoraMs: () => relogio.ms, log: logMudo, gerarId });
  const webhook = criarHandlerWebhookMercadoPago({ config: () => cfg, firestore: () => fs, mercadoPago: () => mp, agoraMs: () => relogio.ms, log: logMudo });

  async function chamar(acao, uid, corpo = {}) {
    const headers = { "Content-Type": "application/json", Origin: "https://meta-viva.vercel.app" };
    if (uid) headers.Authorization = `Bearer ${tokenDe(uid, { agoraMs: relogio.ms })}`;
    const resp = await api(acao)(new Request("https://billing.test/x", { method: "POST", headers, body: JSON.stringify(corpo) }));
    return { status: resp.status, corpo: await resp.json(), headers: resp.headers };
  }
  async function notificar(tipo, dataId, { corpo = {}, segredo = SEGREDO, requestId = `req-${Math.random()}`, assinar = true } = {}) {
    const ts = String(relogio.ms);
    const headers = { "Content-Type": "application/json", "x-request-id": requestId };
    if (assinar) headers["x-signature"] = assinarParaTeste({ dataId, requestId, ts, segredo });
    const url = `https://billing.test/billing/webhook/mercadopago?data.id=${encodeURIComponent(dataId)}&type=${tipo}`;
    const resp = await webhook(new Request(url, { method: "POST", headers, body: JSON.stringify({ type: tipo, data: { id: dataId }, live_mode: false, user_id: 999, ...corpo }) }));
    const txt = await resp.text();
    let json = null;
    try { json = JSON.parse(txt); } catch {}
    return { status: resp.status, corpo: json, texto: txt };
  }
  return { fs, mp, relogio, chamar, notificar, webhook, api };
}

// ---------------- configuração / trava de produção ----------------

test("config: exige ambiente válido; produção só com MP_PERMITIR_PRODUCAO=sim", () => {
  const base = { MP_AMBIENTE: "teste", MP_ACCESS_TOKEN: "x", FIREBASE_PROJECT_ID: "p", APP_URL: "https://meta-viva.vercel.app", MP_WEBHOOK_SECRET: "s" };
  const env = (extra) => (n) => ({ ...base, ...extra })[n];
  assert.equal(lerConfig(env({})).ok, true);
  assert.equal(lerConfig(env({ MP_AMBIENTE: undefined })).ok, false);
  assert.equal(lerConfig(env({ MP_AMBIENTE: "prod" })).ok, false);
  assert.equal(lerConfig(env({ MP_AMBIENTE: "producao" })).ok, false);
  assert.equal(lerConfig(env({ MP_AMBIENTE: "producao", MP_PERMITIR_PRODUCAO: "sim" })).ok, true);
  assert.equal(lerConfig(env({ MP_ACCESS_TOKEN: "" })).ok, false);
  assert.equal(lerConfig(env({ APP_URL: "http://site-sem-https.com" })).ok, false);
  assert.deepEqual(lerConfig(env({ MP_WEBHOOK_SECRET_ANTERIOR: "velho" })).segredosWebhook, ["s", "velho"]);
  // a exceção de checkout local (firebase/visual) nunca vem de variável de ambiente
  assert.equal("origemCheckoutTeste" in lerConfig(env({ origemCheckoutTeste: "http://x", ORIGEM_CHECKOUT_TESTE: "http://x" })), false);
  assert.equal("pagadorTeste" in lerConfig(env({ pagadorTeste: "APRO" })), false); // dados de teste nunca em produção
});

// ---------------- assinatura x-signature ----------------

test("x-signature: válida, adulterada, segredo errado, rotação, id em minúsculas e janela opcional", () => {
  const p = { dataId: "ORD01ABC", xRequestId: "req-1", segredos: [SEGREDO] };
  const ts = "1790000000000";
  const ok = assinarParaTeste({ dataId: "ORD01ABC", requestId: "req-1", ts, segredo: SEGREDO });
  assert.equal(manifestoMercadoPago({ dataId: "ORD01ABC", requestId: "req-1", ts }), "id:ord01abc;request-id:req-1;ts:1790000000000;");
  assert.equal(verificarAssinaturaMercadoPago({ ...p, xSignature: ok }), true);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, dataId: "ORD01ABD", xSignature: ok }), false);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, xRequestId: "req-2", xSignature: ok }), false);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, segredos: ["outro"], xSignature: ok }), false);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, segredos: ["outro", SEGREDO], xSignature: ok }), true);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, segredos: [], xSignature: ok }), false);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, xSignature: ok, agoraMs: Number(ts) + 10 * 60_000, toleranciaMs: 5 * 60_000 }), false);
  assert.equal(verificarAssinaturaMercadoPago({ ...p, xSignature: ok, agoraMs: Number(ts) + 60_000, toleranciaMs: 5 * 60_000 }), true);
  for (const ruim of [null, "", "lixo", `ts=${ts}`, "v1=abc", `ts=abc,v1=${"0".repeat(64)}`]) {
    assert.equal(verificarAssinaturaMercadoPago({ ...p, xSignature: ruim }), false, String(ruim));
  }
  assert.equal(lerXSignature(`ts=${ts},v1=${"z".repeat(64)}`), null);
});

// ---------------- cliente da API ----------------

test("cliente MP: rotas, headers, idempotência; ID inválido recusado; erro não expõe token", async () => {
  const chamadas = [];
  const mp = criarClienteMercadoPago({
    accessToken: "TOKEN-SECRETO-INVENTADO",
    fetch: async (url, op) => { chamadas.push({ url, op }); return url.includes("/v1/orders/ERRO") ? { ok: false, status: 500 } : { ok: true, json: async () => ({ ok: 1 }) }; },
  });
  await mp.criarOrder({ a: 1 }, "pix_1");
  await mp.lerAssinatura("pre123");
  await mp.cancelarAssinatura("pre123");
  await mp.buscarPagamentosAutorizados("pre123");
  assert.equal(chamadas[3].url, "https://api.mercadopago.com/authorized_payments/search?preapproval_id=pre123"); // sem "limit" (sandbox recusa)
  assert.equal(chamadas[0].url, "https://api.mercadopago.com/v1/orders");
  assert.equal(chamadas[0].op.headers["X-Idempotency-Key"], "pix_1");
  assert.equal(chamadas[0].op.headers.Authorization, "Bearer TOKEN-SECRETO-INVENTADO");
  assert.equal(chamadas[2].op.method, "PUT");
  assert.deepEqual(JSON.parse(chamadas[2].op.body), { status: "cancelled" });
  await assert.rejects(mp.lerOrder("../../admin"), TypeError);
  const erro = await mp.lerOrder("ERRO").catch((e) => e);
  assert.ok(erro instanceof ErroMercadoPago);
  assert.equal(erro.status, 500);
  assert.ok(!erro.message.includes("TOKEN"));
});

// ---------------- API: autenticação e preço no servidor ----------------

test("API: sem token 401; GET 405; CORS só para origens permitidas; ambiente bloqueado 503", async () => {
  const s = sistema();
  assert.equal((await s.chamar("pix_criar", null)).status, 401);
  const r = await s.api("pix_criar")(new Request("https://b/x", { method: "GET" }));
  assert.equal(r.status, 405);
  const ok = await s.chamar("pix_criar", "ana");
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://meta-viva.vercel.app");
  const bloqueado = sistema({ cfg: { ok: false, erro: "produção bloqueada" } });
  assert.equal((await bloqueado.chamar("pix_criar", "ana")).status, 503);
  assert.equal(bloqueado.mp.chamadas.length, 0);
});

test("API: uid, preço e plano vêm do servidor — corpo manipulado é ignorado", async () => {
  const s = sistema();
  const r = await s.chamar("pix_criar", "ana", { uid: "bruno", valor: 0.01, total_amount: "0.01", valorCentavos: 1, plano: "VITALICIO" });
  assert.equal(r.status, 200);
  const criar = s.mp.chamadas.find((c) => c.nome === "criarOrder").args[0];
  assert.equal(criar.total_amount, "19.90");
  assert.equal(criar.transactions.payments[0].amount, "19.90");
  assert.deepEqual(criar.transactions.payments[0].payment_method, { id: "pix", type: "bank_transfer" });
  assert.equal(criar.payer.email, "ana@exemplo.test");
  const doc = s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`);
  assert.deepEqual([doc.uid, doc.valorCentavos, doc.moeda, doc.planoCodigo], ["ana", 1990, "BRL", "META_VIVA_MENSAL"]);
  assert.equal(criar.external_reference, r.corpo.pagamentoId);

  const c = await s.chamar("cartao_iniciar", "ana", { uid: "bruno", transaction_amount: 1 });
  assert.equal(c.status, 200);
  const pre = s.mp.chamadas.find((x) => x.nome === "criarAssinatura").args[0];
  assert.deepEqual(pre.auto_recurring, { frequency: 1, frequency_type: "months", transaction_amount: 19.9, currency_id: "BRL" });
  assert.equal(pre.status, "pending");
  assert.equal(pre.payer_email, "ana@exemplo.test");
  assert.equal(pre.back_url, "https://meta-viva.vercel.app/?assinatura=retorno");
  assert.equal(s.fs.dados(`billingCheckouts/${pre.external_reference}`).uid, "ana");
  assert.ok(c.corpo.url.startsWith("https://www.mercadopago.com.br/"));
});

// ---------------- Fluxo do cartão ----------------

test("cartão: autorização sozinha não libera; parcela aprovada libera; renovação estende; falha não estende", async () => {
  const s = sistema();
  const { corpo } = await s.chamar("cartao_iniciar", "ana");
  const preId = s.mp.chamadas.find((c) => c.nome === "criarAssinatura") && [...s.mp.assinaturas.keys()][0];
  assert.ok(corpo.url.includes(preId));

  // reaproveita o checkout aberto (não cria outra assinatura)
  assert.equal((await s.chamar("cartao_iniciar", "ana")).corpo.reaproveitado, true);
  assert.equal(s.mp.chamadas.filter((c) => c.nome === "criarAssinatura").length, 1);

  s.mp.autorizarAssinatura(preId);
  assert.equal((await s.notificar("subscription_preapproval", preId)).status, 200);
  let direito = s.fs.dados("assinaturas/ana");
  assert.deepEqual([direito.estado, direito.acessoComCarenciaAte], ["pendente", null]);
  assert.equal(s.fs.dados(`billingAssinaturas/mp_${preId}`).estado, "autorizada");

  const ap1 = s.mp.cobrarParcela(preId, { data: "2026-10-10T12:00:00.000Z" });
  await s.notificar("subscription_authorized_payment", ap1);
  direito = s.fs.dados("assinaturas/ana");
  assert.equal(direito.estado, "ativa");
  assert.equal(direito.renovacaoAutomatica, true);
  assert.equal(direito.metodoAtual, "cartao_recorrente");
  assert.equal(new Date(direito.acessoAte).toISOString(), "2026-11-10T12:00:00.000Z");
  assert.equal(new Date(direito.acessoComCarenciaAte).toISOString(), "2026-11-13T12:00:00.000Z");

  // Mesma notificação de novo (reenvio): nada muda além da versão
  await s.notificar("subscription_authorized_payment", ap1);
  assert.equal(new Date(s.fs.dados("assinaturas/ana").acessoAte).toISOString(), "2026-11-10T12:00:00.000Z");
  assert.equal(s.fs.dados("assinaturas/ana").pagamentosAprovados, 1);

  // Com cartão ativo, não dá para iniciar outro nem gerar Pix
  assert.equal((await s.chamar("cartao_iniciar", "ana")).status, 409);
  assert.equal((await s.chamar("pix_criar", "ana")).status, 409);

  // Renovação: parcela recusada não estende; a retentativa aprovada 2 dias depois continua do fim
  s.relogio.ms = Date.parse("2026-11-10T13:00:00Z");
  const recusada = s.mp.cobrarParcela(preId, { status: "rejected" });
  await s.notificar("subscription_authorized_payment", recusada);
  assert.equal(s.fs.dados(`billingPagamentos/mpap_${recusada}`).estado, "recusado");
  assert.equal(s.fs.dados("assinaturas/ana").estado, "em_atraso");
  s.relogio.ms = Date.parse("2026-11-12T12:00:00Z");
  // Acesso ainda na carência: Pix continua recusado (o cartão está renovando)
  assert.equal((await s.chamar("pix_criar", "ana")).status, 409);
  const ap2 = s.mp.cobrarParcela(preId, { data: "2026-11-12T12:00:00.000Z" });
  await s.notificar("subscription_authorized_payment", ap2);
  assert.equal(new Date(s.fs.dados("assinaturas/ana").acessoAte).toISOString(), "2026-12-10T12:00:00.000Z");
});

test("cartão: cobrança falhou e o acesso acabou — pode pagar com Pix; ainda não pode abrir outro cartão", async () => {
  const s = sistema();
  await s.chamar("cartao_iniciar", "ana");
  const preId = [...s.mp.assinaturas.keys()][0];
  s.mp.autorizarAssinatura(preId);
  await s.notificar("subscription_preapproval", preId);
  await s.notificar("subscription_authorized_payment", s.mp.cobrarParcela(preId));
  s.relogio.ms = Date.parse("2026-11-15T12:00:00Z"); // passou do fim (10/11) + 3 dias de carência
  assert.equal((await s.chamar("pix_criar", "ana")).status, 200);
  assert.equal((await s.chamar("cartao_iniciar", "ana")).status, 409);
});

test("cartão: 'Já paguei' consulta o Mercado Pago (sem webhook) e só libera com parcela aprovada", async () => {
  const s = sistema();
  await s.chamar("cartao_iniciar", "ana");
  const preId = [...s.mp.assinaturas.keys()][0];
  assert.equal((await s.chamar("cartao_verificar", "bruno")).status, 404); // assinatura de outro usuário: nada
  // voltou do checkout mas o provedor ainda não cobrou: não libera
  const antes = await s.chamar("cartao_verificar", "ana");
  assert.deepEqual([antes.status, antes.corpo.liberado], [200, false]);
  s.mp.autorizarAssinatura(preId);
  s.mp.cobrarParcela(preId);
  s.relogio.ms += 11_000;
  const depois = await s.chamar("cartao_verificar", "ana");
  assert.deepEqual([depois.status, depois.corpo.liberado, depois.corpo.estado], [200, true, "ativa"]);
  assert.equal(depois.corpo.acessoAte, "2026-11-10T12:00:00.000Z");
  assert.equal((await s.chamar("cartao_verificar", "ana")).status, 429); // intervalo mínimo entre consultas
});

test("cartão: cancelar mantém o período pago; estorno recalcula; valor divergente não libera", async () => {
  const s = sistema();
  await s.chamar("cartao_iniciar", "ana");
  const preId = [...s.mp.assinaturas.keys()][0];
  s.mp.autorizarAssinatura(preId);
  await s.notificar("subscription_preapproval", preId);
  const ap1 = s.mp.cobrarParcela(preId);
  await s.notificar("subscription_authorized_payment", ap1);

  const c = await s.chamar("cartao_cancelar", "ana");
  assert.equal(c.status, 200);
  assert.equal(c.corpo.estado, "cancelada_no_fim");
  assert.equal(c.corpo.acessoAte, "2026-11-10T12:00:00.000Z");
  assert.ok(s.mp.chamadas.some((x) => x.nome === "cancelarAssinatura" && x.args[0] === preId));
  assert.equal((await s.chamar("cartao_cancelar", "ana")).status, 404);

  // Estorno (chargeback) da parcela: acesso some
  s.mp.parcelas.get(ap1).payment.status = "charged_back";
  await s.notificar("subscription_authorized_payment", ap1);
  assert.equal(s.fs.dados(`billingPagamentos/mpap_${ap1}`).estado, "estornado");
  assert.equal(s.fs.dados("assinaturas/ana").acessoComCarenciaAte, null);
  // ... e um evento atrasado de "aprovado" não ressuscita
  s.mp.parcelas.get(ap1).payment.status = "approved";
  await s.notificar("subscription_authorized_payment", ap1);
  assert.equal(s.fs.dados(`billingPagamentos/mpap_${ap1}`).estado, "estornado");

  // Parcela com valor diferente do plano (ex.: alguém alterou no painel): divergente
  const s2 = sistema();
  await s2.chamar("cartao_iniciar", "bia");
  const pre2 = [...s2.mp.assinaturas.keys()][0];
  s2.mp.autorizarAssinatura(pre2);
  const barata = s2.mp.cobrarParcela(pre2, { valor: 1 });
  await s2.notificar("subscription_authorized_payment", barata); // parcela chega antes da assinatura: busca a assinatura na API
  assert.equal(s2.fs.dados(`billingPagamentos/mpap_${barata}`).estado, "divergente");
  assert.equal(s2.fs.dados("assinaturas/bia").acessoComCarenciaAte, null);
});

test("cartão: assinatura criada fora do Meta Viva (link público do plano / referência desconhecida) é ignorada", async () => {
  const s = sistema();
  s.mp.assinaturas.set("preX", { id: "preX", status: "authorized", external_reference: null, auto_recurring: { transaction_amount: 19.9, currency_id: "BRL", frequency: 1, frequency_type: "months" } });
  assert.equal((await s.notificar("subscription_preapproval", "preX")).corpo.estado, "ignorado_referencia_desconhecida");
  s.mp.assinaturas.set("preY", { ...s.mp.assinaturas.get("preX"), id: "preY", external_reference: "chk_" + "f".repeat(20) });
  assert.equal((await s.notificar("subscription_preapproval", "preY")).corpo.estado, "ignorado_referencia_desconhecida");
  assert.equal([...s.fs.docs.keys()].filter((k) => k.startsWith("assinaturas/")).length, 0);
});

// ---------------- Fluxo do Pix ----------------

test("pix: cria, reaproveita, confirma por webhook e libera 1 mês; corpo da notificação não é confiável", async () => {
  const s = sistema();
  const r = await s.chamar("pix_criar", "ana");
  assert.equal(r.status, 200);
  assert.equal(r.corpo.qrCode, "00020126PIXCOPIAECOLA");
  assert.equal(r.corpo.valorCentavos, 1990);
  assert.equal(r.corpo.reaproveitado, false);
  assert.equal((await s.chamar("pix_criar", "ana")).corpo.pagamentoId, r.corpo.pagamentoId);
  assert.equal(s.mp.chamadas.filter((c) => c.nome === "criarOrder").length, 1);
  const pendente = s.fs.dados("assinaturas/ana");
  assert.deepEqual([pendente.estado, pendente.metodoAtual, pendente.acessoComCarenciaAte], ["pendente", "pix_avulso", null]);
  assert.equal(new Date(pendente.pixPendenteAte).toISOString(), "2026-10-11T12:00:00.000Z");

  const orderId = s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).orderId;
  // Notificação diz "aprovado" no corpo, mas a API diz pendente: não libera
  await s.notificar("order", orderId, { corpo: { data: { id: orderId, status: "processed", status_detail: "accredited" } } });
  assert.equal(s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).estado, "pendente");
  assert.equal(s.fs.dados("assinaturas/ana").acessoComCarenciaAte, null);

  s.mp.pagarPix(orderId);
  const n = await s.notificar("order", orderId);
  assert.equal(n.corpo.estado, "pagamento_aprovado");
  const d = s.fs.dados("assinaturas/ana");
  assert.deepEqual([d.estado, d.metodoAtual, d.renovacaoAutomatica], ["ativa", "pix_avulso", false]);
  assert.equal(new Date(d.acessoAte).toISOString(), "2026-11-10T12:00:00.000Z");
  // Depois de pago, pedir Pix de novo gera NOVA cobrança (renovação adiantada acumula)
  const r2 = await s.chamar("pix_criar", "ana");
  assert.notEqual(r2.corpo.pagamentoId, r.corpo.pagamentoId);
  s.mp.pagarPix(s.fs.dados(`billingPagamentos/${r2.corpo.pagamentoId}`).orderId, { data: "2026-10-20T12:00:00.000Z" });
  await s.notificar("order", s.fs.dados(`billingPagamentos/${r2.corpo.pagamentoId}`).orderId);
  assert.equal(new Date(s.fs.dados("assinaturas/ana").acessoAte).toISOString(), "2026-12-10T12:00:00.000Z");
});

test("pix: verificar só o próprio pagamento, com intervalo mínimo; limite diário; valor divergente", async () => {
  const s = sistema();
  const r = await s.chamar("pix_criar", "ana");
  assert.equal((await s.chamar("pix_verificar", "bruno", { pagamentoId: r.corpo.pagamentoId })).status, 404);
  assert.equal((await s.chamar("pix_verificar", "ana", { pagamentoId: "../x" })).status, 400);
  s.mp.pagarPix(s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).orderId);
  const v = await s.chamar("pix_verificar", "ana", { pagamentoId: r.corpo.pagamentoId });
  assert.deepEqual([v.status, v.corpo.pagamento, v.corpo.estado], [200, "aprovado", "ativa"]);
  assert.equal((await s.chamar("pix_verificar", "ana", { pagamentoId: r.corpo.pagamentoId })).status, 429);

  // limite: 5 cobranças por dia (cada uma expirando para não ser reaproveitada)
  const s2 = sistema();
  for (let i = 0; i < 5; i++) {
    const x = await s2.chamar("pix_criar", "caio");
    assert.equal(x.status, 200);
    s2.fs.docs.get(`billingPagamentos/${x.corpo.pagamentoId}`).estado = "expirado";
  }
  assert.equal((await s2.chamar("pix_criar", "caio")).status, 429);

  // Order com valor adulterado (ex.: order criada fora do sistema com a mesma referência)
  const s3 = sistema();
  const y = await s3.chamar("pix_criar", "dani");
  const orderId = s3.fs.dados(`billingPagamentos/${y.corpo.pagamentoId}`).orderId;
  s3.mp.pagarPix(orderId);
  s3.mp.orders.get(orderId).total_amount = "0.01";
  await s3.notificar("order", orderId);
  assert.equal(s3.fs.dados(`billingPagamentos/${y.corpo.pagamentoId}`).estado, "divergente");
  assert.equal(s3.fs.dados("assinaturas/dani").acessoComCarenciaAte, null);
});

test("pix: falha do provedor marca a cobrança e responde 502 sem detalhes", async () => {
  const s = sistema();
  s.mp.falharProxima = 500;
  const r = await s.chamar("pix_criar", "ana");
  assert.deepEqual([r.status, r.corpo], [502, { erro: "falha_no_provedor" }]);
  const [doc] = [...s.fs.docs.entries()].filter(([k]) => k.startsWith("billingPagamentos/"));
  assert.equal(doc[1].estado, "falha_criacao");
});

// ---------------- Webhook: defesas ----------------

test("webhook: assinatura inválida 401; GET 405; produção em ambiente de teste 503; outra conta ignorada", async () => {
  const s = sistema();
  const r = await s.chamar("pix_criar", "ana");
  const orderId = s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).orderId;
  s.mp.pagarPix(orderId);
  assert.equal((await s.notificar("order", orderId, { assinar: false })).status, 401);
  assert.equal((await s.notificar("order", orderId, { segredo: "segredo-falso" })).status, 401);
  assert.equal((await s.webhook(new Request("https://b/w", { method: "GET" }))).status, 405);
  assert.equal((await s.notificar("order", orderId, { corpo: { live_mode: true } })).status, 503);
  assert.equal((await s.notificar("order", orderId, { corpo: { user_id: 123 } })).corpo.estado, "ignorado_outra_conta");
  assert.equal((await s.notificar("payment", "555")).corpo.estado, "ignorado_tipo");
  assert.equal(s.fs.dados("assinaturas/ana").acessoComCarenciaAte, null); // nada disso liberou acesso
  assert.equal((await s.notificar("order", orderId)).corpo.estado, "pagamento_aprovado");
  // auditoria sem dados pessoais
  const eventos = [...s.fs.docs.entries()].filter(([k]) => k.startsWith("billingEventos/"));
  assert.ok(eventos.length >= 1);
  for (const [, e] of eventos) assert.ok(!JSON.stringify(e).includes("@"));
});

test("webhook: erro interno responde 500 genérico (o Mercado Pago reenvia)", async () => {
  const s = sistema();
  const r = await s.notificar("order", "ORDINEXISTENTE");
  assert.deepEqual([r.status, r.texto], [500, "Erro interno"]);
});

// ---------------- Compatibilidade e campos protegidos ----------------

test("billing não toca em campos da Stripe nem no documento legado usuarios/{uid}", async () => {
  const s = sistema({ inicial: {
    "assinaturas/ana": { ativa: false, status: "canceled", stripeCustomerId: "cus_teste", periodoAtualFim: "2026-01-01T00:00:00.000Z" },
    "usuarios/ana": { nome: "Ana", assinaturaAtiva: true, stripeCustomerId: "cus_teste" },
  } });
  const r = await s.chamar("pix_criar", "ana");
  s.mp.pagarPix(s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).orderId);
  await s.notificar("order", s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).orderId);
  const d = s.fs.dados("assinaturas/ana");
  assert.deepEqual([d.ativa, d.status, d.stripeCustomerId, d.periodoAtualFim], [false, "canceled", "cus_teste", "2026-01-01T00:00:00.000Z"]);
  assert.equal(d.estado, "ativa");
  assert.deepEqual(s.fs.dados("usuarios/ana"), { nome: "Ana", assinaturaAtiva: true, stripeCustomerId: "cus_teste" });
  assert.ok(![...s.fs.docs.keys()].some((k) => k.startsWith("usuarios/") && k !== "usuarios/ana"));
});

test("transição de estado de pagamento é monotônica", () => {
  assert.equal(proximoEstadoPagamento("pendente", "aprovado"), "aprovado");
  assert.equal(proximoEstadoPagamento("aprovado", "pendente"), "aprovado");
  assert.equal(proximoEstadoPagamento("aprovado", "estornado"), "estornado");
  assert.equal(proximoEstadoPagamento("estornado", "aprovado"), "estornado");
  assert.equal(proximoEstadoPagamento("divergente", "aprovado"), "divergente");
  assert.equal(proximoEstadoPagamento("pendente", "desconhecido"), "pendente");
  assert.equal(proximoEstadoPagamento(undefined, "pendente"), "pendente");
  assert.equal(proximoEstadoPagamento("criando", "aprovado"), "aprovado");
});

// ---------------- Tarefas agendadas ----------------

test("reconciliar: recupera Pix pago cujo webhook se perdeu e parcelas de cartão", async () => {
  const s = sistema();
  const r = await s.chamar("pix_criar", "ana");
  s.mp.pagarPix(s.fs.dados(`billingPagamentos/${r.corpo.pagamentoId}`).orderId);
  await s.chamar("cartao_iniciar", "bia");
  const preId = [...s.mp.assinaturas.keys()][0];
  s.mp.autorizarAssinatura(preId);
  s.mp.cobrarParcela(preId);
  const ctx = { fs: s.fs, mp: s.mp, agora: new Date(s.relogio.ms + 60_000), log: logMudo };
  const res = await reconciliar(ctx);
  assert.equal(res.erros, 0);
  assert.equal(s.fs.dados("assinaturas/ana").estado, "ativa");
  // 1ª rodada: assinatura estava "pendente" no nosso banco -> aplica a autorização; 2ª rodada busca as parcelas
  await reconciliar(ctx);
  assert.equal(s.fs.dados("assinaturas/bia").estado, "ativa");
});

test("lembretes: só para quem não renova automaticamente; um por vencimento", async () => {
  const agora = Date.parse("2026-11-08T12:00:00Z");
  const fs = new FirestoreFalso({
    "assinaturas/pix": { renovacaoAutomatica: false, acessoAte: new Date("2026-11-10T12:00:00Z"), acessoComCarenciaAte: new Date("2026-11-13T12:00:00Z") },
    "assinaturas/cartao": { renovacaoAutomatica: true, acessoAte: new Date("2026-11-10T12:00:00Z"), acessoComCarenciaAte: new Date("2026-11-13T12:00:00Z") },
    "assinaturas/longe": { renovacaoAutomatica: false, acessoAte: new Date("2026-12-10T12:00:00Z"), acessoComCarenciaAte: new Date("2026-12-13T12:00:00Z") },
  });
  const ctx = { fs, agora: new Date(agora), log: logMudo };
  assert.deepEqual(await gerarLembretes(ctx), { avaliados: 2, criados: 1 });
  assert.deepEqual(await gerarLembretes(ctx), { avaliados: 2, criados: 0 });
  const notif = fs.dados("usuarios/pix/notificacoes/billing_2026-11-10_vence_em_breve");
  assert.deepEqual([notif.tipo, notif.lida], ["alerta", false]);
  assert.match(notif.mensagem, /10\/11\/2026/);
  assert.equal(lembreteDevido({ renovacaoAutomatica: false, acessoAte: "2026-11-10T12:00:00Z", acessoComCarenciaAte: "2026-11-13T12:00:00Z" }, Date.parse("2026-11-11T12:00:00Z")), "carencia");
  assert.equal(lembreteDevido({ renovacaoAutomatica: false, acessoAte: "2026-11-10T12:00:00Z", acessoComCarenciaAte: "2026-11-13T12:00:00Z" }, Date.parse("2026-11-14T12:00:00Z")), null);
  assert.equal(DIA > 0, true);
});
