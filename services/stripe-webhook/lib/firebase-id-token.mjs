// Verificação do ID token do Firebase Auth SEM firebase-admin.
// É assim que o backend sabe QUEM está chamando (site ou app iOS/Android):
// o uid vem do token assinado pelo Google, nunca de um campo do corpo.

import { createPublicKey, createVerify } from "node:crypto";

const URL_CERTS = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

export class TokenInvalidoError extends Error {}

function decodificarParte(parte) {
  return JSON.parse(Buffer.from(parte.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
}

/** Busca (com cache pelo Cache-Control) as chaves públicas do Google. */
export function criarProvedorDeChaves({ fetch: f = fetch, agora = () => Date.now() } = {}) {
  let cache = null;
  return async function chaves() {
    if (cache && cache.expiraEm > agora()) return cache.chaves;
    const resp = await f(URL_CERTS);
    if (!resp.ok) throw new Error("Não foi possível obter as chaves do Google");
    const maxAge = /max-age=(\d+)/.exec(resp.headers.get("cache-control") || "");
    cache = { chaves: await resp.json(), expiraEm: agora() + (maxAge ? Number(maxAge[1]) : 3600) * 1000 };
    return cache.chaves;
  };
}

/**
 * @param {string} token
 * @param {object} p
 * @param {string} p.projectId
 * @param {() => Promise<Record<string,string>>} p.chaves  kid -> certificado/chave PEM
 * @param {number} [p.agoraMs]
 * @returns {Promise<{uid:string, email:string|null, emailVerificado:boolean}>}
 */
export async function verificarIdToken(token, { projectId, chaves, agoraMs = Date.now() }) {
  if (typeof token !== "string") throw new TokenInvalidoError("token ausente");
  const partes = token.split(".");
  if (partes.length !== 3) throw new TokenInvalidoError("formato inválido");
  let cabecalho, corpo;
  try {
    cabecalho = decodificarParte(partes[0]);
    corpo = decodificarParte(partes[1]);
  } catch {
    throw new TokenInvalidoError("token ilegível");
  }
  if (cabecalho.alg !== "RS256") throw new TokenInvalidoError("algoritmo não aceito");
  const pem = (await chaves())[cabecalho.kid];
  if (!pem) throw new TokenInvalidoError("chave desconhecida");
  const verificador = createVerify("RSA-SHA256");
  verificador.update(`${partes[0]}.${partes[1]}`);
  const assinatura = Buffer.from(partes[2].replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (!verificador.verify(createPublicKey(pem), assinatura)) throw new TokenInvalidoError("assinatura inválida");

  const agora = Math.floor(agoraMs / 1000);
  const folga = 300;
  if (corpo.aud !== projectId) throw new TokenInvalidoError("aud inválido");
  if (corpo.iss !== `https://securetoken.google.com/${projectId}`) throw new TokenInvalidoError("iss inválido");
  if (typeof corpo.sub !== "string" || !corpo.sub || corpo.sub.length > 128) throw new TokenInvalidoError("sub inválido");
  if (!(corpo.exp > agora - folga)) throw new TokenInvalidoError("token expirado");
  if (!(corpo.iat <= agora + folga)) throw new TokenInvalidoError("iat no futuro");
  if (corpo.auth_time !== undefined && !(corpo.auth_time <= agora + folga)) throw new TokenInvalidoError("auth_time no futuro");
  return { uid: corpo.sub, email: corpo.email || null, emailVerificado: corpo.email_verified === true };
}

/** Extrai "Bearer <token>" do header Authorization. */
export function tokenDoCabecalho(req) {
  const h = req.headers.get("authorization") || "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : null;
}
