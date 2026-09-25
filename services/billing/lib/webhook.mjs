// Webhook do Mercado Pago (POST /billing/webhook/mercadopago).
//
// Ordem de defesa:
//  1. só POST;
//  2. trava de ambiente (MP_AMBIENTE / MP_PERMITIR_PRODUCAO);
//  3. assinatura x-signature (HMAC com a chave secreta da aplicação);
//  4. evento de produção recusado com 503 enquanto o ambiente é "teste"
//     (o Mercado Pago reenvia a cada 15 min, nada se perde ao liberar);
//  5. conta de destino (user_id) confere com MP_USER_ID, quando configurado;
//  6. NUNCA usa o corpo como verdade: busca o recurso na API e aplica;
//  7. erros internos só no log; resposta genérica (o MP reenvia se != 2xx).

import { createHash } from "node:crypto";
import { verificarAssinaturaMercadoPago } from "./mp-assinatura.mjs";
import { aplicarOrder, aplicarAssinatura, aplicarPagamentoAutorizado } from "./processar.mjs";

const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
const texto = (status, corpo) => new Response(corpo, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

/**
 * @param {object} deps
 * @param {() => ReturnType<import("./config.mjs").lerConfig>} deps.config
 * @param {() => object} deps.firestore
 * @param {(cfg:object) => object} deps.mercadoPago
 * @param {() => number} [deps.agoraMs]
 * @param {{error:Function}} [deps.log]
 */
export function criarHandlerWebhookMercadoPago(deps) {
  const log = deps.log || console;
  const agoraMs = deps.agoraMs || (() => Date.now());

  return async function handler(req) {
    if (req.method !== "POST") return texto(405, "Método não permitido");
    const cfg = deps.config();
    if (!cfg.ok) {
      log.error(`[billing-webhook] configuração: ${cfg.erro}`);
      return texto(503, "Indisponível");
    }
    if (!cfg.segredosWebhook.length) {
      log.error("[billing-webhook] MP_WEBHOOK_SECRET não configurado");
      return texto(503, "Indisponível");
    }

    const url = new URL(req.url);
    const bruto = await req.text();
    let corpo = {};
    if (bruto) {
      try {
        corpo = JSON.parse(bruto);
      } catch {
        return texto(400, "Corpo inválido");
      }
    }
    const dataId = url.searchParams.get("data.id") || url.searchParams.get("id") || (corpo.data && corpo.data.id != null ? String(corpo.data.id) : null);
    const tipo = url.searchParams.get("type") || url.searchParams.get("topic") || (typeof corpo.type === "string" ? corpo.type : null);
    const requestId = req.headers.get("x-request-id");

    if (!verificarAssinaturaMercadoPago({ xSignature: req.headers.get("x-signature"), xRequestId: requestId, dataId, segredos: cfg.segredosWebhook, agoraMs: agoraMs() })) {
      return texto(401, "Assinatura inválida");
    }
    if (!dataId || !RE_ID.test(dataId) || !tipo) return texto(400, "Notificação inválida");

    if (corpo.live_mode === true && cfg.ambiente !== "producao") {
      log.error(`[billing-webhook] evento de PRODUÇÃO (${tipo} ${dataId}) recusado: ambiente = teste`);
      return texto(503, "Produção desativada");
    }
    if (corpo.live_mode === false && cfg.ambiente === "producao") return json(200, { recebido: true, estado: "ignorado_evento_de_teste" });
    if (cfg.userId && corpo.user_id != null && String(corpo.user_id) !== cfg.userId) {
      log.error(`[billing-webhook] user_id inesperado em ${tipo} ${dataId}`);
      return json(200, { recebido: true, estado: "ignorado_outra_conta" });
    }

    const agora = new Date(agoraMs());
    const fs = deps.firestore();
    const ctx = { fs, mp: deps.mercadoPago(cfg), agora, log };
    try {
      let resultado;
      if (tipo === "order") resultado = await aplicarOrder(ctx, await ctx.mp.lerOrder(dataId));
      else if (tipo === "subscription_preapproval") resultado = await aplicarAssinatura(ctx, await ctx.mp.lerAssinatura(dataId));
      else if (tipo === "subscription_authorized_payment") resultado = await aplicarPagamentoAutorizado(ctx, await ctx.mp.lerPagamentoAutorizado(dataId));
      else resultado = { estado: "ignorado_tipo", uid: null };

      // Registro para auditoria (não é a trava de idempotência: o
      // processamento em si é idempotente). Sem dados pessoais.
      const idEvento = "mp_" + createHash("sha256").update(`${tipo}|${dataId}|${requestId || ""}`).digest("hex").slice(0, 40);
      await fs.gravar([{
        caminho: `billingEventos/${idEvento}`,
        mesclar: true,
        campos: { provedor: "mercadopago", tipo, recursoId: dataId, acao: typeof corpo.action === "string" ? corpo.action.slice(0, 80) : null, estado: resultado.estado, uid: resultado.uid || null, liveMode: corpo.live_mode === true, processadoEm: agora },
      }]);
      return json(200, { recebido: true, estado: resultado.estado });
    } catch (erro) {
      log.error(`[billing-webhook] erro processando ${tipo} ${dataId}: ${erro && erro.message}`);
      return texto(500, "Erro interno");
    }
  };
}
