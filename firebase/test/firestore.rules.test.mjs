// Testes das regras do Firestore — rodam SÓ no emulador (projeto demo-metaviva).
// Parte 1: o site ATUAL (index.html em produção) continua funcionando.
// Parte 2: ataques identificados na auditoria são bloqueados.
// Parte 3: regras da estrutura V2.
import test, { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, serverTimestamp, deleteField, Timestamp,
} from "firebase/firestore";
import { efeitosPara, TIPOS_MOVIMENTO_CLIENTE, CORTE_COBRANCA_MS, novoMovimentoApp } from "../../packages/core/src/index.mjs";

let env;
const HORA = 3_600_000;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-metaviva",
    firestore: { rules: readFileSync(new URL("../firestore.rules", import.meta.url), "utf8") },
  });
});
after(async () => { await env.cleanup(); });
beforeEach(async () => { await env.clearFirestore(); });

const db = (uid, email = uid + "@example.test") => env.authenticatedContext(uid, { email }).firestore();
const anonimo = () => env.unauthenticatedContext().firestore();

async function semRegras(fn) {
  await env.withSecurityRulesDisabled(async (ctx) => fn(ctx.firestore()));
}

/** Documento legado como o site atual deixa depois do setup. */
function legadoCompleto(extra = {}) {
  return {
    nome: "Alice", email: "alice@example.test", criadoEm: Timestamp.fromMillis(CORTE_COBRANCA_MS - 86_400_000),
    rendaBase: 2000, saldo: 150.5, reserva: 300, moeda: "€", perfil: "Em Evolução", meta: 200,
    entradas: [], saidas: [], categorias: [], contas: [], desafios: [], ...extra,
  };
}

// ======================= Parte 1: compatibilidade com o site atual =======================

test("site atual: criar conta (createAccount) com criadoEm = new Date()", async () => {
  await assertSucceeds(setDoc(doc(db("alice"), "usuarios/alice"), { nome: "Alice", email: "Alice@Example.test", criadoEm: new Date() }));
});

test("site atual: confirmar renda (setDoc merge) e salvarEstadoCompleto (updateDoc com tudo)", async () => {
  const a = db("alice");
  await assertSucceeds(setDoc(doc(a, "usuarios/alice"), { nome: "Alice", email: "alice@example.test", criadoEm: new Date() }));
  await assertSucceeds(setDoc(doc(a, "usuarios/alice"), { rendaBase: 2000, saldo: 0, reserva: 0, moeda: "€", perfil: "Em Evolução", meta: 200 }, { merge: true }));
  await assertSucceeds(updateDoc(doc(a, "usuarios/alice"), {
    saldo: 10.5, reserva: 0, rendaBase: 2000, moeda: "€", perfil: "Em Evolução", meta: 200,
    nome: "Alice", foto: "data:image/jpeg;base64,AAA", tema: "azul", fundoPersonalizado: "",
    entradas: [{ cliente: "X", valor: 10.5, data: "24/09/2026", hora: "10:00:00", mes: 9, ano: 2026 }],
    saidas: [], reservaHistorico: [], categorias: [{ nome: "Essencial", piso: 900, subcategorias: [] }],
    contas: [{ nome: "Luz", valor: 30, vencimento: "2026-10-01", paga: false }], desafios: [],
    sistema10: { ativo: true, pendenteEntradas: 1.05, pendenteSaidas: 0 }, divida: 0,
    mesReferenciaCategorias: 9, anoReferenciaCategorias: 2026,
  }));
  await assertSucceeds(getDoc(doc(a, "usuarios/alice")));
});

test("site atual: gerar código do Telegram", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  await assertSucceeds(updateDoc(doc(db("alice"), "usuarios/alice"), { telegramLinkCode: "ABCD2345" }));
});

// ======================= Parte 2: ataques bloqueados =======================

test("ninguém lê ou lista dados de outro usuário", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  await assertFails(getDoc(doc(db("bob"), "usuarios/alice")));
  await assertFails(getDocs(collection(db("bob"), "usuarios")));
  await assertFails(getDocs(collection(db("alice"), "usuarios")));
  await assertFails(getDoc(doc(anonimo(), "usuarios/alice")));
  await assertFails(updateDoc(doc(db("bob"), "usuarios/alice"), { saldo: 0 }));
});

