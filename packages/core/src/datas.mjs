// Datas no Meta Viva V2.
//
// Duas naturezas diferentes de "data", tratadas de forma diferente:
//
//  1. INSTANTE (quando algo aconteceu): Timestamp do Firestore / Date.
//     Ex.: momento em que uma saída foi registrada.
//
//  2. DATA DE CALENDÁRIO (um dia, sem hora): string ISO "AAAA-MM-DD".
//     Ex.: vencimento de uma conta. Guardar isso como Timestamp à meia-noite
//     UTC é exatamente o que causa o bug atual de "vencimento um dia antes"
//     no Brasil (UTC-3). "AAAA-MM-DD" é ordenável, consultável por intervalo
//     e não depende de fuso.
//
// Para agrupar por mês usamos mesRef "AAAA-MM", calculado no fuso do usuário.
// Tudo aqui usa só Intl (disponível no navegador, Node e Hermes/React Native).

const RE_DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_HORA = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const MS_POR_DIA = 86_400_000;

/** Fuso padrão inferido pela moeda do legado (o legado nunca guardou fuso). */
export function fusoPadraoParaMoeda(codigoMoeda) {
  return codigoMoeda === "BRL" ? "America/Sao_Paulo" : "Europe/Lisbon";
}

function diasNoMes(ano, mes) {
  return new Date(Date.UTC(ano, mes, 0)).getUTCDate();
}

/** Valida "AAAA-MM-DD" (incluindo dia existente no mês). */
export function ehDataISO(texto) {
  if (typeof texto !== "string") return false;
  const m = RE_DATA_ISO.exec(texto);
  if (!m) return false;
  const ano = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  return mes >= 1 && mes <= 12 && dia >= 1 && dia <= diasNoMes(ano, mes);
}

function pad(n, tam = 2) {
  return String(n).padStart(tam, "0");
}

export function montarDataISO(ano, mes, dia) {
  return pad(ano, 4) + "-" + pad(mes) + "-" + pad(dia);
}

/** "24/09/2026" (formato pt-PT do legado) -> "2026-09-24"; null se inválida. */
export function dataISODeTextoLegado(texto) {
  if (typeof texto !== "string") return null;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(texto.trim());
  if (!m) return null;
  const iso = montarDataISO(Number(m[3]), Number(m[2]), Number(m[1]));
  return ehDataISO(iso) ? iso : null;
}

/**
 * Mês de referência "AAAA-MM" de um lançamento legado, com a MESMA regra do
 * app atual (obterMesAno): usa item.mes/item.ano quando existem, senão tenta
 * extrair da data em texto. null se não der para saber.
 */
export function mesRefDeItemLegado(item) {
  if (!item || typeof item !== "object") return null;
  if (item.mes && item.ano) {
    const mes = Number(item.mes);
    const ano = Number(item.ano);
    if (Number.isInteger(mes) && Number.isInteger(ano) && mes >= 1 && mes <= 12) {
      return pad(ano, 4) + "-" + pad(mes);
    }
    return null;
  }
  const iso = dataISODeTextoLegado(item.data);
  return iso ? iso.slice(0, 7) : null;
}

const cacheFormatadores = new Map();
function formatador(fuso) {
  let f = cacheFormatadores.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: fuso,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    cacheFormatadores.set(fuso, f);
  }
  return f;
}

/** Partes de calendário (no fuso informado) de um instante. */
export function partesNoFuso(instante, fuso) {
  const partes = {};
  for (const p of formatador(fuso).formatToParts(instante)) {
    if (p.type !== "literal") partes[p.type] = Number(p.value);
  }
  return partes; // { year, month, day, hour, minute, second }
}

/** Deslocamento (ms) do fuso em relação ao UTC naquele instante. */
function deslocamentoDoFuso(msUTC, fuso) {
  const p = partesNoFuso(new Date(msUTC), fuso);
  const comoUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return comoUTC - Math.floor(msUTC / 1000) * 1000;
}

/**
 * Converte data de calendário + hora local de um fuso em instante (Date).
 * Ex.: instanteDeDataHoraLocal("2026-09-24", "14:03:22", "America/Sao_Paulo").
 * Retorna null se data/hora inválidas.
 */
export function instanteDeDataHoraLocal(dataISO, hora, fuso) {
  if (!ehDataISO(dataISO)) return null;
  const mh = RE_HORA.exec(typeof hora === "string" ? hora.trim() : "00:00:00");
  if (!mh) return null;
  const h = Number(mh[1]);
  const mi = Number(mh[2]);
  const s = Number(mh[3] || 0);
  if (h > 23 || mi > 59 || s > 59) return null;
  const [ano, mes, dia] = dataISO.split("-").map(Number);
  const comoUTC = Date.UTC(ano, mes - 1, dia, h, mi, s);
  let ms = comoUTC - deslocamentoDoFuso(comoUTC, fuso);
  const ajuste = comoUTC - deslocamentoDoFuso(ms, fuso);
  if (ajuste !== ms) ms = ajuste; // travessia de horário de verão
  return new Date(ms);
}

/** Data de calendário "AAAA-MM-DD" de um instante, no fuso do usuário. */
export function dataISONoFuso(instante, fuso) {
  const p = partesNoFuso(instante, fuso);
  return montarDataISO(p.year, p.month, p.day);
}

/** Diferença em dias de calendário (b - a) entre duas datas ISO. */
export function diferencaEmDias(dataISOa, dataISOb) {
  const [a1, a2, a3] = dataISOa.split("-").map(Number);
  const [b1, b2, b3] = dataISOb.split("-").map(Number);
  return Math.round((Date.UTC(b1, b2 - 1, b3) - Date.UTC(a1, a2 - 1, a3)) / MS_POR_DIA);
}

/**
 * Quantos dias faltam para um vencimento, no calendário do usuário.
 * 0 = vence hoje, negativo = vencida. Sem o bug de fuso do legado
 * (que fazia new Date("AAAA-MM-DD") = meia-noite UTC).
 */
export function diasAteData(dataISO, agora, fuso) {
  return diferencaEmDias(dataISONoFuso(agora, fuso), dataISO);
}

/**
 * Soma meses a uma data de calendário mantendo o dia quando possível e
 * usando o último dia do mês quando não (31/01 + 1 mês = 28 ou 29/02).
 * O legado usava Date.setMonth, que transformava 31/01 em 03/03.
 */
export function somarMesesDataISO(dataISO, meses) {
  if (!ehDataISO(dataISO)) throw new TypeError("Data ISO inválida: " + dataISO);
  const [ano, mes, dia] = dataISO.split("-").map(Number);
  const total = ano * 12 + (mes - 1) + meses;
  const novoAno = Math.floor(total / 12);
  const novoMes = (total % 12) + 1;
  return montarDataISO(novoAno, novoMes, Math.min(dia, diasNoMes(novoAno, novoMes)));
}

/** "AAAA-MM" de uma data ISO. */
export function mesRefDeDataISO(dataISO) {
  return dataISO.slice(0, 7);
}
