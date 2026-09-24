import test from "node:test";
import assert from "node:assert/strict";
import {
  centavosDeLegado, centavosDeTexto, dividirEmParcelas, somarCentavos, codigoMoedaDeSimbolo,
  dataISODeTextoLegado, mesRefDeItemLegado, instanteDeDataHoraLocal, dataISONoFuso, diasAteData,
  somarMesesDataISO, ehDataISO, fusoPadraoParaMoeda,
} from "../src/index.mjs";

test("centavosDeLegado converte sem esconder perda", () => {
  assert.deepEqual(centavosDeLegado(12.5), { ok: true, centavos: 1250, residuo: 0, exato: true });
  const ruido = centavosDeLegado(0.1 + 0.2); // 0.30000000000000004
  assert.equal(ruido.centavos, 30);
  assert.equal(ruido.exato, true);
  const fracao = centavosDeLegado(100 / 3);
  assert.equal(fracao.centavos, 3333);
  assert.equal(fracao.exato, false, "fração real de centavo precisa ser sinalizada");
  assert.equal(centavosDeLegado(-12.345).centavos, -1235, "meio afasta do zero");
  assert.equal(centavosDeLegado(-0).centavos, 0);
  assert.equal(Object.is(centavosDeLegado(-0.001).centavos, -0), false);
  assert.equal(centavosDeLegado(NaN).ok, false);
  assert.equal(centavosDeLegado("12").ok, false);
  assert.equal(centavosDeLegado(undefined).ok, false);
  assert.equal(centavosDeLegado(1e20).ok, false);
});

test("centavosDeTexto entende formatos pt-BR/pt-PT sem arredondar escondido", () => {
  assert.equal(centavosDeTexto("12,50"), 1250);
  assert.equal(centavosDeTexto("12.5"), 1250);
  assert.equal(centavosDeTexto("1.234,56"), 123456);
  assert.equal(centavosDeTexto("1,234.56"), 123456);
  assert.equal(centavosDeTexto("1.234"), 123400);
  assert.equal(centavosDeTexto("1.234.567"), 123456700);
  assert.equal(centavosDeTexto("1234"), 123400);
  assert.equal(centavosDeTexto("-3,5"), -350);
  assert.equal(centavosDeTexto("12,345"), 1234500, "3 dígitos após separador único = milhar");
  assert.equal(centavosDeTexto("1,2,3"), null);
  assert.equal(centavosDeTexto("abc"), null);
  assert.equal(centavosDeTexto(""), null);
  assert.equal(centavosDeTexto("1.2345"), null);
});

test("dividirEmParcelas fecha o total exato", () => {
  assert.deepEqual(dividirEmParcelas(1000, 3), [333, 333, 334]);
  assert.deepEqual(dividirEmParcelas(600, 6), [100, 100, 100, 100, 100, 100]);
  assert.equal(dividirEmParcelas(99999, 7).reduce((a, b) => a + b), 99999);
});

test("somarCentavos recusa não-inteiros", () => {
  assert.equal(somarCentavos([1, 2, 3]), 6);
  assert.throws(() => somarCentavos([1.5]));
});

test("moedas legadas", () => {
  assert.equal(codigoMoedaDeSimbolo("€"), "EUR");
  assert.equal(codigoMoedaDeSimbolo("R$"), "BRL");
  assert.equal(codigoMoedaDeSimbolo("¥"), null);
  assert.equal(fusoPadraoParaMoeda("BRL"), "America/Sao_Paulo");
  assert.equal(fusoPadraoParaMoeda("EUR"), "Europe/Lisbon");
});

test("datas legadas em texto", () => {
  assert.equal(dataISODeTextoLegado("24/09/2026"), "2026-09-24");
  assert.equal(dataISODeTextoLegado("5/1/2026"), "2026-01-05");
  assert.equal(dataISODeTextoLegado("31/02/2026"), null);
  assert.equal(dataISODeTextoLegado("2026-09-24"), null);
  assert.equal(dataISODeTextoLegado(undefined), null);
  assert.equal(mesRefDeItemLegado({ mes: 9, ano: 2026, data: "01/01/2000" }), "2026-09", "mes/ano têm prioridade, como no legado");
  assert.equal(mesRefDeItemLegado({ data: "01/07/2026" }), "2026-07");
  assert.equal(mesRefDeItemLegado({ data: "lixo" }), null);
  assert.equal(ehDataISO("2028-02-29"), true);
  assert.equal(ehDataISO("2026-02-29"), false);
});

test("instante a partir de data + hora no fuso do usuário", () => {
  // Lisboa no verão = UTC+1
  assert.equal(instanteDeDataHoraLocal("2026-09-24", "14:03:22", "Europe/Lisbon").toISOString(), "2026-09-24T13:03:22.000Z");
  // Lisboa no inverno = UTC
  assert.equal(instanteDeDataHoraLocal("2026-01-10", "14:00:00", "Europe/Lisbon").toISOString(), "2026-01-10T14:00:00.000Z");
  // São Paulo = UTC-3
  assert.equal(instanteDeDataHoraLocal("2026-09-24", "14:03:22", "America/Sao_Paulo").toISOString(), "2026-09-24T17:03:22.000Z");
  assert.equal(instanteDeDataHoraLocal("2026-09-24", "25:00:00", "Europe/Lisbon"), null);
  assert.equal(dataISONoFuso(new Date("2026-09-24T01:00:00Z"), "America/Sao_Paulo"), "2026-09-23");
});

test("dias até o vencimento sem o bug de fuso do legado", () => {
  // 22h do dia 23 em São Paulo: vencimento dia 24 é AMANHÃ (legado dizia hoje/vencida)
  const agora = new Date("2026-09-24T01:00:00Z");
  assert.equal(diasAteData("2026-09-24", agora, "America/Sao_Paulo"), 1);
  assert.equal(diasAteData("2026-09-24", agora, "Europe/Lisbon"), 0);
  assert.equal(diasAteData("2026-09-20", agora, "Europe/Lisbon"), -4);
});

test("somar meses não pula mês no dia 31", () => {
  assert.equal(somarMesesDataISO("2026-01-31", 1), "2026-02-28");
  assert.equal(somarMesesDataISO("2028-01-31", 1), "2028-02-29");
  assert.equal(somarMesesDataISO("2026-11-15", 3), "2027-02-15");
  assert.equal(somarMesesDataISO("2026-03-31", -1), "2026-02-28");
});
