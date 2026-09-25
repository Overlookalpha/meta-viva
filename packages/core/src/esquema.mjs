// Constantes de esquema do Meta Viva V2 — fonte única para site, app,
// backend, migração e (espelhadas manualmente) regras do Firestore.

export const VERSAO_SCHEMA = 2;

/** Início da cobrança: contas criadas antes disto nunca caem no paywall. */
export const CORTE_COBRANCA_MS = Date.parse("2026-09-06T21:32:46Z"); // 1788730366000
export const HORAS_TESTE_GRATIS = 24;

/**
 * Lançamento oficial do billing novo (data L), em ms. `null` = AINDA NÃO
 * DEFINIDO — definir só na ativação (Fase E), junto com
 * LANCAMENTO_BILLING_ISO (index.html) e transicaoEncerrada() (firestore.rules).
 * Um teste (packages/core/test/situacao.test.mjs) garante que os três batem.
 */
export const LANCAMENTO_BILLING_MS = null;

/** Cortesia das contas antigas e do fallback Stripe de teste: D = L + 30 dias. */
export const DIAS_CORTESIA_TRANSICAO = 30;

/** Data D (fim da transição) em ms, ou null enquanto L não estiver definido. */
export function fimTransicaoMs(lancamentoMs = LANCAMENTO_BILLING_MS) {
  return lancamentoMs == null ? null : lancamentoMs + DIAS_CORTESIA_TRANSICAO * 86_400_000;
}

/**
 * Campos do documento legado usuarios/{uid} que o navegador/app NÃO pode
 * alterar. Espelhado em firebase/firestore.rules (camposProtegidosLegado).
 */
export const CAMPOS_PROTEGIDOS_LEGADO = Object.freeze([
  "assinaturaAtiva",
  "stripeCustomerId",
  "criadoEm",
  "email",
  "telegramChatId",
  "telegramConectadoEm",
  "assinatura",
  "premium",
  "plano",
]);

/** Caminhos V2 (todos ADITIVOS: o documento legado usuarios/{uid} não muda). */
export const caminhos = Object.freeze({
  legado: (uid) => `usuarios/${uid}`,
  perfil: (uid) => `usuarios/${uid}/config/perfil`,
  aparencia: (uid) => `usuarios/${uid}/config/aparencia`,
  carteiras: (uid) => `usuarios/${uid}/config/carteiras`,
  movimento: (uid, id) => `usuarios/${uid}/movimentos/${id}`,
  conta: (uid, id) => `usuarios/${uid}/contas/${id}`,
  categoria: (uid, id) => `usuarios/${uid}/categorias/${id}`,
  desafio: (uid, id) => `usuarios/${uid}/desafios/${id}`,
  notificacao: (uid, id) => `usuarios/${uid}/notificacoes/${id}`,
  avisoTelegram: (uid, chave) => `usuarios/${uid}/avisosTelegram/${chave}`,
  // Só backend (Admin SDK) escreve:
  assinatura: (uid) => `assinaturas/${uid}`,
  billingAssinatura: (id) => `billingAssinaturas/${id}`,
  billingPagamento: (id) => `billingPagamentos/${id}`,
  billingCheckout: (id) => `billingCheckouts/${id}`,
  billingEvento: (id) => `billingEventos/${id}`,
  stripeCliente: (customerId) => `stripeClientes/${customerId}`,
  stripeEvento: (eventId) => `stripeEventos/${eventId}`,
  estadoMigracao: (uid) => `migracaoV2/${uid}`,
  execucaoMigracao: (id) => `migracaoV2Execucoes/${id}`,
});

/** Subcoleções V2 que a migração pode escrever. */
export const SUBCOLECOES_V2 = Object.freeze(["movimentos", "contas", "categorias", "desafios", "config"]);

export const STATUS_CONTA = Object.freeze(["pendente", "paga", "cancelada"]);
export const STATUS_DESAFIO = Object.freeze(["ativo", "concluido", "encerrado"]);
export const TIPOS_PAGAMENTO_CONTA = Object.freeze(["manual", "debito_automatico", "upload"]);

/** Chaves de aviso de vencimento (mesmas do legado: alertas / telegramAlertas). */
export const CHAVES_AVISO = Object.freeze(["d3", "d2", "d1", "hoje", "vencida"]);
