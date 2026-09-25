import test from "node:test";
import assert from "node:assert/strict";
import { converterLegado, novoMovimentoApp, visaoLegadaDosMovimentos, centavosDoValorDigitado, moedaEFusoDoSimbolo } from "../src/index.mjs";
import { sha256, legadoLimpo, legadoComEsquisitices, comoLidoDoBanco } from "./fixtures.mjs";

const migrado = (legado) =>
  comoLidoDoBanco(converterLegado(legado, { uid: "u", hash: sha256, agora: new Date("2026-09-24T12:00:00Z"), execucaoId: "e" }).documentos).movimentos;

const mov = (id, dados) => ({ id, dados });
const AGORA = new Date("2026-09-25T10:30:00Z");

test("usuário recém-migrado: visão V2 = valores e listas do documento legado", () => {
  for (const legado of [legadoLimpo(), legadoComEsquisitices()]) {
    const v = visaoLegadaDosMovimentos(migrado(legado));
    assert.equal(v.saldoCentavos, Math.round(legado.saldo * 100));
    assert.equal(v.reservaCentavos, Math.round(legado.reserva * 100));
    assert.equal(v.dividaCentavos, 0);
    assert.equal(v.entradas.length, legado.entradas.length);
    assert.equal(v.saidas.length, legado.saidas.length);
    assert.equal(v.reservaHistorico.length, legado.reservaHistorico.length);
    // itens migrados voltam exatamente como estavam no legado
    for (const e of legado.entradas) assert.ok(v.entradas.some((x) => JSON.stringify(x) === JSON.stringify(e)));
    for (const s of legado.saidas) assert.ok(v.saidas.some((x) => JSON.stringify(x) === JSON.stringify(s)));
  }
});

test("novos lançamentos do site: entrada, saída, reserva e saque mexem nas carteiras certas", () => {
  const base = migrado(legadoLimpo());
  const antes = visaoLegadaDosMovimentos(base);
  const novos = [
    novoMovimentoApp({ tipo: "entrada", valorCentavos: 10000, moedaSimbolo: "€", agora: AGORA, contraparte: "Cliente X" }),
    novoMovimentoApp({ tipo: "saida", valorCentavos: 2050, moedaSimbolo: "€", agora: AGORA, categoriaNome: "Essencial", subcategoriaNome: "Mercado" }),
    novoMovimentoApp({ tipo: "reserva_deposito", valorCentavos: 5000, moedaSimbolo: "€", agora: AGORA }),
    novoMovimentoApp({ tipo: "reserva_saque", valorCentavos: 3000, moedaSimbolo: "€", agora: AGORA, categoriaNome: "Reserva", subcategoriaNome: "Saque - investimento" }),
  ].map((d, i) => mov("app-" + i, { ...d, criadoEm: AGORA }));
  const v = visaoLegadaDosMovimentos([...base, ...novos]);
  assert.equal(v.saldoCentavos, antes.saldoCentavos + 10000 - 2050 - 5000);
  assert.equal(v.reservaCentavos, antes.reservaCentavos + 5000 - 3000);
  const entrada = v.entradas.at(-1);
  assert.deepEqual([entrada.cliente, entrada.valor, entrada.data, entrada.mes, entrada.ano], ["Cliente X", 100, "25/09/2026", 9, 2026]);
  assert.equal(v.saidas.filter((s) => s.categoria === "Essencial" && s.valor === 20.5).length, 1);
  assert.equal(v.saidas.filter((s) => s.subcategoria === "Saque - investimento" && s.valor === 30).length, 1, "saque também aparece como saída, como no app antigo");
  assert.deepEqual(v.reservaHistorico.slice(-2).map((r) => r.valor), [50, -30]);
});

test("empréstimo interno, pagamento, ajuste e parcela de desafio", () => {
  const ms = [
    ["emprestimo_interno", 20000], ["emprestimo_pagamento", 5000], ["ajuste_saldo_credito", 1000],
    ["ajuste_saldo_debito", 300], ["desafio_parcela", 3333], ["conta_paga", 4590],
  ].map(([tipo, v], i) => mov("m" + i, { ...novoMovimentoApp({ tipo, valorCentavos: v, moedaSimbolo: "R$", agora: AGORA }), criadoEm: AGORA }));
  const v = visaoLegadaDosMovimentos(ms);
  assert.equal(v.saldoCentavos, 20000 - 5000 + 1000 - 300 - 3333 - 4590);
  assert.equal(v.reservaCentavos, -20000 + 5000 + 3333);
  assert.equal(v.dividaCentavos, 20000 - 5000);
  assert.equal(v.saidas.length, 1, "só a conta paga vira saída");
  assert.deepEqual(v.reservaHistorico.map((r) => r.valor), [-200, 50, 33.33]);
});

test("movimentos anulados ou ausentes do legado não contam", () => {
  const e = novoMovimentoApp({ tipo: "entrada", valorCentavos: 500, moedaSimbolo: "€", agora: AGORA });
  const v = visaoLegadaDosMovimentos([
    mov("a", { ...e }), mov("b", { ...e, anulado: true }), mov("c", { ...e, sincronizacao: { presenteNoLegado: false } }),
  ]);
  assert.equal(v.saldoCentavos, 500);
  assert.equal(v.entradas.length, 1);
});

test("documento do movimento: formato aceito pelas regras, moeda e fuso do usuário", () => {
  const d = novoMovimentoApp({ tipo: "entrada", valorCentavos: 1234, moedaSimbolo: "R$", agora: new Date("2026-09-25T01:00:00Z") });
  assert.equal(d.moeda, "BRL");
  assert.equal(d.dataLocal, "2026-09-24", "22h em São Paulo ainda é dia 24");
  assert.equal(d.mesRef, "2026-09");
  assert.deepEqual(d.efeitos, { saldo: 1234 });
  assert.deepEqual(d.origem, { tipo: "app_web" });
  assert.equal(d.anulado, false);
  assert.ok(!("criadoEm" in d), "criadoEm é do servidor");
  assert.deepEqual(moedaEFusoDoSimbolo("€"), { moeda: "EUR", fuso: "Europe/Lisbon" });
  assert.equal(centavosDoValorDigitado(12.5), 1250);
  assert.equal(centavosDoValorDigitado(100 / 3), 3333);
  assert.equal(centavosDoValorDigitado(NaN), null);
  assert.throws(() => novoMovimentoApp({ tipo: "entrada", valorCentavos: 0, moedaSimbolo: "€" }));
});
