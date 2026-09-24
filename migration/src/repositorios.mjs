// Fontes de dados da migração. Todas SOMENTE LEITURA — a escrita passa
// exclusivamente pelo EscritorSeguro.

import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { FieldPath } from "firebase-admin/firestore";
import { deJSON } from "./json-firestore.mjs";

const COLECOES_V2 = ["movimentos", "contas", "categorias", "desafios"];
const DOCS_CONFIG = ["perfil", "aparencia", "carteiras"];

function v2Vazio() {
  return { movimentos: [], contas: [], categorias: [], desafios: [], config: { perfil: null, aparencia: null, carteiras: null } };
}

/** Lê direto do Firestore (produção ou emulador). */
export class RepositorioFirestore {
  constructor(db) {
    this.db = db;
    this.tipo = "firestore";
  }

  async *uids({ apos = null, porPagina = 200 } = {}) {
    let ultimo = apos;
    for (;;) {
      let q = this.db.collection("usuarios").orderBy(FieldPath.documentId()).select().limit(porPagina);
      if (ultimo) q = q.startAfter(ultimo);
      const snap = await q.get();
      if (snap.empty) return;
      for (const d of snap.docs) yield d.id;
      ultimo = snap.docs[snap.docs.length - 1].id;
      if (snap.size < porPagina) return;
    }
  }

  async lerLegado(uid) {
    const snap = await this.db.doc(`usuarios/${uid}`).get();
    if (!snap.exists) return null;
    return { dados: snap.data(), atualizadoEm: snap.updateTime.toDate().toISOString() };
  }

  async lerV2(uid) {
    const v2 = v2Vazio();
    await Promise.all(COLECOES_V2.map(async (c) => {
      const snap = await this.db.collection(`usuarios/${uid}/${c}`).get();
      v2[c] = snap.docs.map((d) => ({ id: d.id, dados: d.data() }));
    }));
    await Promise.all(DOCS_CONFIG.map(async (id) => {
      const snap = await this.db.doc(`usuarios/${uid}/config/${id}`).get();
      v2.config[id] = snap.exists ? snap.data() : null;
    }));
    return v2;
  }

  async lerEstado(uid) {
    const snap = await this.db.doc(`migracaoV2/${uid}`).get();
    return snap.exists ? snap.data() : null;
  }
}

/** Lê de um arquivo de backup lógico (NDJSON gerado por cli-backup.mjs exportar). */
export class RepositorioArquivo {
  constructor(documentos) {
    this.documentos = documentos; // Map caminho -> {dados, atualizadoEm}
    this.tipo = "arquivo";
  }

  static async carregar(caminhoArquivo) {
    const documentos = new Map();
    const linhas = createInterface({ input: createReadStream(caminhoArquivo, "utf8"), crlfDelay: Infinity });
    for await (const linha of linhas) {
      if (!linha.trim()) continue;
      const reg = JSON.parse(linha);
      documentos.set(reg.caminho, { dados: deJSON(reg.dados), atualizadoEm: reg.atualizadoEm });
    }
    return new RepositorioArquivo(documentos);
  }

  async *uids({ apos = null } = {}) {
    const uids = [...this.documentos.keys()]
      .filter((c) => /^usuarios\/[^/]+$/.test(c))
      .map((c) => c.split("/")[1])
      .sort();
    for (const uid of uids) if (!apos || uid > apos) yield uid;
  }

  async lerLegado(uid) {
    return this.documentos.get(`usuarios/${uid}`) || null;
  }

  async lerV2(uid) {
    const v2 = v2Vazio();
    for (const [caminho, { dados }] of this.documentos) {
      const p = caminho.split("/");
      if (p[0] !== "usuarios" || p[1] !== uid || p.length !== 4) continue;
      if (COLECOES_V2.includes(p[2])) v2[p[2]].push({ id: p[3], dados });
      if (p[2] === "config" && DOCS_CONFIG.includes(p[3])) v2.config[p[3]] = dados;
    }
    return v2;
  }

  async lerEstado(uid) {
    const d = this.documentos.get(`migracaoV2/${uid}`);
    return d ? d.dados : null;
  }
}

/** Aplica escritas sobre uma cópia em memória do V2 (usado no modo simular). */
export function aplicarEmMemoria(v2, escritas) {
  const copia = structuredClone(v2);
  for (const e of escritas) {
    const p = e.caminho.split("/");
    if (p[0] !== "usuarios") continue;
    if (p[2] === "config") {
      copia.config[p[3]] = e.op === "set" ? structuredClone(e.dados) : aplicarUpdate(copia.config[p[3]] || {}, e.dados);
      continue;
    }
    const lista = copia[p[2]];
    const i = lista.findIndex((d) => d.id === p[3]);
    if (e.op === "set") {
      const novo = { id: p[3], dados: structuredClone(e.dados) };
      if (i === -1) lista.push(novo);
      else lista[i] = novo;
    } else if (i !== -1) {
      lista[i] = { id: p[3], dados: aplicarUpdate(lista[i].dados, e.dados) };
    }
  }
  return copia;
}

function aplicarUpdate(dados, campos) {
  const r = structuredClone(dados);
  for (const [caminho, v] of Object.entries(campos)) {
    const partes = caminho.split(".");
    let alvo = r;
    for (const parte of partes.slice(0, -1)) {
      if (!alvo[parte] || typeof alvo[parte] !== "object") alvo[parte] = {};
      alvo = alvo[parte];
    }
    alvo[partes[partes.length - 1]] = v;
  }
  return r;
}
