// Identidade determinística dos itens do documento legado.
//
// Os arrays legados (entradas, saidas, contas...) não têm IDs. Para que a
// migração seja IDEMPOTENTE e REINICIÁVEL, cada item recebe um ID derivado do
// seu conteúdo: hash(conteúdo canônico) + número da ocorrência (para itens
// idênticos). Rodar de novo gera os mesmos IDs -> sobrescreve em vez de
// duplicar.
//
// O hash é injetado (sha256 no Node) para o núcleo continuar sem dependência
// de plataforma.

function ehTimestampLike(v) {
  return v && typeof v === "object" && typeof v.toMillis === "function" && typeof v.seconds === "number";
}

/**
 * Serialização canônica (chaves ordenadas, tipos especiais marcados) —
 * dois valores iguais sempre geram a mesma string, venham do Firestore
 * (Admin SDK) ou de um arquivo de backup.
 */
export function canonico(valor) {
  if (valor === null || valor === undefined) return "null";
  if (typeof valor === "number") {
    if (Number.isNaN(valor)) return '{"$num":"NaN"}';
    if (!Number.isFinite(valor)) return '{"$num":"' + (valor > 0 ? "Inf" : "-Inf") + '"}';
    return Object.is(valor, -0) ? "0" : JSON.stringify(valor);
  }
  if (typeof valor === "string" || typeof valor === "boolean") return JSON.stringify(valor);
  if (valor instanceof Date) return '{"$data":' + JSON.stringify(valor.toISOString()) + "}";
  if (ehTimestampLike(valor)) return '{"$ts":[' + valor.seconds + "," + (valor.nanoseconds || 0) + "]}";
  if (Array.isArray(valor)) return "[" + valor.map(canonico).join(",") + "]";
  if (typeof valor === "object") {
    if (typeof valor.path === "string" && typeof valor.id === "string" && valor.firestore) {
      return '{"$ref":' + JSON.stringify(valor.path) + "}";
    }
    const chaves = Object.keys(valor).filter((k) => valor[k] !== undefined).sort();
    return "{" + chaves.map((k) => JSON.stringify(k) + ":" + canonico(valor[k])).join(",") + "}";
  }
  return '{"$outro":' + JSON.stringify(String(valor)) + "}";
}

export function iguaisCanonicamente(a, b) {
  return canonico(a) === canonico(b);
}

/** Campos que definem "qual item é este" em cada array legado. */
export const IDENTIDADE_POR_CAMPO = Object.freeze({
  entradas: (item) => item,
  saidas: (item) => item,
  reservaHistorico: (item) => item,
  // contas e desafios mudam com o uso (alertas, parcelas pagas): a
  // identidade usa só os campos que o app nunca altera depois de criar.
  contas: (item) => ({
    nome: item && item.nome,
    valor: item && item.valor,
    vencimento: item && item.vencimento,
    categoria: item && item.categoria,
    subcategoria: item && item.subcategoria,
    tipoPagamento: item && item.tipoPagamento,
    anexo: item && item.anexo ? item.anexo.caminho || item.anexo.url || null : null,
    parcelaAtual: item && item.parcelaAtual,
    totalParcelas: item && item.totalParcelas,
  }),
  desafios: (item) => ({
    nome: item && item.nome,
    valorTotal: item && item.valorTotal,
    partes: item && item.partes,
    emoji: item && item.emoji,
  }),
  categorias: (item) => ({ nome: item && item.nome }),
});

export const PREFIXO_ID = Object.freeze({
  entradas: "ent",
  saidas: "sai",
  reservaHistorico: "res",
  contas: "cta",
  desafios: "des",
  categorias: "cat",
});

/**
 * IDs estáveis para todos os itens de um array legado.
 * @returns {string[]} ids na mesma ordem dos itens
 */
export function idsParaLista(campo, lista, hash) {
  const identidade = IDENTIDADE_POR_CAMPO[campo];
  const ocorrencias = new Map();
  return lista.map((item) => {
    const base = hash(canonico(identidade(item))).slice(0, 20);
    const n = (ocorrencias.get(base) || 0) + 1;
    ocorrencias.set(base, n);
    return `v1-${PREFIXO_ID[campo]}-${base}-${n}`;
  });
}

/** ID estável de uma subcategoria dentro de uma categoria. */
export function idSubcategoria(nomeCategoria, nomeSubcategoria, ocorrencia, hash) {
  return "sub-" + hash(canonico([nomeCategoria, nomeSubcategoria])).slice(0, 12) + "-" + ocorrencia;
}
