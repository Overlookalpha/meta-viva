#!/usr/bin/env node
// Validador independente (SOMENTE LEITURA): compara o legado com o V2 já
// gravado, sem escrever nada. Pode ser rodado a qualquer momento, quantas
// vezes quiser — inclusive antes e depois da troca de leitura para o V2.
//
//   node src/cli-validar.mjs --projeto meta-viva --todos [--saida pasta]
//   node src/cli-validar.mjs --projeto meta-viva --uid <uid>
//
// Código de saída: 0 = todos ok/requer_revisao, 1 = alguma falha.

import { join } from "node:path";
import { validarUsuario } from "@metaviva/core";
import { lerArgumentos, conectarFirestore, sha256, novoIdExecucao, registrar } from "./util.mjs";
import { RepositorioFirestore, RepositorioArquivo } from "./repositorios.mjs";
import { GravadorDeRelatorio } from "./relatorio.mjs";

export async function principal(argv = process.argv.slice(2)) {
  const args = lerArgumentos(argv);
  if (!args.projeto) throw new Error("Informe --projeto <id>");
  if (!args.uid && !args.todos) throw new Error("Informe --uid <uid> ou --todos");
  const repo = args.arquivo ? await RepositorioArquivo.carregar(args.arquivo) : new RepositorioFirestore(conectarFirestore(args.projeto));
  const execucaoId = novoIdExecucao("val");
  const pasta = args.saida || join("relatorios", execucaoId);
  const relatorio = new GravadorDeRelatorio(pasta);
  const resumo = { execucaoId, modo: "validar", total: 0, porValidacao: {} };

  const uids = args.uid ? [String(args.uid)] : repo.uids();
  for await (const uid of uids) {
    const legado = await repo.lerLegado(uid);
    const estado = await repo.lerEstado(uid);
    let r;
    if (!legado) r = { uid, resultado: "pulado", motivo: "documento_legado_inexistente" };
    else if (!estado) r = { uid, resultado: "nao_migrado", motivo: "sem_estado_de_migracao" };
    else {
      const validacao = validarUsuario(legado.dados, await repo.lerV2(uid), { hash: sha256 });
      r = { uid, resultado: "validado", validacao, faseMigracao: estado.fase };
    }
    resumo.total++;
    const chave = r.validacao ? r.validacao.status : r.resultado;
    resumo.porValidacao[chave] = (resumo.porValidacao[chave] || 0) + 1;
    relatorio.registrarUsuario(r);
    registrar(`${uid}: ${chave}`);
  }
  relatorio.finalizar(resumo);
  registrar(`Relatório em ${pasta}`);
  return { resumo, pasta };
}

if (process.argv[1]?.endsWith("cli-validar.mjs")) {
  principal().then(
    ({ resumo }) => { process.exitCode = resumo.porValidacao.falha ? 1 : 0; },
    (e) => { registrar("ERRO: " + e.message); process.exitCode = 2; },
  );
}
