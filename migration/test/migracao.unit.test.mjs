import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Timestamp, GeoPoint } from "firebase-admin/firestore";
import { canonico } from "@metaviva/core";
import { EscritorSeguro, caminhoPermitido, EscritaProibidaError } from "../src/escritor-seguro.mjs";
import { migrarUsuario, executarMigracao } from "../src/migrar.mjs";
import { decidirModo, TravaDeSegurancaError } from "../src/seguranca.mjs";
import { paraJSON, deJSON } from "../src/json-firestore.mjs";
import { inventariarUsuario } from "../src/cli-inventario.mjs";
import { recuperarAnexos, destinoFirebase } from "../src/cli-recuperar-anexos.mjs";
import { sha256 } from "../src/util.mjs";
import { BancoFalso, RepositorioFalso, legadoLimpo, legadoComEsquisitices } from "./apoio.mjs";

function cenario(usuarios = { alice: legadoLimpo(), bia: legadoComEsquisitices() }) {
  const banco = new BancoFalso(Object.fromEntries(Object.entries(usuarios).map(([uid, d]) => [`usuarios/${uid}`, d])));
  return { banco, repo: new RepositorioFalso(banco) };
}
const rodar = (banco, repo, uid, extra = {}) => migrarUsuario({
  uid, repo, escritor: new EscritorSeguro({ db: banco, modo: "gravar" }), hash: sha256,
  agora: new Date("2026-09-24T12:00:00Z"), execucaoId: "exec-teste", ...extra,
});
const caminhosV2 = (banco, uid) => [...banco.docs.keys()].filter((c) => c.startsWith(`usuarios/${uid}/`)).sort();

test("EscritorSeguro: só grava na área V2, nunca no legado, e não tem como apagar", async () => {
  assert.equal(caminhoPermitido("usuarios/alice"), false);
  assert.equal(caminhoPermitido("usuarios/alice/movimentos/x"), true);
  assert.equal(caminhoPermitido("usuarios/alice/config/perfil"), true);
  assert.equal(caminhoPermitido("usuarios/alice/config/outro"), false);
  assert.equal(caminhoPermitido("usuarios/alice/avisosTelegram/x"), false);
  assert.equal(caminhoPermitido("assinaturas/alice"), false);
  assert.equal(caminhoPermitido("migracaoV2/alice"), true);
  assert.equal(caminhoPermitido("usuarios/alice/movimentos/x/sub/y"), false);
  assert.equal(caminhoPermitido("/usuarios/alice/movimentos/x"), false);

  const banco = new BancoFalso({ "usuarios/alice": { saldo: 1 } });
  const e = new EscritorSeguro({ db: banco, modo: "gravar" });
  await assert.rejects(
    e.gravar([{ op: "set", caminho: "usuarios/alice/movimentos/ok", dados: {} }, { op: "set", caminho: "usuarios/alice", dados: { saldo: 0 } }]),
    EscritaProibidaError,
  );
  assert.equal(banco.escritas, 0, "lote com um caminho proibido não grava NADA");
  await assert.rejects(e.gravar([{ op: "delete", caminho: "usuarios/alice/movimentos/x" }]), EscritaProibidaError);
  assert.equal(typeof e.apagar, "undefined");
  assert.equal(typeof e.delete, "undefined");
});

test("modo simular não grava nada, mas valida o resultado previsto", async () => {
  const { banco, repo } = cenario();
  const r = await migrarUsuario({ uid: "alice", repo, escritor: new EscritorSeguro({ modo: "simular" }), hash: sha256, agora: new Date(), execucaoId: "sim" });
  assert.equal(r.resultado, "simulado");
  assert.equal(r.validacao.status, "ok");
  assert.equal(banco.escritas, 0);
  assert.deepEqual(caminhosV2(banco, "alice"), []);
});

test("gravar: legado intocado, validação ok, e rodar de novo não duplica", async () => {
  const { banco, repo } = cenario();
  const antes = canonico(banco.docs.get("usuarios/alice"));
  const r1 = await rodar(banco, repo, "alice");
  assert.equal(r1.resultado, "migrado");
  assert.equal(r1.validacao.status, "ok", JSON.stringify(r1.validacao.divergencias));
  assert.equal(canonico(banco.docs.get("usuarios/alice")), antes, "documento legado (e versão) inalterados");
  const docs1 = caminhosV2(banco, "alice");

  const r2 = await rodar(banco, repo, "alice");
  assert.deepEqual([r2.resultado, r2.motivo], ["pulado", "ja_migrado_sem_mudancas"]);

  const r3 = await rodar(banco, repo, "alice", { forcar: true });
  assert.equal(r3.validacao.status, "ok");
  assert.deepEqual(caminhosV2(banco, "alice"), docs1, "forçar regrava os mesmos documentos, sem duplicar");
  assert.equal(canonico(banco.docs.get("usuarios/alice")), antes);
});

