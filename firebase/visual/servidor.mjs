// Teste VISUAL local da assinatura — sem produção.
//
//   cd firebase && npm run visual        (Java 21 no PATH)  ->  http://localhost:5178
//
// O que este servidor garante:
//  - só inicia DENTRO do emulador do Firebase (projeto demo-*): FIRESTORE_EMULATOR_HOST
//    e FIREBASE_AUTH_EMULATOR_HOST precisam existir; senão, recusa;
//  - entrega o index.html REAL com a configuração do Firebase trocada pelos
//    emuladores (Auth 9099, Firestore 8085, Storage 9199). O arquivo index.html
//    não é alterado; se alguma troca falhar, o servidor não entrega a página;
//  - cabeçalho Content-Security-Policy: o navegador só pode se conectar a este
//    servidor, aos emuladores e às CDNs de bibliotecas. *.googleapis.com e o
//    Firebase de produção ficam BLOQUEADOS pelo próprio navegador;
//  - billing ligado ao backend REAL (services/billing) com Mercado Pago SIMULADO
//    (MercadoPagoFalso): nenhuma credencial, nenhuma chamada ao Mercado Pago;
//  - painel "🧪 Teste local" para montar cada estado de assinatura pelos fluxos reais.

import { createServer } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { join, normalize } from "node:path";
import { criarClienteFirestore } from "../../services/stripe-webhook/lib/firestore-rest.mjs";
import { criarHandlerBilling } from "../../services/billing/lib/api.mjs";
import { aplicarAssinatura, aplicarPagamentoAutorizado, aplicarOrder } from "../../services/billing/lib/processar.mjs";
import { MercadoPagoFalso, chavesTeste, tokenDe } from "../../services/billing/test/apoio.mjs";
import { somarMesesInstante } from "../../packages/core/src/index.mjs";

const PORTA = 5178;
const ORIGEM = `http://localhost:${PORTA}`;
const PROJETO = "demo-metaviva";
const RAIZ = fileURLToPath(new URL("../../", import.meta.url));
const DIA = 86_400_000;

// ---------------- trava: só com emulador ----------------
const hostFirestore = process.env.FIRESTORE_EMULATOR_HOST;
const hostAuth = process.env.FIREBASE_AUTH_EMULATOR_HOST;
if (!hostFirestore || !hostAuth) {
  console.error("Recusado: rode dentro do emulador (cd firebase && npm run visual). FIRESTORE_EMULATOR_HOST/FIREBASE_AUTH_EMULATOR_HOST ausentes.");
  process.exit(2);
}
if (process.env.GCLOUD_PROJECT && !process.env.GCLOUD_PROJECT.startsWith("demo-")) {
  console.error(`Recusado: projeto ${process.env.GCLOUD_PROJECT} não é demo-*.`);
  process.exit(2);
}

const fs = criarClienteFirestore({ projectId: PROJETO, emuladorHost: hostFirestore, obterToken: async () => "owner" });

// ---------------- Mercado Pago simulado ----------------
function pngQrFalso() {
  // PNG 200x200 com um padrão em grade (só para a tela ter uma imagem). NÃO é um Pix válido.
  const n = 200, bloco = 8;
  const linhas = [];
  for (let y = 0; y < n; y++) {
    const l = Buffer.alloc(1 + n);
    for (let x = 0; x < n; x++) {
      const bx = Math.floor(x / bloco), by = Math.floor(y / bloco);
      const canto = (bx < 7 && by < 7) || (bx > 17 && by < 7) || (bx < 7 && by > 17);
      const moldura = canto && (bx % 18 === 0 || by % 18 === 0 || bx % 18 === 6 || by % 18 === 6 || (bx % 18 >= 2 && bx % 18 <= 4 && by % 18 >= 2 && by % 18 <= 4));
      const escuro = canto ? moldura : ((bx * 7 + by * 13 + bx * by) % 3 === 0);
      l[1 + x] = escuro ? 0 : 255;
    }
    linhas.push(l);
  }
  const crc = (buf) => { let c = ~0; for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1)); } return ~c >>> 0; };
  const chunk = (tipo, dados) => { const t = Buffer.from(tipo); const len = Buffer.alloc(4); len.writeUInt32BE(dados.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, dados]))); return Buffer.concat([len, t, dados, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(n, 0); ihdr.writeUInt32BE(n, 4); ihdr[8] = 8; ihdr[9] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(linhas))), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}
