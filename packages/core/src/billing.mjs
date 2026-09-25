// Cobrança do Meta Viva, independente do provedor de pagamento.
//
// Ideia central: o direito de acesso (assinaturas/{uid}) é CALCULADO a partir
// da lista de pagamentos aprovados, nunca "ligado/desligado" à mão. Assim:
//  - recalcular é sempre seguro (mesma entrada -> mesmo resultado);
//  - evento duplicado, fora de ordem ou reenviado não muda nada;
//  - estorno/chargeback basta mudar o estado do pagamento e recalcular;
//  - dois pagamentos no mesmo período acumulam (o segundo estende mais 1 mês).
//
// O acesso vale até `acessoComCarenciaAte` (= fim do período pago + carência).
// Como é uma DATA, o acesso expira sozinho mesmo que nenhum job rode.
//
// Sem DOM, sem Firebase, sem rede: roda no backend, no site e no app.

import { partesNoFuso, somarMesesDataISO, montarDataISO, instanteDeDataHoraLocal } from "./datas.mjs";

/** Plano único vendido hoje. O PREÇO É DEFINIDO AQUI, nunca pelo cliente. */
export const PLANO_MENSAL = Object.freeze({
  codigo: "META_VIVA_MENSAL",
  nome: "Meta Viva",
  valorCentavos: 1990,
  moeda: "BRL",
  meses: 1,
});

/** Calendário usado para "somar 1 mês" (cobrança no Brasil). */
export const FUSO_COBRANCA = "America/Sao_Paulo";

/** Dias de acesso depois do fim do período pago (decisão de 24/09/2026). */
export const DIAS_CARENCIA = 3;

export const PROVEDORES = Object.freeze(["mercadopago", "stripe", "apple", "google"]);
export const METODOS = Object.freeze(["cartao_recorrente", "pix_avulso", "loja_app"]);

/** Estados normalizados de um pagamento (qualquer provedor). */
export const ESTADOS_PAGAMENTO = Object.freeze([
  "criando", "pendente", "aprovado", "recusado", "cancelado", "expirado", "estornado", "divergente", "falha_criacao", "desconhecido",
]);

/** Estados normalizados de uma assinatura recorrente no provedor. */
export const ESTADOS_ASSINATURA_PROVEDOR = Object.freeze(["pendente", "autorizada", "pausada", "cancelada", "divergente", "desconhecido"]);

const MS_POR_DIA = 86_400_000;

function millis(v) {
  if (v == null) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }
  if (typeof v.toMillis === "function") return v.toMillis();
  if (typeof v.seconds === "number") return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  return null;
}

/**
 * Soma meses a um INSTANTE no calendário do fuso, mantendo a hora local.
 * 31/01 10:00 + 1 mês = 28 ou 29/02 10:00 (nunca 03/03).
 */
export function somarMesesInstante(instante, meses, fuso = FUSO_COBRANCA) {
  const ms = millis(instante);
  if (ms === null) throw new TypeError("Instante inválido");
  const p = partesNoFuso(new Date(ms), fuso);
  const dia = somarMesesDataISO(montarDataISO(p.year, p.month, p.day), meses);
  const hora = `${String(p.hour % 24).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}:${String(p.second).padStart(2, "0")}`;
  const resultado = instanteDeDataHoraLocal(dia, hora, fuso);
  return new Date(resultado.getTime() + (ms % 1000));
}

// ---------------- Valores do Mercado Pago ----------------

/** "19.90" / 19.9 -> 1990. null se não for um valor exato em centavos. */
export function centavosDeValorProvedor(valor) {
  let texto;
  if (typeof valor === "number") {
    if (!Number.isFinite(valor) || valor < 0) return null;
    texto = valor.toFixed(2);
    if (Math.abs(Number(texto) - valor) > 1e-9) return null;
  } else if (typeof valor === "string") {
    texto = valor.trim();
  } else {
    return null;
  }
  const m = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(texto);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] || "0").padEnd(2, "0"));
}

/** 1990 -> "19.90" (formato da Orders API). */
export function valorProvedorDeCentavos(centavos) {
  if (!Number.isSafeInteger(centavos) || centavos < 0) throw new TypeError("Centavos inválidos");
  return `${Math.floor(centavos / 100)}.${String(centavos % 100).padStart(2, "0")}`;
}

