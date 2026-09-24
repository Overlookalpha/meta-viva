import test from "node:test";
import assert from "node:assert/strict";
import { converterLegado, validarUsuario, somarCarteiras, canonico, ID_AJUSTE_MIGRACAO } from "../src/index.mjs";
import { sha256, legadoLimpo, legadoComEsquisitices, congelarProfundo, comoLidoDoBanco } from "./fixtures.mjs";

const opcoes = (n = 1) => ({ uid: "uid-teste", hash: sha256, agora: new Date(`2026-09-24T12:0${n}:00Z`), execucaoId: "exec-" + n });

function migrarEValidar(legado) {
  const r = converterLegado(legado, opcoes());
  const v2 = comoLidoDoBanco(r.documentos);
  return { r, v2, validacao: validarUsuario(legado, v2, { hash: sha256 }) };
}

test("usuário limpo: converte e valida como ok", () => {
  const legado = legadoLimpo();
  const { r, validacao } = migrarEValidar(legado);
  assert.deepEqual(r.erros, []);
  assert.deepEqual(r.revisao, []);
  assert.equal(validacao.status, "ok", JSON.stringify(validacao.divergencias, null, 2));
  assert.deepEqual(validacao.contagens.entradas, { legado: 3, v2: 3 });
  assert.deepEqual(validacao.contagens.saidas, { legado: 2, v2: 2 });
  assert.deepEqual(validacao.contagens.contas, { legado: 1, v2: 1 });
  assert.deepEqual(validacao.somas.entradas, { legadoCentavos: 125030, v2Centavos: 125030 });
  assert.equal(validacao.carteiras.legado.saldo, Math.round(legado.saldo * 100));
  assert.equal(validacao.carteiras.v2.saldo, validacao.carteiras.legado.saldo);
});

test("o legado nunca é alterado (objeto congelado continua idêntico)", () => {
  const legado = congelarProfundo(legadoComEsquisitices());
  const antes = canonico(legado);
  converterLegado(legado, opcoes());
  validarUsuario(legado, comoLidoDoBanco(converterLegado(legado, opcoes()).documentos), { hash: sha256 });
  assert.equal(canonico(legado), antes);
});

test("saldo, reserva e dívida V2 = valores legados exatos (via saldo de abertura)", () => {
  for (const legado of [legadoLimpo(), legadoComEsquisitices()]) {
    const { r, v2 } = migrarEValidar(legado);
    const soma = somarCarteiras(v2.movimentos.map((d) => d.dados));
    assert.equal(soma.saldo, Math.round(legado.saldo * 100));
    assert.equal(soma.reserva, Math.round(legado.reserva * 100));
    assert.equal(soma.divida, 0);
    assert.deepEqual(r.resumo.ajusteMigracao.saldo, Math.round(legado.saldo * 100) - r.resumo.somaHistorico.saldo);
  }
});

test("esquisitices do legado: fração de centavo vira requer_revisao, nunca ok silencioso", () => {
  const { r, validacao } = migrarEValidar(legadoComEsquisitices());
  assert.deepEqual(r.erros, []);
  assert.ok(r.revisao.some((a) => a.codigo === "valor_com_fracao_de_centavo"));
  assert.equal(validacao.status, "requer_revisao", JSON.stringify(validacao.divergencias));
  assert.deepEqual(validacao.divergencias, []);
});

test("saque da reserva legado não é contado duas vezes", () => {
  const { v2 } = migrarEValidar(legadoComEsquisitices());
  const saque = v2.movimentos.find((d) => d.dados.natureza === "registro_saque_reserva_legado");
  assert.ok(saque);
  assert.deepEqual(saque.dados.efeitos, {});
  assert.equal(saque.dados.tipo, "saida", "continua saída para os relatórios ficarem iguais");
});

test("itens idênticos viram documentos diferentes e IDs são estáveis entre execuções", () => {
  const legado = legadoComEsquisitices();
  const a = converterLegado(legado, opcoes(1)).documentos.map((d) => d.caminho).sort();
  const b = converterLegado(legado, opcoes(2)).documentos.map((d) => d.caminho).sort();
  assert.deepEqual(a, b, "mesmos caminhos -> reexecutar sobrescreve em vez de duplicar");
  const pix = a.filter((c) => c.includes("/movimentos/v1-ent-"));
  assert.equal(pix.length, 5);
  assert.equal(new Set(a).size, a.length, "nenhum caminho repetido");
});

