import test from "node:test";
import assert from "node:assert/strict";
import {
  PLANO_MENSAL, DIAS_CARENCIA, somarMesesInstante, centavosDeValorProvedor, valorProvedorDeCentavos,
  estadoDeOrderMercadoPago, estadoDePreapprovalMercadoPago, estadoDePagamentoAutorizadoMercadoPago,
  calcularPeriodosPagos, calcularDireito, direitoLiberaAcesso, calcularAcesso, CORTE_COBRANCA_MS,
} from "../src/index.mjs";
import { TimestampFalso } from "./fixtures.mjs";

const DIA = 86_400_000;
const d = (iso) => new Date(iso);
const pag = (id, aprovadoEm, extra = {}) => ({ id, estado: "aprovado", aprovadoEm: d(aprovadoEm), metodo: "pix_avulso", provedor: "mercadopago", ...extra });

test("plano: preço fixo no código (R$ 19,90, BRL, 1 mês)", () => {
  assert.deepEqual({ ...PLANO_MENSAL }, { codigo: "META_VIVA_MENSAL", nome: "Meta Viva", valorCentavos: 1990, moeda: "BRL", meses: 1 });
  assert.ok(Object.isFrozen(PLANO_MENSAL));
  assert.equal(DIAS_CARENCIA, 3);
});

test("somar mês no calendário de São Paulo: fim de mês, ano bissexto, hora preservada", () => {
  // 31/01 10:00 BRT (13:00Z) -> 28/02 10:00 BRT
  assert.equal(somarMesesInstante(d("2027-01-31T13:00:00Z"), 1).toISOString(), "2027-02-28T13:00:00.000Z");
  assert.equal(somarMesesInstante(d("2028-01-31T13:00:00Z"), 1).toISOString(), "2028-02-29T13:00:00.000Z");
  // 23:30 BRT do dia 15 = 02:30Z do dia 16: o mês é contado no calendário local
  assert.equal(somarMesesInstante(d("2026-10-16T02:30:00Z"), 1).toISOString(), "2026-11-16T02:30:00.000Z");
  assert.equal(somarMesesInstante(d("2026-12-10T12:00:00Z"), 1).toISOString(), "2027-01-10T12:00:00.000Z");
  assert.throws(() => somarMesesInstante("lixo", 1));
});

test("valores do provedor: só centavos exatos", () => {
  assert.equal(centavosDeValorProvedor("19.90"), 1990);
  assert.equal(centavosDeValorProvedor("19.9"), 1990);
  assert.equal(centavosDeValorProvedor(19.9), 1990);
  assert.equal(centavosDeValorProvedor("19"), 1900);
  for (const ruim of ["19,90", "19.901", "-1", "", null, undefined, NaN, 19.901, "1e3", {}]) {
    assert.equal(centavosDeValorProvedor(ruim), null, String(ruim));
  }
  assert.equal(valorProvedorDeCentavos(1990), "19.90");
  assert.equal(valorProvedorDeCentavos(5), "0.05");
  assert.throws(() => valorProvedorDeCentavos(19.9));
});

test("status do Mercado Pago normalizados", () => {
  assert.equal(estadoDeOrderMercadoPago({ status: "action_required", status_detail: "waiting_transfer" }), "pendente");
  assert.equal(estadoDeOrderMercadoPago({ status: "processed", status_detail: "accredited" }), "aprovado");
  assert.equal(estadoDeOrderMercadoPago({ status: "processed", status_detail: "outra_coisa" }), "desconhecido");
  assert.equal(estadoDeOrderMercadoPago({ status: "expired" }), "expirado");
  assert.equal(estadoDeOrderMercadoPago({ status: "canceled" }), "cancelado");
  assert.equal(estadoDeOrderMercadoPago({ status: "failed" }), "recusado");
  assert.equal(estadoDeOrderMercadoPago({ status: "refunded" }), "estornado");
  assert.equal(estadoDeOrderMercadoPago({ status: "processed", status_detail: "partially_refunded" }), "estornado");
  assert.equal(estadoDeOrderMercadoPago(null), "desconhecido");

  assert.equal(estadoDePreapprovalMercadoPago("authorized"), "autorizada");
  assert.equal(estadoDePreapprovalMercadoPago("paused"), "pausada");
  assert.equal(estadoDePreapprovalMercadoPago("cancelled"), "cancelada");
  assert.equal(estadoDePreapprovalMercadoPago("pending"), "pendente");
  assert.equal(estadoDePreapprovalMercadoPago("xyz"), "desconhecido");

  assert.equal(estadoDePagamentoAutorizadoMercadoPago({ status: "processed", payment: { status: "approved" } }), "aprovado");
  assert.equal(estadoDePagamentoAutorizadoMercadoPago({ status: "recycling", payment: { status: "rejected" } }), "recusado");
  assert.equal(estadoDePagamentoAutorizadoMercadoPago({ status: "scheduled" }), "pendente");
  assert.equal(estadoDePagamentoAutorizadoMercadoPago({ payment: { status: "charged_back" } }), "estornado");
  assert.equal(estadoDePagamentoAutorizadoMercadoPago({ status: "cancelled" }), "cancelado");
});