test("usuário com fração de centavo fica requer_revisao e NÃO é pulado depois", async () => {
  const { banco, repo } = cenario();
  const r1 = await rodar(banco, repo, "bia");
  assert.equal(r1.validacao.status, "requer_revisao");
  assert.equal(banco.docs.get("migracaoV2/bia").dados.validacao, "requer_revisao");
  const r2 = await rodar(banco, repo, "bia");
  assert.equal(r2.resultado, "migrado", "só 'ok' é considerado concluído");
});

test("legado mudou depois da cópia: nova execução acompanha, sem apagar nada do V2", async () => {
  const { banco, repo } = cenario();
  await rodar(banco, repo, "alice");
  const contaAntiga = caminhosV2(banco, "alice").find((c) => c.includes("/contas/"));
  // usuário pagou a conta no app ANTIGO (que remove do array) e lançou uma entrada
  banco.alterarLegado("alice", (d) => {
    d.contas = [];
    d.entradas.push({ cliente: "Novo", valor: 12.34, data: "25/09/2026", hora: "10:00:00", mes: 9, ano: 2026 });
    d.saldo += 12.34;
  });
  const r = await rodar(banco, repo, "alice");
  assert.equal(r.validacao.status, "ok", JSON.stringify(r.validacao.divergencias));
  assert.equal(r.orfaosMarcados, 1);
  const orfao = banco.docs.get(contaAntiga);
  assert.ok(orfao, "a conta antiga continua existindo no V2");
  assert.equal(orfao.dados.sincronizacao.presenteNoLegado, false);
  assert.equal(orfao.dados.legado.nome, "Internet");
});

test("nunca sobrescreve documento V2 criado pelo app (conflito = falha, nada gravado)", async () => {
  const { banco, repo } = cenario();
  const simulado = await migrarUsuario({ uid: "alice", repo, escritor: new EscritorSeguro({ modo: "simular" }), hash: sha256, agora: new Date(), execucaoId: "s" });
  assert.ok(simulado);
  banco.docs.set("usuarios/alice/config/perfil", { dados: { origem: { tipo: "app_web" }, rendaBaseCentavos: 999 }, versao: 1 });
  const r = await rodar(banco, repo, "alice");
  assert.deepEqual([r.resultado, r.motivo], ["falha", "conflito_com_dados_v2_nao_migrados"]);
  assert.equal(banco.docs.get("usuarios/alice/config/perfil").dados.rendaBaseCentavos, 999);
  assert.deepEqual(caminhosV2(banco, "alice"), ["usuarios/alice/config/perfil"]);
});

test("usuário que já usa o V2 nunca é tocado", async () => {
  const { banco, repo } = cenario();
  banco.docs.set("migracaoV2/alice", { dados: { fase: "v2_ativo" }, versao: 1 });
  const r = await rodar(banco, repo, "alice", { forcar: true });
  assert.deepEqual([r.resultado, r.motivo], ["pulado", "usuario_ja_usa_v2"]);
  assert.equal(banco.escritas, 0);
});

test("legado inválido: falha de conversão, nenhum documento V2 gravado", async () => {
  const ruim = legadoLimpo();
  ruim.saidas = { nao: "é lista" };
  const { banco, repo } = cenario({ carlos: ruim });
  const r = await rodar(banco, repo, "carlos");
  assert.equal(r.resultado, "falha");
  assert.deepEqual(caminhosV2(banco, "carlos"), []);
  assert.equal(banco.docs.get("migracaoV2/carlos").dados.fase, "falha_conversao");
});

test("uma exceção em um usuário não interrompe os outros", async () => {
  const { banco, repo } = cenario();
  const repoComDefeito = Object.create(repo);
  repoComDefeito.lerLegado = async (uid) => { if (uid === "alice") throw new Error("falha de rede simulada"); return repo.lerLegado(uid); };
  const relatorios = [];
  const resumo = await executarMigracao({
    uids: repo.uids(), repo: repoComDefeito, escritor: new EscritorSeguro({ db: banco, modo: "gravar" }), hash: sha256,
    execucaoId: "x", aoConcluirUsuario: (r) => relatorios.push(r),
  });
  assert.equal(resumo.total, 2);
  assert.equal(relatorios.find((r) => r.uid === "alice").motivo, "excecao");
  assert.equal(relatorios.find((r) => r.uid === "bia").resultado, "migrado");
});

