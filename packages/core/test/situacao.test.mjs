import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  situacaoAssinatura, SITUACOES_BLOQUEIO, SITUACOES_LIBERADO, calcularDireito, somarMesesInstante,
  LANCAMENTO_BILLING_MS, DIAS_CORTESIA_TRANSICAO, fimTransicaoMs, CORTE_COBRANCA_MS,
} from "../src/index.mjs";
import { TimestampFalso } from "./fixtures.mjs";

const raiz = (p) => fileURLToPath(new URL("../../../" + p, import.meta.url));
const indexHtml = readFileSync(raiz("index.html"), "utf8");
const regras = readFileSync(raiz("firebase/firestore.rules"), "utf8");
const DIA = 86_400_000;
const AGORA = Date.parse("2026-12-15T15:00:00Z");

function funcaoWeb() {
  const m = /\/\/ <situacao-assinatura>([\s\S]*?)\/\/ <\/situacao-assinatura>/.exec(indexHtml);
  assert.ok(m, "marcadores <situacao-assinatura> não encontrados no index.html");
  return new Function(m[1] + "\nreturn situacaoAssinaturaWeb;")();
}

test("data L: pendente (null) igual em core, index.html e firestore.rules; D = L + 30 dias", () => {
  assert.equal(DIAS_CORTESIA_TRANSICAO, 30);
  assert.equal(fimTransicaoMs(Date.parse("2027-01-01T00:00:00Z")), Date.parse("2027-01-31T00:00:00Z"));
  assert.equal(fimTransicaoMs(null), null);
  const web = /const LANCAMENTO_BILLING_ISO = (null|"([^"]+)");/.exec(indexHtml);
  assert.ok(web, "LANCAMENTO_BILLING_ISO não encontrado no index.html");
  assert.match(indexHtml, /Date\.parse\(LANCAMENTO_BILLING_ISO\) \+ 30 \* 86400000/);
  if (LANCAMENTO_BILLING_MS === null) {
    assert.equal(web[1], "null", "index.html tem data de lançamento, core não");
    assert.match(regras, /return false; \/\/ LANCAMENTO_BILLING: pendente/, "firestore.rules deveria estar pendente");
  } else {
    assert.equal(Date.parse(web[2]), LANCAMENTO_BILLING_MS);
    assert.ok(regras.includes(`timestamp.value(${LANCAMENTO_BILLING_MS}) + duration.value(30, 'd')`), "firestore.rules com data diferente");
  }
});

// ---------------- matriz de estados ----------------

const pag = (id, aprovadoEm, extra = {}) => ({ id, estado: "aprovado", aprovadoEm: new Date(aprovadoEm), metodo: "pix_avulso", provedor: "mercadopago", ...extra });
const menosMeses = (ms, n) => somarMesesInstante(ms, -n).getTime();
const sub = (estado) => [{ id: "mp_1", provedor: "mercadopago", metodo: "cartao_recorrente", estado, proximaCobrancaEm: new Date(AGORA + 20 * DIA) }];
const cartao = (quando, estado = "autorizada") => calcularDireito({ pagamentos: [pag("c", quando, { metodo: "cartao_recorrente" })], assinaturasProvedor: sub(estado), agora: AGORA });
const pix = (quando) => calcularDireito({ pagamentos: [pag("p", quando)], agora: AGORA });
const pixPendente = calcularDireito({ pagamentos: [{ id: "x", estado: "pendente", metodo: "pix_avulso", expiraEm: new Date(AGORA + 5 * 3_600_000) }], agora: AGORA });

