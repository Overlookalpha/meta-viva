// Contas a pagar: status de vencimento, avisos e recorrência.

import { diasAteData, ehDataISO, somarMesesDataISO } from "./datas.mjs";
import { VERSAO_SCHEMA, CHAVES_AVISO } from "./esquema.mjs";
import { moedaEFusoDoSimbolo } from "./lancamentos.mjs";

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

// ---------------------------------------------------------------------------
// Contas V2 (usuarios/{uid}/contas/{id}) no site/app.
// ---------------------------------------------------------------------------


const AVISOS_ZERADOS = Object.freeze(Object.fromEntries(CHAVES_AVISO.map((k) => [k, false])));

/**
 * Dados de uma conta nova criada pelo site/app (sem criadoEm: quem grava põe
 * serverTimestamp()). Formato validado por firestore.rules (contaNovaValida).
 */
export function novaContaApp({
  nome,
  valorCentavos,
  moedaSimbolo,
  vencimento,
  categoriaNome = null,
  subcategoriaNome = null,
  tipoPagamento = "manual",
  anexo = null,
  parcela = null,
  totalParcelas = null,
  origem = "app_web",
}) {
  if (typeof nome !== "string" || !nome.trim()) throw new TypeError("Nome da conta obrigatório");
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) throw new RangeError("Valor da conta deve ser positivo");
  if (!ehDataISO(vencimento)) throw new TypeError("Vencimento inválido: " + vencimento);
  const { moeda } = moedaEFusoDoSimbolo(moedaSimbolo);
  return {
    versaoSchema: VERSAO_SCHEMA,
    nome: nome.trim(),
    valorCentavos,
    moeda,
    vencimento,
    status: "pendente",
    tipoPagamento,
    categoriaId: null,
    subcategoriaId: null,
    categoriaNome,
    subcategoriaNome,
    recorrencia: totalParcelas > 1 ? { parcela, total: totalParcelas } : null,
    anexos: anexo ? [anexo] : [],
    avisosApp: { ...AVISOS_ZERADOS },
    origem: { tipo: origem },
  };
}

function paraISO(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : typeof v.toDate === "function" ? v.toDate() : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** A conta aparece no app? (canceladas e as que sumiram do legado antes da ativação, não). */
export function contaV2Visivel(dados) {
  if (!dados || dados.status === "cancelada") return false;
  return !(dados.sincronizacao && dados.sincronizacao.presenteNoLegado === false);
}

/** Conta V2 -> formato usado pelas telas antigas (valor em unidades, paga, alertas...). */
export function contaV2ParaVisaoLegada(id, d) {
  return {
    idV2: id,
    nome: d.nome,
    valor: d.valorCentavos / 100,
    vencimento: d.vencimento,
    paga: d.status === "paga",
    pagaEm: paraISO(d.pagaEm),
    categoria: d.categoriaNome ?? undefined,
    subcategoria: d.subcategoriaNome ?? undefined,
    tipoPagamento: d.tipoPagamento ?? undefined,
    anexo: Array.isArray(d.anexos) && d.anexos.length ? d.anexos[0] : null,
    alertas: { ...AVISOS_ZERADOS, ...(d.avisosApp || {}) },
    telegramAlertas: d.avisosTelegram || {},
    totalParcelas: d.recorrencia ? d.recorrencia.total : undefined,
    parcelaAtual: d.recorrencia ? d.recorrencia.parcela : undefined,
  };
}
