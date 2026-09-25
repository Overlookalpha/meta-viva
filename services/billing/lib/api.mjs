// API de billing para o site/app (Authorization: Bearer <ID token do Firebase>).
//
//   POST /billing/cartao/iniciar   -> { url }  (checkout do Mercado Pago)
//   POST /billing/cartao/cancelar  -> { estado, acessoAte }
//   POST /billing/cartao/verificar -> { liberado, estado, acessoAte }  (consulta o Mercado Pago)
//   POST /billing/pix/criar        -> { pagamentoId, qrCode, qrCodeBase64, ticketUrl, expiraEm, valorCentavos }
//   POST /billing/pix/verificar    -> { estado, acessoAte }   corpo: { pagamentoId }
//
// Garantias:
//  - o uid vem SÓ do token verificado (assinatura RS256, aud, iss, exp);
//  - o preço vem SÓ de PLANO_MENSAL (packages/core); o corpo da requisição
//    nunca define valor, moeda, plano nem usuário;
//  - o vínculo com o Mercado Pago é um external_reference gerado aqui
//    (chk_... / pix_...) e guardado no Firestore ANTES de chamar o provedor;
//  - limites por usuário para não gerar cobranças em massa.

import { randomBytes } from "node:crypto";
import { verificarIdToken, tokenDoCabecalho, TokenInvalidoError } from "../../stripe-webhook/lib/firebase-id-token.mjs";
import { PLANO_MENSAL, valorProvedorDeCentavos, estadoDePreapprovalMercadoPago, direitoLiberaAcesso } from "../../../packages/core/src/index.mjs";
import { aplicarOrder, aplicarAssinatura, aplicarPagamentoAutorizado, recalcularDireito, RE_REF_PIX } from "./processar.mjs";

const MIN = 60_000;
const HORA = 60 * MIN;
export const LIMITES = Object.freeze({
  pixPorDia: 5,               // cobranças Pix criadas por usuário em 24h
  pixMargemReuso: 10 * MIN,   // reaproveita o Pix aberto se ainda vale por mais que isso
  checkoutReuso: 30 * MIN,    // reaproveita o checkout de cartão aberto nesse intervalo
  intervaloVerificacao: 10_000,
});

const novoId = (prefixo) => `${prefixo}_${randomBytes(10).toString("hex")}`;
const ms = (v) => (v instanceof Date ? v.getTime() : v == null ? null : Date.parse(v));

function cabecalhosCors(req, origens) {
  const origem = req.headers.get("origin");
  if (origem && origens.includes(origem)) {
    return { "Access-Control-Allow-Origin": origem, "Access-Control-Allow-Headers": "Authorization, Content-Type", "Access-Control-Allow-Methods": "POST, OPTIONS", Vary: "Origin" };
  }
  return {};
}

function urlDoMercadoPago(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && /(^|\.)mercadopago\.com(\.br)?$/.test(u.hostname);
  } catch {
    return false;
  }
}

/**
 * @param {object} deps
 * @param {"cartao_iniciar"|"cartao_cancelar"|"cartao_verificar"|"pix_criar"|"pix_verificar"} deps.acao
 * @param {() => ReturnType<import("./config.mjs").lerConfig>} deps.config
 * @param {() => Promise<Record<string,string>>} deps.chaves   certificados do Firebase Auth
 * @param {() => object} deps.firestore
 * @param {(cfg:object) => object} deps.mercadoPago
 * @param {() => number} [deps.agoraMs]
 * @param {{error:Function}} [deps.log]
 * @param {(prefixo:string)=>string} [deps.gerarId]
 */
