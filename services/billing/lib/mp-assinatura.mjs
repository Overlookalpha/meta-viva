// Validação da origem das notificações Webhook do Mercado Pago (header x-signature).
//
// Documentação oficial (Checkout Transparente via Orders API > Configurar
// notificações > Validar a origem da notificação): o header vem como
//   x-signature: ts=<timestamp em ms>,v1=<HMAC-SHA256 em hex>
// e o HMAC é calculado com a chave secreta da aplicação ("Suas integrações >
// Webhooks") sobre o manifesto
//   id:<data.id>;request-id:<x-request-id>;ts:<ts>;
// com data.id vindo da query string (em minúsculas quando alfanumérico).
// Partes ausentes são omitidas do manifesto (comportamento do SDK oficial).
// ⚠️ Conferir contra o SDK oficial na Fase B2 (sandbox) antes de produção.
//
// A segurança NÃO depende só disto: o backend nunca confia no corpo da
// notificação e sempre consulta o recurso na API com o Access Token.

import { createHmac, timingSafeEqual } from "node:crypto";

export function lerXSignature(header) {
  if (typeof header !== "string" || !header) return null;
  let ts = null;
  const v1 = [];
  for (const parte of header.split(",")) {
    const i = parte.indexOf("=");
    if (i === -1) continue;
    const chave = parte.slice(0, i).trim();
    const valor = parte.slice(i + 1).trim();
    if (chave === "ts") ts = valor;
    else if (chave === "v1" && /^[0-9a-f]{64}$/i.test(valor)) v1.push(valor.toLowerCase());
  }
  if (!ts || !/^\d{1,16}$/.test(ts) || !v1.length) return null;
  return { ts, v1 };
}

export function manifestoMercadoPago({ dataId, requestId, ts }) {
  let m = "";
  if (dataId) m += `id:${/^[A-Za-z0-9]+$/.test(dataId) ? dataId.toLowerCase() : dataId};`;
  if (requestId) m += `request-id:${requestId};`;
  if (ts) m += `ts:${ts};`;
  return m;
}

function iguais(a, b) {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * @param {object} p
 * @param {string|null} p.xSignature
 * @param {string|null} p.xRequestId
 * @param {string|null} p.dataId
 * @param {string[]} p.segredos        atual + anterior (rotação)
 * @param {number} [p.agoraMs]
 * @param {number|null} [p.toleranciaMs] janela opcional para o ts. Padrão: sem janela,
 *   porque a documentação não garante que reenvios (a cada 15 min) tragam ts novo;
 *   a repetição é inofensiva (processamento idempotente + consulta na API).
 */
export function verificarAssinaturaMercadoPago({ xSignature, xRequestId, dataId, segredos, agoraMs = Date.now(), toleranciaMs = null }) {
  const lido = lerXSignature(xSignature);
  if (!lido) return false;
  if (toleranciaMs !== null && Math.abs(agoraMs - Number(lido.ts)) > toleranciaMs) return false;
  const manifesto = manifestoMercadoPago({ dataId, requestId: xRequestId, ts: lido.ts });
  for (const segredo of (segredos || []).filter(Boolean)) {
    const esperado = createHmac("sha256", segredo).update(manifesto, "utf8").digest("hex");
    if (lido.v1.some((v) => iguais(esperado, v))) return true;
  }
  return false;
}

/** Gera um header válido (só para testes). */
export function assinarParaTeste({ dataId, requestId, ts, segredo }) {
  const v1 = createHmac("sha256", segredo).update(manifestoMercadoPago({ dataId, requestId, ts: String(ts) }), "utf8").digest("hex");
  return `ts=${ts},v1=${v1}`;
}
