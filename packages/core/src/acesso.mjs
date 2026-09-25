// Quem tem acesso ao Meta Viva (assinatura / teste grátis / conta antiga).
//
// A DECISÃO de verdade é do backend: assinaturas/{uid} só é escrito pelo
// backend (webhook/API de billing), e as regras do Firestore replicam esta
// mesma lógica (função temAcesso). O site/app usam esta função apenas para
// decidir qual tela mostrar.
//
// Ordem de decisão:
//  1. assinaturas/{uid}.acessoComCarenciaAte no futuro (billing novo — FONTE DA VERDADE);
//  2. assinaturas/{uid}.ativa == true SEM o campo acessoComCarenciaAte (webhook V2 da Stripe, modo teste);
//  3. usuarios/{uid}.assinaturaAtiva == true — fallback SOMENTE DE LEITURA do
//     legado (hoje só a Stripe de TESTE grava isso). Nenhum backend novo grava
//     esse campo. Termina na data D (fim da transição);
//  4. conta criada antes do corte de cobrança — cortesia até a data D;
//  5. teste grátis de 24h desde criadoEm.
//
// D = lançamento oficial (LANCAMENTO_BILLING_MS) + 30 dias. Enquanto o
// lançamento não for definido (null), 3 e 4 continuam sem data de fim.

import { CORTE_COBRANCA_MS, HORAS_TESTE_GRATIS, fimTransicaoMs as fimTransicaoPadrao } from "./esquema.mjs";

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
 * @param {number|null} [p.fimTransicaoMs] data D. Padrão: LANCAMENTO_BILLING_MS + 30 dias (null = sem fim).
 * @returns {{temAcesso:boolean, motivo:string, testeTerminaEmMs:number|null, acessoAteMs:number|null, fimTransicaoMs:number|null}}
 */
export function calcularAcesso({ assinatura = null, legado = null, agoraMs = Date.now(), fimTransicaoMs = fimTransicaoPadrao() } = {}) {
  const base = { testeTerminaEmMs: null, acessoAteMs: null, fimTransicaoMs };
  const acessoAteMs = paraMillis(assinatura && assinatura.acessoAte);
  const carenciaAteMs = paraMillis(assinatura && assinatura.acessoComCarenciaAte);
  if (carenciaAteMs !== null && agoraMs < carenciaAteMs) {
    const emCarencia = acessoAteMs !== null && agoraMs >= acessoAteMs;
    return { ...base, temAcesso: true, motivo: emCarencia ? "assinatura_carencia" : "assinatura", acessoAteMs };
  }
  // Mesma regra do Firestore: se o campo do billing EXISTE (mesmo null, ex.:
  // depois de um estorno), só a data decide; `ativa` antigo não conta.
  if (assinatura && !("acessoComCarenciaAte" in assinatura) && assinatura.ativa === true) {
    return { ...base, temAcesso: true, motivo: "assinatura_stripe" };
  }
  const transicaoAberta = fimTransicaoMs === null || agoraMs < fimTransicaoMs;
  // Fallback de LEITURA: o webhook atual da Stripe (modo teste) grava
  // assinaturaAtiva no doc legado. Não é pagamento real do Mercado Pago.
  const legadoAtivo = Boolean(legado && legado.assinaturaAtiva === true);
  if (legadoAtivo && transicaoAberta) return { ...base, temAcesso: true, motivo: "assinatura_legado" };
  const criadoMs = paraMillis(legado && legado.criadoEm);
  // Sem criadoEm = conta anterior ao campo existir (o legado nunca bloqueou essas).
  const contaAnterior = criadoMs === null || criadoMs < CORTE_COBRANCA_MS;
  if (contaAnterior && transicaoAberta) return { ...base, temAcesso: true, motivo: "conta_anterior_cobranca" };
  const fimTeste = criadoMs === null ? null : criadoMs + HORAS_TESTE_GRATIS * 3_600_000;
  if (fimTeste !== null && agoraMs < fimTeste) {
    return { ...base, temAcesso: true, motivo: "periodo_teste", testeTerminaEmMs: fimTeste };
  }
  const motivo = acessoAteMs !== null ? "assinatura_expirada" : legadoAtivo || contaAnterior ? "cortesia_encerrada" : "sem_assinatura";
  return { ...base, temAcesso: false, motivo, testeTerminaEmMs: fimTeste, acessoAteMs };
}

/** Status do Stripe que liberam acesso (mesma regra do webhook atual). */
export const STATUS_STRIPE_ATIVOS = Object.freeze(["active", "trialing"]);

export function statusStripeLiberaAcesso(status) {
  return STATUS_STRIPE_ATIVOS.includes(status);
}