const QR_FALSO = pngQrFalso();

class MercadoPagoLocal extends MercadoPagoFalso {
  async criarAssinatura(corpo, idem) {
    const pre = await super.criarAssinatura(corpo, idem);
    const url = `${ORIGEM}/__teste/checkout?pre=${pre.id}`;
    this.assinaturas.get(pre.id).init_point = url;
    return { ...pre, init_point: url };
  }
  async criarOrder(corpo, idem) {
    const o = await super.criarOrder(corpo, idem);
    const pm = this.orders.get(o.id).transactions.payments[0];
    Object.assign(pm.payment_method, { qr_code: "00020126SIMULADO-TESTE-LOCAL-NAO-PAGAR5204000053039865406" + "19.90", qr_code_base64: QR_FALSO, ticket_url: undefined });
    pm.date_of_expiration = new Date(Date.now() + DIA).toISOString();
    return structuredClone(this.orders.get(o.id));
  }
}
const mp = new MercadoPagoLocal();

const CONFIG = Object.freeze({
  ok: true, ambiente: "teste", accessToken: "SIMULADO", segredosWebhook: ["simulado"], userId: null,
  appUrl: ORIGEM, origens: [ORIGEM], projectId: PROJETO, origemCheckoutTeste: ORIGEM,
});
const handlers = Object.fromEntries(["cartao_iniciar", "cartao_cancelar", "pix_criar", "pix_verificar"].map((acao) => [acao,
  criarHandlerBilling({ acao, config: () => CONFIG, chaves: chavesTeste, firestore: () => fs, mercadoPago: () => mp, log: console })]));
const ctx = () => ({ fs, mp, agora: new Date(), log: console });

// ---------------- estado do teste ----------------
let lancamentoDias = null; // null = L pendente; número = L foi há N dias

// Token do emulador (sem assinatura) -> uid. Só aceitável porque é o emulador.
function usuarioDoEmulador(req) {
  const h = req.headers.authorization || "";
  const partes = h.startsWith("Bearer ") ? h.slice(7).split(".") : [];
  if (partes.length < 2) return null;
  try {
    const c = JSON.parse(Buffer.from(partes[1], "base64url").toString("utf8"));
    if (c.aud !== PROJETO || c.iss !== `https://securetoken.google.com/${PROJETO}`) return null;
    return { uid: c.user_id || c.sub, email: c.email || `${c.user_id}@teste.local` };
  } catch {
    return null;
  }
}

async function chamarHandler(acao, usuario, corpo = {}) {
  const req = new Request(`${ORIGEM}/billing/x`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenDe(usuario.uid, { email: usuario.email, projectId: PROJETO })}`, "Content-Type": "application/json", Origin: ORIGEM },
    body: JSON.stringify(corpo),
  });
  const resp = await handlers[acao](req);
  return { status: resp.status, corpo: await resp.json() };
}

// ---------------- cenários (pelos fluxos reais do backend) ----------------
const CENARIOS = {
  teste_ativo: "Conta nova — teste grátis ativo",
  teste_encerrado: "Conta nova — teste grátis encerrado",
  pix_pendente: "Pix gerado e ainda não pago",
  pix_ativo: "Pix pago há 5 dias (ativa)",
  pix_vence_breve: "Pix — vence em 2 dias",
  pix_carencia: "Pix — venceu ontem (carência)",
  pix_vencido: "Pix — vencido (passou a carência)",
  cartao_ativo: "Cartão ativo, renovação automática",
  cartao_em_atraso: "Cartão — cobrança falhou, na carência",
  cartao_falhou: "Cartão — renovação não aprovada (bloqueado)",
  cartao_cancelado_ate: "Cartão cancelado, acesso até o fim do período",
  cartao_cancelado_fim: "Cartão cancelado, período encerrado",
  conta_antiga: "Conta anterior a 06/09/2026",
  stripe_teste: "assinaturaAtiva:true (Stripe de teste)",
};

async function limparBanco() {
  const r = await fetch(`http://${hostFirestore}/emulator/v1/projects/${PROJETO}/databases/(default)/documents`, { method: "DELETE" });
  if (!r.ok) throw new Error(`limpar emulador: HTTP ${r.status}`);
}