test("travas de segurança para gravar", () => {
  const pasta = mkdtempSync(join(tmpdir(), "mv-"));
  const manifesto = (m) => { const p = join(pasta, Math.random() + ".json"); writeFileSync(p, JSON.stringify(m)); return p; };
  const agoraMs = Date.parse("2026-09-24T12:00:00Z");
  const real = { env: {}, emulador: false, agoraMs };
  const ok = { projeto: "meta-viva", concluidoEm: "2026-09-24T10:00:00Z", verificacao: { status: "ok" } };

  assert.equal(decidirModo({ projeto: "meta-viva" }, real), "simular");
  assert.throws(() => decidirModo({ projeto: "meta-viva", gravar: true }, real), TravaDeSegurancaError);
  assert.throws(() => decidirModo({ projeto: "meta-viva", gravar: true, "confirmar-projeto": "outro" }, real), TravaDeSegurancaError);
  const base = { projeto: "meta-viva", gravar: true, "confirmar-projeto": "meta-viva" };
  assert.throws(() => decidirModo({ ...base, "backup-manifesto": manifesto(ok) }, real), /METAVIVA_PERMITIR_GRAVACAO/);
  const comEnv = { ...real, env: { METAVIVA_PERMITIR_GRAVACAO: "sim" } };
  assert.throws(() => decidirModo(base, comEnv), /backup-manifesto/);
  assert.throws(() => decidirModo({ ...base, "backup-manifesto": manifesto({ ...ok, verificacao: null }) }, comEnv), /verificado/);
  assert.throws(() => decidirModo({ ...base, "backup-manifesto": manifesto({ ...ok, projeto: "outro" }) }, comEnv), /outro projeto/);
  assert.throws(() => decidirModo({ ...base, "backup-manifesto": manifesto({ ...ok, concluidoEm: "2026-09-20T00:00:00Z" }) }, comEnv), /máximo/);
  assert.equal(decidirModo({ ...base, "backup-manifesto": manifesto(ok) }, comEnv), "gravar");
  assert.equal(decidirModo(base, { env: {}, emulador: true, agoraMs }), "gravar", "no emulador basta confirmar o projeto");
});

test("backup: serialização JSON preserva tipos do Firestore", () => {
  const original = {
    t: new Timestamp(1790000000, 123456000), g: new GeoPoint(38.7, -9.1), b: Buffer.from([1, 2, 3]),
    n: [1, 1.5, -0, NaN, Infinity], s: "texto", nulo: null, mapa: { $tipo: "colisão", x: [{ y: true }] },
  };
  const volta = deJSON(JSON.parse(JSON.stringify(paraJSON(original))));
  assert.equal(volta.t.isEqual(original.t), true);
  assert.equal(volta.g.isEqual(original.g), true);
  assert.deepEqual([...volta.b], [1, 2, 3]);
  assert.ok(Object.is(volta.n[2], -0) && Number.isNaN(volta.n[3]) && volta.n[4] === Infinity);
  assert.deepEqual(volta.mapa, original.mapa);
});

test("inventário detecta assinatura suspeita e anexos presos no Supabase", () => {
  const d = legadoLimpo();
  d.assinaturaAtiva = true;
  const inv = inventariarUsuario("alice", d);
  assert.ok(inv.alertas.includes("assinatura_ativa_sem_cliente_stripe"));
  assert.equal(inv.anexosSupabase.length, 1);
  assert.equal(inv.anexosSupabase[0].caminho, "uid-teste/1_fatura.pdf");
});

test("recuperação de anexos: simula, copia sem sobrescrever, ignora caminho de outro dono", async () => {
  const usuarios = [{ uid: "alice", anexosSupabase: [{ caminho: "alice/1_a.pdf" }, { caminho: "bob/2_b.pdf" }] }];
  const chamadas = [];
  const fetchFalso = async (url) => {
    chamadas.push(url);
    return { ok: true, status: 200, headers: { get: () => "application/pdf" }, arrayBuffer: async () => new TextEncoder().encode("%PDF").buffer };
  };
  const sim = await recuperarAnexos({ usuarios, supabaseUrl: "https://x.supabase.co", chaveServico: "k", fetch: fetchFalso, escritor: new EscritorSeguro({ modo: "simular" }) });
  assert.deepEqual(sim.map((r) => r.estado), ["disponivel_no_supabase", "caminho_inesperado"]);
  assert.ok(chamadas.every((u) => u.includes("/object/info/")), "simular só consulta");

  const salvos = new Map();
  const bucket = { file: (c) => ({ exists: async () => [salvos.has(c)], save: async (buf, opts) => { assert.equal(opts.preconditionOpts.ifGenerationMatch, 0); salvos.set(c, buf); } }) };
  const banco = new BancoFalso();
  const escritor = new EscritorSeguro({ db: banco, modo: "gravar" });
  const r1 = await recuperarAnexos({ usuarios, supabaseUrl: "https://x.supabase.co", chaveServico: "k", fetch: fetchFalso, bucket, escritor });
  assert.deepEqual(r1.map((r) => r.estado), ["copiado", "caminho_inesperado"]);
  assert.ok(salvos.has(destinoFirebase("alice", "alice/1_a.pdf")));
  const r2 = await recuperarAnexos({ usuarios, supabaseUrl: "https://x.supabase.co", chaveServico: "k", fetch: fetchFalso, bucket, escritor });
  assert.equal(r2[0].estado, "ja_copiado");
  assert.ok([...banco.docs.keys()].every((c) => c.startsWith("migracaoAnexos/")));
});
