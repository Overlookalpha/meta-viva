// Cliente mínimo da REST API do Firestore + token OAuth da service account.
// Sem dependências (mesma decisão do webhook original: nada de firebase-admin
// para evitar problemas de bundle na Netlify). Funciona também contra o
// emulador (FIRESTORE_EMULATOR_HOST), o que permite teste de integração.

import { createSign } from "node:crypto";

const base64url = (v) => Buffer.from(v).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");

/** Cria um obtentor de token OAuth com cache (o token vale 1h). */
export function criarObtentorDeToken({ clientEmail, privateKey, fetch: f = fetch, agora = () => Date.now() }) {
  let cache = null;
  return async function obterToken() {
    if (cache && cache.expiraEm - 60_000 > agora()) return cache.token;
    if (!clientEmail || !privateKey) throw new Error("Credenciais da service account ausentes");
    const iat = Math.floor(agora() / 1000);
    const cabecalho = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const corpo = base64url(JSON.stringify({
      iss: clientEmail, scope: "https://www.googleapis.com/auth/datastore",
      aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600,
    }));
    const assinador = createSign("RSA-SHA256");
    assinador.update(`${cabecalho}.${corpo}`);
    const jwt = `${cabecalho}.${corpo}.${base64url(assinador.sign(privateKey.replace(/\\n/g, "\n")))}`;
    const resp = await f("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    });
    if (!resp.ok) throw new Error(`Falha ao obter token do Google (HTTP ${resp.status})`);
    const dados = await resp.json();
    cache = { token: dados.access_token, expiraEm: agora() + (dados.expires_in || 3600) * 1000 };
    return cache.token;
  };
}

// ---------- Codificação de valores ----------

export function codificar(valor) {
  if (valor === null || valor === undefined) return { nullValue: null };
  if (typeof valor === "boolean") return { booleanValue: valor };
  if (typeof valor === "number") {
    return Number.isSafeInteger(valor) ? { integerValue: String(valor) } : { doubleValue: valor };
  }
  if (typeof valor === "string") return { stringValue: valor };
  if (valor instanceof Date) return { timestampValue: valor.toISOString() };
  if (Array.isArray(valor)) return { arrayValue: { values: valor.map(codificar) } };
  if (typeof valor === "object") return { mapValue: { fields: codificarCampos(valor) } };
  throw new TypeError("Valor não suportado: " + typeof valor);
}

export function codificarCampos(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) fields[k] = codificar(v);
  return fields;
}

export function decodificar(v) {
  if (!v || typeof v !== "object") return null;
  if ("nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return new Date(v.timestampValue);
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(decodificar);
  if ("mapValue" in v) return decodificarCampos(v.mapValue.fields || {});
  return null;
}

export function decodificarCampos(fields) {
  const r = {};
  for (const [k, v] of Object.entries(fields || {})) r[k] = decodificar(v);
  return r;
}

// ---------- Cliente ----------

export function criarClienteFirestore({ projectId, obterToken, fetch: f = fetch, emuladorHost = null }) {
  if (!projectId) throw new Error("projectId ausente");
  const raiz = emuladorHost ? `http://${emuladorHost}/v1` : "https://firestore.googleapis.com/v1";
  const banco = `projects/${projectId}/databases/(default)`;
  const nomeDoc = (caminho) => `${banco}/documents/${caminho}`;

  async function chamar(url, opcoes = {}) {
    const token = emuladorHost ? "owner" : await obterToken();
    const resp = await f(url, { ...opcoes, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(opcoes.headers || {}) } });
    return resp;
  }

  return {
    nomeDoc,

    /** Lê um documento; null se não existir. */
    async ler(caminho) {
      const resp = await chamar(`${raiz}/${nomeDoc(caminho)}`);
      if (resp.status === 404) return null;
      if (!resp.ok) throw new Error(`Firestore GET ${caminho}: HTTP ${resp.status}`);
      return decodificarCampos((await resp.json()).fields);
    },

    /**
     * Grava tudo ATOMICAMENTE (tudo ou nada).
     * @param {{caminho:string, campos:object, mesclar?:boolean}[]} escritas
     *   mesclar=true -> só os campos informados (updateMask), preserva o resto.
     */
    async gravar(escritas) {
      const writes = escritas.map((e) => ({
        update: { name: nomeDoc(e.caminho), fields: codificarCampos(e.campos) },
        ...(e.mesclar ? { updateMask: { fieldPaths: Object.keys(e.campos) } } : {}),
        ...(e.exigirExistente ? { currentDocument: { exists: true } } : {}),
      }));
      const resp = await chamar(`${raiz}/${banco}/documents:commit`, { method: "POST", body: JSON.stringify({ writes }) });
      if (!resp.ok) throw new Error(`Firestore commit: HTTP ${resp.status}`);
    },

    /** Primeiro documento de `colecao` com campo == valor (string). */
    async buscarUm(colecao, campo, valor) {
      const resp = await chamar(`${raiz}/${banco}/documents:runQuery`, {
        method: "POST",
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: colecao }],
            where: { fieldFilter: { field: { fieldPath: campo }, op: "EQUAL", value: { stringValue: valor } } },
            limit: 1,
          },
        }),
      });
      if (!resp.ok) throw new Error(`Firestore runQuery: HTTP ${resp.status}`);
      const linhas = await resp.json();
      const achado = linhas.find((l) => l.document);
      return achado ? { id: achado.document.name.split("/").pop(), dados: decodificarCampos(achado.document.fields) } : null;
    },
  };
}
