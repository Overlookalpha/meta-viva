#!/usr/bin/env node
// Migração legado -> V2 (COPY-ONLY). Padrão: SIMULAR (não grava nada).
//
// Simular a partir de um backup (não toca em banco nenhum):
//   node src/cli-migrar.mjs --projeto meta-viva --arquivo backups/.../documentos.ndjson --todos
// Simular lendo o Firestore (só leitura):
//   node src/cli-migrar.mjs --projeto meta-viva --uid <uid>
// Gravar (só depois de autorização explícita + backup verificado):
//   METAVIVA_PERMITIR_GRAVACAO=sim node src/cli-migrar.mjs --projeto meta-viva --todos \
//     --gravar --confirmar-projeto meta-viva --backup-manifesto backups/.../manifesto.json
//
// Opções: --uid <uid> | --todos [--apos <uid>] [--limite N] [--forcar] [--saida <pasta>]

import { join } from "node:path";
import { lerArgumentos, conectarFirestore, sha256, novoIdExecucao, registrar, usandoEmulador } from "./util.mjs";
import { decidirModo, TravaDeSegurancaError } from "./seguranca.mjs";
import { RepositorioFirestore, RepositorioArquivo } from "./repositorios.mjs";
import { EscritorSeguro } from "./escritor-seguro.mjs";
import { executarMigracao } from "./migrar.mjs";
import { GravadorDeRelatorio } from "./relatorio.mjs";

export async function principal(argv = process.argv.slice(2)) {
  const args = lerArgumentos(argv);
  if (!args.projeto) throw new TravaDeSegurancaError("Informe --projeto <id>");
  if (!args.uid && !args.todos) throw new TravaDeSegurancaError("Informe --uid <uid> ou --todos");

  const modo = decidirModo(args);
  if (modo === "gravar" && args.arquivo) {
    throw new TravaDeSegurancaError("Gravação exige ler o legado AO VIVO do Firestore, não de arquivo.");
  }

  const repo = args.arquivo ? await RepositorioArquivo.carregar(args.arquivo) : new RepositorioFirestore(conectarFirestore(args.projeto));
  const escritor = new EscritorSeguro({ db: modo === "gravar" ? conectarFirestore(args.projeto) : null, modo });
  const execucaoId = novoIdExecucao(modo === "gravar" ? "mig" : "sim");
  const pasta = args.saida || join("relatorios", execucaoId);
  const relatorio = new GravadorDeRelatorio(pasta);

  registrar(`Execução ${execucaoId} — modo ${modo.toUpperCase()} — fonte ${repo.tipo}${usandoEmulador() ? " (EMULADOR)" : ""} — projeto ${args.projeto}`);
  const limite = args.limite ? Number(args.limite) : Infinity;

  async function* uids() {
    if (args.uid) { yield String(args.uid); return; }
    let n = 0;
    for await (const uid of repo.uids({ apos: args.apos || null })) {
      if (n++ >= limite) return;
      yield uid;
    }
  }

  const inicio = new Date();
  if (modo === "gravar") {
    await escritor.gravar([{ op: "set", caminho: `migracaoV2Execucoes/${execucaoId}`, dados: { inicio, projeto: args.projeto, estado: "em_andamento" } }]);
  }
  const resumo = await executarMigracao({
    uids: uids(), repo, escritor, hash: sha256, execucaoId, forcar: Boolean(args.forcar),
    aoConcluirUsuario: (r) => {
      relatorio.registrarUsuario(r);
      registrar(`${r.uid}: ${r.resultado}${r.motivo ? " (" + r.motivo + ")" : ""}${r.validacao ? " — validação " + r.validacao.status : ""}`);
    },
  });
  resumo.inicio = inicio.toISOString();
  resumo.fim = new Date().toISOString();
  resumo.escritasRegistradas = escritor.registro.length;
  if (modo === "gravar") {
    await escritor.gravar([{ op: "set", caminho: `migracaoV2Execucoes/${execucaoId}`, dados: { ...resumo, estado: "concluida" } }]);
  }
  relatorio.finalizar(resumo);
  registrar(`Concluído. Relatório em ${pasta}`);
  return { resumo, pasta };
}

if (process.argv[1]?.endsWith("cli-migrar.mjs")) {
  principal().then(
    ({ resumo }) => { process.exitCode = resumo.porValidacao.falha || resumo.porResultado.falha ? 1 : 0; },
    (e) => { registrar("ERRO: " + e.message); process.exitCode = 2; },
  );
}
