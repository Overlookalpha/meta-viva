// Situação da assinatura para a INTERFACE (paywall, avisos, Configurações →
// Assinatura). Só decide o que mostrar; quem decide o acesso de verdade são
// o backend (assinaturas/{uid}) e as regras do Firestore.
//
// O index.html tem uma cópia desta função (situacaoAssinaturaWeb, entre os
// marcadores <situacao-assinatura>); packages/core/test/situacao.test.mjs
// compara as duas numa matriz de estados.

import { calcularAcesso, paraMillis } from "./acesso.mjs";
import { fimTransicaoMs as fimTransicaoPadrao } from "./esquema.mjs";

const DIA = 86_400_000;

/** Códigos que BLOQUEIAM (paywall). */
export const SITUACOES_BLOQUEIO = Object.freeze([
  "teste_encerrado",           // conta nova, 24h de teste acabaram, nunca pagou
  "assinatura_vencida",        // já pagou (Pix), período + carência acabaram
  "renovacao_cartao_falhou",   // cartão com renovação ligada, mas a cobrança não passou até o fim da carência
  "cancelada_encerrada",       // cartão cancelado e o período pago acabou
  "pix_pendente",              // gerou Pix e ainda não pagou (sem acesso por outro motivo)
  "cortesia_encerrada",        // conta antiga / Stripe de teste depois da data D
]);

/** Códigos que LIBERAM (com ou sem aviso). */
export const SITUACOES_LIBERADO = Object.freeze([
  "ativa",                     // tudo certo
  "renovacao_necessaria",      // Pix: vence em até 3 dias ou está na carência
  "cartao_em_atraso",          // cartão: cobrança não passou, dentro da carência (o provedor tenta de novo)
  "cancelada_ate",             // cartão cancelado/pausado, acesso até o fim do período pago
  "teste_ativo",               // dentro das 24h
  "cortesia_ate",              // conta antiga / Stripe de teste, com data D definida
  "conta_antiga",              // conta antiga, D ainda não definida
  "legado",                    // assinaturaAtiva (Stripe de teste), D ainda não definida
]);

/**
 * @returns {{bloqueado:boolean, codigo:string, ateMs:number|null, metodo:string|null, renovacaoAutomatica:boolean, pixPendenteAteMs:number|null, proximaCobrancaMs:number|null}}
 */
export function situacaoAssinatura({ assinatura = null, legado = null, agoraMs = Date.now(), fimTransicaoMs = fimTransicaoPadrao() } = {}) {
  const acesso = calcularAcesso({ assinatura, legado, agoraMs, fimTransicaoMs });
  const d = assinatura || {};
  const ate = paraMillis(d.acessoAte);
  const pixAte = paraMillis(d.pixPendenteAte);
  const pixPendente = pixAte !== null && agoraMs < pixAte;
  const renovando = d.renovacaoAutomatica === true;
  const cartao = d.metodoAtual === "cartao_recorrente";
  const extra = {
    metodo: d.metodoAtual || null,
    renovacaoAutomatica: renovando,
    pixPendenteAteMs: pixPendente ? pixAte : null,
    proximaCobrancaMs: renovando ? paraMillis(d.proximaCobrancaEm) : null,
  };
  const r = (bloqueado, codigo, ateMs) => ({ bloqueado, codigo, ateMs: ateMs ?? null, ...extra });

  if (!acesso.temAcesso) {
    if (pixPendente) return r(true, "pix_pendente", pixAte);
    if (ate !== null) {
      if (cartao && renovando) return r(true, "renovacao_cartao_falhou", ate);
      if (cartao) return r(true, "cancelada_encerrada", ate);
      return r(true, "assinatura_vencida", ate);
    }
    if (acesso.motivo === "cortesia_encerrada") return r(true, "cortesia_encerrada", fimTransicaoMs);
    return r(true, "teste_encerrado", acesso.testeTerminaEmMs);
  }

  switch (acesso.motivo) {
    case "assinatura_carencia":
      return r(false, cartao && renovando ? "cartao_em_atraso" : "renovacao_necessaria", ate);
    case "assinatura":
      if (d.estado === "cancelada_no_fim" || d.estado === "pausada") return r(false, "cancelada_ate", ate);
      if (!renovando && ate !== null && ate - agoraMs <= 3 * DIA) return r(false, "renovacao_necessaria", ate);
      return r(false, "ativa", ate);
    case "assinatura_stripe":
      return r(false, "ativa", null);
    case "assinatura_legado":
      return r(false, fimTransicaoMs === null ? "legado" : "cortesia_ate", fimTransicaoMs);
    case "conta_anterior_cobranca":
      return r(false, fimTransicaoMs === null ? "conta_antiga" : "cortesia_ate", fimTransicaoMs);
    default:
      return r(false, "teste_ativo", acesso.testeTerminaEmMs);
  }
}