// ---------------- Normalização de status do Mercado Pago ----------------

/** Order (Checkout Transparente / Orders API) usada para Pix. */
export function estadoDeOrderMercadoPago(order) {
  const status = String((order && order.status) || "").toLowerCase();
  const detalhe = String((order && order.status_detail) || "").toLowerCase();
  if (["refunded", "charged_back"].includes(status) || ["refunded", "partially_refunded", "charged_back"].includes(detalhe)) return "estornado";
  if (status === "processed") return detalhe === "accredited" ? "aprovado" : "desconhecido";
  if (["created", "processing", "action_required"].includes(status)) return "pendente";
  if (status === "expired") return "expirado";
  if (["canceled", "cancelled"].includes(status)) return "cancelado";
  if (["failed", "rejected"].includes(status)) return "recusado";
  return "desconhecido";
}

/** Assinatura (preapproval). */
export function estadoDePreapprovalMercadoPago(status) {
  const s = String(status || "").toLowerCase();
  return { pending: "pendente", authorized: "autorizada", paused: "pausada", cancelled: "cancelada", canceled: "cancelada" }[s] || "desconhecido";
}

/** Parcela de uma assinatura (authorized_payment). */
export function estadoDePagamentoAutorizadoMercadoPago(ap) {
  const pagamento = (ap && ap.payment) || {};
  const sp = String(pagamento.status || "").toLowerCase();
  if (["refunded", "charged_back"].includes(sp)) return "estornado";
  if (sp === "approved") return "aprovado";
  if (["rejected"].includes(sp)) return "recusado";
  if (["cancelled", "canceled"].includes(sp)) return "cancelado";
  if (["pending", "in_process", "authorized"].includes(sp)) return "pendente";
  const s = String((ap && ap.status) || "").toLowerCase();
  if (["cancelled", "canceled"].includes(s)) return "cancelado";
  if (["scheduled", "recycling", "processed", "pending"].includes(s)) return "pendente";
  return "desconhecido";
}

// ---------------- Cálculo do direito de acesso ----------------

/**
 * Períodos pagos a partir dos pagamentos. Só pagamentos "aprovado" contam
 * (estornado/divergente/pendente não). Ordem determinística: data de
 * aprovação e depois id.
 *
 * Regra de continuidade: se o pagamento chega até o fim da carência do
 * período anterior, o novo período começa no FIM do anterior (renovação sem
 * ganhar nem perder dias; pagamento adiantado acumula). Se chega depois, o
 * novo período começa na data do pagamento (sem cobrança retroativa).
 *
 * @param {{id:string, estado:string, aprovadoEm:any, meses?:number}[]} pagamentos
 */
