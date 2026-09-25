// Aplica o estado REAL de um recurso do Mercado Pago (sempre obtido pela API
// com o Access Token, nunca do corpo da notificação) ao Firestore:
//   order (Pix)                 -> billingPagamentos/{pix_...}
//   preapproval (assinatura)    -> billingAssinaturas/mp_{id}
//   authorized_payment (parcela)-> billingPagamentos/mpap_{id}
// e depois recalcula assinaturas/{uid} (o direito de acesso).
//
// Tudo aqui é idempotente: aplicar o mesmo recurso N vezes dá o mesmo
// resultado. O vínculo com o usuário vem SEMPRE de um documento criado pelo
// nosso backend (external_reference gerado no servidor), nunca de dado que o
// navegador possa escolher.

import {
  PLANO_MENSAL, calcularDireito, centavosDeValorProvedor,
  estadoDeOrderMercadoPago, estadoDePreapprovalMercadoPago, estadoDePagamentoAutorizadoMercadoPago,
} from "../../../packages/core/src/index.mjs";

export const RE_REF_PIX = /^pix_[0-9a-f]{20}$/;
export const RE_REF_CHECKOUT = /^chk_[0-9a-f]{20}$/;
const RE_ID_MP = /^[A-Za-z0-9_-]{1,64}$/;

/** Estados que, uma vez alcançados, não voltam atrás por evento atrasado. */
const FINAIS = new Set(["estornado", "divergente"]);

/**
 * Transição monotônica de estado de pagamento:
 *  - "desconhecido" nunca apaga um estado conhecido;
 *  - estornado/divergente são finais;
 *  - aprovado só pode virar estornado (evento antigo de "pendente" é ignorado).
 */
export function proximoEstadoPagamento(atual, novo) {
  if (!novo || novo === "desconhecido") return atual || "desconhecido";
  if (!atual || atual === "criando" || atual === "falha_criacao") return novo;
  if (FINAIS.has(atual)) return atual;
  if (atual === "aprovado") return novo === "estornado" || novo === "divergente" ? novo : "aprovado";
  return novo;
}

function data(v) {
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : new Date(ms);
}

/**
 * Recalcula assinaturas/{uid} numa TRANSAÇÃO: lê todos os pagamentos e
 * assinaturas do usuário e grava o direito calculado. Só toca nos campos do
 * billing (os campos stripe* e `ativa` do webhook da Stripe ficam intactos).
 */
export async function recalcularDireito(ctx, uid) {
  return ctx.fs.emTransacao(async (tx) => {
    const [pagamentos, assinaturas, atual] = await Promise.all([
      tx.buscar("billingPagamentos", [["uid", "==", uid]]),
      tx.buscar("billingAssinaturas", [["uid", "==", uid]]),
      tx.ler(`assinaturas/${uid}`),
    ]);
    const direito = calcularDireito({
      pagamentos: pagamentos.map((p) => ({ ...p.dados, id: p.id })),
      assinaturasProvedor: assinaturas.map((a) => ({ ...a.dados, id: a.id })),
      agora: ctx.agora,
    });
    const campos = { uid, ...direito, versaoBilling: Number((atual && atual.versaoBilling) || 0) + 1, billingAtualizadoEm: ctx.agora };
    return { escritas: [{ caminho: `assinaturas/${uid}`, mesclar: true, campos }], direito };
  });
}

// ---------------- Pix (Orders API) ----------------

export async function aplicarOrder(ctx, order) {
  const ref = order && order.external_reference;
  if (typeof ref !== "string" || !RE_REF_PIX.test(ref)) return { estado: "ignorado_referencia_desconhecida", uid: null };
  const caminho = `billingPagamentos/${ref}`;
  const doc = await ctx.fs.ler(caminho);
  if (!doc || !doc.uid) return { estado: "ignorado_referencia_desconhecida", uid: null };
  if (doc.orderId && String(order.id) !== doc.orderId) return { estado: "ignorado_order_divergente", uid: doc.uid };

  const pagamento = order.transactions && Array.isArray(order.transactions.payments) ? order.transactions.payments[0] : null;
  const valorOk = centavosDeValorProvedor(order.total_amount) === doc.valorCentavos
    && (!pagamento || pagamento.amount === undefined || centavosDeValorProvedor(pagamento.amount) === doc.valorCentavos);
  const metodoOk = !pagamento || !pagamento.payment_method || !pagamento.payment_method.id || pagamento.payment_method.id === "pix";
  const moedaOk = !order.currency_id || order.currency_id === doc.moeda;
  const lido = valorOk && metodoOk && moedaOk ? estadoDeOrderMercadoPago(order) : "divergente";
  const estado = proximoEstadoPagamento(doc.estado, lido);

  const campos = {
    estado,
    statusProvedor: String(order.status || ""),
    statusDetalheProvedor: String(order.status_detail || ""),
    atualizadoEm: ctx.agora,
  };
  if (!doc.orderId && order.id) campos.orderId = String(order.id);
  if (pagamento && pagamento.id && !doc.paymentId) campos.paymentId = String(pagamento.id);
  if (estado === "aprovado" && !doc.aprovadoEm) {
    campos.aprovadoEm = data(pagamento && pagamento.date_approved) || data(order.last_updated_date) || ctx.agora;
  }
  if (estado === "estornado" && !doc.estornadoEm) campos.estornadoEm = ctx.agora;
  if (estado === "divergente") ctx.log.error(`[billing] order ${order.id} divergente (valor/metodo/moeda) para ${ref}`);

  await ctx.fs.gravar([{ caminho, mesclar: true, campos }]);
  const { direito } = await recalcularDireito(ctx, doc.uid);
  return { estado: `pagamento_${estado}`, uid: doc.uid, direito };
}

