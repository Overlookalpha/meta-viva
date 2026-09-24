// Quem tem acesso ao Meta Viva (assinatura / teste grátis / conta antiga).
//
// A DECISÃO de verdade é do backend: assinaturas/{uid} só é escrito pelo
// webhook do Stripe, e as regras do Firestore replicam esta mesma lógica
// (função temAcesso). O site/app usam esta função apenas para decidir qual
// tela mostrar.

import { CORTE_COBRANCA_MS, HORAS_TESTE_GRATIS } from "./esquema.mjs";

/** Converte Timestamp do Firestore / Date / ISO / millis em millis; null se não der. */
export function paraMillis(valor) {
  if (valor == null) return null;
  if (valor instanceof Date) return Number.isNaN(valor.getTime()) ? null : valor.getTime();
  if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
  if (typeof valor === "string") {
    const ms = Date.parse(valor);
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof valor.toMillis === "function") return valor.toMillis();
  if (typeof valor.seconds === "number") return valor.seconds * 1000 + Math.floor((valor.nanoseconds || 0) / 1e6);
  return null;
}

/**
 * @param {object} p
 * @param {object|null} p.assinatura  documento assinaturas/{uid} (backend) ou null
 * @param {object|null} p.legado      documento legado usuarios/{uid} (assinaturaAtiva, criadoEm)
 * @param {number} p.agoraMs
 * @returns {{temAcesso:boolean, motivo:string, testeTerminaEmMs:number|null}}
 */
export function calcularAcesso({ assinatura = null, legado = null, agoraMs = Date.now() } = {}) {
  if (assinatura && assinatura.ativa === true) {
    return { temAcesso: true, motivo: "assinatura", testeTerminaEmMs: null };
  }
  // Compatibilidade: o webhook atual grava assinaturaAtiva no doc legado.
  // Com as novas regras, esse campo deixa de ser gravável pelo cliente.
  if (legado && legado.assinaturaAtiva === true) {
    return { temAcesso: true, motivo: "assinatura_legado", testeTerminaEmMs: null };
  }
  const criadoMs = paraMillis(legado && legado.criadoEm);
  // Sem criadoEm = conta anterior ao campo existir (o legado nunca bloqueou essas).
  if (criadoMs === null || criadoMs < CORTE_COBRANCA_MS) {
    return { temAcesso: true, motivo: "conta_anterior_cobranca", testeTerminaEmMs: null };
  }
  const fimTeste = criadoMs + HORAS_TESTE_GRATIS * 3_600_000;
  if (agoraMs < fimTeste) {
    return { temAcesso: true, motivo: "periodo_teste", testeTerminaEmMs: fimTeste };
  }
  return { temAcesso: false, motivo: "sem_assinatura", testeTerminaEmMs: fimTeste };
}

/** Status do Stripe que liberam acesso (mesma regra do webhook atual). */
export const STATUS_STRIPE_ATIVOS = Object.freeze(["active", "trialing"]);

export function statusStripeLiberaAcesso(status) {
  return STATUS_STRIPE_ATIVOS.includes(status);
}
