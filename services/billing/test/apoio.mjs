// Falsos para testar o billing sem rede, sem Firestore e sem Mercado Pago.
// Nenhuma credencial real: chaves geradas na hora, segredos inventados.

import { generateKeyPairSync, createSign } from "node:crypto";

// ---------------- Firestore em memória (mesma interface do firestore-rest) ----------------

export class FirestoreFalso {
  constructor(inicial = {}) {
    this.docs = new Map(Object.entries(inicial).map(([k, v]) => [k, structuredClone(v)]));
    this.commits = 0;
  }
  async ler(caminho) {
    return this.docs.has(caminho) ? structuredClone(this.docs.get(caminho)) : null;
  }
  async gravar(escritas) {
    for (const e of escritas) {
      if (e.exigirInexistente && this.docs.has(e.caminho)) throw Object.assign(new Error("já existe"), { status: 409 });
      if (e.exigirExistente && !this.docs.has(e.caminho)) throw Object.assign(new Error("não existe"), { status: 404 });
    }
    for (const e of escritas) {
      const campos = structuredClone(e.campos);
      this.docs.set(e.caminho, e.mesclar && this.docs.has(e.caminho) ? { ...this.docs.get(e.caminho), ...campos } : campos);
    }
    this.commits++;
  }
  async buscar(colecao, filtros, { limite = 500 } = {}) {
    const r = [];
    for (const [caminho, dados] of this.docs) {
      const partes = caminho.split("/");
      if (partes.length !== 2 || partes[0] !== colecao) continue;
      if (filtros.every(([campo, op, valor]) => op === "==" && dados[campo] === valor)) r.push({ id: partes[1], dados: structuredClone(dados) });
    }
    return r.slice(0, limite);
  }
  async emTransacao(fn) {
    const r = await fn({ ler: (c) => this.ler(c), buscar: (c, f, o) => this.buscar(c, f, o) });
    await this.gravar(r.escritas || []);
    return r;
  }
  dados(caminho) {
    return this.docs.get(caminho);
  }
}

// ---------------- Mercado Pago simulado ----------------

export class MercadoPagoFalso {
  constructor() {
    this.assinaturas = new Map();
    this.parcelas = new Map();
    this.orders = new Map();
    this.chamadas = [];
    this.seq = 1000;
    this.falharProxima = null;
  }
  #registrar(nome, ...args) {
    this.chamadas.push({ nome, args: structuredClone(args) });
    if (this.falharProxima) {
      const status = this.falharProxima;
      this.falharProxima = null;
      throw Object.assign(new Error(`Mercado Pago falso: HTTP ${status}`), { status });
    }
  }
  async criarAssinatura(corpo, idem) {
    this.#registrar("criarAssinatura", corpo, idem);
    const id = `pre${this.seq++}`;
    const pre = { id, status: "pending", external_reference: corpo.external_reference, auto_recurring: corpo.auto_recurring, payer_email: corpo.payer_email, init_point: `https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id=${id}` };
    this.assinaturas.set(id, pre);
    return structuredClone(pre);
  }
  async lerAssinatura(id) {
    this.#registrar("lerAssinatura", id);
    if (!this.assinaturas.has(id)) throw Object.assign(new Error("404"), { status: 404 });
    return structuredClone(this.assinaturas.get(id));
  }
  async cancelarAssinatura(id) {
    this.#registrar("cancelarAssinatura", id);
    this.assinaturas.get(id).status = "cancelled";
    return structuredClone(this.assinaturas.get(id));
  }
  async lerPagamentoAutorizado(id) {
    this.#registrar("lerPagamentoAutorizado", id);
    if (!this.parcelas.has(id)) throw Object.assign(new Error("404"), { status: 404 });
    return structuredClone(this.parcelas.get(id));
  }
  async buscarPagamentosAutorizados(preId) {
    this.#registrar("buscarPagamentosAutorizados", preId);
    return { results: [...this.parcelas.values()].filter((p) => p.preapproval_id === preId).map((p) => structuredClone(p)) };
  }
  async criarOrder(corpo, idem) {
    this.#registrar("criarOrder", corpo, idem);
    const id = `ORD${this.seq++}`;
    const order = {
      id, status: "action_required", status_detail: "waiting_transfer", total_amount: corpo.total_amount, external_reference: corpo.external_reference, currency_id: "BRL",
      transactions: { payments: [{ id: `PAY${this.seq++}`, amount: corpo.transactions.payments[0].amount, status: "action_required", payment_method: { id: "pix", type: "bank_transfer", qr_code: "00020126PIXCOPIAECOLA", qr_code_base64: "iVBORw0KGgo=", ticket_url: "https://www.mercadopago.com.br/payments/123/ticket" }, date_of_expiration: "2026-10-11T12:00:00.000Z" }] },
    };
    this.orders.set(id, order);
    return structuredClone(order);
  }
  async lerOrder(id) {
    this.#registrar("lerOrder", id);
    if (!this.orders.has(id)) throw Object.assign(new Error("404"), { status: 404 });
    return structuredClone(this.orders.get(id));
  }
  // ---- o que o "cliente" faz fora do nosso sistema ----
  autorizarAssinatura(id) {
    Object.assign(this.assinaturas.get(id), { status: "authorized", payer_id: 77, next_payment_date: "2026-11-10T12:00:00.000Z" });
  }
  cobrarParcela(preId, { status = "approved", data = "2026-10-10T12:00:00.000Z", valor = 19.9 } = {}) {
    const id = `ap${this.seq++}`;
    this.parcelas.set(id, { id, preapproval_id: preId, transaction_amount: valor, currency_id: "BRL", status: "processed", payment: { id: this.seq++, status, date_approved: status === "approved" ? data : undefined } });
    return id;
  }
  pagarPix(orderId, { data = "2026-10-10T12:00:00.000Z" } = {}) {
    const o = this.orders.get(orderId);
    Object.assign(o, { status: "processed", status_detail: "accredited", last_updated_date: data });
    Object.assign(o.transactions.payments[0], { status: "processed", date_approved: data });
  }
}

// ---------------- ID token do Firebase (chave gerada no teste) ----------------

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const PEM_TESTE = publicKey.export({ type: "spki", format: "pem" });
export const chavesTeste = async () => ({ k1: PEM_TESTE });
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");

export function tokenDe(uid, { email = `${uid}@exemplo.test`, agoraMs = Date.now(), projectId = "demo-metaviva" } = {}) {
  const s = Math.floor(agoraMs / 1000);
  const cab = b64({ alg: "RS256", kid: "k1", typ: "JWT" });
  const corpo = b64({ sub: uid, aud: projectId, iss: `https://securetoken.google.com/${projectId}`, iat: s - 10, exp: s + 3600, auth_time: s - 10, ...(email ? { email } : {}) });
  const assinador = createSign("RSA-SHA256");
  assinador.update(`${cab}.${corpo}`);
  return `${cab}.${corpo}.${assinador.sign(privateKey).toString("base64url")}`;
}

export const CONFIG_TESTE = Object.freeze({
  ok: true, ambiente: "teste", accessToken: "TESTE-token-inventado", segredosWebhook: ["segredo-webhook-inventado"],
  userId: "999", appUrl: "https://meta-viva.vercel.app", origens: ["https://meta-viva.vercel.app"], projectId: "demo-metaviva",
});

export const logMudo = { error() {}, log() {} };
