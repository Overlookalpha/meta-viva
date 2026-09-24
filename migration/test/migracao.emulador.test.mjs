// Integração REAL no emulador do Firestore (projeto demo-metaviva).
// Rodar a partir de firebase/:  npm run test:migracao
// Recusa rodar se não estiver apontando para o emulador.
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { Timestamp } from "firebase-admin/firestore";
import { canonico } from "@metaviva/core";
import { conectarFirestore } from "../src/util.mjs";
import { exportar, verificar } from "../src/cli-backup.mjs";
import { principal as migrar } from "../src/cli-migrar.mjs";
import { principal as validar } from "../src/cli-validar.mjs";
import { principal as inventario } from "../src/cli-inventario.mjs";
import { legadoLimpo, legadoComEsquisitices } from "./apoio.mjs";

const PROJETO = "demo-metaviva";
let db;
const tmp = mkdtempSync(join(tmpdir(), "mv-emu-"));
const legados = {};

function comTimestampReal(d) {
  return { ...d, criadoEm: Timestamp.fromMillis(d.criadoEm.toMillis()) };
}

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, "este teste só roda no emulador");
  db = conectarFirestore(PROJETO);
  const usuarios = { alice: comTimestampReal(legadoLimpo()), bia: comTimestampReal(legadoComEsquisitices()), novo: { nome: "Novo", email: "n@example.test", criadoEm: Timestamp.now() } };
  for (const [uid, dados] of Object.entries(usuarios)) {
    await db.doc(`usuarios/${uid}`).set(dados);
    const snap = await db.doc(`usuarios/${uid}`).get();
    legados[uid] = { canon: canonico(snap.data()), updateTime: snap.updateTime.toMillis() };
  }
  await db.doc("sistema/telegram_bot").set({ offset: 42 });
});

async function legadoIntacto() {
  for (const [uid, l] of Object.entries(legados)) {
    const snap = await db.doc(`usuarios/${uid}`).get();
    assert.equal(snap.updateTime.toMillis(), l.updateTime, `updateTime de usuarios/${uid} mudou`);
    assert.equal(canonico(snap.data()), l.canon, `conteúdo de usuarios/${uid} mudou`);
  }
}

test("fluxo completo: backup -> verificação -> simular -> gravar x2 -> validar", async () => {
  // 1. backup lógico + verificação com restauração num projeto separado do emulador
  const { caminhoManifesto, manifesto } = await exportar({ projeto: PROJETO, saida: tmp });
  assert.equal(manifesto.documentos, 4);
  const verif = await verificar({ manifesto: caminhoManifesto, carregarNoEmulador: true });
  assert.equal(verif.status, "ok", JSON.stringify(verif.problemas));
  assert.equal(verif.restauracaoNoEmulador.diferentes, 0);

  // 2. inventário e simulação a partir do ARQUIVO de backup (zero acesso ao banco)
  const inv = await inventario(["--arquivo", join(tmp, manifesto && caminhoManifesto.split(/[\\/]/).at(-2), "documentos.ndjson"), "--saida", join(tmp, "inv")]);
  assert.equal(inv.resumo.usuarios, 3);
  assert.equal(inv.resumo.totalAnexosSupabase, 2);

  const sim = await migrar(["--projeto", PROJETO, "--todos", "--saida", join(tmp, "sim")]);
  assert.equal(sim.resumo.modo, "simular");
  assert.equal((await db.collection("usuarios/alice/movimentos").get()).size, 0, "simular não grava");
  await legadoIntacto();

  // 3. gravar (no emulador basta confirmar o projeto)
  const g1 = await migrar(["--projeto", PROJETO, "--todos", "--gravar", "--confirmar-projeto", PROJETO, "--saida", join(tmp, "g1")]);
  assert.deepEqual(g1.resumo.porValidacao, { ok: 2, requer_revisao: 1 });
  await legadoIntacto();
  const movAlice = (await db.collection("usuarios/alice/movimentos").get()).size;
  assert.ok(movAlice > 0);
  assert.equal((await db.doc("migracaoV2/alice").get()).data().validacao, "ok");

  // 4. segunda execução: reinicia de onde parou (pula quem já está ok)
  const g2 = await migrar(["--projeto", PROJETO, "--todos", "--gravar", "--confirmar-projeto", PROJETO, "--saida", join(tmp, "g2")]);
  assert.equal(g2.resumo.porResultado.pulado, 2);
  assert.equal((await db.collection("usuarios/alice/movimentos").get()).size, movAlice, "sem duplicar");
  await legadoIntacto();

  // 5. validador independente (somente leitura)
  const v = await validar(["--projeto", PROJETO, "--todos", "--saida", join(tmp, "v")]);
  assert.equal(v.resumo.porValidacao.falha, undefined);
  assert.equal((await db.doc("sistema/telegram_bot").get()).data().offset, 42, "coleções fora da migração intactas");
});

test("usuário continua usando o app antigo: validação acusa, nova cópia acompanha", async () => {
  await db.doc("usuarios/alice").update({ saldo: 999.99 });
  const v = await validar(["--projeto", PROJETO, "--uid", "alice", "--saida", join(tmp, "v2")]);
  assert.equal(v.resumo.porValidacao.falha, 1, "divergência detectada: saldo mudou no legado");
  const snapAntes = await db.doc("usuarios/alice").get();
  const g = await migrar(["--projeto", PROJETO, "--uid", "alice", "--gravar", "--confirmar-projeto", PROJETO, "--saida", join(tmp, "g3")]);
  assert.deepEqual(g.resumo.porValidacao, { ok: 1 });
  const snapDepois = await db.doc("usuarios/alice").get();
  assert.equal(snapDepois.updateTime.toMillis(), snapAntes.updateTime.toMillis(), "o legado continua só sendo lido");
});
