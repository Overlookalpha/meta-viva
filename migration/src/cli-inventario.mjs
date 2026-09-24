#!/usr/bin/env node
// Inventário SOMENTE LEITURA do legado — para decidir antes de migrar.
//
//   node src/cli-inventario.mjs --projeto meta-viva [--arquivo backups/.../documentos.ndjson] [--saida pasta]
//
// Para cada usuário: tamanho estimado do documento (limite do Firestore: 1 MiB),
// quantidade de itens, anexos presos no Supabase antigo, e sinais de
// assinatura suspeita (assinaturaAtiva = true sem stripeCustomerId, que só o
// webhook grava — indício de alteração feita pelo próprio navegador).

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CAMPOS_LISTA_LEGADO } from "@metaviva/core";
import { lerArgumentos, conectarFirestore, novoIdExecucao, registrar } from "./util.mjs";
import { RepositorioFirestore, RepositorioArquivo } from "./repositorios.mjs";
import { paraJSON } from "./json-firestore.mjs";

const LIMITE_DOC = 1_048_576;

export function inventariarUsuario(uid, dados) {
  const tamanho = Buffer.byteLength(JSON.stringify(paraJSON(dados)), "utf8");
  const anexosSupabase = (Array.isArray(dados.contas) ? dados.contas : [])
    .filter((c) => c && c.anexo && c.anexo.provedor === "supabase")
    .map((c) => ({ conta: c.nome ?? null, caminho: c.anexo.caminho ?? null, nome: c.anexo.nome ?? null, tamanho: c.anexo.tamanho ?? null }));
  const alertas = [];
  if (dados.assinaturaAtiva === true && !dados.stripeCustomerId) alertas.push("assinatura_ativa_sem_cliente_stripe");
  if (!dados.criadoEm) alertas.push("sem_criadoEm");
  if (tamanho > LIMITE_DOC * 0.7) alertas.push("documento_acima_de_70pct_do_limite");
  if (typeof dados.foto === "string" && dados.foto.length > 100_000) alertas.push("foto_base64_grande");
  if (typeof dados.fundoPersonalizado === "string" && dados.fundoPersonalizado.length > 100_000) alertas.push("fundo_base64_grande");
  return {
    uid,
    tamanhoBytes: tamanho,
    percentualDoLimite: Math.round((tamanho / LIMITE_DOC) * 1000) / 10,
    itens: Object.fromEntries(CAMPOS_LISTA_LEGADO.map((c) => [c, Array.isArray(dados[c]) ? dados[c].length : 0])),
    anexosSupabase,
    telegramConectado: Boolean(dados.telegramChatId),
    assinaturaAtiva: dados.assinaturaAtiva === true,
    temStripeCustomerId: Boolean(dados.stripeCustomerId),
    alertas,
  };
}

export async function principal(argv = process.argv.slice(2)) {
  const args = lerArgumentos(argv);
  if (!args.projeto && !args.arquivo) throw new Error("Informe --projeto <id> ou --arquivo <backup>");
  const repo = args.arquivo ? await RepositorioArquivo.carregar(args.arquivo) : new RepositorioFirestore(conectarFirestore(args.projeto));
  const usuarios = [];
  for await (const uid of repo.uids()) {
    const l = await repo.lerLegado(uid);
    if (l) usuarios.push(inventariarUsuario(uid, l.dados));
  }
  const resumo = {
    geradoEm: new Date().toISOString(),
    usuarios: usuarios.length,
    comAnexosSupabase: usuarios.filter((u) => u.anexosSupabase.length).length,
    totalAnexosSupabase: usuarios.reduce((a, u) => a + u.anexosSupabase.length, 0),
    assinaturasSuspeitas: usuarios.filter((u) => u.alertas.includes("assinatura_ativa_sem_cliente_stripe")).map((u) => u.uid),
    maiorDocumentoBytes: Math.max(0, ...usuarios.map((u) => u.tamanhoBytes)),
    acimaDe70pctDoLimite: usuarios.filter((u) => u.alertas.includes("documento_acima_de_70pct_do_limite")).map((u) => u.uid),
    comTelegram: usuarios.filter((u) => u.telegramConectado).length,
  };
  const pasta = args.saida || join("relatorios", novoIdExecucao("inv"));
  mkdirSync(pasta, { recursive: true });
  writeFileSync(join(pasta, "inventario.json"), JSON.stringify({ resumo, usuarios }, null, 2));
  registrar(`Inventário de ${usuarios.length} usuário(s) em ${pasta}`);
  return { resumo, usuarios, pasta };
}

if (process.argv[1]?.endsWith("cli-inventario.mjs")) {
  principal().catch((e) => { registrar("ERRO: " + e.message); process.exitCode = 2; });
}
