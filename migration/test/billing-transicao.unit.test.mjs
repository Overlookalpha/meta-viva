import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Timestamp } from "firebase-admin/firestore";
import { CORTE_COBRANCA_MS } from "@metaviva/core";
import { classificarTransicaoBilling, principal } from "../src/cli-inventario-billing.mjs";
import { paraJSON } from "../src/json-firestore.mjs";

const antes = Timestamp.fromMillis(CORTE_COBRANCA_MS - 86_400_000);
const depois = Timestamp.fromMillis(CORTE_COBRANCA_MS + 86_400_000);

test("transição: Stripe de teste é identificada e NUNCA vira acesso pago", () => {
  const a = classificarTransicaoBilling("a", { assinaturaAtiva: true, stripeCustomerId: "cus_x", criadoEm: depois });
  assert.deepEqual(a.categorias, ["stripe_teste_ativo"]);
  assert.equal(a.proposta.concederAcessoPago, false);
  assert.equal(a.proposta.marcarEmBillingTransicao, true);
  const b = classificarTransicaoBilling("b", { assinaturaAtiva: true, criadoEm: antes });
  assert.deepEqual(b.categorias, ["stripe_teste_ativo", "conta_anterior_cobranca"]);
  assert.ok(b.alertas.includes("assinatura_ativa_sem_cliente_stripe"));
});

test("transição: conta antiga, sem criadoEm e conta nova", () => {
  assert.deepEqual(classificarTransicaoBilling("c", { criadoEm: antes }).categorias, ["conta_anterior_cobranca"]);
  const semData = classificarTransicaoBilling("d", {});
  assert.deepEqual([semData.categorias, semData.alertas], [["conta_anterior_cobranca"], ["sem_criadoEm"]]);
  const nova = classificarTransicaoBilling("e", { criadoEm: depois });
  assert.deepEqual([nova.categorias, nova.proposta.marcarEmBillingTransicao], [["sujeita_a_cobranca"], false]);
  assert.ok(classificarTransicaoBilling("f", { criadoEm: depois }, { acessoComCarenciaAte: null }).alertas.includes("ja_tem_direito_billing"));
});

test("transição (CLI): só offline, lê backup e escreve só o relatório local", async () => {
  await assert.rejects(principal(["--projeto", "meta-viva"]), /OFFLINE/);
  const pasta = mkdtempSync(join(tmpdir(), "mv-billing-"));
  const arquivo = join(pasta, "documentos.ndjson");
  const linhas = [
    { caminho: "usuarios/ana", dados: paraJSON({ nome: "Ana", assinaturaAtiva: true, stripeCustomerId: "cus_1", criadoEm: depois }) },
    { caminho: "usuarios/bia", dados: paraJSON({ nome: "Bia", criadoEm: antes }) },
    { caminho: "usuarios/caio", dados: paraJSON({ nome: "Caio", criadoEm: depois }) },
    { caminho: "sistema/x", dados: paraJSON({ v: 1 }) },
  ];
  writeFileSync(arquivo, linhas.map((l) => JSON.stringify(l)).join("\n"));
  const saida = join(pasta, "rel");
  const { resumo } = await principal(["--arquivo", arquivo, "--saida", saida]);
  assert.deepEqual({ ...resumo, geradoEm: null }, { geradoEm: null, usuarios: 3, stripeTesteAtivo: 1, contaAnteriorCobranca: 1, sujeitaACobranca: 1, comAlertas: 0, concederAcessoPago: 0 });
  const rel = JSON.parse(readFileSync(join(saida, "transicao-billing.json"), "utf8"));
  assert.equal(rel.usuarios.length, 3);
  assert.ok(!JSON.stringify(rel).includes("Ana")); // relatório sem nome
});
