// Cliente mínimo da API do Mercado Pago (sem SDK, sem dependências).
// O Access Token só existe aqui, no backend. Nunca vai para o navegador,
// nunca aparece em log (os erros registram só método, rota e HTTP status).
//
// Endpoints usados (documentação oficial, ver docs/v2/BILLING.md):
//   POST /preapproval                    assinatura sem plano, status pending -> init_point
//   GET  /preapproval/{id}
//   PUT  /preapproval/{id}               cancelar
//   GET  /authorized_payments/{id}       parcela de uma assinatura
//   GET  /authorized_payments/search     parcelas de uma assinatura (reconciliação)
//   POST /v1/orders                      Pix (Checkout Transparente / Orders API)
//   GET  /v1/orders/{id}

export const BASE_MP = "https://api.mercadopago.com";
const RE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export class ErroMercadoPago extends Error {
  constructor(metodo, rota, status) {
    super(`Mercado Pago ${metodo} ${rota}: HTTP ${status}`);
    this.status = status;
  }
}

function idSeguro(id) {
  const s = String(id ?? "");
  if (!RE_ID.test(s)) throw new TypeError("ID do Mercado Pago inválido");
  return encodeURIComponent(s);
}

/**
 * @param {object} p
 * @param {string} p.accessToken
 * @param {typeof fetch} [p.fetch]
 */
export function criarClienteMercadoPago({ accessToken, fetch: f = fetch }) {
  if (!accessToken) throw new Error("Access Token ausente");

  async function chamar(metodo, rota, { corpo, idempotencia } = {}) {
    const headers = { Authorization: `Bearer ${accessToken}`, Accept: "application/json" };
    if (corpo !== undefined) headers["Content-Type"] = "application/json";
    if (idempotencia) headers["X-Idempotency-Key"] = idempotencia;
    const resp = await f(`${BASE_MP}${rota}`, { method: metodo, headers, body: corpo !== undefined ? JSON.stringify(corpo) : undefined });
    if (!resp.ok) throw new ErroMercadoPago(metodo, rota.split("?")[0], resp.status);
    return resp.json();
  }

  return {
    criarAssinatura: async (corpo, idempotencia) => chamar("POST", "/preapproval", { corpo, idempotencia }),
    lerAssinatura: async (id) => chamar("GET", `/preapproval/${idSeguro(id)}`),
    cancelarAssinatura: async (id) => chamar("PUT", `/preapproval/${idSeguro(id)}`, { corpo: { status: "cancelled" } }),
    lerPagamentoAutorizado: async (id) => chamar("GET", `/authorized_payments/${idSeguro(id)}`),
    // sandbox: "&limit=50" responde HTTP 400 — buscar sem limit
    buscarPagamentosAutorizados: async (preapprovalId) => chamar("GET", `/authorized_payments/search?preapproval_id=${idSeguro(preapprovalId)}`),
    criarOrder: async (corpo, idempotencia) => chamar("POST", "/v1/orders", { corpo, idempotencia }),
    lerOrder: async (id) => chamar("GET", `/v1/orders/${idSeguro(id)}`),
  };
}