function legado(usuario, extra = {}) {
  return { nome: "Pessoa de Teste", email: usuario.email, criadoEm: new Date(Date.now() - 25 * 3_600_000), rendaBase: 3000, saldo: 1250, reserva: 400,
    moeda: "R$", perfil: "Em Evolução", meta: 300, entradas: [], saidas: [], categorias: [], contas: [], desafios: [], reservaHistorico: [], ...extra };
}

const mesesAtras = (n, ajusteMs = 0) => new Date(somarMesesInstante(Date.now(), -n).getTime() + ajusteMs).toISOString();

async function pixPagoEm(usuario, iso) {
  const r = await chamarHandler("pix_criar", usuario);
  const doc = await fs.ler(`billingPagamentos/${r.corpo.pagamentoId}`);
  mp.pagarPix(doc.orderId, { data: iso });
  await aplicarOrder(ctx(), await mp.lerOrder(doc.orderId));
}

async function cartaoPagoEm(usuario, iso, { cancelar = false } = {}) {
  await chamarHandler("cartao_iniciar", usuario);
  const checkout = (await fs.buscar("billingCheckouts", [["uid", "==", usuario.uid]]))[0];
  const pre = checkout.dados.preapprovalId;
  mp.autorizarAssinatura(pre);
  mp.assinaturas.get(pre).next_payment_date = new Date(somarMesesInstante(Date.parse(iso), 1)).toISOString();
  await aplicarAssinatura(ctx(), await mp.lerAssinatura(pre));
  await aplicarPagamentoAutorizado(ctx(), await mp.lerPagamentoAutorizado(mp.cobrarParcela(pre, { data: iso })));
  if (cancelar) {
    await mp.cancelarAssinatura(pre);
    await aplicarAssinatura(ctx(), await mp.lerAssinatura(pre));
  }
  return pre;
}

async function montarCenario(usuario, nome) {
  if (!CENARIOS[nome]) throw new Error("cenário desconhecido");
  await limparBanco();
  const base = nome === "teste_ativo" ? legado(usuario, { criadoEm: new Date(Date.now() - 3_600_000) })
    : nome === "conta_antiga" ? legado(usuario, { criadoEm: new Date("2026-08-01T12:00:00Z") })
    : nome === "stripe_teste" ? legado(usuario, { assinaturaAtiva: true, stripeCustomerId: "cus_TESTE_LOCAL" })
    : legado(usuario);
  await fs.gravar([{ caminho: `usuarios/${usuario.uid}`, campos: base }]);
  switch (nome) {
    case "pix_pendente": await chamarHandler("pix_criar", usuario); break;
    case "pix_ativo": await pixPagoEm(usuario, new Date(Date.now() - 5 * DIA).toISOString()); break;
    case "pix_vence_breve": await pixPagoEm(usuario, mesesAtras(1, 2 * DIA)); break;
    case "pix_carencia": await pixPagoEm(usuario, mesesAtras(1, -DIA)); break;
    case "pix_vencido": await pixPagoEm(usuario, mesesAtras(1, -5 * DIA)); break;
    case "cartao_ativo": await cartaoPagoEm(usuario, new Date(Date.now() - 5 * DIA).toISOString()); break;
    case "cartao_em_atraso": {
      const pre = await cartaoPagoEm(usuario, mesesAtras(1, -DIA));
      await aplicarPagamentoAutorizado(ctx(), await mp.lerPagamentoAutorizado(mp.cobrarParcela(pre, { status: "rejected" })));
      break;
    }
    case "cartao_falhou": await cartaoPagoEm(usuario, mesesAtras(1, -5 * DIA)); break;
    case "cartao_cancelado_ate": await cartaoPagoEm(usuario, new Date(Date.now() - 10 * DIA).toISOString(), { cancelar: true }); break;
    case "cartao_cancelado_fim": await cartaoPagoEm(usuario, mesesAtras(1, -5 * DIA), { cancelar: true }); break;
    default: break;
  }
}

// ---------------- página ----------------
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://www.gstatic.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com blob:",
  "style-src 'self' 'unsafe-inline' https:",
  "font-src 'self' https: data:",
  "img-src 'self' data: blob:",
  "worker-src 'self' blob: https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
  // SÓ este servidor, os emuladores e as CDNs de bibliotecas. Produção fica bloqueada.
  "connect-src 'self' http://127.0.0.1:9099 http://127.0.0.1:8085 http://127.0.0.1:9199 https://www.gstatic.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com",
  "frame-src 'none'",
  "form-action 'self'",
].join("; ");