test("cliente não consegue se dar assinatura, trocar criadoEm, Stripe ou Telegram", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto({ criadoEm: Timestamp.fromMillis(Date.now() - 48 * HORA) })));
  const ref = doc(db("alice"), "usuarios/alice");
  await assertFails(updateDoc(ref, { assinaturaAtiva: true }));
  await assertFails(updateDoc(ref, { stripeCustomerId: "cus_de_outra_pessoa" }));
  await assertFails(updateDoc(ref, { criadoEm: Timestamp.fromMillis(CORTE_COBRANCA_MS - 1000) }));
  await assertFails(updateDoc(ref, { criadoEm: deleteField() }));
  await assertFails(updateDoc(ref, { telegramChatId: 999 }));
  await assertFails(updateDoc(ref, { email: "outro@example.test" }));
  await assertFails(updateDoc(ref, { premium: true }));
  await assertFails(setDoc(ref, { assinaturaAtiva: true }, { merge: true }));
});

test("criação: sem voltar no tempo, sem assinatura embutida, criadoEm obrigatório", async () => {
  const ref = doc(db("carol"), "usuarios/carol");
  await assertFails(setDoc(ref, { nome: "C", criadoEm: Timestamp.fromMillis(CORTE_COBRANCA_MS - 1000) }));
  await assertFails(setDoc(ref, { nome: "C", criadoEm: new Date(Date.now() + 3 * HORA) }));
  await assertFails(setDoc(ref, { nome: "C", criadoEm: new Date(), assinaturaAtiva: true }));
  await assertFails(setDoc(ref, { nome: "C" }));
  await assertSucceeds(setDoc(ref, { nome: "C", criadoEm: serverTimestamp() }));
  await assertFails(setDoc(doc(db("carol"), "usuarios/dave"), { nome: "D", criadoEm: serverTimestamp() }));
});

test("ninguém apaga o documento legado", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  await assertFails(deleteDoc(doc(db("alice"), "usuarios/alice")));
});

test("coleções do backend: assinaturas (só leitura do dono), resto fechado", async () => {
  await semRegras(async (s) => {
    await setDoc(doc(s, "assinaturas/alice"), { ativa: true });
    await setDoc(doc(s, "migracaoV2/alice"), { fase: "copiado" });
    await setDoc(doc(s, "stripeClientes/cus_1"), { uid: "alice" });
    await setDoc(doc(s, "sistema/telegram_bot"), { offset: 1 });
  });
  const a = db("alice");
  await assertSucceeds(getDoc(doc(a, "assinaturas/alice")));
  await assertFails(getDoc(doc(db("bob"), "assinaturas/alice")));
  await assertFails(setDoc(doc(a, "assinaturas/alice"), { ativa: true }));
  await assertFails(setDoc(doc(a, "assinaturas/novo"), { ativa: true }));
  await assertSucceeds(getDoc(doc(a, "migracaoV2/alice")));
  await assertFails(setDoc(doc(a, "migracaoV2/alice"), { fase: "v2_ativo" }));
  await assertFails(getDoc(doc(a, "stripeClientes/cus_1")));
  await assertFails(setDoc(doc(a, "stripeEventos/evt_1"), {}));
  await assertFails(getDoc(doc(a, "sistema/telegram_bot")));
  await assertFails(setDoc(doc(a, "sistema/telegram_bot"), { offset: 0 }));
});

// ======================= Parte 3: V2 =======================

function movimento(tipo, v, extra = {}) {
  return {
    versaoSchema: 2, tipo, valorCentavos: v, moeda: "EUR", efeitos: efeitosPara(tipo, v),
    dataLocal: "2026-09-24", mesRef: "2026-09", ocorridoEm: new Date(), anulado: false,
    criadoEm: serverTimestamp(), origem: { tipo: "app_web" }, ...extra,
  };
}

