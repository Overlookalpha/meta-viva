// Verificação da assinatura HMAC do Stripe (header "Stripe-Signature").
// Preserva as proteções do webhook original (HMAC-SHA256, comparação em tempo
// constante, janela anti-replay de 5 minutos) e corrige dois pontos:
//  - o header pode trazer VÁRIOS "v1" (rotação de segredo no Stripe): o
//    original só olhava o último;
//  - aceita mais de um segredo (atual + anterior) durante uma rotação.

import { createHmac, timingSafeEqual } from "node:crypto";

export const TOLERANCIA_SEGUNDOS = 300;

export function lerHeaderAssinatura(header) {
  if (typeof header !== "string" || !header) return null;
  let timestamp = null;
  const v1 = [];
  for (const parte of header.split(",")) {
    const i = parte.indexOf("=");
    if (i === -1) continue;
    const chave = parte.slice(0, i).trim();
    const valor = parte.slice(i + 1).trim();
    if (chave === "t") timestamp = valor;
    else if (chave === "v1" && valor) v1.push(valor);
  }
  if (!timestamp || !/^\d+$/.test(timestamp) || v1.length === 0) return null;
  return { timestamp: Number(timestamp), v1 };
}

function iguaisEmTempoConstante(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * @param {string} payload        corpo CRU da requisição (não reserializar!)
 * @param {string|null} header    valor do header Stripe-Signature
 * @param {string[]} segredos     segredos "whsec_..." aceitos
 * @param {number} agoraSegundos
 */
export function verificarAssinaturaStripe(payload, header, segredos, agoraSegundos = Math.floor(Date.now() / 1000)) {
  const lido = lerHeaderAssinatura(header);
  if (!lido) return false;
  if (Math.abs(agoraSegundos - lido.timestamp) > TOLERANCIA_SEGUNDOS) return false;
  for (const segredo of segredos.filter(Boolean)) {
    const esperado = createHmac("sha256", segredo).update(`${lido.timestamp}.${payload}`, "utf8").digest("hex");
    if (lido.v1.some((recebida) => iguaisEmTempoConstante(esperado, recebida))) return true;
  }
  return false;
}

/** Gera um header válido (usado nos testes). */
export function assinarParaTeste(payload, segredo, timestamp = Math.floor(Date.now() / 1000)) {
  const v1 = createHmac("sha256", segredo).update(`${timestamp}.${payload}`, "utf8").digest("hex");
  return `t=${timestamp},v1=${v1}`;
}
