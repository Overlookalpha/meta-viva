// Handler do webhook do Stripe (independente da Netlify para ser testável).
//
// Mudanças em relação ao webhook que está hoje em produção:
//  - REMOVIDA a rota GET de diagnóstico (porta insegura da auditoria);
//  - só aceita POST;
//  - erros internos NÃO voltam na resposta (só no log do servidor);
//  - idempotência por event.id (stripeEventos/{id}) na MESMA escrita atômica;
//  - eventos fora de ordem não sobrescrevem estado mais novo;
//  - eventos livemode são recusados enquanto STRIPE_PERMITIR_LIVE != "sim"
//    (o Stripe reenvia por até 3 dias, então nada se perde ao liberar).

import { verificarAssinaturaStripe } from "./stripe-assinatura.mjs";
import { processarEvento } from "./eventos.mjs";

const json = (status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json" } });
const texto = (status, corpo) => new Response(corpo, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });

/**
 * @param {object} deps
 * @param {() => string[]} deps.segredos
 * @param {() => boolean} deps.liveLiberado
 * @param {() => object} deps.firestore   cliente de firestore-rest.mjs
 * @param {() => number} [deps.agoraMs]
 * @param {{error:Function}} [deps.log]
 */
export function criarHandlerWebhook(deps) {
  const log = deps.log || console;
  const agoraMs = deps.agoraMs || (() => Date.now());

  return async function handler(req) {
    if (req.method !== "POST") return texto(405, "Método não permitido");

    const segredos = deps.segredos().filter(Boolean);
    if (!segredos.length) {
      log.error("[stripe-webhook] STRIPE_WEBHOOK_SECRET não configurado");
      return texto(500, "Configuração incompleta");
    }

    const payload = await req.text();
    if (!verificarAssinaturaStripe(payload, req.headers.get("stripe-signature"), segredos, Math.floor(agoraMs() / 1000))) {
      return texto(400, "Assinatura inválida");
    }

    let evento;
    try {
      evento = JSON.parse(payload);
    } catch {
      return texto(400, "Corpo inválido");
    }
    if (!evento || typeof evento.id !== "string" || !/^evt_[A-Za-z0-9_]+$/.test(evento.id)) return texto(400, "Evento inválido");

    if (evento.livemode === true && !deps.liveLiberado()) {
      log.error(`[stripe-webhook] evento LIVE ${evento.id} recusado: STRIPE_PERMITIR_LIVE não está ativo`);
      return texto(503, "Modo live desativado");
    }

    try {
      const fs = deps.firestore();
      const registro = await fs.ler(`stripeEventos/${evento.id}`);
      if (registro && registro.estado && registro.estado !== "erro") return json(200, { recebido: true, duplicado: true });

      const agora = new Date(agoraMs());
      const resultado = await processarEvento(evento, {
        agora,
        buscarUidPorCliente: async (customerId) => {
          const mapa = await fs.ler(`stripeClientes/${customerId}`);
          if (mapa && mapa.uid) return mapa.uid;
          const legado = await fs.buscarUm("usuarios", "stripeCustomerId", customerId); // compatibilidade
          return legado ? legado.id : null;
        },
        lerAssinatura: (uid) => fs.ler(`assinaturas/${uid}`),
        usuarioExiste: async (uid) => (await fs.ler(`usuarios/${uid}`)) !== null,
      });

      await fs.gravar([
        ...resultado.escritas,
        {
          caminho: `stripeEventos/${evento.id}`,
          campos: {
            tipo: String(evento.type || ""), estado: resultado.estado, uid: resultado.uid,
            criadoNoStripeEm: evento.created, livemode: Boolean(evento.livemode), processadoEm: agora,
          },
        },
      ]);
      return json(200, { recebido: true, estado: resultado.estado });
    } catch (erro) {
      // Detalhe só no log. O Stripe vai reenviar (resposta != 2xx).
      log.error(`[stripe-webhook] erro processando ${evento.id}:`, erro);
      return texto(500, "Erro interno");
    }
  };
}
