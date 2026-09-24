import { createHmac, timingSafeEqual, createSign } from "node:crypto";

// ---------------------------------------------------------------------------
// Webhook do Stripe -> Firestore (Meta Viva)
//
// Sem dependências externas de propósito (nada de "stripe" nem
// "firebase-admin" no package.json): tudo é feito com módulos nativos do
// Node (crypto + fetch) chamando a REST API do Stripe/Firestore
// diretamente. Isso evita qualquer problema de bundling de node_modules no
// deploy via API do Netlify.
//
// Variáveis de ambiente necessárias (configuradas no Netlify, nunca no
// código):
//   STRIPE_WEBHOOK_SECRET     -> "Signing secret" do endpoint no Stripe
//   FIREBASE_PROJECT_ID       -> id do projeto Firebase (ex: "meta-viva")
//   FIREBASE_CLIENT_EMAIL     -> client_email da service account
//   FIREBASE_PRIVATE_KEY      -> private_key da service account (com \n)
// ---------------------------------------------------------------------------

function verificarAssinaturaStripe(
  payload: string,
  header: string | null,
  segredo: string
): boolean {
  if (!header) return false;

  const partes = Object.fromEntries(
    header.split(",").map((par) => {
      const [chave, valor] = par.split("=");
      return [chave, valor];
    })
  );

  const timestamp = partes["t"];
  const assinaturaRecebida = partes["v1"];
  if (!timestamp || !assinaturaRecebida) return false;

  // Proteção contra replay: rejeita eventos com mais de 5 minutos.
  const idadeSegundos = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (idadeSegundos > 300) return false;

  const payloadAssinado = `${timestamp}.${payload}`;
  const assinaturaEsperada = createHmac("sha256", segredo)
    .update(payloadAssinado, "utf8")
    .digest("hex");

  const bufA = Buffer.from(assinaturaEsperada, "utf8");
  const bufB = Buffer.from(assinaturaRecebida, "utf8");
  if (bufA.length !== bufB.length) return false;

  return timingSafeEqual(bufA, bufB);
}

function base64url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function obterTokenGoogle(): Promise<string> {
  const projectId = Netlify.env.get("FIREBASE_PROJECT_ID");
  const clientEmail = Netlify.env.get("FIREBASE_CLIENT_EMAIL");
  const privateKeyRaw = Netlify.env.get("FIREBASE_PRIVATE_KEY");

  if (!projectId || !clientEmail || !privateKeyRaw) {
    throw new Error(
      "Variaveis FIREBASE_PROJECT_ID / FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY nao configuradas"
    );
  }

  const privateKey = privateKeyRaw.replace(/\\n/g, "\n");

  const agoraSegundos = Math.floor(Date.now() / 1000);

  const header = { alg: "RS256", typ: "JWT" };
  const claim = {
    iss: clientEmail,
    scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token",
    iat: agoraSegundos,
    exp: agoraSegundos + 3600,
  };

  const jwtSemAssinatura =
    base64url(JSON.stringify(header)) + "." + base64url(JSON.stringify(claim));

  const assinador = createSign("RSA-SHA256");
  assinador.update(jwtSemAssinatura);
  assinador.end();
  const assinatura = base64url(assinador.sign(privateKey));

  const jwtCompleto = `${jwtSemAssinatura}.${assinatura}`;

  const resposta = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwtCompleto,
    }),
  });

  if (!resposta.ok) {
    throw new Error("Falha ao obter token do Google: " + (await resposta.text()));
  }

  const dados = (await resposta.json()) as { access_token: string };
  return dados.access_token;
}