test("períodos: renovação contínua, pagamento adiantado acumula, atrasado recomeça, carência de 3 dias", () => {
  const p = calcularPeriodosPagos([
    pag("a", "2026-10-10T12:00:00Z"),                // 10/10 -> 10/11
    pag("b", "2026-11-12T12:00:00Z"),                // 2 dias depois do fim (na carência): continua 10/11 -> 10/12
    pag("c", "2026-12-01T12:00:00Z"),                // adiantado: 10/12 -> 10/01
    pag("d", "2027-02-20T12:00:00Z"),                // muito depois: recomeça 20/02 -> 20/03
    pag("e", "2027-01-01T00:00:00Z", { estado: "estornado" }), // não conta
    pag("f", "2027-01-01T00:00:00Z", { estado: "pendente" }),  // não conta
  ]);
  assert.deepEqual(p.map((x) => [x.pagamentoId, x.inicio.toISOString().slice(0, 10), x.fim.toISOString().slice(0, 10)]), [
    ["a", "2026-10-10", "2026-11-10"],
    ["b", "2026-11-10", "2026-12-10"],
    ["c", "2026-12-10", "2027-01-10"],
    ["d", "2027-02-20", "2027-03-20"],
  ]);
});

test("períodos: resultado independe da ordem de chegada e de duplicatas por id", () => {
  const lista = [pag("x", "2026-10-10T12:00:00Z"), pag("y", "2026-10-10T12:00:00Z"), pag("z", "2026-11-09T12:00:00Z")];
  const a = calcularPeriodosPagos(lista).map((x) => x.fim.toISOString());
  const b = calcularPeriodosPagos([...lista].reverse()).map((x) => x.fim.toISOString());
  assert.deepEqual(a, b);
  // dois pagamentos no mesmo instante acumulam (x e y): 3 meses no total
  assert.equal(a.at(-1).slice(0, 10), "2027-01-10");
});

test("direito: pix pago, carência, expiração e estorno", () => {
  const pagos = [pag("p1", "2026-10-10T12:00:00Z")];
  const ativo = calcularDireito({ pagamentos: pagos, agora: d("2026-10-20T00:00:00Z") });
  assert.equal(ativo.estado, "ativa");
  assert.equal(ativo.acessoAte.toISOString(), "2026-11-10T12:00:00.000Z");
  assert.equal(ativo.acessoComCarenciaAte.toISOString(), "2026-11-13T12:00:00.000Z");
  assert.equal(ativo.renovacaoAutomatica, false);
  assert.equal(ativo.metodoAtual, "pix_avulso");
  assert.equal(ativo.provedorAtual, "mercadopago");
  assert.equal(ativo.ultimoPagamentoRef, "p1");
  assert.equal(direitoLiberaAcesso(ativo, d("2026-11-12T00:00:00Z").getTime()), true);
  assert.equal(calcularDireito({ pagamentos: pagos, agora: d("2026-11-11T00:00:00Z") }).estado, "em_atraso");
  const expirado = calcularDireito({ pagamentos: pagos, agora: d("2026-11-14T00:00:00Z") });
  assert.equal(expirado.estado, "expirada");
  assert.equal(direitoLiberaAcesso(expirado, d("2026-11-14T00:00:00Z").getTime()), false);
  const estornado = calcularDireito({ pagamentos: [{ ...pagos[0], estado: "estornado" }], agora: d("2026-10-20T00:00:00Z") });
  assert.deepEqual([estornado.estado, estornado.acessoAte, estornado.acessoComCarenciaAte], ["sem_assinatura", null, null]);
});