function trocar(html, de, para, rotulo) {
  // Função como substituto: evita que "$&", "$'" etc. no texto sejam interpretados.
  const novo = html.replace(de, () => para);
  if (novo === html) throw new Error(`troca obrigatória falhou: ${rotulo}`);
  return novo;
}

function paginaDeTeste() {
  let h = readFileSync(join(RAIZ, "index.html"), "utf8");
  h = trocar(h, /const firebaseConfig = \{[\s\S]*?\};/, `const firebaseConfig = { apiKey: "demo-api-key", authDomain: "${PROJETO}.firebaseapp.com", projectId: "${PROJETO}", storageBucket: "${PROJETO}.appspot.com", appId: "demo" };`, "firebaseConfig");
  h = trocar(h, "  onAuthStateChanged,\n", "  onAuthStateChanged,\n  connectAuthEmulator,\n", "import auth");
  h = trocar(h, "  getFirestore,\n  doc,\n", "  getFirestore,\n  connectFirestoreEmulator,\n  doc,\n", "import firestore");
  h = trocar(h, "  getStorage,\n", "  getStorage,\n  connectStorageEmulator,\n", "import storage");
  h = trocar(h, "const auth = getAuth(app);\n", `const auth = getAuth(app);\nconnectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });\n`, "auth");
  h = trocar(h, "const db = getFirestore(app);\n", `const db = getFirestore(app);\nconnectFirestoreEmulator(db, "127.0.0.1", 8085);\n`, "db");
  h = trocar(h, "const storage = getStorage(app);\n", `const storage = getStorage(app);\nconnectStorageEmulator(storage, "127.0.0.1", 9199);\n`, "storage");
  h = h.replace(/vivacred-5a5b8/g, "demo-vivacred"); // app secundário (empréstimo externo): nunca o real
  h = trocar(h, 'var BILLING_API_URL = "";', `var BILLING_API_URL = "${ORIGEM}";`, "BILLING_API_URL");
  if (lancamentoDias !== null) {
    h = trocar(h, "const LANCAMENTO_BILLING_ISO = null;", `const LANCAMENTO_BILLING_ISO = "${new Date(Date.now() - lancamentoDias * DIA).toISOString()}";`, "LANCAMENTO_BILLING_ISO");
  }
  if (/projectId:\s*"meta-viva"/.test(h)) throw new Error("configuração de produção ainda presente");
  const painel = readFileSync(fileURLToPath(new URL("./painel-teste.html", import.meta.url)), "utf8")
    .replace("__CENARIOS__", JSON.stringify(CENARIOS)).replace("__LANCAMENTO__", JSON.stringify(lancamentoDias));
  // Último </body> (o index.html tem outro "</body>" dentro de uma string JS de impressão).
  const fimBody = h.lastIndexOf("</body>");
  if (fimBody === -1) throw new Error("troca obrigatória falhou: painel");
  return h.slice(0, fimBody) + painel + "\n" + h.slice(fimBody);
}

function paginaCheckout(pre) {
  return `<!doctype html><meta charset="utf-8"><title>Checkout simulado</title>
<body style="font-family:sans-serif;max-width:420px;margin:40px auto;text-align:center">
<p style="background:#fde68a;padding:8px;border-radius:6px">🧪 CHECKOUT SIMULADO — teste local, nenhum pagamento real</p>
<h2>Mercado Pago (simulado)</h2><p>Meta Viva — assinatura mensal<br><strong>R$ 19,90/mês</strong></p>
<form method="post" action="/__teste/checkout"><input type="hidden" name="pre" value="${String(pre).replace(/[^A-Za-z0-9_-]/g, "")}">
<button name="acao" value="aprovar" style="padding:12px 20px;margin:6px">Aprovar cartão de teste</button>
<button name="acao" value="recusar" style="padding:12px 20px;margin:6px">Recusar</button></form></body>`;
}

async function lerCorpo(req) {
  const partes = [];
  for await (const p of req) partes.push(p);
  return Buffer.concat(partes).toString("utf8");
}

