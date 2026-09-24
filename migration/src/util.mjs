import { createHash, randomBytes } from "node:crypto";
import { initializeApp, applicationDefault, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";

export const sha256 = (texto) => createHash("sha256").update(texto, "utf8").digest("hex");

export function novoIdExecucao(prefixo = "exec") {
  const agora = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
  return `${prefixo}-${agora}-${randomBytes(3).toString("hex")}`;
}

/** Lê "--chave valor" / "--chave=valor" / "--flag". */
export function lerArgumentos(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const [chave, valorIgual] = a.slice(2).split("=", 2);
    if (valorIgual !== undefined) args[chave] = valorIgual;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) args[chave] = argv[++i];
    else args[chave] = true;
  }
  return args;
}

export function usandoEmulador() {
  return Boolean(process.env.FIRESTORE_EMULATOR_HOST);
}

/**
 * Conecta no Firestore com credenciais do ambiente (GOOGLE_APPLICATION_CREDENTIALS
 * ou `gcloud auth application-default login`). Nunca embute credenciais.
 */
export function conectarFirestore(projectId) {
  if (!projectId) throw new Error("Informe --projeto <id do projeto Firebase>");
  const nome = "metaviva-" + projectId;
  const existente = getApps().find((a) => a.name === nome);
  const app = existente || initializeApp(usandoEmulador() ? { projectId } : { projectId, credential: applicationDefault() }, nome);
  const db = getFirestore(app);
  if (!existente) db.settings({ ignoreUndefinedProperties: false });
  return db;
}

export function registrar(msg) {
  process.stderr.write(`[${new Date().toISOString()}] ${msg}\n`);
}
