#!/usr/bin/env node
// Backup LÓGICO do Firestore (SOMENTE LEITURA no banco de origem).
//
//   exportar:  node src/cli-backup.mjs exportar --projeto meta-viva [--saida backups]
//   verificar: node src/cli-backup.mjs verificar --manifesto backups/<pasta>/manifesto.json
//              [--carregar-no-emulador]   (restaura no EMULADOR e confere documento a documento)
//
// Gera documentos.ndjson (1 documento por linha, com subcoleções, createTime e
// updateTime) + manifesto.json (contagens + sha256). É complementar ao export
// gerenciado do Google (docs/v2/BACKUP.md), não substituto.

import { createWriteStream, createReadStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { dirname, join, basename } from "node:path";
import { once } from "node:events";
import { canonico } from "@metaviva/core";
import { lerArgumentos, conectarFirestore, registrar, usandoEmulador } from "./util.mjs";
import { paraJSON, deJSON } from "./json-firestore.mjs";

async function* percorrer(colecoes) {
  for (const col of colecoes) {
    const idsLidos = new Set();
    let ultimo = null;
    for (;;) {
      let q = col.orderBy("__name__").limit(300);
      if (ultimo) q = q.startAfter(ultimo);
      const snap = await q.get();
      if (snap.empty) break;
      for (const d of snap.docs) {
        idsLidos.add(d.id);
        yield d;
        yield* percorrer(await d.ref.listCollections());
      }
      ultimo = snap.docs[snap.docs.length - 1];
      if (snap.size < 300) break;
    }
    // documentos "fantasmas" (só existem como pai de subcoleção)
    const refs = await col.listDocuments();
    for (const ref of refs) {
      if (!idsLidos.has(ref.id)) yield* percorrer(await ref.listCollections());
    }
  }
}

export async function exportar({ projeto, saida = "backups" }) {
  const db = conectarFirestore(projeto);
  const inicio = new Date();
  const pasta = join(saida, `${projeto}-${inicio.toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(pasta, { recursive: true });
  const arquivo = join(pasta, "documentos.ndjson");
  const saidaStream = createWriteStream(arquivo, { encoding: "utf8" });
  const hash = createHash("sha256");
  const contagemPorColecao = {};
  let total = 0;
  const vistos = new Set();
  for await (const d of percorrer(await db.listCollections())) {
    if (vistos.has(d.ref.path)) continue;
    vistos.add(d.ref.path);
    const linha = JSON.stringify({
      caminho: d.ref.path,
      criadoEm: d.createTime.toDate().toISOString(),
      atualizadoEm: d.updateTime.toDate().toISOString(),
      dados: paraJSON(d.data()),
    }) + "\n";
    hash.update(linha, "utf8");
    if (!saidaStream.write(linha)) await once(saidaStream, "drain");
    const colecao = d.ref.parent.path.replace(/\/[^/]+\//g, "/*/");
    contagemPorColecao[colecao] = (contagemPorColecao[colecao] || 0) + 1;
    total++;
    if (total % 500 === 0) registrar(`${total} documentos exportados...`);
  }
  saidaStream.end();
  await once(saidaStream, "finish");
  const manifesto = {
    formato: "metaviva-backup-logico-v1",
    projeto,
    emulador: usandoEmulador(),
    iniciadoEm: inicio.toISOString(),
    concluidoEm: new Date().toISOString(),
    arquivo: basename(arquivo),
    sha256: hash.digest("hex"),
    documentos: total,
    contagemPorColecao,
    verificacao: null,
  };
  const caminhoManifesto = join(pasta, "manifesto.json");
  writeFileSync(caminhoManifesto, JSON.stringify(manifesto, null, 2));
  registrar(`Backup concluído: ${total} documentos em ${pasta}`);
  return { pasta, manifesto, caminhoManifesto };
}

export async function verificar({ manifesto: caminhoManifesto, carregarNoEmulador = false }) {
  const manifesto = JSON.parse(readFileSync(caminhoManifesto, "utf8"));
  const arquivo = join(dirname(caminhoManifesto), manifesto.arquivo);
  const hash = createHash("sha256");
  const problemas = [];
  const documentos = [];
  const linhas = createInterface({ input: createReadStream(arquivo, "utf8"), crlfDelay: Infinity });
  for await (const linha of linhas) {
    if (!linha) continue;
    hash.update(linha + "\n", "utf8");
    try {
      const reg = JSON.parse(linha);
      if (!reg.caminho || reg.caminho.split("/").length % 2 !== 0) problemas.push("caminho inválido: " + reg.caminho);
      documentos.push(reg);
    } catch (e) {
      problemas.push("linha ilegível: " + e.message);
    }
  }
  const sha = hash.digest("hex");
  if (sha !== manifesto.sha256) problemas.push(`sha256 não confere (${sha} != ${manifesto.sha256})`);
  if (documentos.length !== manifesto.documentos) problemas.push(`contagem não confere (${documentos.length} != ${manifesto.documentos})`);

  let restauracao = null;
  if (carregarNoEmulador) {
    if (!usandoEmulador()) throw new Error("--carregar-no-emulador só funciona com FIRESTORE_EMULATOR_HOST definido (nunca em produção).");
    const db = conectarFirestore(manifesto.projeto.startsWith("demo-") ? manifesto.projeto : "demo-restauracao");
    for (let i = 0; i < documentos.length; i += 400) {
      const lote = db.batch();
      for (const reg of documentos.slice(i, i + 400)) lote.set(db.doc(reg.caminho), deJSON(reg.dados, db));
      await lote.commit();
    }
    let diferentes = 0;
    for (const reg of documentos) {
      const snap = await db.doc(reg.caminho).get();
      if (!snap.exists || canonico(snap.data()) !== canonico(deJSON(reg.dados, db))) diferentes++;
    }
    if (diferentes) problemas.push(`${diferentes} documento(s) diferentes após restaurar no emulador`);
    restauracao = { documentos: documentos.length, diferentes };
  }

  manifesto.verificacao = {
    status: problemas.length ? "falha" : "ok",
    verificadoEm: new Date().toISOString(),
    problemas,
    restauracaoNoEmulador: restauracao,
  };
  writeFileSync(caminhoManifesto, JSON.stringify(manifesto, null, 2));
  registrar(`Verificação: ${manifesto.verificacao.status}${problemas.length ? " — " + problemas.join("; ") : ""}`);
  return manifesto.verificacao;
}

if (process.argv[1]?.endsWith("cli-backup.mjs")) {
  const [comando, ...resto] = process.argv.slice(2);
  const args = lerArgumentos(resto);
  const tarefa = comando === "exportar" ? exportar({ projeto: args.projeto, saida: args.saida })
    : comando === "verificar" ? verificar({ manifesto: args.manifesto, carregarNoEmulador: Boolean(args["carregar-no-emulador"]) })
    : Promise.reject(new Error("Use: exportar --projeto <id> | verificar --manifesto <arquivo>"));
  tarefa.then(
    (r) => { process.exitCode = r && r.status === "falha" ? 1 : 0; },
    (e) => { registrar("ERRO: " + e.message); process.exitCode = 2; },
  );
}