const servidor = createServer(async (req, res) => {
  const url = new URL(req.url, ORIGEM);
  const enviar = (status, corpo, tipo = "application/json; charset=utf-8", extra = {}) => {
    res.writeHead(status, { "Content-Type": tipo, "Cache-Control": "no-store", ...extra });
    res.end(typeof corpo === "string" || Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo));
  };
  try {
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      return enviar(200, paginaDeTeste(), "text/html; charset=utf-8", { "Content-Security-Policy": CSP });
    }
    if (req.method === "GET" && url.pathname === "/service-worker.js") return enviar(404, "sem service worker no teste local", "text/plain");
    if (req.method === "GET" && url.pathname === "/__teste/checkout") return enviar(200, paginaCheckout(url.searchParams.get("pre")), "text/html; charset=utf-8");
    if (req.method === "POST" && url.pathname === "/__teste/checkout") {
      const f = new URLSearchParams(await lerCorpo(req));
      const pre = f.get("pre");
      if (f.get("acao") === "aprovar" && mp.assinaturas.has(pre)) {
        mp.autorizarAssinatura(pre);
        mp.assinaturas.get(pre).next_payment_date = somarMesesInstante(Date.now(), 1).toISOString();
        await aplicarAssinatura(ctx(), await mp.lerAssinatura(pre));
        await aplicarPagamentoAutorizado(ctx(), await mp.lerPagamentoAutorizado(mp.cobrarParcela(pre, { data: new Date().toISOString() })));
      }
      res.writeHead(303, { Location: "/?assinatura=retorno" });
      return res.end();
    }
    if (req.method === "POST" && url.pathname.startsWith("/billing/")) {
      const usuario = usuarioDoEmulador(req);
      if (!usuario) return enviar(401, { erro: "nao_autenticado" });
      const acao = { "/billing/cartao/iniciar": "cartao_iniciar", "/billing/cartao/cancelar": "cartao_cancelar", "/billing/pix/criar": "pix_criar", "/billing/pix/verificar": "pix_verificar" }[url.pathname];
      if (!acao) return enviar(404, { erro: "rota" });
      const t = await lerCorpo(req);
      const r = await chamarHandler(acao, usuario, t ? JSON.parse(t) : {});
      return enviar(r.status, r.corpo);
    }
    if (req.method === "POST" && url.pathname.startsWith("/__teste/")) {
      const usuario = usuarioDoEmulador(req);
      if (!usuario) return enviar(401, { erro: "faça login (conta de teste) primeiro" });
      const corpo = JSON.parse((await lerCorpo(req)) || "{}");
      if (url.pathname === "/__teste/cenario") { await montarCenario(usuario, corpo.cenario); return enviar(200, { ok: true }); }
      if (url.pathname === "/__teste/lancamento") { lancamentoDias = corpo.dias === null ? null : Number(corpo.dias); return enviar(200, { ok: true, lancamentoDias }); }
      if (url.pathname === "/__teste/pix-pago") {
        const pend = (await fs.buscar("billingPagamentos", [["uid", "==", usuario.uid]])).filter((p) => p.dados.estado === "pendente" && p.dados.orderId);
        for (const p of pend) { mp.pagarPix(p.dados.orderId, { data: new Date().toISOString() }); await aplicarOrder(ctx(), await mp.lerOrder(p.dados.orderId)); }
        return enviar(200, { ok: true, pagos: pend.length });
      }
      return enviar(404, { erro: "rota" });
    }
    if (req.method === "GET") {
      const caminho = normalize(join(RAIZ, decodeURIComponent(url.pathname)));
      const permitido = [join(RAIZ, "icons"), join(RAIZ, "manifest.json"), join(RAIZ, "privacidade.html"), join(RAIZ, "termos.html")].some((p) => caminho.startsWith(p));
      if (permitido && existsSync(caminho)) {
        const tipo = caminho.endsWith(".png") ? "image/png" : caminho.endsWith(".json") ? "application/json" : caminho.endsWith(".html") ? "text/html; charset=utf-8" : "application/octet-stream";
        return enviar(200, readFileSync(caminho), tipo);
      }
    }
    return enviar(404, "não encontrado", "text/plain");
  } catch (e) {
    console.error("[visual]", e);
    return enviar(500, { erro: String(e && e.message) });
  }
});

servidor.listen(PORTA, "127.0.0.1", () => {
  console.log(`\n🧪 Teste visual local: ${ORIGEM}  (emulador ${PROJETO}; produção bloqueada por CSP)\n`);
});
