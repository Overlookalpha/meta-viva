#!/usr/bin/env node
// Inventário de TRANSIÇÃO DE COBRANÇA — somente leitura e somente OFFLINE.
//
//   node src/cli-inventario-billing.mjs --arquivo <backup>/documentos.ndjson [--saida pasta]
//
// Lê um backup lógico (cli-backup.mjs) e classifica cada usuário para a
// troca Stripe (teste) -> Mercado Pago. NÃO conecta em banco nenhum, NÃO
// grava no Firestore e NÃO concede acesso a ninguém: só gera um relatório
// para decisão humana. Não há opção --projeto de propósito.
//
// Categorias:
//   stripe_teste_ativo      usuarios.assinaturaAtiva == true. Veio do Payment
//                           Link da Stripe em MODO TESTE (ou foi alterado pelo
//                           próprio navegador, se não há stripeCustomerId).
//                           NÃO é pagamento real do Mercado Pago.
//   conta_anterior_cobranca criadoEm ausente ou antes do corte de cobrança
//                           (hoje liberada para sempre; ver BILLING.md §8).
//   sujeita_a_cobranca      conta nova: teste de 24h e depois paywall.
// Um usuário pode estar em stripe_teste_ativo E conta_anterior_cobranca.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CORTE_COBRANCA_MS, paraMillis } from "@metaviva/core";
import { lerArgumentos, novoIdExecucao, registrar } from "./util.mjs";
import { RepositorioArquivo } from "./repositorios.mjs";

/**
 * @param {string} uid
 * @param {object} legado       dados de usuarios/{uid}
 * @param {object|null} direito dados de assinaturas/{uid}, se o backup tiver
 */
export function classificarTransicaoBilling(uid, legado, direito = null) {
  const criadoMs = paraMillis(legado && legado.criadoEm);
  const stripeTesteAtivo = Boolean(legado && legado.assinaturaAtiva === true);
  const contaAnterior = criadoMs === null || criadoMs < CORTE_COBRANCA_MS;
  const categorias = [];
  if (stripeTesteAtivo) categorias.push("stripe_teste_ativo");
  if (contaAnterior) categorias.push("conta_anterior_cobranca");
  if (!categorias.length) categorias.push("sujeita_a_cobranca");
  const alertas = [];
  if (stripeTesteAtivo && !(legado && legado.stripeCustomerId)) alertas.push("assinatura_ativa_sem_cliente_stripe");
  if (criadoMs === null) alertas.push("sem_criadoEm");
  if (direito && "acessoComCarenciaAte" in direito) alertas.push("ja_tem_direito_billing");
  return {
    uid,
    categorias,
    stripeTesteAtivo,
    temStripeCustomerId: Boolean(legado && legado.stripeCustomerId),
    contaAnteriorCobranca: contaAnterior,
    criadoEm: criadoMs === null ? null : new Date(criadoMs).toISOString(),
    // O que a migração FARIA (apenas proposta; nada é gravado por esta ferramenta):
    proposta: {
      concederAcessoPago: false,
      marcarEmBillingTransicao: stripeTesteAtivo || contaAnterior,
    },
    alertas,
  };
}

export async function principal(argv = process.argv.slice(2)) {
  const args = lerArgumentos(argv);
  if (args.projeto) throw new Error("Esta ferramenta é só OFFLINE: use --arquivo <backup>/documentos.ndjson");
  if (!args.arquivo) throw new Error("Informe --arquivo <backup>/documentos.ndjson");
  const repo = await RepositorioArquivo.carregar(args.arquivo);
  const usuarios = [];
  for await (const uid of repo.uids()) {
    const l = await repo.lerLegado(uid);
    const d = repo.documentos.get(`assinaturas/${uid}`);
    if (l) usuarios.push(classificarTransicaoBilling(uid, l.dados, d ? d.dados : null));
  }
  const contar = (c) => usuarios.filter((u) => u.categorias.includes(c)).length;
  const resumo = {
    geradoEm: new Date().toISOString(),
    usuarios: usuarios.length,
    stripeTesteAtivo: contar("stripe_teste_ativo"),
    contaAnteriorCobranca: contar("conta_anterior_cobranca"),
    sujeitaACobranca: contar("sujeita_a_cobranca"),
    comAlertas: usuarios.filter((u) => u.alertas.length).length,
    concederAcessoPago: 0,
  };
  const pasta = args.saida || join("relatorios", novoIdExecucao("billing"));
  mkdirSync(pasta, { recursive: true });
  writeFileSync(join(pasta, "transicao-billing.json"), JSON.stringify({ resumo, usuarios }, null, 2));
  registrar(`Transição de billing: ${usuarios.length} usuário(s) classificados em ${pasta} (nada foi gravado no Firestore)`);
  return { resumo, usuarios, pasta };
}

if (process.argv[1]?.endsWith("cli-inventario-billing.mjs")) {
  principal().catch((e) => { registrar("ERRO: " + e.message); process.exitCode = 2; });
}