export function criarHandlerBilling(deps) {
  const log = deps.log || console;
  const agoraMs = deps.agoraMs || (() => Date.now());
  const gerarId = deps.gerarId || novoId;

  return async function handler(req) {
    const cfg = deps.config();
    const cors = cfg.ok ? cabecalhosCors(req, cfg.origens) : {};
    const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json", ...cors } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json(405, { erro: "metodo_nao_permitido" });
    if (!cfg.ok) {
      log.error(`[billing-${deps.acao}] configuração: ${cfg.erro}`);
      return json(503, { erro: "indisponivel" });
    }

    let usuario;
    try {
      usuario = await verificarIdToken(tokenDoCabecalho(req), { projectId: cfg.projectId, chaves: deps.chaves, agoraMs: agoraMs() });
    } catch (e) {
      if (e instanceof TokenInvalidoError) return json(401, { erro: "nao_autenticado" });
      throw e;
    }

    let corpo = {};
    try {
      const t = await req.text();
      corpo = t ? JSON.parse(t) : {};
    } catch {
      return json(400, { erro: "corpo_invalido" });
    }
    if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return json(400, { erro: "corpo_invalido" });

    const agora = new Date(agoraMs());
    const ctx = { fs: deps.firestore(), mp: deps.mercadoPago(cfg), agora, log, cfg };
    try {
      if (deps.acao === "cartao_iniciar") return await cartaoIniciar(ctx, usuario, json, gerarId);
      if (deps.acao === "cartao_cancelar") return await cartaoCancelar(ctx, usuario, json);
      if (deps.acao === "pix_criar") return await pixCriar(ctx, usuario, json, gerarId);
      if (deps.acao === "pix_verificar") return await pixVerificar(ctx, usuario, corpo, json);
      if (deps.acao === "cartao_verificar") return await cartaoVerificar(ctx, usuario, json);
      return json(404, { erro: "acao_desconhecida" });
    } catch (erro) {
      log.error(`[billing-${deps.acao}] ${erro && erro.message}`);
      return json(erro && erro.status ? 502 : 500, { erro: erro && erro.status ? "falha_no_provedor" : "erro_interno" });
    }
  };
}

const saidaDireito = (d) => ({ estado: d ? d.estado : "sem_assinatura", acessoAte: d && d.acessoAte ? new Date(d.acessoAte).toISOString() : null });

async function cartaoAtivo(ctx, uid) {
  const [direito, assinaturas] = await Promise.all([
    ctx.fs.ler(`assinaturas/${uid}`),
    ctx.fs.buscar("billingAssinaturas", [["uid", "==", uid]]),
  ]);
  const autorizada = assinaturas.find((a) => a.dados.estado === "autorizada");
  const comAcesso = Boolean(direito && direitoLiberaAcesso(direito, ctx.agora.getTime()));
  return {
    direito, assinaturas, autorizada,
    // cartão: não abre outra assinatura enquanto houver uma autorizada no Mercado Pago
    renovando: Boolean(autorizada) || Boolean(direito && direito.renovacaoAutomatica === true && comAcesso),
    // Pix: só é recusado se o cartão está renovando E o acesso ainda vale. Se a
    // cobrança do cartão falhou e o acesso acabou, a pessoa pode pagar com Pix.
    renovandoComAcesso: comAcesso && (Boolean(autorizada) || (direito && direito.renovacaoAutomatica === true)),
  };
}

// ---------------- Cartão ----------------

