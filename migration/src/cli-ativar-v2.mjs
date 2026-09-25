#!/usr/bin/env node
// Ativa o V2 para UM usuário: cópia final + validação + marca "v2_ativo".
// Padrão: SIMULAR (não grava nada). Nunca aceita --todos.
//
//   Simular:
//     node src/cli-ativar-v2.mjs --projeto meta-viva --uid <uid>
//   Ativar (mesmas travas da migração: projeto confirmado, variável de
//   ambiente e backup verificado com menos de 24h):
//     METAVIVA_PERMITIR_GRAVACAO=sim node src/cli-ativar-v2.mjs --projeto meta-viva --uid <uid> \
//       --gravar --confirmar-projeto meta-viva --backup-manifesto <manifesto.json>
//
// Código de saída: 0 = ativado / já ativo / seria ativado; 1 = não ativado; 2 = erro.

import { lerArgumentos, conectarFirestore, sha256, novoIdExecucao, registrar, usandoEmulador } from "./util.mjs";
import { decidirModo, TravaDeSegurancaError } from "./seguranca.mjs";
import { RepositorioFirestore } from "./repositorios.mjs";
import { EscritorSeguro } from "./escritor-seguro.mjs";
import { ativarUsuarioV2 } from "./ativar-v2.mjs";

export async function principal(argv = process.argv.slice(2)) {
  const args = lerArgumentos(argv);
  if (!args.projeto) throw new TravaDeSegurancaError("Informe --projeto <id>");
  if (args.todos) throw new TravaDeSegurancaError("A ativação é feita um usuário por vez: use --uid <uid>.");
  if (!args.uid || args.uid === true) throw new TravaDeSegurancaError("Informe --uid <uid>");
  if (args.arquivo) throw new TravaDeSegurancaError("A ativação lê o legado ao vivo do Firestore, nunca de arquivo.");

  const modo = decidirModo(args);
  const db = conectarFirestore(args.projeto);
  const repo = new RepositorioFirestore(db);
  const escritor = new EscritorSeguro({ db: modo === "gravar" ? db : null, modo });
  const execucaoId = novoIdExecucao(modo === "gravar" ? "ativ" : "sim-ativ");

  registrar(`Ativação V2 ${execucaoId} — modo ${modo.toUpperCase()}${usandoEmulador() ? " (EMULADOR)" : ""} — projeto ${args.projeto} — uid ${args.uid}`);
  const r = await ativarUsuarioV2({ uid: String(args.uid), repo, escritor, hash: sha256, execucaoId });
  registrar(`${r.uid}: ${r.resultado}${r.motivo ? " (" + r.motivo + ")" : ""}`);
  process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  return r;
}

if (process.argv[1]?.endsWith("cli-ativar-v2.mjs")) {
  principal().then(
    (r) => { process.exitCode = ["ativado", "ja_ativo", "seria_ativado"].includes(r.resultado) ? 0 : 1; },
    (e) => { registrar("ERRO: " + e.message); process.exitCode = 2; },
  );
}