test("V2 movimentos: todo tipo da tabela de efeitos do core é aceito", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  const a = db("alice");
  for (const tipo of TIPOS_MOVIMENTO_CLIENTE) {
    await assertSucceeds(setDoc(doc(a, "usuarios/alice/movimentos/m-" + tipo), movimento(tipo, 1234)));
  }
});

test("V2 movimentos: o que o site grava (novoMovimentoApp) é aceito para todo tipo", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  const a = db("alice");
  for (const tipo of TIPOS_MOVIMENTO_CLIENTE) {
    const dados = novoMovimentoApp({ tipo, valorCentavos: 1999, moedaSimbolo: "€", contraparte: "X", categoriaNome: "Essencial", subcategoriaNome: "Mercado", natureza: "teste" });
    await assertSucceeds(setDoc(doc(a, "usuarios/alice/movimentos/site-" + tipo), { ...dados, criadoEm: serverTimestamp() }));
  }
  const dadosBR = novoMovimentoApp({ tipo: "entrada", valorCentavos: 500, moedaSimbolo: "R$" });
  await assertSucceeds(setDoc(doc(a, "usuarios/alice/movimentos/site-brl"), { ...dadosBR, criadoEm: serverTimestamp() }));
  await assertFails(setDoc(doc(db("bob"), "usuarios/alice/movimentos/intruso"), { ...dadosBR, criadoEm: serverTimestamp() }));
});

test("V2 movimentos: efeitos inconsistentes, float, origem falsa e data de criação forjada são recusados", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  const a = db("alice");
  const ref = (id) => doc(a, "usuarios/alice/movimentos/" + id);
  await assertFails(setDoc(ref("1"), movimento("entrada", 1000, { efeitos: { saldo: 999999 } })));
  await assertFails(setDoc(ref("2"), movimento("reserva_deposito", 1000, { efeitos: { reserva: 1000 } })));
  await assertFails(setDoc(ref("3"), movimento("entrada", 1000, { valorCentavos: 10.5, efeitos: { saldo: 10.5 } })));
  await assertFails(setDoc(ref("4"), movimento("entrada", 1000, { origem: { tipo: "migracao_v1" } })));
  await assertFails(setDoc(ref("5"), movimento("entrada", 1000, { criadoEm: new Date("2020-01-01") })));
  await assertFails(setDoc(ref("6"), movimento("entrada", 1000, { mesRef: "2026-08" })));
  await assertFails(setDoc(ref("7"), { ...movimento("entrada", 1000), tipo: "ajuste_migracao" }));
  await assertFails(setDoc(ref("8"), movimento("entrada", 1000, { anulado: true })));
  await assertFails(setDoc(ref("9"), movimento("entrada", 1000, { extra: "campo desconhecido" })));
  await assertFails(setDoc(doc(db("bob"), "usuarios/alice/movimentos/x"), movimento("entrada", 1000)));
});