test("direito: cartão recorrente autorizado, pausado, cancelado e pendente", () => {
  const pagos = [pag("c1", "2026-10-10T12:00:00Z", { metodo: "cartao_recorrente" })];
  const sub = (estado) => [{ id: "mp_1", provedor: "mercadopago", metodo: "cartao_recorrente", estado }];
  const agora = d("2026-10-20T00:00:00Z");
  const auto = calcularDireito({ pagamentos: pagos, assinaturasProvedor: sub("autorizada"), agora });
  assert.deepEqual([auto.estado, auto.renovacaoAutomatica, auto.metodoAtual, auto.assinaturaProvedorRef], ["ativa", true, "cartao_recorrente", "mp_1"]);
  assert.equal(calcularDireito({ pagamentos: pagos, assinaturasProvedor: sub("pausada"), agora }).estado, "pausada");
  const cancel = calcularDireito({ pagamentos: pagos, assinaturasProvedor: sub("cancelada"), agora });
  assert.deepEqual([cancel.estado, cancel.renovacaoAutomatica], ["cancelada_no_fim", false]);
  // Assinatura autorizada no provedor mas SEM pagamento aprovado: ainda não libera
  const semPagamento = calcularDireito({ pagamentos: [], assinaturasProvedor: sub("autorizada"), agora });
  assert.deepEqual([semPagamento.estado, semPagamento.acessoComCarenciaAte], ["pendente", null]);
  assert.equal(calcularDireito({ pagamentos: [], assinaturasProvedor: sub("pendente"), agora }).estado, "pendente");
});

test("acesso: billing novo é a fonte da verdade; legado é só fallback de leitura", () => {
  const depoisDoCorte = CORTE_COBRANCA_MS + 10 * DIA;
  const criado = new TimestampFalso(depoisDoCorte / 1000);
  const agora = depoisDoCorte + 40 * DIA;
  const direito = { acessoAte: new Date(agora + DIA), acessoComCarenciaAte: new Date(agora + 4 * DIA) };
  assert.equal(calcularAcesso({ assinatura: direito, legado: { criadoEm: criado }, agoraMs: agora }).motivo, "assinatura");
  assert.equal(calcularAcesso({ assinatura: direito, legado: { criadoEm: criado }, agoraMs: agora + 2 * DIA }).motivo, "assinatura_carencia");
  // Expirado: `ativa: true` antigo da Stripe NÃO ressuscita um direito com data
  const vencido = { ...direito, ativa: true };
  const r = calcularAcesso({ assinatura: vencido, legado: { criadoEm: criado }, agoraMs: agora + 5 * DIA });
  assert.deepEqual([r.temAcesso, r.motivo], [false, "assinatura_expirada"]);
  assert.equal(calcularAcesso({ assinatura: { ativa: true, acessoComCarenciaAte: null }, legado: { criadoEm: criado }, agoraMs: agora }).temAcesso, false);
  // Fallback legado (Stripe de TESTE): continua como hoje, mas pode ganhar data de fim
  const legado = { assinaturaAtiva: true, criadoEm: criado };
  assert.equal(calcularAcesso({ legado, agoraMs: agora }).motivo, "assinatura_legado");
  assert.equal(calcularAcesso({ legado, agoraMs: agora, fimTransicaoMs: agora - 1 }).temAcesso, false);
  // Contas antigas: continuam liberadas; com data de fim, passam pelo fluxo normal
  const antiga = { criadoEm: new TimestampFalso(CORTE_COBRANCA_MS / 1000 - 100) };
  assert.equal(calcularAcesso({ legado: antiga, agoraMs: agora }).motivo, "conta_anterior_cobranca");
  assert.equal(calcularAcesso({ legado: antiga, agoraMs: agora, fimTransicaoMs: agora - 1 }).temAcesso, false);
  assert.equal(calcularAcesso({ legado: {}, agoraMs: agora, fimTransicaoMs: agora - 1 }).temAcesso, false);
});