// ---------------- Cartão (preapproval / authorized_payment) ----------------

function assinaturaConfere(pre) {
  const ar = (pre && pre.auto_recurring) || {};
  return centavosDeValorProvedor(ar.transaction_amount) === PLANO_MENSAL.valorCentavos
    && ar.currency_id === PLANO_MENSAL.moeda
    && Number(ar.frequency) === PLANO_MENSAL.meses
    && ar.frequency_type === "months";
}

export async function aplicarAssinatura(ctx, pre) {
  if (!pre || !RE_ID_MP.test(String(pre.id || ""))) return { estado: "ignorado_assinatura_invalida", uid: null };
  const ref = pre.external_reference;
  if (typeof ref !== "string" || !RE_REF_CHECKOUT.test(ref)) return { estado: "ignorado_referencia_desconhecida", uid: null };
  const checkout = await ctx.fs.ler(`billingCheckouts/${ref}`);
  if (!checkout || !checkout.uid) return { estado: "ignorado_referencia_desconhecida", uid: null };
  if (checkout.preapprovalId && checkout.preapprovalId !== String(pre.id)) return { estado: "ignorado_assinatura_divergente", uid: checkout.uid };

  const idDoc = `mp_${pre.id}`;
  const existente = await ctx.fs.ler(`billingAssinaturas/${idDoc}`);
  const estado = assinaturaConfere(pre) ? estadoDePreapprovalMercadoPago(pre.status) : "divergente";
  if (estado === "divergente") ctx.log.error(`[billing] preapproval ${pre.id} divergente do plano`);

  const campos = {
    uid: checkout.uid,
    provedor: "mercadopago",
    metodo: "cartao_recorrente",
    idProvedor: String(pre.id),
    planoCodigo: PLANO_MENSAL.codigo,
    externalReference: ref,
    estado: existente && existente.estado === "divergente" ? "divergente" : estado,
    statusProvedor: String(pre.status || ""),
    proximaCobrancaEm: data(pre.next_payment_date),
    atualizadoEm: ctx.agora,
  };
  if (pre.payer_id != null) campos.pagadorIdProvedor = String(pre.payer_id);
  if (!existente) campos.criadoEm = ctx.agora;

  await ctx.fs.gravar([
    { caminho: `billingAssinaturas/${idDoc}`, mesclar: true, campos },
    { caminho: `billingCheckouts/${ref}`, mesclar: true, campos: { preapprovalId: String(pre.id), estado: estado === "pendente" ? "aguardando" : "concluido", atualizadoEm: ctx.agora } },
  ]);
  const { direito } = await recalcularDireito(ctx, checkout.uid);
  return { estado: `assinatura_${campos.estado}`, uid: checkout.uid, direito };
}

export async function aplicarPagamentoAutorizado(ctx, ap) {
  if (!ap || !RE_ID_MP.test(String(ap.id || "")) || !RE_ID_MP.test(String(ap.preapproval_id || ""))) {
    return { estado: "ignorado_parcela_invalida", uid: null };
  }
  const idAssinatura = `mp_${ap.preapproval_id}`;
  let assinatura = await ctx.fs.ler(`billingAssinaturas/${idAssinatura}`);
  if (!assinatura) {
    // A parcela chegou antes da assinatura: busca a assinatura na API e aplica.
    await aplicarAssinatura(ctx, await ctx.mp.lerAssinatura(ap.preapproval_id));
    assinatura = await ctx.fs.ler(`billingAssinaturas/${idAssinatura}`);
  }
  if (!assinatura || !assinatura.uid) return { estado: "ignorado_assinatura_desconhecida", uid: null };

  const caminho = `billingPagamentos/mpap_${ap.id}`;
  const doc = await ctx.fs.ler(caminho);
  const valorOk = centavosDeValorProvedor(ap.transaction_amount) === PLANO_MENSAL.valorCentavos && (!ap.currency_id || ap.currency_id === PLANO_MENSAL.moeda);
  const lido = valorOk && assinatura.estado !== "divergente" ? estadoDePagamentoAutorizadoMercadoPago(ap) : "divergente";
  const estado = proximoEstadoPagamento(doc && doc.estado, lido);
  const pagamento = ap.payment || {};

  const campos = {
    uid: assinatura.uid,
    provedor: "mercadopago",
    metodo: "cartao_recorrente",
    tipo: "parcela_assinatura",
    assinaturaRef: idAssinatura,
    idProvedor: String(ap.id),
    valorCentavos: PLANO_MENSAL.valorCentavos,
    moeda: PLANO_MENSAL.moeda,
    planoCodigo: PLANO_MENSAL.codigo,
    meses: PLANO_MENSAL.meses,
    estado,
    statusProvedor: String(ap.status || ""),
    statusPagamentoProvedor: String(pagamento.status || ""),
    atualizadoEm: ctx.agora,
  };
  if (pagamento.id != null) campos.paymentId = String(pagamento.id);
  if (!doc) campos.criadoEm = ctx.agora;
  if (estado === "aprovado" && !(doc && doc.aprovadoEm)) {
    campos.aprovadoEm = data(pagamento.date_approved) || data(ap.last_modified) || data(ap.debit_date) || ctx.agora;
  }
  if (estado === "estornado" && !(doc && doc.estornadoEm)) campos.estornadoEm = ctx.agora;

  await ctx.fs.gravar([{ caminho, mesclar: true, campos }]);
  const { direito } = await recalcularDireito(ctx, assinatura.uid);
  return { estado: `parcela_${estado}`, uid: assinatura.uid, direito };
}