test("V2 movimentos: editar descrição e anular sim; mudar valor, desanular ou apagar não", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  const ref = doc(db("alice"), "usuarios/alice/movimentos/m1");
  await assertSucceeds(setDoc(ref, movimento("saida", 500)));
  await assertSucceeds(updateDoc(ref, { descricao: "Mercado do bairro", atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(ref, { valorCentavos: 1, efeitos: { saldo: -1 }, atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(ref, { tipo: "entrada", efeitos: { saldo: 500 }, atualizadoEm: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { anulado: true, anuladoEm: serverTimestamp(), atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(ref, { anulado: false, atualizadoEm: serverTimestamp() }));
  await assertFails(deleteDoc(ref));
});

test("V2 acesso pago: sem assinatura após o teste grátis não escreve, mas continua lendo", async () => {
  await semRegras(async (s) => {
    await setDoc(doc(s, "usuarios/bob"), legadoCompleto({ criadoEm: Timestamp.fromMillis(Date.now() - 25 * HORA) }));
    await setDoc(doc(s, "usuarios/bob/movimentos/antigo"), { tipo: "entrada" });
    await setDoc(doc(s, "usuarios/eva"), legadoCompleto({ criadoEm: Timestamp.fromMillis(Date.now() - 2 * HORA) }));
  });
  const b = db("bob");
  await assertFails(setDoc(doc(b, "usuarios/bob/movimentos/m1"), movimento("entrada", 100)));
  await assertSucceeds(getDoc(doc(b, "usuarios/bob/movimentos/antigo")));
  // dentro das 24h de teste
  await assertSucceeds(setDoc(doc(db("eva"), "usuarios/eva/movimentos/m1"), movimento("entrada", 100)));
  // assinatura ativa gravada pelo backend libera
  await semRegras((s) => setDoc(doc(s, "assinaturas/bob"), { ativa: true }));
  await assertSucceeds(setDoc(doc(b, "usuarios/bob/movimentos/m1"), movimento("entrada", 100)));
});

test("billing: acessoComCarenciaAte decide o acesso (expira sozinho); `ativa` antigo não ressuscita", async () => {
  await semRegras(async (s) => {
    for (const uid of ["ana", "bia", "caio"]) await setDoc(doc(s, `usuarios/${uid}`), legadoCompleto({ criadoEm: Timestamp.fromMillis(Date.now() - 25 * HORA) }));
    await setDoc(doc(s, "assinaturas/ana"), { acessoAte: Timestamp.fromMillis(Date.now() + 24 * HORA), acessoComCarenciaAte: Timestamp.fromMillis(Date.now() + 4 * 24 * HORA) });
    // período pago acabou há 2 dias, mas ainda na carência de 3 dias
    await setDoc(doc(s, "assinaturas/bia"), { acessoAte: Timestamp.fromMillis(Date.now() - 48 * HORA), acessoComCarenciaAte: Timestamp.fromMillis(Date.now() + 24 * HORA) });
    // venceu (passou da carência) — `ativa: true` de um webhook antigo não libera
    await setDoc(doc(s, "assinaturas/caio"), { ativa: true, acessoAte: Timestamp.fromMillis(Date.now() - 5 * 24 * HORA), acessoComCarenciaAte: Timestamp.fromMillis(Date.now() - 2 * 24 * HORA) });
  });
  await assertSucceeds(setDoc(doc(db("ana"), "usuarios/ana/movimentos/m1"), movimento("entrada", 100)));
  await assertSucceeds(setDoc(doc(db("bia"), "usuarios/bia/movimentos/m1"), movimento("entrada", 100)));
  await assertFails(setDoc(doc(db("caio"), "usuarios/caio/movimentos/m1"), movimento("entrada", 100)));
  await assertSucceeds(getDoc(doc(db("caio"), "assinaturas/caio")));
});

test("billing: cliente não grava direito nem lê/escreve coleções de cobrança", async () => {
  await semRegras(async (s) => {
    await setDoc(doc(s, "usuarios/ana"), legadoCompleto());
    await setDoc(doc(s, "billingPagamentos/pix_1"), { uid: "ana", estado: "pendente" });
  });
  const a = db("ana");
  await assertFails(setDoc(doc(a, "assinaturas/ana"), { acessoComCarenciaAte: Timestamp.fromMillis(Date.now() + 1e12) }));
  await assertFails(updateDoc(doc(a, "usuarios/ana"), { assinaturaAtiva: true }));
  for (const c of ["billingPagamentos/pix_1", "billingAssinaturas/mp_1", "billingCheckouts/chk_1", "billingEventos/mp_1"]) {
    await assertFails(getDoc(doc(a, c)));
    await assertFails(setDoc(doc(a, c), { uid: "ana", estado: "aprovado" }));
  }
});

test("transição: com L definido, conta antiga e Stripe de teste têm cortesia até D = L + 30 dias", async () => {
  const texto = readFileSync(new URL("../firestore.rules", import.meta.url), "utf8");
  const marcador = "return false; // LANCAMENTO_BILLING: pendente";
  if (!texto.includes(marcador)) return; // L já definido no arquivo: coberto pelos outros testes
  const cenario = async (projectId, lancamentoMs, esperado) => {
    const regras = texto.replace(marcador, `return request.time >= timestamp.value(${lancamentoMs}) + duration.value(30, 'd');`);
    const e = await initializeTestEnvironment({ projectId, firestore: { rules: regras } });
    try {
      await e.withSecurityRulesDisabled(async (ctx) => {
        const s = ctx.firestore();
        await setDoc(doc(s, "usuarios/antiga"), legadoCompleto());
        await setDoc(doc(s, "usuarios/stripe"), legadoCompleto({ assinaturaAtiva: true, criadoEm: Timestamp.fromMillis(Date.now() - 25 * HORA) }));
        await setDoc(doc(s, "usuarios/paga"), legadoCompleto());
        await setDoc(doc(s, "assinaturas/paga"), { acessoAte: Timestamp.fromMillis(Date.now() + 24 * HORA), acessoComCarenciaAte: Timestamp.fromMillis(Date.now() + 4 * 24 * HORA) });
      });
      for (const uid of ["antiga", "stripe"]) {
        const escrita = setDoc(doc(e.authenticatedContext(uid).firestore(), `usuarios/${uid}/movimentos/m1`), movimento("entrada", 100));
        await (esperado ? assertSucceeds(escrita) : assertFails(escrita));
      }
      // quem tem assinatura válida continua normal em qualquer caso
      await assertSucceeds(setDoc(doc(e.authenticatedContext("paga").firestore(), "usuarios/paga/movimentos/m1"), movimento("entrada", 100)));
    } finally {
      await e.cleanup();
    }
  };
  await cenario("demo-metaviva-transicao-aberta", Date.now() - 10 * 24 * HORA, true);    // D daqui a 20 dias
  await cenario("demo-metaviva-transicao-encerrada", Date.now() - 40 * 24 * HORA, false); // D foi há 10 dias
});

function conta(extra = {}) {
  return {
    versaoSchema: 2, nome: "Luz", valorCentavos: 4590, moeda: "EUR", vencimento: "2026-10-05", status: "pendente",
    tipoPagamento: "manual", anexos: [], criadoEm: serverTimestamp(), origem: { tipo: "app_mobile" }, ...extra,
  };
}

test("V2 contas: criar, pagar (mantém no histórico), sem apagar e sem mexer nos avisos do bot", async () => {
  await semRegras((s) => setDoc(doc(s, "usuarios/alice"), legadoCompleto()));
  const ref = doc(db("alice"), "usuarios/alice/contas/c1");
  await assertFails(setDoc(ref, conta({ status: "paga" })));
  await assertFails(setDoc(ref, conta({ avisosTelegram: { d3: true } })));
  await assertFails(setDoc(ref, conta({ valorCentavos: 45.9 })));
  await assertFails(setDoc(ref, conta({ vencimento: "05/10/2026" })));
  await assertSucceeds(setDoc(ref, conta()));
  await assertFails(updateDoc(ref, { status: "paga", pagaEm: new Date("2020-01-01"), movimentoPagamentoId: "m1", atualizadoEm: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { status: "paga", pagaEm: serverTimestamp(), movimentoPagamentoId: "m1", atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(ref, { avisosTelegram: { d3: true }, atualizadoEm: serverTimestamp() }));
  await assertFails(deleteDoc(ref));
});

test("V2 contas migradas: sem tipoPagamento continuam editáveis, legado intocável", async () => {
  await semRegras(async (s) => {
    await setDoc(doc(s, "usuarios/alice"), legadoCompleto());
    await setDoc(doc(s, "usuarios/alice/contas/v1-cta-x-1"), {
      ...conta({ tipoPagamento: null, origem: { tipo: "migracao_v1" }, criadoEm: new Date() }),
      legado: { nome: "Luz", valor: 45.9 }, sincronizacao: { presenteNoLegado: true }, avisosTelegram: {},
    });
  });
  const ref = doc(db("alice"), "usuarios/alice/contas/v1-cta-x-1");
  await assertSucceeds(updateDoc(ref, { nome: "Luz (EDP)", atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(ref, { legado: { nome: "forjado" }, atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(ref, { sincronizacao: { presenteNoLegado: false }, atualizadoEm: serverTimestamp() }));
});

test("V2 config/perfil: cria, atualiza, mas não reescreve o que veio da migração", async () => {
  await semRegras(async (s) => {
    await setDoc(doc(s, "usuarios/alice"), legadoCompleto());
    await setDoc(doc(s, "usuarios/zeca"), legadoCompleto());
    await setDoc(doc(s, "usuarios/zeca/config/perfil"), {
      versaoSchema: 2, moeda: "EUR", moedaSimbolo: "€", fusoHorario: "Europe/Lisbon", rendaBaseCentavos: 1,
      perfilFinanceiro: "Iniciante", metaMensalCentavos: 0, email: "zeca@example.test",
      sistema10: { ativo: false, pendenteEntradasCentavos: 0, pendenteSaidasCentavos: 0 },
      atualizadoEm: new Date(), origem: { tipo: "migracao_v1" }, legado: { rendaBase: 0.01 }, criadoEmLegado: null,
    });
  });
  const perfil = {
    versaoSchema: 2, moeda: "EUR", moedaSimbolo: "€", fusoHorario: "Europe/Lisbon", rendaBaseCentavos: 200000,
    perfilFinanceiro: "Em Evolução", metaMensalCentavos: 20000,
    sistema10: { ativo: false, pendenteEntradasCentavos: 0, pendenteSaidasCentavos: 0 },
    atualizadoEm: serverTimestamp(), origem: { tipo: "app_web" },
  };
  await assertSucceeds(setDoc(doc(db("alice"), "usuarios/alice/config/perfil"), perfil));
  await assertFails(setDoc(doc(db("alice"), "usuarios/alice/config/perfil"), { ...perfil, rendaBaseCentavos: 1.5 }));
  await assertFails(setDoc(doc(db("alice"), "usuarios/alice/config/outro"), perfil));
  const z = doc(db("zeca"), "usuarios/zeca/config/perfil");
  await assertSucceeds(updateDoc(z, { rendaBaseCentavos: 300000, atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(z, { legado: {}, atualizadoEm: serverTimestamp() }));
  await assertFails(updateDoc(z, { email: "x@example.test", atualizadoEm: serverTimestamp() }));
});

test("V2: avisosTelegram só leitura, notificações livres para o dono, categorias e desafios sem apagar", async () => {
  await semRegras(async (s) => {
    await setDoc(doc(s, "usuarios/alice"), legadoCompleto());
    await setDoc(doc(s, "usuarios/alice/avisosTelegram/k1"), { d3: true });
  });
  const a = db("alice");
  await assertSucceeds(getDoc(doc(a, "usuarios/alice/avisosTelegram/k1")));
  await assertFails(setDoc(doc(a, "usuarios/alice/avisosTelegram/k1"), { d3: false }));

  const n = doc(a, "usuarios/alice/notificacoes/n1");
  await assertSucceeds(setDoc(n, { tipo: "info", mensagem: "Olá", criadoEm: serverTimestamp(), lida: false }));
  await assertSucceeds(updateDoc(n, { lida: true }));
  await assertSucceeds(deleteDoc(n));

  const cat = doc(a, "usuarios/alice/categorias/c1");
  await assertSucceeds(setDoc(cat, { versaoSchema: 2, nome: "Casa", ordem: 0, limiteCentavos: 50000, subcategorias: [], arquivada: false, criadoEm: serverTimestamp(), origem: { tipo: "app_web" } }));
  await assertSucceeds(updateDoc(cat, { arquivada: true }));
  await assertFails(deleteDoc(cat));

  const des = doc(a, "usuarios/alice/desafios/d1");
  await assertSucceeds(setDoc(des, { versaoSchema: 2, nome: "Viagem", emoji: "✈️", valorTotalCentavos: 60000, valorParcelaCentavos: 10000, partes: 6, parcelasPagas: 0, status: "ativo", criadoEm: serverTimestamp(), origem: { tipo: "app_web" } }));
  await assertSucceeds(updateDoc(des, { parcelasPagas: 1 }));
  await assertFails(updateDoc(des, { parcelasPagas: 7 }));
  await assertFails(updateDoc(des, { valorTotalCentavos: 1 }));
  await assertFails(deleteDoc(des));
});
