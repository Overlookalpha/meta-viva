// Integração do billing com o EMULADOR do Firestore (projeto demo-metaviva).
// Roda via: cd firebase && npm run test:billing
// Cobre o que o Firestore falso não reproduz: transações reais (travas,
// conflitos, batchGet), codificação de tipos e consultas.

import test from "node:test";
import assert from "node:assert/strict";
import { criarClienteFirestore } from "../../stripe-webhook/lib/firestore-rest.mjs";
import { criarHandlerBilling } from "../lib/api.mjs";
import { aplicarOrder, aplicarAssinatura, aplicarPagamentoAutorizado, recalcularDireito } from "../lib/processar.mjs";
import { MercadoPagoFalso, chavesTeste, tokenDe, CONFIG_TESTE, logMudo } from "./apoio.mjs";

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!host) throw new Error("Rode dentro do emulador: cd firebase && npm run test:billing");

const fs = criarClienteFirestore({ projectId: "demo-metaviva", emuladorHost: host, obterToken: async () => "owner" });
const mp = new MercadoPagoFalso();
const ctx = () => ({ fs, mp, agora: new Date(), log: logMudo });
const api = (acao) => criarHandlerBilling({ acao, config: () => CONFIG_TESTE, chaves: chavesTeste, firestore: () => fs, mercadoPago: () => mp, log: logMudo });
async function chamar(acao, uid, corpo = {}) {
  const r = await api(acao)(new Request("https://b/x", { method: "POST", headers: { Authorization: `Bearer ${tokenDe(uid)}` }, body: JSON.stringify(corpo) }));
  return { status: r.status, corpo: await r.json() };
}

test.beforeEach(async () => {
  const r = await fetch(`http://${host}/emulator/v1/projects/demo-metaviva/databases/(default)/documents`, { method: "DELETE" });
  assert.ok(r.ok);
});

test("emulador: Pix criado, pago e aplicado libera acesso (transação com documento inexistente)", async () => {
  const r = await chamar("pix_criar", "ana");
  assert.equal(r.status, 200);
  const doc = await fs.ler(`billingPagamentos/${r.corpo.pagamentoId}`);
  assert.deepEqual([doc.uid, doc.valorCentavos, doc.estado], ["ana", 1990, "pendente"]);
  assert.ok(doc.expiraEm instanceof Date);
  // ao criar o Pix, o direito já registra o pendente (1º recálculo)
  const pendente = await fs.ler("assinaturas/ana");
  assert.deepEqual([pendente.estado, pendente.versaoBilling, pendente.acessoComCarenciaAte], ["pendente", 1, null]);
  assert.ok(pendente.pixPendenteAte instanceof Date);
  mp.pagarPix(doc.orderId, { data: new Date().toISOString() });
  const res = await aplicarOrder(ctx(), await mp.lerOrder(doc.orderId));
  assert.equal(res.estado, "pagamento_aprovado");
  const d = await fs.ler("assinaturas/ana");
  assert.equal(d.estado, "ativa");
  assert.ok(d.acessoComCarenciaAte instanceof Date && d.acessoComCarenciaAte > new Date());
  assert.equal(d.versaoBilling, 2); // 2º recálculo: pagamento aprovado
  assert.equal(d.pixPendenteAte, null);
});

test("emulador: recálculos concorrentes do mesmo usuário terminam todos, sem perder versão", async () => {
  await fs.gravar([{ caminho: "billingPagamentos/pix_00000000000000000001", campos: { uid: "bia", estado: "aprovado", metodo: "pix_avulso", provedor: "mercadopago", aprovadoEm: new Date(), meses: 1 } }]);
  const resultados = await Promise.allSettled(Array.from({ length: 4 }, () => recalcularDireito(ctx(), "bia")));
  assert.deepEqual(resultados.map((x) => x.status === "fulfilled" ? "ok" : String(x.reason && x.reason.message)), ["ok", "ok", "ok", "ok"]);
  const d = await fs.ler("assinaturas/bia");
  assert.equal(d.versaoBilling, 4); // cada recálculo viu o anterior (transação serializada)
  assert.equal(d.estado, "ativa");
});

test("emulador: cartão — checkout, autorização, parcela e cancelamento", async () => {
  const r = await chamar("cartao_iniciar", "caio");
  assert.equal(r.status, 200);
  const pre = [...mp.assinaturas.keys()].pop();
  mp.autorizarAssinatura(pre);
  await aplicarAssinatura(ctx(), await mp.lerAssinatura(pre));
  await aplicarPagamentoAutorizado(ctx(), await mp.lerPagamentoAutorizado(mp.cobrarParcela(pre, { data: new Date().toISOString() })));
  let d = await fs.ler("assinaturas/caio");
  assert.deepEqual([d.estado, d.renovacaoAutomatica, d.metodoAtual], ["ativa", true, "cartao_recorrente"]);
  const c = await chamar("cartao_cancelar", "caio");
  assert.equal(c.status, 200);
  d = await fs.ler("assinaturas/caio");
  assert.deepEqual([d.estado, d.renovacaoAutomatica], ["cancelada_no_fim", false]);
});