test("datas: timestamps, mês de referência e item antigo sem mes/ano", () => {
  const { v2 } = migrarEValidar(legadoLimpo());
  const salario = v2.movimentos.find((d) => d.dados.contraparte === "Salário").dados;
  assert.equal(salario.dataLocal, "2026-08-05");
  assert.equal(salario.mesRef, "2026-08");
  assert.equal(salario.ocorridoEm.toISOString(), "2026-08-05T08:15:00.000Z", "Lisboa no verão = UTC+1");
  const antigo = v2.movimentos.find((d) => d.dados.contraparte === "Freela").dados;
  assert.equal(antigo.mesRef, "2026-07");
});

test("anexos do Supabase antigo são preservados como referência, marcados indisponíveis", () => {
  const { v2 } = migrarEValidar(legadoLimpo());
  const conta = v2.contas[0].dados;
  assert.equal(conta.anexos[0].caminho, "uid-teste/1_fatura.pdf");
  assert.equal(conta.anexos[0].estado, "legado_indisponivel");
  assert.equal(conta.avisosTelegram.d3, true, "avisos já enviados não se perdem");
  assert.equal(conta.status, "pendente");
});

test("validador detecta documento faltando, valor alterado, documento a mais e legado que mudou", () => {
  const legado = legadoLimpo();
  const base = () => comoLidoDoBanco(converterLegado(legado, opcoes()).documentos);
  const codigos = (v2, leg = legado) => validarUsuario(leg, v2, { hash: sha256 }).divergencias.map((d) => d.codigo);

  const faltando = base();
  faltando.movimentos = faltando.movimentos.filter((d) => d.dados.contraparte !== "Troco");
  assert.ok(codigos(faltando).includes("documento_ausente_no_v2"));
  assert.ok(codigos(faltando).includes("carteira_diferente"));

  const alterado = base();
  alterado.contas[0].dados.valorCentavos += 1;
  assert.ok(codigos(alterado).includes("valor_diferente"));

  const aMais = base();
  aMais.movimentos.push({ id: "v1-ent-intruso-1", dados: { ...aMais.movimentos[0].dados } });
  assert.ok(codigos(aMais).includes("documento_a_mais_no_v2"));

  const legadoMudou = legadoLimpo();
  legadoMudou.entradas.push({ cliente: "Nova", valor: 5, data: "01/09/2026", hora: "10:00:00", mes: 9, ano: 2026 });
  legadoMudou.saldo += 5;
  assert.ok(codigos(base(), legadoMudou).includes("contagem_diferente"));

  const semAjuste = base();
  semAjuste.movimentos = semAjuste.movimentos.filter((d) => d.id !== ID_AJUSTE_MIGRACAO);
  assert.ok(codigos(semAjuste).includes("ajuste_de_migracao_ausente"));

  const copiaAdulterada = base();
  copiaAdulterada.desafios[0].dados.legado = { ...copiaAdulterada.desafios[0].dados.legado, nome: "Outro" };
  assert.ok(codigos(copiaAdulterada).includes("copia_do_item_legado_diferente"));

  for (const v2 of [faltando, alterado, aMais, semAjuste, copiaAdulterada]) {
    assert.equal(validarUsuario(legado, v2, { hash: sha256 }).status, "falha");
  }
});

test("documentos marcados como ausentes do legado não contam na validação", () => {
  const legado = legadoLimpo();
  const v2 = comoLidoDoBanco(converterLegado(legado, opcoes()).documentos);
  v2.contas.push({ id: "v1-cta-antiga-1", dados: { ...v2.contas[0].dados, sincronizacao: { presenteNoLegado: false } } });
  assert.equal(validarUsuario(legado, v2, { hash: sha256 }).status, "ok");
});

test("legado inválido gera erro (falha), nunca conversão silenciosa", () => {
  const ruim = legadoLimpo();
  ruim.entradas = "não é lista";
  ruim.saidas[0].valor = "150";
  const r = converterLegado(ruim, opcoes());
  const codigos = r.erros.map((e) => e.codigo);
  assert.ok(codigos.includes("campo_nao_eh_lista"));
  assert.ok(codigos.includes("valor_nao_numerico"));
  const validacao = validarUsuario(ruim, comoLidoDoBanco(r.documentos), { hash: sha256 });
  assert.equal(validacao.status, "falha");
});

test("usuário recém-criado (só nome/email/criadoEm) converte e valida", () => {
  const novo = { nome: "Novo", email: "n@example.test" };
  const r = converterLegado(novo, opcoes());
  assert.deepEqual(r.erros, []);
  const validacao = validarUsuario(novo, comoLidoDoBanco(r.documentos), { hash: sha256 });
  assert.equal(validacao.status, "ok", JSON.stringify(validacao.divergencias));
});
