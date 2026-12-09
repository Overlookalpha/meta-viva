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

const OPERADORES = Object.freeze({ "==": "EQUAL", "<": "LESS_THAN", "<=": "LESS_THAN_OR_EQUAL", ">": "GREATER_THAN", ">=": "GREATER_THAN_OR_EQUAL", in: "IN" });

/** Nomes de campo com caracteres fora de [A-Za-z0-9_] precisam de crases no updateMask. */
function caminhoDeCampo(nome) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(nome) ? nome : "`" + nome.replace(/`/g, "\\`") + "`";
}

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

  const paraWrites = (escritas) => escritas.map((e) => ({
    update: { name: nomeDoc(e.caminho), fields: codificarCampos(e.campos) },
    ...(e.mesclar ? { updateMask: { fieldPaths: Object.keys(e.campos).map(caminhoDeCampo) } } : {}),
    ...(e.exigirExistente ? { currentDocument: { exists: true } } : {}),
    ...(e.exigirInexistente ? { currentDocument: { exists: false } } : {}),
  }));

  async function lerDoc(caminho, transacao) {
    if (transacao) {
      // Dentro de transação: documents:batchGet (o GET ?transaction= de um
      // documento inexistente fica pendurado no emulador do Firestore).
      const resp = await chamar(`${raiz}/${banco}/documents:batchGet`, { method: "POST", body: JSON.stringify({ documents: [nomeDoc(caminho)], transaction: transacao }) });
      if (!resp.ok) throw Object.assign(new Error(`Firestore batchGet ${caminho}: HTTP ${resp.status}`), { status: resp.status });
      const [item] = await resp.json();
      return item && item.found ? decodificarCampos(item.found.fields) : null;
    }
    const resp = await chamar(`${raiz}/${nomeDoc(caminho)}`);
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(`Firestore GET ${caminho}: HTTP ${resp.status}`);
    return decodificarCampos((await resp.json()).fields);
  }

  async function consultar(colecao, filtros, { limite = 500, transacao = null } = {}) {
    const clausulas = filtros.map(([campo, op, valor]) => ({
      fieldFilter: { field: { fieldPath: campo }, op: OPERADORES[op] || op, value: codificar(valor) },
    }));
    const where = clausulas.length === 1 ? clausulas[0] : clausulas.length ? { compositeFilter: { op: "AND", filters: clausulas } } : undefined;
    const resp = await chamar(`${raiz}/${banco}/documents:runQuery`, {
      method: "POST",
      body: JSON.stringify({
        structuredQuery: { from: [{ collectionId: colecao }], ...(where ? { where } : {}), limit: limite },
        ...(transacao ? { transaction: transacao } : {}),
      }),
    });
    if (!resp.ok) throw Object.assign(new Error(`Firestore runQuery ${colecao}: HTTP ${resp.status}`), { status: resp.status });
    const linhas = await resp.json();
    return linhas.filter((l) => l.document).map((l) => ({ id: l.document.name.split("/").pop(), dados: decodificarCampos(l.document.fields) }));
  }

  async function commit(escritas, transacao = null) {
    const resp = await chamar(`${raiz}/${banco}/documents:commit`, {
      method: "POST",
      body: JSON.stringify({ writes: paraWrites(escritas), ...(transacao ? { transaction: transacao } : {}) }),
    });
    if (resp.ok) return;
    const erro = new Error(`Firestore commit: HTTP ${resp.status}`);
    erro.status = resp.status; // 409 = conflito de transação, 400/412 = pré-condição (exists) falhou
    throw erro;
  }

  return {
    nomeDoc,

    /** Lê um documento; null se não existir. */
    async ler(caminho) {
      return lerDoc(caminho, null);
    },

    /**
     * Grava tudo ATOMICAMENTE (tudo ou nada).
     * @param {{caminho:string, campos:object, mesclar?:boolean, exigirExistente?:boolean, exigirInexistente?:boolean}[]} escritas
     *   mesclar=true -> só os campos informados (updateMask), preserva o resto.
     */
    async gravar(escritas) {
      await commit(escritas, null);
    },

    /** Documentos de `colecao` que batem com TODOS os filtros [campo, "==", valor]. */
    async buscar(colecao, filtros, opcoes) {
      return consultar(colecao, filtros, opcoes);
    },

    /**
     * Transação leitura-escrita: `fn(tx)` lê com tx.ler/tx.buscar e devolve
     * a lista de escritas; o commit só acontece se nada lido mudou no meio.
     * Em conflito (HTTP 409 = ABORTED, na leitura ou no commit), desfaz e
     * repete com espera crescente e aleatória (até `tentativas`).
     */
    async emTransacao(fn, { tentativas = 8, esperaBaseMs = 40 } = {}) {
      let ultimoErro = null;
      for (let i = 0; i < tentativas; i++) {
        if (i > 0) await new Promise((r) => setTimeout(r, esperaBaseMs * 2 ** Math.min(i, 6) * (0.5 + Math.random())));
        const resp = await chamar(`${raiz}/${banco}/documents:beginTransaction`, { method: "POST", body: JSON.stringify({ options: { readWrite: {} } }) });
        if (!resp.ok) throw new Error(`Firestore beginTransaction: HTTP ${resp.status}`);
        const { transaction } = await resp.json();
        const tx = { ler: (c) => lerDoc(c, transaction), buscar: (col, filtros, op = {}) => consultar(col, filtros, { ...op, transacao: transaction }) };
        let resultado;
        try {
          resultado = await fn(tx);
        } catch (erro) {
          await chamar(`${raiz}/${banco}/documents:rollback`, { method: "POST", body: JSON.stringify({ transaction }) }).catch(() => {});
          if (erro.status !== 409) throw erro;
          ultimoErro = erro;
          continue;
        }
        try {
          await commit(resultado.escritas || [], transaction);
          return resultado;
        } catch (erro) {
          if (erro.status !== 409) throw erro; // só conflito de concorrência vale repetir
          ultimoErro = erro;
        }
      }
      throw ultimoErro || new Error("Firestore: transação não concluída");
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
