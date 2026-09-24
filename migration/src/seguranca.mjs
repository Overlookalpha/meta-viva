// Travas para qualquer comando que grave no banco.
//
// Para gravar em um projeto REAL (não emulador) é obrigatório TUDO:
//   1. --gravar
//   2. variável de ambiente METAVIVA_PERMITIR_GRAVACAO=sim
//   3. --confirmar-projeto <mesmo id de --projeto>
//   4. --backup-manifesto <manifesto.json> de um backup VERIFICADO desse
//      projeto, feito há no máximo --backup-idade-max-horas (padrão 24)
// Sem isso, o comando roda em modo "simular" (só leitura) ou se recusa.

import { readFileSync } from "node:fs";

export class TravaDeSegurancaError extends Error {}

export function decidirModo(args, { env = process.env, emulador = Boolean(env.FIRESTORE_EMULATOR_HOST), agoraMs = Date.now() } = {}) {
  if (!args.gravar) return "simular";

  const projeto = args.projeto;
  if (!projeto) throw new TravaDeSegurancaError("--projeto é obrigatório");
  if (args["confirmar-projeto"] !== projeto) {
    throw new TravaDeSegurancaError(`Para gravar, repita o id do projeto: --confirmar-projeto ${projeto}`);
  }
  if (emulador) return "gravar";

  if (env.METAVIVA_PERMITIR_GRAVACAO !== "sim") {
    throw new TravaDeSegurancaError("Gravação em projeto real bloqueada: defina METAVIVA_PERMITIR_GRAVACAO=sim conscientemente.");
  }
  if (!args["backup-manifesto"]) {
    throw new TravaDeSegurancaError("Gravação em projeto real exige --backup-manifesto de um backup verificado.");
  }
  let manifesto;
  try {
    manifesto = JSON.parse(readFileSync(args["backup-manifesto"], "utf8"));
  } catch (e) {
    throw new TravaDeSegurancaError("Não consegui ler o manifesto de backup: " + e.message);
  }
  if (manifesto.projeto !== projeto) throw new TravaDeSegurancaError("O backup é de outro projeto: " + manifesto.projeto);
  if (!manifesto.verificacao || manifesto.verificacao.status !== "ok") {
    throw new TravaDeSegurancaError("O backup ainda não foi verificado (rode: cli-backup.mjs verificar).");
  }
  const idadeMax = Number(args["backup-idade-max-horas"] || 24);
  const idadeHoras = (agoraMs - Date.parse(manifesto.concluidoEm)) / 3_600_000;
  if (!(idadeHoras >= 0 && idadeHoras <= idadeMax)) {
    throw new TravaDeSegurancaError(`O backup tem ${idadeHoras.toFixed(1)}h; o máximo permitido é ${idadeMax}h.`);
  }
  return "gravar";
}
