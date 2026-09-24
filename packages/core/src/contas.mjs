// Contas a pagar: status de vencimento, avisos e recorrência.

import { diasAteData, ehDataISO, somarMesesDataISO } from "./datas.mjs";

/**
 * Situação de uma conta em relação ao vencimento, no calendário do usuário.
 * @returns {{dias:number, nivel:"paga"|"vencida"|"hoje"|"proxima"|"em_dia"}}
 */
export function situacaoVencimento(vencimentoISO, agora, fuso, paga = false) {
  if (!ehDataISO(vencimentoISO)) throw new TypeError("Vencimento inválido: " + vencimentoISO);
  const dias = diasAteData(vencimentoISO, agora, fuso);
  if (paga) return { dias, nivel: "paga" };
  if (dias < 0) return { dias, nivel: "vencida" };
  if (dias === 0) return { dias, nivel: "hoje" };
  if (dias <= 3) return { dias, nivel: "proxima" };
  return { dias, nivel: "em_dia" };
}

/**
 * Qual aviso é devido agora (mesma escada do legado: 3, 2, 1 dia, hoje,
 * vencida), dado o que já foi enviado. null se nenhum.
 */
export function avisoDevido(dias, jaEnviados = {}) {
  let chave = null;
  if (dias === 3) chave = "d3";
  else if (dias === 2) chave = "d2";
  else if (dias === 1) chave = "d1";
  else if (dias === 0) chave = "hoje";
  else if (dias < 0) chave = "vencida";
  if (!chave || jaEnviados[chave] === true) return null;
  return chave;
}

/** Datas de vencimento para "repetir por N meses", sem o bug do dia 31. */
export function vencimentosRecorrentes(primeiroVencimentoISO, meses) {
  if (!Number.isInteger(meses) || meses < 1 || meses > 120) throw new RangeError("meses deve estar entre 1 e 120");
  return Array.from({ length: meses }, (_, i) => somarMesesDataISO(primeiroVencimentoISO, i));
}