async function cartaoIniciar(ctx, usuario, json, gerarId) {
  if (!usuario.email) return json(400, { erro: "conta_sem_email" });
  const { renovando } = await cartaoAtivo(ctx, usuario.uid);
  if (renovando) return json(409, { erro: "assinatura_cartao_ja_ativa" });

  const abertos = await ctx.fs.buscar("billingCheckouts", [["uid", "==", usuario.uid]]);
  const reaproveitar = abertos
    .filter((c) => c.dados.estado === "aguardando" && c.dados.initPoint && ctx.agora.getTime() - ms(c.dados.criadoEm) < LIMITES.checkoutReuso)
    .sort((a, b) => ms(b.dados.criadoEm) - ms(a.dados.criadoEm))[0];
  if (reaproveitar) return json(200, { url: reaproveitar.dados.initPoint, reaproveitado: true });

  const id = gerarId("chk");
  await ctx.fs.gravar([{
    caminho: `billingCheckouts/${id}`,
    exigirInexistente: true,
    campos: { uid: usuario.uid, metodo: "cartao_recorrente", provedor: "mercadopago", planoCodigo: PLANO_MENSAL.codigo, estado: "criando", criadoEm: ctx.agora, expiraEm: new Date(ctx.agora.getTime() + 24 * HORA) },
  }]);

  let pre;
  try {
    pre = await ctx.mp.criarAssinatura({
      reason: `${PLANO_MENSAL.nome} — assinatura mensal`,
      external_reference: id,
      payer_email: usuario.email,
      auto_recurring: {
        frequency: PLANO_MENSAL.meses,
        frequency_type: "months",
        transaction_amount: PLANO_MENSAL.valorCentavos / 100,
        currency_id: PLANO_MENSAL.moeda,
      },
      back_url: `${ctx.cfg.appUrl}/?assinatura=retorno`,
      // Assinaturas: o webhook não é configurável pelo painel — a doc manda configurar na criação.
      ...(ctx.cfg.notificationUrl ? { notification_url: ctx.cfg.notificationUrl } : {}),
      status: "pending",
    }, id);
  } catch (erro) {
    await ctx.fs.gravar([{ caminho: `billingCheckouts/${id}`, mesclar: true, campos: { estado: "falha_criacao", atualizadoEm: ctx.agora } }]);
    throw erro;
  }
  // origemCheckoutTeste: só o servidor de teste local (firebase/visual) define; lerConfig() nunca.
  const checkoutDeTeste = Boolean(ctx.cfg.origemCheckoutTeste) && typeof pre?.init_point === "string" && pre.init_point.startsWith(`${ctx.cfg.origemCheckoutTeste}/__teste/`);
  if (!pre || !pre.id || !(urlDoMercadoPago(pre.init_point) || checkoutDeTeste)) {
    await ctx.fs.gravar([{ caminho: `billingCheckouts/${id}`, mesclar: true, campos: { estado: "falha_criacao", atualizadoEm: ctx.agora } }]);
    ctx.log.error("[billing-cartao_iniciar] resposta do Mercado Pago sem id/init_point válido");
    return json(502, { erro: "falha_no_provedor" });
  }

  await ctx.fs.gravar([
    { caminho: `billingCheckouts/${id}`, mesclar: true, campos: { estado: "aguardando", preapprovalId: String(pre.id), initPoint: pre.init_point, atualizadoEm: ctx.agora } },
    {
      caminho: `billingAssinaturas/mp_${pre.id}`,
      exigirInexistente: true,
      campos: {
        uid: usuario.uid, provedor: "mercadopago", metodo: "cartao_recorrente", idProvedor: String(pre.id), planoCodigo: PLANO_MENSAL.codigo,
        externalReference: id, estado: estadoDePreapprovalMercadoPago(pre.status), statusProvedor: String(pre.status || ""), criadoEm: ctx.agora, atualizadoEm: ctx.agora,
      },
    },
  ]);
  await recalcularDireito(ctx, usuario.uid); // estado "pendente" já visível no app
  return json(200, { url: pre.init_point });
}

// "Já paguei" / retorno do checkout: o backend consulta o Mercado Pago (assinatura + parcelas)
// e aplica. O retorno do navegador NUNCA é prova de pagamento.
async function cartaoVerificar(ctx, usuario, json) {
  const assinaturas = (await ctx.fs.buscar("billingAssinaturas", [["uid", "==", usuario.uid]]))
    .filter((a) => a.dados.provedor === "mercadopago" && a.dados.metodo === "cartao_recorrente" && a.dados.idProvedor)
    .sort((a, b) => ms(b.dados.criadoEm) - ms(a.dados.criadoEm));
  const alvo = assinaturas[0];
  if (!alvo) return json(404, { erro: "sem_assinatura_cartao" });
  if (alvo.dados.ultimaVerificacaoEm && ctx.agora.getTime() - ms(alvo.dados.ultimaVerificacaoEm) < LIMITES.intervaloVerificacao) {
    return json(429, { erro: "aguarde_alguns_segundos" });
  }
  await ctx.fs.gravar([{ caminho: `billingAssinaturas/${alvo.id}`, mesclar: true, campos: { ultimaVerificacaoEm: ctx.agora } }]);
  let r = await aplicarAssinatura(ctx, await ctx.mp.lerAssinatura(alvo.dados.idProvedor));
  const busca = await ctx.mp.buscarPagamentosAutorizados(alvo.dados.idProvedor);
  for (const ap of (busca && Array.isArray(busca.results) ? busca.results : []).slice(0, 12)) {
    r = await aplicarPagamentoAutorizado(ctx, ap);
  }
  const direito = r.direito || (await ctx.fs.ler(`assinaturas/${usuario.uid}`));
  return json(200, { liberado: direitoLiberaAcesso(direito, ctx.agora.getTime()), ...saidaDireito(direito) });
}

