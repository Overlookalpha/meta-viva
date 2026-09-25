// Ativação V2 por usuário — integração REAL no emulador (projeto demo-metaviva).
// Rodar a partir de firebase/:
//   firebase emulators:exec --project demo-metaviva --only firestore "cd ../migration && node --test test/ativacao.emulador.test.mjs"
import test from "node:test";
import assert from "node:assert/strict";
import { Timestamp } from "firebase-admin/firestore";
import { canonico } from "@metaviva/core";
import { conectarFirestore } from "../src/util.mjs";
import { principal as ativar } from "../src/cli-ativar-v2.mjs";
import { legadoLimpo, legadoComEsquisitices } from "./apoio.mjs";

const PROJETO = "demo-metaviva";
const comTs = (d) => ({ ...d, criadoEm: Timestamp.fromMillis(d.criadoEm.toMillis()) });
const gravar = (uid) => ["--projeto", PROJETO, "--uid", uid, "--gravar", "--confirmar-projeto", PROJETO];

test("migração → validação → ativação → v2_ativo; reexecutar é seguro; falha não ativa; outros usuários intocados", async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "só roda no emulador");
  const db = conectarFirestore(PROJETO);
  await db.doc("usuarios/alice").set(comTs(legadoLimpo()));
  await db.doc("usuarios/bia").set(comTs(legadoComEsquisitices())); // fração de centavo -> requer_revisao
  await db.doc("usuarios/carol").set(comTs(legadoLimpo()));
  const legado = async (uid) => { const s = await db.doc(`usuarios/${uid}`).get(); return { t: s.updateTime.toMillis(), c: canonico(s.data()) }; };
  const antes = { alice: await legado("alice"), bia: await legado("bia"), carol: await legado("carol") };

  // Simular não grava nada
  const sim = await ativar(["--projeto", PROJETO, "--uid", "alice"]);
  assert.equal(sim.resultado, "seria_ativado");
  assert.equal((await db.doc("migracaoV2/alice").get()).exists, false);
  assert.equal((await db.collection("usuarios/alice/movimentos").get()).size, 0);

  // Ativação real
  const r = await ativar(gravar("alice"));
  assert.equal(r.resultado, "ativado", JSON.stringify(r));
  assert.equal(r.validacao.status, "ok");
  const estado = (await db.doc("migracaoV2/alice").get()).data();
  assert.equal(estado.fase, "v2_ativo");
  assert.equal(estado.validacao, "ok");
  assert.ok(estado.ativadoEm && estado.ativacaoExecucaoId);
  const movimentos = await db.collection("usuarios/alice/movimentos").get();
  assert.ok(movimentos.size > 0);
  assert.deepEqual(await legado("alice"), antes.alice, "legado só lido");

  // Reexecutar: já ativo, nada é regravado
  const tempos = movimentos.docs.map((d) => d.updateTime.toMillis()).sort().join();
  const r2 = await ativar(gravar("alice"));
  assert.equal(r2.resultado, "ja_ativo");
  const depois = await db.collection("usuarios/alice/movimentos").get();
  assert.equal(depois.docs.map((d) => d.updateTime.toMillis()).sort().join(), tempos);

  // Validação que não é "ok": NÃO ativa
  const rb = await ativar(gravar("bia"));
  assert.equal(rb.resultado, "nao_ativado");
  assert.equal(rb.motivo, "validacao_requer_revisao");
  assert.notEqual((await db.doc("migracaoV2/bia").get()).data().fase, "v2_ativo");
  assert.deepEqual(await legado("bia"), antes.bia);

  // Outro usuário não é tocado
  assert.equal((await db.doc("migracaoV2/carol").get()).exists, false);
  assert.equal((await db.collection("usuarios/carol/movimentos").get()).size, 0);
  assert.deepEqual(await legado("carol"), antes.carol);

  // Proibido ativar vários de uma vez
  await assert.rejects(ativar(["--projeto", PROJETO, "--todos", "--gravar", "--confirmar-projeto", PROJETO]), /um usuário por vez/);
});