export function calcularPeriodosPagos(pagamentos, { fuso = FUSO_COBRANCA, diasCarencia = DIAS_CARENCIA } = {}) {
  const validos = (Array.isArray(pagamentos) ? pagamentos : [])
    .filter((p) => p && p.estado === "aprovado" && millis(p.aprovadoEm) !== null)
    .map((p) => ({ id: String(p.id), aprovadoMs: millis(p.aprovadoEm), meses: Number.isSafeInteger(p.meses) && p.meses > 0 ? p.meses : 1 }))
    .sort((a, b) => a.aprovadoMs - b.aprovadoMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const periodos = [];
  let fimMs = null;
  for (const p of validos) {
    const continua = fimMs !== null && p.aprovadoMs <= fimMs + diasCarencia * MS_POR_DIA;
    const inicioMs = continua ? fimMs : p.aprovadoMs;
    const fim = somarMesesInstante(inicioMs, p.meses, fuso);
    periodos.push({ pagamentoId: p.id, inicio: new Date(inicioMs), fim });
    fimMs = fim.getTime();
  }
  return periodos;
}

/**
 * Documento assinaturas/{uid} (campos do Mercado Pago/billing) calculado.
 * Os campos stripe* e `ativa` que o webhook da Stripe grava NÃO são tocados.
 *
 * @param {object} p
 * @param {object[]} p.pagamentos         billingPagamentos do usuário
 * @param {object[]} p.assinaturasProvedor billingAssinaturas do usuário
 * @param {Date|number} p.agora
 */
export function calcularDireito({ pagamentos = [], assinaturasProvedor = [], agora, fuso = FUSO_COBRANCA, diasCarencia = DIAS_CARENCIA }) {
  const agoraMs = millis(agora);
  if (agoraMs === null) throw new TypeError("agora inválido");
  const periodos = calcularPeriodosPagos(pagamentos, { fuso, diasCarencia });
  const ultimo = periodos.length ? periodos[periodos.length - 1] : null;
  const porId = new Map(pagamentos.map((p) => [String(p.id), p]));
  const pagUltimo = ultimo ? porId.get(ultimo.pagamentoId) : null;

  const acessoAte = ultimo ? ultimo.fim : null;
  const acessoComCarenciaAte = acessoAte ? new Date(acessoAte.getTime() + diasCarencia * MS_POR_DIA) : null;
  const atual = periodos.filter((x) => x.inicio.getTime() <= agoraMs).pop() || ultimo;

  // Assinatura recorrente "viva" mais recente (autorizada > pausada > pendente).
  const prioridade = { autorizada: 3, pausada: 2, pendente: 1 };
  const recorrente = assinaturasProvedor
    .filter((a) => a && prioridade[a.estado])
    .sort((a, b) => prioridade[b.estado] - prioridade[a.estado] || (millis(b.atualizadoEm) || 0) - (millis(a.atualizadoEm) || 0))[0] || null;
  const renovacaoAutomatica = Boolean(recorrente && recorrente.estado === "autorizada");
  const expiracoesPix = pagamentos
    .filter((p) => p && p.metodo === "pix_avulso" && p.estado === "pendente" && (millis(p.expiraEm) ?? 0) > agoraMs)
    .map((p) => millis(p.expiraEm));
  const temPixPendente = expiracoesPix.length > 0;

  let estado;
  if (acessoAte && agoraMs < acessoAte.getTime()) {
    if (recorrente && recorrente.estado === "pausada") estado = "pausada";
    else if (pagUltimo && pagUltimo.metodo === "cartao_recorrente" && !renovacaoAutomatica) estado = "cancelada_no_fim";
    else estado = "ativa";
  } else if (acessoComCarenciaAte && agoraMs < acessoComCarenciaAte.getTime()) {
    estado = "em_atraso";
  } else if (acessoAte) {
    estado = "expirada";
  } else if (recorrente || temPixPendente) {
    estado = "pendente";
  } else {
    estado = "sem_assinatura";
  }

  const metodoAtual = renovacaoAutomatica ? "cartao_recorrente" : pagUltimo ? pagUltimo.metodo || null : recorrente ? "cartao_recorrente" : temPixPendente ? "pix_avulso" : null;
  const provedorAtual = renovacaoAutomatica ? recorrente.provedor || null : pagUltimo ? pagUltimo.provedor || null : recorrente ? recorrente.provedor || null : null;

  return {
    planoCodigo: PLANO_MENSAL.codigo,
    estado,
    acessoAte,
    acessoComCarenciaAte,
    periodoPagoInicio: atual ? atual.inicio : null,
    periodoPagoFim: atual ? atual.fim : null,
    renovacaoAutomatica,
    provedorAtual,
    metodoAtual,
    assinaturaProvedorRef: recorrente ? recorrente.id || null : null,
    ultimoPagamentoRef: pagUltimo ? String(pagUltimo.id) : null,
    ultimoPagamentoEm: pagUltimo ? new Date(millis(pagUltimo.aprovadoEm)) : null,
    pagamentosAprovados: periodos.length,
    pixPendenteAte: temPixPendente ? new Date(Math.max(...expiracoesPix)) : null,
    proximaCobrancaEm: renovacaoAutomatica && millis(recorrente.proximaCobrancaEm) !== null ? new Date(millis(recorrente.proximaCobrancaEm)) : null,
  };
}

/** O documento assinaturas/{uid} libera acesso agora? (mesma regra das regras do Firestore) */
export function direitoLiberaAcesso(assinatura, agoraMs = Date.now()) {
  const ate = millis(assinatura && assinatura.acessoComCarenciaAte);
  return ate !== null && agoraMs < ate;
}
