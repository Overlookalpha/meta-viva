// Integração: webhook REAL (REST do Firestore) contra o EMULADOR.
// Rodar a partir de firebase/:  npm run test:webhook
import test from "node:test";
import assert from "node:assert/strict";
import { criarHandlerWebhook } from "../lib/webhook.mjs";
import { criarClienteFirestore } from "../lib/firestore-rest.mjs";
import { assinarParaTeste } from "../lib/stripe-assinatura.mjs";

const host = process.env.FIRESTORE_EMULATOR_HOST;
const PROJETO = "demo-metaviva";

test("webhook grava assinatura, mapa e legado (só os 2 campos) no emulador, sem apagar nada", { skip: !host && "precisa do emulador" }, async () => {
  const fs = criarClienteFirestore({ projectId: PROJETO, emuladorHost: host, obterToken: async () => "owner" });
  await fs.gravar([{ caminho: "usuarios/ana", campos: { nome: "Ana", saldo: 10.5, entradas: [{ valor: 10.5 }] } }]);
  const handler = criarHandlerWebhook({ segredos: () => ["whsec_x"], liveLiberado: () => false, firestore: () => fs });
  const agora = Math.floor(Date.now() / 1000);
  const enviar = async (ev) => {
    const corpo = JSON.stringify({ livemode: false, created: agora, ...ev });
    return handler(new Request("https://x/stripe-webhook", { method: "POST", body: corpo, headers: { "stripe-signature": assinarParaTeste(corpo, "whsec_x", agora) } }));
  };

  let r = await enviar({ id: "evt_c1", type: "checkout.session.completed", data: { object: { client_reference_id: "ana", customer: "cus_ana", subscription: "sub_1", mode: "subscription", payment_status: "paid" } } });
  assert.equal(r.status, 200);
  assert.equal((await fs.ler("assinaturas/ana")).ativa, true);
  assert.equal((await fs.ler("stripeClientes/cus_ana")).uid, "ana");
  const legado = await fs.ler("usuarios/ana");
  assert.deepEqual([legado.assinaturaAtiva, legado.stripeCustomerId, legado.nome, legado.saldo], [true, "cus_ana", "Ana", 10.5]);
  assert.deepEqual(legado.entradas, [{ valor: 10.5 }]);

  r = await enviar({ id: "evt_s1", type: "customer.subscription.deleted", data: { object: { id: "sub_1", customer: "cus_ana", status: "canceled" } } });
  assert.equal(r.status, 200);
  assert.equal((await fs.ler("assinaturas/ana")).ativa, false);
  assert.equal((await fs.ler("usuarios/ana")).assinaturaAtiva, false);
  assert.equal((await fs.ler("stripeEventos/evt_s1")).estado, "processado");
});
