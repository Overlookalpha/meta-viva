import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  gerarPerfil, PERGUNTAS_QUESTIONARIO, metaMensalCentavos, categoriasBase, proximoPerfil,
  calcularAcesso, CORTE_COBRANCA_MS, efeitosPara, somarCarteiras, TIPOS_MOVIMENTO_CLIENTE,
  situacaoVencimento, avisoDevido, vencimentosRecorrentes,
} from "../src/index.mjs";
import { TimestampFalso } from "./fixtures.mjs";

const indexHtml = readFileSync(fileURLToPath(new URL("../../../index.html", import.meta.url)), "utf8");

function funcaoLegada(nome) {
  const m = new RegExp("function " + nome + "\\s*\\(\\)\\s*\\{[\\s\\S]*?\\n\\}\\n").exec(indexHtml);
  assert.ok(m, "não encontrei " + nome + " no index.html");
  return m[0];
}

test("gerarPerfil é idêntico ao generateProfile do index.html em todas as combinações", () => {
  const legado = new Function("answers", 'let userProfile = ""; const console = { log(){} };\n' + funcaoLegada("generateProfile") + "\ngenerateProfile(); return userProfile;");
  const [, , controle, dividas, guardar] = PERGUNTAS_QUESTIONARIO.map((p) => p.opcoes);
  let combinacoes = 0;
  for (const c of [...controle, undefined]) {
    for (const d of [...dividas, undefined]) {
      for (const g of [...guardar, undefined]) {
        const respostas = [["Criar reserva de emergência"], ["Tenho controle total"], c ? [c] : [], d ? [d] : [], g ? [g] : []];
        assert.equal(gerarPerfil(respostas), legado(respostas), JSON.stringify(respostas));
        combinacoes++;
      }
    }
  }
  assert.equal(combinacoes, 125);
  assert.equal(gerarPerfil([]), "Em Evolução");
});

test("meta mensal e categorias base em centavos batem com os percentuais do legado", () => {
  assert.equal(metaMensalCentavos(200000, "Em Evolução"), 20000);
  assert.equal(metaMensalCentavos(200000, "Crítico"), 10000);
  assert.equal(metaMensalCentavos(123457, "Iniciante"), Math.round(123457 * 0.08));
  assert.equal(metaMensalCentavos(100000, "Desconhecido"), 0);
  const cats = categoriasBase(200000, "Crítico");
  assert.deepEqual(cats.map((c) => [c.nome, c.limiteCentavos]), [["Essencial", 120000], ["Fixos", 50000], ["Lazer", 10000], ["Esporádicos", 10000]]);
  assert.deepEqual(cats[1].subcategorias.map((s) => s.nome), ["Aluguel", "Luz", "Água", "Internet"]);
  assert.equal(proximoPerfil("Crítico"), "Iniciante");
  assert.equal(proximoPerfil("Estável"), null);
});

test("acesso: assinatura, conta antiga, teste de 24h e bloqueio", () => {
  const depoisDoCorte = CORTE_COBRANCA_MS + 10 * 86_400_000;
  const criado = new TimestampFalso(depoisDoCorte / 1000);
  assert.equal(calcularAcesso({ assinatura: { ativa: true }, legado: { criadoEm: criado }, agoraMs: depoisDoCorte + 1e9 }).motivo, "assinatura_stripe");
  assert.equal(calcularAcesso({ legado: { assinaturaAtiva: true, criadoEm: criado }, agoraMs: depoisDoCorte + 1e9 }).motivo, "assinatura_legado");
  assert.equal(calcularAcesso({ legado: {}, agoraMs: depoisDoCorte }).motivo, "conta_anterior_cobranca");
  assert.equal(calcularAcesso({ legado: { criadoEm: new TimestampFalso(CORTE_COBRANCA_MS / 1000 - 1) }, agoraMs: depoisDoCorte }).temAcesso, true);
  const teste = calcularAcesso({ legado: { criadoEm: criado }, agoraMs: depoisDoCorte + 3_600_000 });
  assert.equal(teste.motivo, "periodo_teste");
  const bloqueado = calcularAcesso({ legado: { criadoEm: criado }, agoraMs: depoisDoCorte + 25 * 3_600_000 });
  assert.deepEqual([bloqueado.temAcesso, bloqueado.motivo], [false, "sem_assinatura"]);
  assert.equal(calcularAcesso({ assinatura: { ativa: false }, legado: { criadoEm: criado }, agoraMs: depoisDoCorte + 25 * 3_600_000 }).temAcesso, false);
});

test("razão: todo tipo do cliente tem efeitos que fecham e somarCarteiras respeita anulados", () => {
  for (const tipo of TIPOS_MOVIMENTO_CLIENTE) {
    const e = efeitosPara(tipo, 1000);
    for (const v of Object.values(e)) assert.ok(Number.isSafeInteger(v) && Math.abs(v) === 1000, tipo);
  }
  assert.deepEqual(efeitosPara("reserva_deposito", 500), { saldo: -500, reserva: 500 });
  assert.deepEqual(efeitosPara("emprestimo_interno", 500), { reserva: -500, saldo: 500, divida: 500 });
  assert.throws(() => efeitosPara("entrada", 0));
  assert.throws(() => efeitosPara("entrada", 1.5));
  assert.throws(() => efeitosPara("inventado", 10));
  const total = somarCarteiras([
    { efeitos: { saldo: 1000 } },
    { efeitos: { saldo: -300, reserva: 300 } },
    { efeitos: { saldo: -999 }, anulado: true },
    { efeitos: { saldo: -999 }, sincronizacao: { presenteNoLegado: false } },
    { efeitos: {} },
  ]);
  assert.deepEqual(total, { saldo: 700, reserva: 300, divida: 0 });
  assert.throws(() => somarCarteiras([{ efeitos: { saldo: 1.5 } }]));
});

test("contas: situação, avisos e recorrência", () => {
  const agora = new Date("2026-09-24T10:00:00Z");
  assert.equal(situacaoVencimento("2026-09-24", agora, "Europe/Lisbon").nivel, "hoje");
  assert.equal(situacaoVencimento("2026-09-26", agora, "Europe/Lisbon").nivel, "proxima");
  assert.equal(situacaoVencimento("2026-09-20", agora, "Europe/Lisbon").nivel, "vencida");
  assert.equal(situacaoVencimento("2026-09-20", agora, "Europe/Lisbon", true).nivel, "paga");
  assert.equal(avisoDevido(3, {}), "d3");
  assert.equal(avisoDevido(3, { d3: true }), null);
  assert.equal(avisoDevido(-2, {}), "vencida");
  assert.equal(avisoDevido(10, {}), null);
  assert.deepEqual(vencimentosRecorrentes("2026-01-31", 3), ["2026-01-31", "2026-02-28", "2026-03-31"]);
  assert.throws(() => vencimentosRecorrentes("2026-01-31", 0));
});