async function cartaoCancelar(ctx, usuario, json) {
  const { assinaturas } = await cartaoAtivo(ctx, usuario.uid);
  const alvo = assinaturas.find((a) => ["autorizada", "pausada"].includes(a.dados.estado));
  if (!alvo) return json(404, { erro: "sem_assinatura_cartao" });
  await ctx.mp.cancelarAssinatura(alvo.dados.idProvedor);
  const r = await aplicarAssinatura(ctx, await ctx.mp.lerAssinatura(alvo.dados.idProvedor));
  return json(200, saidaDireito(r.direito));
}

// ---------------- Pix ----------------

function dadosPix(order) {
  const pagamento = order && order.transactions && Array.isArray(order.transactions.payments) ? order.transactions.payments[0] : null;
  const pm = (pagamento && pagamento.payment_method) || {};
  return {
    orderId: order && order.id != null ? String(order.id) : null,
    paymentId: pagamento && pagamento.id != null ? String(pagamento.id) : null,
    qrCode: typeof pm.qr_code === "string" ? pm.qr_code : null,
    qrCodeBase64: typeof pm.qr_code_base64 === "string" ? pm.qr_code_base64 : null,
    ticketUrl: typeof pm.ticket_url === "string" && urlDoMercadoPago(pm.ticket_url) ? pm.ticket_url : null,
    expiraEmTexto: (pagamento && (pagamento.date_of_expiration || pagamento.expiration_date)) || order.expiration_date || null,
  };
}

const saidaPix = (id, d, reaproveitado) => ({
  pagamentoId: id,
  qrCode: d.qrCode,
  qrCodeBase64: d.qrCodeBase64 || null,
  ticketUrl: d.ticketUrl || null,
  expiraEm: d.expiraEm ? new Date(d.expiraEm).toISOString() : null,
  valorCentavos: d.valorCentavos,
  moeda: d.moeda,
  reaproveitado,
});

