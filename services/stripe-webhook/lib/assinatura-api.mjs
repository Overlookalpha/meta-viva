// API de assinatura para site e apps (checkout e portal do cliente).
// Substitui, no futuro, o Payment Link fixo do index.html: o uid vem do token
// verificado (não de um parâmetro que qualquer um pode editar na URL).
//
// ATENÇÃO iOS/Android: vender assinatura digital DENTRO do app móvel via
// Stripe esbarra nas regras da App Store (3.1.1) e do Google Play (billing).
// Ver docs/v2/ASSINATURA.md antes de ligar isso no app.

import { verificarIdToken, tokenDoCabecalho, TokenInvalidoError } from "./firebase-id-token.mjs";

const json = (status, corpo, extra = {}) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json", ...extra } });

/** Codifica objeto aninhado no formato de formulário do Stripe (a[b][0][c]=x). */
export function formularioStripe(obj, prefixo = "", params = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const chave = prefixo ? `${prefixo}[${k}]` : k;
    if (typeof v === "object") formularioStripe(v, chave, params);
    else params.append(chave, String(v));
  }
  return params;
}

/**
 * @param {object} deps
 * @param {"checkout"|"portal"} deps.acao
 * @param {(nome:string)=>string|undefined} deps.env
 * @param {() => Promise<Record<string,string>>} deps.chaves
 * @param {() => object} deps.firestore
 * @param {(req:Request)=>object} deps.cors
 * @param {typeof fetch} [deps.fetch]
 */
export function criarHandlerAssinatura(deps) {
  const f = deps.fetch || fetch;
  return async function handler(req) {
    const cors = deps.cors(req);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (req.method !== "POST") return json(405, { erro: "metodo_nao_permitido" }, cors);

    const segredoStripe = deps.env("STRIPE_SECRET_KEY");
    if (!segredoStripe) return json(500, { erro: "configuracao_incompleta" }, cors);
    if (segredoStripe.startsWith("sk_live_") && deps.env("STRIPE_PERMITIR_LIVE") !== "sim") {
      return json(503, { erro: "modo_live_desativado" }, cors);
    }

    let usuario;
    try {
      usuario = await verificarIdToken(tokenDoCabecalho(req), { projectId: deps.env("FIREBASE_PROJECT_ID"), chaves: deps.chaves });
    } catch (e) {
      if (e instanceof TokenInvalidoError) return json(401, { erro: "nao_autenticado" }, cors);
      throw e;
    }

    const assinatura = await deps.firestore().ler(`assinaturas/${usuario.uid}`);
    const appUrl = deps.env("APP_URL") || "https://meta-viva.vercel.app";
    let url, corpo;
    if (deps.acao === "checkout") {
      if (assinatura && assinatura.ativa === true) return json(409, { erro: "assinatura_ja_ativa" }, cors);
      const precoId = deps.env("STRIPE_PRICE_ID");
      if (!precoId) return json(500, { erro: "configuracao_incompleta" }, cors);
      url = "https://api.stripe.com/v1/checkout/sessions";
      corpo = formularioStripe({
        mode: "subscription",
        line_items: [{ price: precoId, quantity: 1 }],
        client_reference_id: usuario.uid,
        metadata: { uid: usuario.uid },
        subscription_data: { metadata: { uid: usuario.uid } },
        ...(assinatura && assinatura.stripeCustomerId ? { customer: assinatura.stripeCustomerId } : usuario.email ? { customer_email: usuario.email } : {}),
        success_url: `${appUrl}/?assinatura=sucesso`,
        cancel_url: `${appUrl}/?assinatura=cancelada`,
      });
    } else {
      if (!assinatura || !assinatura.stripeCustomerId) return json(404, { erro: "sem_assinatura" }, cors);
      url = "https://api.stripe.com/v1/billing_portal/sessions";
      corpo = formularioStripe({ customer: assinatura.stripeCustomerId, return_url: appUrl });
    }

    const resp = await f(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${segredoStripe}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: corpo,
    });
    if (!resp.ok) {
      console.error(`[assinatura-${deps.acao}] Stripe HTTP ${resp.status}`);
      return json(502, { erro: "falha_no_stripe" }, cors);
    }
    const sessao = await resp.json();
    return json(200, { url: sessao.url }, cors);
  };
}