const DIREITOS = {
  nenhum: null,
  cartao_ativo: cartao(AGORA - 5 * DIA),
  cartao_carencia: cartao(menosMeses(AGORA, 1) - DIA),
  cartao_falhou: cartao(menosMeses(AGORA, 1) - 5 * DIA),
  cartao_cancelado_ativo: cartao(AGORA - 10 * DIA, "cancelada"),
  cartao_pausado: cartao(AGORA - 10 * DIA, "pausada"),
  cartao_cancelado_fim: cartao(menosMeses(AGORA, 1) - 5 * DIA, "cancelada"),
  pix_ativo: pix(AGORA - 5 * DIA),
  pix_vence_breve: pix(menosMeses(AGORA, 1) + 2 * DIA),
  pix_carencia: pix(menosMeses(AGORA, 1) - DIA),
  pix_vencido: pix(menosMeses(AGORA, 1) - 5 * DIA),
  pix_pendente: pixPendente,
  stripe_v2: { ativa: true },
  estornado: { ativa: true, acessoAte: null, acessoComCarenciaAte: null },
};
const LEGADOS = {
  nova_em_teste: { criadoEm: new TimestampFalso((AGORA - 3_600_000) / 1000) },
  nova_sem_teste: { criadoEm: new TimestampFalso((AGORA - 25 * 3_600_000) / 1000) },
  antiga: { criadoEm: new TimestampFalso((CORTE_COBRANCA_MS - 30 * DIA) / 1000) },
  sem_criadoEm: {},
  stripe_teste: { assinaturaAtiva: true, criadoEm: new TimestampFalso((AGORA - 25 * 3_600_000) / 1000) },
};
const TRANSICOES = { pendente: null, futura: AGORA + 10 * DIA, passada: AGORA - DIA };

test("index.html (situacaoAssinaturaWeb) é idêntico ao core em toda a matriz", () => {
  const web = funcaoWeb();
  let casos = 0;
  for (const [nd, direito] of Object.entries(DIREITOS)) {
    for (const [nl, legado] of Object.entries(LEGADOS)) {
      for (const [nt, fim] of Object.entries(TRANSICOES)) {
        const core = situacaoAssinatura({ assinatura: direito, legado, agoraMs: AGORA, fimTransicaoMs: fim });
        const site = web(direito, legado, AGORA, fim);
        assert.deepEqual(site, core, `${nd} × ${nl} × transição ${nt}`);
        assert.ok([...SITUACOES_BLOQUEIO, ...SITUACOES_LIBERADO].includes(core.codigo), core.codigo);
        assert.equal(core.bloqueado, SITUACOES_BLOQUEIO.includes(core.codigo));
        casos++;
      }
    }
  }
  assert.equal(casos, 14 * 5 * 3);
});

test("códigos esperados (paywall e avisos)", () => {
  const s = (direito, legado = LEGADOS.nova_sem_teste, fim = null) => situacaoAssinatura({ assinatura: DIREITOS[direito], legado, agoraMs: AGORA, fimTransicaoMs: fim }).codigo;
  assert.equal(s("nenhum"), "teste_encerrado");
  assert.equal(s("nenhum", LEGADOS.nova_em_teste), "teste_ativo");
  assert.equal(s("cartao_ativo"), "ativa");
  assert.equal(s("cartao_carencia"), "cartao_em_atraso");
  assert.equal(s("cartao_falhou"), "renovacao_cartao_falhou");
  assert.equal(s("cartao_cancelado_ativo"), "cancelada_ate");
  assert.equal(s("cartao_pausado"), "cancelada_ate");
  assert.equal(s("cartao_cancelado_fim"), "cancelada_encerrada");
  assert.equal(s("pix_ativo"), "ativa");
  assert.equal(s("pix_vence_breve"), "renovacao_necessaria");
  assert.equal(s("pix_carencia"), "renovacao_necessaria");
  assert.equal(s("pix_vencido"), "assinatura_vencida");
  assert.equal(s("pix_pendente"), "pix_pendente");
  assert.equal(s("pix_pendente", LEGADOS.nova_em_teste), "teste_ativo");
  assert.equal(s("stripe_v2"), "ativa");
  assert.equal(s("estornado"), "teste_encerrado");
  // transição das contas antigas e da Stripe de teste
  assert.equal(s("nenhum", LEGADOS.antiga), "conta_antiga");
  assert.equal(s("nenhum", LEGADOS.antiga, AGORA + 10 * DIA), "cortesia_ate");
  assert.equal(s("nenhum", LEGADOS.antiga, AGORA - DIA), "cortesia_encerrada");
  assert.equal(s("nenhum", LEGADOS.stripe_teste), "legado");
  assert.equal(s("nenhum", LEGADOS.stripe_teste, AGORA - DIA), "cortesia_encerrada");
  assert.equal(s("pix_ativo", LEGADOS.antiga, AGORA - DIA), "ativa"); // pagou: segue normal depois de D
  const c = situacaoAssinatura({ assinatura: DIREITOS.cartao_ativo, legado: LEGADOS.nova_sem_teste, agoraMs: AGORA });
  assert.deepEqual([c.metodo, c.renovacaoAutomatica, c.proximaCobrancaMs], ["cartao_recorrente", true, AGORA + 20 * DIA]);
});
