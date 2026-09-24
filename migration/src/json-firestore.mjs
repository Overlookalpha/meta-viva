// Serialização fiel de documentos do Firestore para JSON (backup lógico).
// Tipos especiais ganham uma marca "$tipo" para voltarem ao tipo original.
//
// Limitação conhecida: o Admin SDK entrega inteiros e decimais como Number
// do JavaScript, então 1 (integerValue) e 1.0 (doubleValue) ficam iguais no
// JSON. Para o app (JavaScript) isso não muda nada; o export gerenciado do
// Google (ver docs/v2/BACKUP.md) preserva a distinção e deve ser feito também.

import { Timestamp, GeoPoint, DocumentReference } from "firebase-admin/firestore";

const MARCA = "$tipo";

export function paraJSON(valor) {
  if (valor === null || valor === undefined) return null;
  if (typeof valor === "number") {
    if (Number.isFinite(valor)) return Object.is(valor, -0) ? { [MARCA]: "num", v: "-0" } : valor;
    return { [MARCA]: "num", v: String(valor) };
  }
  if (typeof valor === "string" || typeof valor === "boolean") return valor;
  if (valor instanceof Timestamp) return { [MARCA]: "timestamp", s: valor.seconds, ns: valor.nanoseconds };
  if (valor instanceof GeoPoint) return { [MARCA]: "geo", lat: valor.latitude, lng: valor.longitude };
  if (valor instanceof DocumentReference) return { [MARCA]: "ref", caminho: valor.path };
  if (valor instanceof Uint8Array) return { [MARCA]: "bytes", b64: Buffer.from(valor).toString("base64") };
  if (valor instanceof Date) return { [MARCA]: "timestamp", s: Math.floor(valor.getTime() / 1000), ns: (valor.getTime() % 1000) * 1e6 };
  if (Array.isArray(valor)) return valor.map(paraJSON);
  if (typeof valor === "object") {
    const saida = {};
    for (const [k, v] of Object.entries(valor)) saida[k] = paraJSON(v);
    return Object.prototype.hasOwnProperty.call(valor, MARCA) ? { [MARCA]: "mapa", v: saida } : saida;
  }
  throw new TypeError("Tipo não suportado no backup: " + typeof valor);
}

/**
 * @param {*} valor
 * @param {import('firebase-admin/firestore').Firestore|null} db  para recriar referências
 */
export function deJSON(valor, db = null) {
  if (valor === null || typeof valor !== "object") return valor;
  if (Array.isArray(valor)) return valor.map((v) => deJSON(v, db));
  switch (valor[MARCA]) {
    case "timestamp": return new Timestamp(valor.s, valor.ns);
    case "geo": return new GeoPoint(valor.lat, valor.lng);
    case "bytes": return Buffer.from(valor.b64, "base64");
    case "num": return valor.v === "-0" ? -0 : Number(valor.v);
    case "ref": return db ? db.doc(valor.caminho) : { path: valor.caminho, id: valor.caminho.split("/").pop(), firestore: "arquivo" };
    case "mapa": {
      const saida = {};
      for (const [k, v] of Object.entries(valor.v)) saida[k] = deJSON(v, db);
      return saida;
    }
    default: {
      const saida = {};
      for (const [k, v] of Object.entries(valor)) saida[k] = deJSON(v, db);
      return saida;
    }
  }
}
