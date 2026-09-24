// Dinheiro no Meta Viva V2: sempre em unidades inteiras (centavos/cêntimos).
//
// Nada aqui depende de DOM, navegador ou Firebase — o mesmo código roda no
// site (PWA), no app Expo/React Native e nos scripts de backend/migração.

/** Símbolo usado pelo app legado -> código ISO 4217 usado no V2. */
export const CODIGO_POR_SIMBOLO = Object.freeze({
  "€": "EUR",
  "R$": "BRL",
  "$": "USD",
  "£": "GBP",
});

export const SIMBOLO_POR_CODIGO = Object.freeze({
  EUR: "€",
  BRL: "R$",
  USD: "$",
  GBP: "£",
});

/** Maior valor aceito (em centavos) — muito abaixo de Number.MAX_SAFE_INTEGER. */
export const LIMITE_CENTAVOS = 1_000_000_000_000; // 10 bilhões na moeda

// Diferença abaixo disto (em centavos) é ruído de ponto flutuante do legado,
// ex.: 0.1 + 0.2 = 0.30000000000000004 -> 30.000000000000004 centavos.
const TOLERANCIA_RUIDO = 1e-6;

/** true se n é um inteiro seguro dentro do limite aceito. */
export function ehCentavosValido(n) {
  return Number.isSafeInteger(n) && Math.abs(n) <= LIMITE_CENTAVOS;
}

/** Arredonda para o inteiro mais próximo, com empate afastando do zero. */
export function arredondarMeioAfastandoDoZero(x) {
  const sinal = x < 0 ? -1 : 1;
  return sinal * Math.floor(Math.abs(x) + 0.5);
}

/**
 * Converte um valor monetário do app legado (Number em unidades, ex. 12.5)
 * para centavos, SEM esconder perda de precisão.
 *
 * Retorna:
 *   { ok: true, centavos, residuo, exato }
 *     residuo = quanto (em centavos) foi descartado pelo arredondamento
 *     exato   = true se o residuo é só ruído de ponto flutuante
 *   { ok: false, motivo } quando o valor não é um número finito.
 */
export function centavosDeLegado(valor) {
  if (typeof valor !== "number" || !Number.isFinite(valor)) {
    return { ok: false, motivo: "valor_nao_numerico" };
  }
  const bruto = valor * 100;
  const centavos = arredondarMeioAfastandoDoZero(bruto);
  if (!ehCentavosValido(centavos)) {
    return { ok: false, motivo: "valor_fora_do_limite" };
  }
  const residuo = bruto - centavos;
  return {
    ok: true,
    centavos: centavos === 0 ? 0 : centavos, // evita -0
    residuo,
    exato: Math.abs(residuo) <= TOLERANCIA_RUIDO,
  };
}

/** Soma inteiros de centavos com verificação de estouro. */
export function somarCentavos(lista) {
  let total = 0;
  for (const c of lista) {
    if (!Number.isSafeInteger(c)) throw new TypeError("Centavos inválidos: " + c);
    total += c;
    if (!Number.isSafeInteger(total)) throw new RangeError("Soma de centavos estourou");
  }
  return total;
}

/**
 * Lê um valor digitado pelo usuário ("12,50", "1.234,56", "12.5", "1234")
 * e devolve centavos inteiros, ou null se não for um valor válido.
 * Aceita no máximo 2 casas decimais — nunca arredonda escondido.
 */
export function centavosDeTexto(texto) {
  if (typeof texto !== "string") return null;
  let t = texto.trim().replace(/\s/g, "");
  if (!t) return null;
  let negativo = false;
  if (t.startsWith("-")) {
    negativo = true;
    t = t.slice(1);
  }
  // Regras:
  //  - com "," e "." juntos, o separador que aparece por último é o decimal;
  //  - com um só tipo de separador repetido ("1.234.567"), é tudo milhar;
  //  - com um único separador: 1-2 dígitos depois = decimal ("12,5"),
  //    exatamente 3 dígitos depois = milhar ("1.234").
  const temVirgula = t.includes(",");
  const temPonto = t.includes(".");
  let inteira = t;
  let decimal = "";
  if (temVirgula && temPonto) {
    const pos = Math.max(t.lastIndexOf(","), t.lastIndexOf("."));
    inteira = t.slice(0, pos);
    decimal = t.slice(pos + 1);
  } else if (temVirgula || temPonto) {
    const sep = temVirgula ? "," : ".";
    const partes = t.split(sep);
    if (partes.length === 2 && partes[1].length !== 3) {
      inteira = partes[0];
      decimal = partes[1];
    } else if (partes.slice(1).some((p) => p.length !== 3)) {
      return null;
    }
  }
  inteira = inteira.replace(/[.,]/g, "");
  if (!/^\d+$/.test(inteira) || !/^\d{0,2}$/.test(decimal)) return null;
  const centavos = Number(inteira) * 100 + Number((decimal + "00").slice(0, 2));
  if (!ehCentavosValido(centavos)) return null;
  return negativo ? -centavos : centavos;
}

/** Formata centavos para exibição, ex.: formatarCentavos(123456, "EUR") -> "1234,56 €" (conforme locale). */
export function formatarCentavos(centavos, moeda = "EUR", locale = "pt-PT") {
  if (!Number.isSafeInteger(centavos)) throw new TypeError("Centavos inválidos");
  return new Intl.NumberFormat(locale, { style: "currency", currency: moeda }).format(centavos / 100);
}

/** Código ISO a partir do símbolo legado; null se desconhecido. */
export function codigoMoedaDeSimbolo(simbolo) {
  return Object.prototype.hasOwnProperty.call(CODIGO_POR_SIMBOLO, simbolo) ? CODIGO_POR_SIMBOLO[simbolo] : null;
}

/**
 * Divide um total em N parcelas inteiras cuja soma é exatamente o total.
 * O resto vai para as últimas parcelas (ex.: 1000 em 3 -> [333, 333, 334]).
 */
export function dividirEmParcelas(totalCentavos, partes) {
  if (!Number.isSafeInteger(totalCentavos) || !Number.isSafeInteger(partes) || partes <= 0) {
    throw new TypeError("Parâmetros inválidos para dividir em parcelas");
  }
  const base = Math.trunc(totalCentavos / partes);
  const resto = totalCentavos - base * partes;
  const parcelas = new Array(partes).fill(base);
  const passo = resto >= 0 ? 1 : -1;
  for (let i = 0; i < Math.abs(resto); i++) parcelas[partes - 1 - i] += passo;
  return parcelas;
}
