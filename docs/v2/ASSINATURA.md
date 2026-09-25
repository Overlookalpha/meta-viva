# Assinatura, pagamentos e webhook

> **Mercado Pago (cartão + Pix):** ver [BILLING.md](BILLING.md). Este documento trata da Stripe,
> que continua em modo teste e não foi alterada.

## Como é hoje (produção)

- Payment Link do Stripe **em modo teste** (`buy.stripe.com/test_...`) com
  `client_reference_id = uid` na URL.
- Webhook na Netlify (`mv-webhook-isaias-2026`), código **fora do Git**, com
  uma **rota GET de diagnóstico** que obtém um token da service account.
  ⚠️ Continua ativa em produção até o webhook ser republicado.
- Estado da assinatura em `usuarios/{uid}.assinaturaAtiva` — campo que o
  próprio navegador consegue gravar com as regras atuais.
- Paywall decidido só no navegador.

## O que o branch prepara

### Estado controlado pelo backend
`assinaturas/{uid}` (só o backend grava; dono lê):
`ativa, status, stripeCustomerId, stripeSubscriptionId, periodoAtualFim,
cancelarNoFimDoPeriodo, canceladaEm, precoId, livemode, ultimoEventoId,
ultimoEventoCriadoEm, atualizadoEm`.

Compatibilidade: o webhook novo continua atualizando **só** os mesmos 2 campos
que o atual já atualiza no legado (`assinaturaAtiva`, `stripeCustomerId`), para
o site atual continuar funcionando. As novas regras impedem o cliente de
alterá-los. `packages/core/src/acesso.mjs` e a função `temAcesso` das regras
implementam a mesma decisão (assinatura → conta antiga → teste de 24h).

### Webhook versionado — `services/stripe-webhook/`
- Mantido: verificação HMAC-SHA256, comparação em tempo constante, janela
  anti-replay de 5 min, sem dependências (REST do Firestore).
- **Removido:** a rota de diagnóstico. Só `POST`; qualquer `GET` → 405.
- Erros internos só no log; a resposta é genérica.
- Novo: aceita vários `v1` e segredo anterior (rotação); idempotência por
  `event.id` na mesma escrita atômica; eventos fora de ordem não sobrescrevem
  estado mais novo; `livemode` recusado (503, o Stripe reenvia por 3 dias)
  enquanto `STRIPE_PERMITIR_LIVE != "sim"`; mapa `stripeClientes/{customerId}`;
  não cria documento legado para uid inexistente.

### API para site e apps
- `POST /assinatura/checkout` e `POST /assinatura/portal` com
  `Authorization: Bearer <ID token Firebase>`. O uid vem do token verificado
  (assinatura RS256, `aud`, `iss`, `exp`), nunca do corpo. Chave `sk_live_`
  bloqueada sem `STRIPE_PERMITIR_LIVE=sim`.
- O `index.html` **continua** usando o Payment Link nesta fase.

### ⚠️ Apps iOS/Android
Assinatura digital vendida dentro do app normalmente precisa usar a compra
in-app da Apple (diretriz 3.1.1) e o Google Play Billing. Stripe no app só é
permitido em casos específicos (ex.: link externo com entitlement em certos
países). Decidir antes do app: RevenueCat/IAP nos apps + Stripe na web, todos
gravando em `assinaturas/{uid}` pelo backend.

## Publicação (quando autorizado — ações suas)

1. No Netlify, no site `mv-webhook-isaias-2026`: ligar ao repositório com
   *Base directory* `services/stripe-webhook` (ou deploy manual dessa pasta).
2. Variáveis: as mesmas de hoje (`STRIPE_WEBHOOK_SECRET`, `FIREBASE_PROJECT_ID`,
   `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`). Não definir
   `STRIPE_PERMITIR_LIVE`. Para checkout/portal: `STRIPE_SECRET_KEY` (teste),
   `STRIPE_PRICE_ID`, `APP_URL`, `APP_ORIGENS`.
3. No Stripe (modo teste): adicionar os eventos `customer.subscription.created`
   e ativar o Customer Portal.
4. Testar com `stripe trigger checkout.session.completed` (modo teste).

Isso substitui o webhook atual e remove a porta de diagnóstico — é a ação de
segurança mais urgente desta lista.