async function pixCriar(ctx, usuario, json, gerarId) {
  if (!usuario.email) return json(400, { erro: "conta_sem_email" });
  const { renovandoComAcesso } = await cartaoAtivo(ctx, usuario.uid);
  if (renovandoComAcesso) return json(409, { erro: "assinatura_cartao_ja_ativa" });

  const agoraMs = ctx.agora.getTime();
  const meus = (await ctx.fs.buscar("billingPagamentos", [["uid", "==", usuario.uid]])).filter((p) => p.dados.metodo === "pix_avulso");
  const aberto = meus
    .filter((p) => p.dados.estado === "pendente" && p.dados.qrCode && ms(p.dados.expiraEm) - agoraMs > LIMITES.pixMargemReuso)
    .sort((a, b) => ms(b.dados.expiraEm) - ms(a.dados.expiraEm))[0];
  if (aberto) return json(200, saidaPix(aberto.id, aberto.dados, true));
  if (meus.filter((p) => agoraMs - ms(p.dados.criadoEm) < 24 * HORA).length >= LIMITES.pixPorDia) return json(429, { erro: "limite_de_cobrancas" });

  const id = gerarId("pix");
  const base = {
    uid: usuario.uid, provedor: "mercadopago", metodo: "pix_avulso", tipo: "pix_avulso", planoCodigo: PLANO_MENSAL.codigo,
    valorCentavos: PLANO_MENSAL.valorCentavos, moeda: PLANO_MENSAL.moeda, meses: PLANO_MENSAL.meses, estado: "criando", criadoEm: ctx.agora,
  };
  await ctx.fs.gravar([{ caminho: `billingPagamentos/${id}`, exigirInexistente: true, campos: base }]);

  const valor = valorProvedorDeCentavos(PLANO_MENSAL.valorCentavos);
  let order;
  try {
    order = await ctx.mp.criarOrder({
      type: "online",
      processing_mode: "automatic",
      total_amount: valor,
      external_reference: id,
      // pagadorTeste: só o laboratório (services/billing/sandbox) define — dados de teste oficiais do
      // Mercado Pago (first_name "APRO" aprova o Pix no sandbox). lerConfig() nunca define.
      payer: ctx.cfg.pagadorTeste ? { email: ctx.cfg.pagadorTeste.email, first_name: ctx.cfg.pagadorTeste.first_name } : { email: usuario.email },
      transactions: { payments: [{ amount: valor, payment_method: { id: "pix", type: "bank_transfer" }, expiration_time: "P1D" }] },
    }, id);
  } catch (erro) {
    await ctx.fs.gravar([{ caminho: `billingPagamentos/${id}`, mesclar: true, campos: { estado: "falha_criacao", atualizadoEm: ctx.agora } }]);
    throw erro;
  }
  const d = dadosPix(order);
  if (!d.orderId || !d.qrCode) {
    await ctx.fs.gravar([{ caminho: `billingPagamentos/${id}`, mesclar: true, campos: { estado: "falha_criacao", atualizadoEm: ctx.agora } }]);
    ctx.log.error("[billing-pix_criar] resposta do Mercado Pago sem order/qr_code");
    return json(502, { erro: "falha_no_provedor" });
  }
  const expiraEm = d.expiraEmTexto && !Number.isNaN(Date.parse(d.expiraEmTexto)) ? new Date(d.expiraEmTexto) : new Date(agoraMs + 24 * HORA);
  const campos = {
    estado: "pendente", orderId: d.orderId, paymentId: d.paymentId, qrCode: d.qrCode, qrCodeBase64: d.qrCodeBase64,
    ticketUrl: d.ticketUrl, expiraEm, statusProvedor: String(order.status || ""), atualizadoEm: ctx.agora,
  };
  await ctx.fs.gravar([{ caminho: `billingPagamentos/${id}`, mesclar: true, campos }]);
  await recalcularDireito(ctx, usuario.uid); // pixPendenteAte: o app mostra "Pix pendente"
  return json(200, saidaPix(id, { ...base, ...campos }, false));
}

async function pixVerificar(ctx, usuario, corpo, json) {
  const id = corpo.pagamentoId;
  if (typeof id !== "string" || !RE_REF_PIX.test(id)) return json(400, { erro: "pagamento_invalido" });
  const doc = await ctx.fs.ler(`billingPagamentos/${id}`);
  if (!doc || doc.uid !== usuario.uid) return json(404, { erro: "pagamento_nao_encontrado" });
  if (!doc.orderId) return json(200, { pagamento: doc.estado, ...saidaDireito(await ctx.fs.ler(`assinaturas/${usuario.uid}`)) });
  if (doc.ultimaVerificacaoEm && ctx.agora.getTime() - ms(doc.ultimaVerificacaoEm) < LIMITES.intervaloVerificacao) {
    return json(429, { erro: "aguarde_alguns_segundos" });
  }
  await ctx.fs.gravar([{ caminho: `billingPagamentos/${id}`, mesclar: true, campos: { ultimaVerificacaoEm: ctx.agora } }]);
  const r = await aplicarOrder(ctx, await ctx.mp.lerOrder(doc.orderId));
  const atualizado = await ctx.fs.ler(`billingPagamentos/${id}`);
  return json(200, { pagamento: atualizado ? atualizado.estado : doc.estado, ...saidaDireito(r.direito || (await ctx.fs.ler(`assinaturas/${usuario.uid}`))) });
}