async function atualizarAssinaturaPorUid(
  uid: string,
  campos: Record<string, unknown>
): Promise<void> {
  const projectId = Netlify.env.get("FIREBASE_PROJECT_ID");
  const token = await obterTokenGoogle();

  const nomesCampos = Object.keys(campos);
  const updateMask = nomesCampos
    .map((nome) => `updateMask.fieldPaths=${encodeURIComponent(nome)}`)
    .join("&");

  const url =
    `https://firestore.googleapis.com/v1/projects/${projectId}` +
    `/databases/(default)/documents/usuarios/${uid}?${updateMask}`;

  const fields: Record<string, unknown> = {};
  for (const [chave, valor] of Object.entries(campos)) {
    if (typeof valor === "boolean") {
      fields[chave] = { booleanValue: valor };
    } else if (typeof valor === "string") {
      fields[chave] = { stringValue: valor };
    } else if (typeof valor === "number") {
      fields[chave] = { doubleValue: valor };
    }
  }

  const resposta = await fetch(url, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ fields }),
  });

  if (!resposta.ok) {
    throw new Error(
      `Falha ao atualizar Firestore (uid=${uid}): ${await resposta.text()}`
    );
  }
}

async function buscarUidPorStripeCustomerId(
  customerId: string
): Promise<string | null> {
  const projectId = Netlify.env.get("FIREBASE_PROJECT_ID");
  const token = await obterTokenGoogle();

  const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:runQuery`;

  const consulta = {
    structuredQuery: {
      from: [{ collectionId: "usuarios" }],
      where: {
        fieldFilter: {
          field: { fieldPath: "stripeCustomerId" },
          op: "EQUAL",
          value: { stringValue: customerId },
        },
      },
      limit: 1,
    },
  };

  const resposta = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(consulta),
  });

  if (!resposta.ok) {
    throw new Error("Falha ao consultar Firestore: " + (await resposta.text()));
  }

  const resultado = (await resposta.json()) as Array<{
    document?: { name: string };
  }>;

  const doc = resultado.find((item) => item.document);
  if (!doc || !doc.document) return null;

  // document.name termina em ".../usuarios/<uid>"
  const partes = doc.document.name.split("/");
  return partes[partes.length - 1];
}

export default async (req: Request) => {
  const segredo = Netlify.env.get("STRIPE_WEBHOOK_SECRET");
  if (!segredo) {
    return new Response("STRIPE_WEBHOOK_SECRET nao configurado", { status: 500 });
  }

  // HOTFIX 2026-09: removida a rota GET de diagnóstico. Só POST é aceito.
  if (req.method !== "POST") {
    return new Response("Metodo nao permitido", { status: 405 });
  }

  const payload = await req.text();
  const assinatura = req.headers.get("stripe-signature");

  if (!verificarAssinaturaStripe(payload, assinatura, segredo)) {
    return new Response("Assinatura invalida", { status: 400 });
  }

  const evento = JSON.parse(payload);

  try {
    switch (evento.type) {
      case "checkout.session.completed": {
        const session = evento.data.object;
        const uid = session.client_reference_id;
        if (uid) {
          await atualizarAssinaturaPorUid(uid, {
            assinaturaAtiva: true,
            stripeCustomerId: session.customer || "",
          });
        }
        break;
      }

      case "customer.subscription.updated": {
        const subscription = evento.data.object;
        const ativa = ["active", "trialing"].includes(subscription.status);
        const uid = await buscarUidPorStripeCustomerId(subscription.customer);
        if (uid) {
          await atualizarAssinaturaPorUid(uid, { assinaturaAtiva: ativa });
        }
        break;
      }

      case "customer.subscription.deleted": {
        const subscription = evento.data.object;
        const uid = await buscarUidPorStripeCustomerId(subscription.customer);
        if (uid) {
          await atualizarAssinaturaPorUid(uid, { assinaturaAtiva: false });
        }
        break;
      }

      default:
        // Outros eventos sao ignorados de proposito.
        break;
    }
  } catch (erro) {
    console.error("Erro processando webhook do Stripe:", erro);
    // Responde 500 pra o Stripe tentar reenviar o evento depois.
    // HOTFIX 2026-09: o detalhe do erro fica só no log (console.error acima).
    return new Response("Erro interno", { status: 500 });
  }

  return new Response(JSON.stringify({ recebido: true }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

export const config = {
  path: "/stripe-webhook",
};
