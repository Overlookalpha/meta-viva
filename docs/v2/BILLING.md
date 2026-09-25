# Billing — Mercado Pago (cartão recorrente + Pix), independente de provedor

> Status: **Fases A e C (sandbox) concluídas no branch `meta-viva-v2-foundation`** (25/09/2026).
> Nada publicado. Só credenciais de **teste** (aplicação "Meta Viva Billing Teste"). Nenhuma credencial de
> produção, nenhum pagamento real, nenhuma escrita em produção. Stripe intacta. Ver §0.

## 0. Entrega (25/09/2026) — leia primeiro

**Estado:** implementação local concluída e comprovada no **sandbox do Mercado Pago + Firestore Emulator**.
Nada publicado. Nenhum commit/push/deploy (branch `meta-viva-v2-foundation`, último commit `764e527`;
todas as mudanças de billing estão **não commitadas** na árvore de trabalho).

**Comprovado no sandbox:** Pix (criação → aprovação `APRO` → consulta → acesso); assinatura mensal R$ 19,90 no
cartão (criação pelo backend → checkout do comprador de teste → parcela aprovada → acesso); "Já assinei com
cartão" (`POST /billing/cartao/verificar`, consulta o MP); cancelamento (`cancelled` no MP, acesso mantido até o
fim do período pago); reprocessamento sem duplicar. Webhook **não** ativo (ver §12b): a v1 funciona por
**consulta imediata + reconciliação**. IPN/Webhooks ficam como melhoria futura.

### Arquivos do billing

| Onde | O quê |
|---|---|
| `packages/core/src/billing.mjs` | preço (`PLANO_MENSAL`), calendário, status do MP, cálculo do direito (`acessoAte`) |
| `packages/core/src/acesso.mjs`, `situacao.mjs`, `esquema.mjs` | decisão de acesso, situação para a UI, data L (`LANCAMENTO_BILLING_MS`, pendente) |
| `services/billing/lib/*` | API (`api.mjs`), webhook (`webhook.mjs`, pronto mas não usado), processamento (`processar.mjs`), tarefas (`tarefas.mjs`), cliente MP, config/trava de produção |
| `services/billing/netlify/functions/*` | 8 funções: cartão iniciar/cancelar/verificar, Pix criar/verificar, webhook, reconciliar (30 min), lembretes (diário) |
| `services/billing/sandbox/*` | laboratório de teste (só roda com emulador + conta TESTUSER); `env-teste.exemplo` |
| `services/stripe-webhook/lib/firestore-rest.mjs` | cliente REST compartilhado (+ transações/`batchGet`, consultas) — usado pelos dois serviços |
| `index.html` | paywall por situação, cartão/Pix, "Já assinei", Configurações → Assinatura; billing desligado enquanto `BILLING_API_URL = ""` |
| `firebase/firestore.rules` (+ testes), `firestore.indexes.json` | `assinaturaLibera()`, `transicaoEncerrada()` (pendente), coleções `billing*` fechadas |
| `firebase/visual/*` | teste visual local (emulador + MP simulado) |
| `migration/src/cli-inventario-billing.mjs` | inventário offline da transição (só leitura) |

### Somente local (não versionar)
- `services/billing/.env.teste` — Access Token da **conta vendedora de teste** (ignorado pelo Git; nunca impresso).
- Java 21 em `%USERPROFILE%\.jdks\` e `cloudflared` em `%USERPROFILE%\.ferramentas-teste\` (ferramentas; fora do repositório).
- No sandbox do MP: aplicação "Meta Viva Billing Teste" (691683889724300), contas de teste, assinatura de teste
  `d692925a…` (cancelada) e uma assinatura de diagnóstico `pending` (`diag_email2`, sem cartão).

### Para ativar em produção (Fases D/E — nada disso foi feito)
1. **Backup fresco** do Firestore e do Auth antes do primeiro write em produção.
2. **Mercado Pago:** ativar **credenciais de produção** da aplicação escolhida (o painel pode pedir dados do
   negócio/CPF/CNPJ — decisão do dono); obter `MP_ACCESS_TOKEN` de produção e o `MP_USER_ID` da conta real.
3. **Netlify:** site novo para `services/billing` (separado do webhook Stripe), com o repositório inteiro
   disponível no build (as funções importam `../stripe-webhook/lib` e `../../packages/core`). Variáveis:
   `MP_AMBIENTE=producao`, `MP_PERMITIR_PRODUCAO=sim`, `MP_ACCESS_TOKEN`, `MP_USER_ID`, `APP_URL`, `APP_ORIGENS`,
   `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` (`MP_WEBHOOK_SECRET*` só se o webhook for ativado).
4. **Frequência da reconciliação:** hoje `*/30 * * * *` — avaliar custo/limites da API antes de produção.
5. **Data L:** definir nas três fontes ao mesmo tempo (§8) — o teste `situacao.test.mjs` confere.
6. **Publicar juntos:** regras V2 (`firebase/firestore.rules`) + `index.html` com `BILLING_API_URL` preenchido
   + backend. Antes disso, o site de produção não lê `assinaturas/{uid}`.
7. **Primeiro pagamento real** pelo dono (cartão e Pix) e estorno; termos/privacidade atualizados (CDC art. 49).

### Cuidados para não quebrar
- **Nunca** gravar `usuarios/{uid}.assinaturaAtiva` no código novo; a fonte da verdade é `assinaturas/{uid}.acessoComCarenciaAte` (só backend grava).
- **Preço só no servidor** (`PLANO_MENSAL`); o corpo da requisição nunca define valor, plano ou usuário; o `uid` vem só do ID token.
- **Nunca confiar no navegador nem no corpo de notificações:** sempre consultar o MP com o Access Token (`processar.mjs`).
- `situacaoAssinaturaWeb` no `index.html` é **cópia** de `packages/core/src/situacao.mjs` + `acesso.mjs`: mudar os dois juntos (o teste `situacao.test.mjs` compara 210 casos).
- `pagadorTeste` e `origemCheckoutTeste` são **só do laboratório**; `lerConfig()` nunca os define (há testes).
- No sandbox, o `payer_email` da assinatura precisa ser de **conta de teste**; `authorized_payments/search` não aceita `limit`.
- Dentro de transação, ler com `batchGet` (o `GET ?transaction=` trava no emulador); transações repetem com espera em 409.
- Testes: `packages/core` 38, `services/billing` 22, `services/stripe-webhook` 14, `migration` 16, `cd firebase && npm run test:tudo` (emulador; precisa Java 21). Bot Telegram: 4 erros **preexistentes** (`tzdata`).

## 1. Decisões aprovadas (24/09/2026)

| Tema | Decisão |
|---|---|
| Cartão | Assinatura **sem plano**, `status: pending`, criada pelo backend, cliente redirecionado ao checkout do Mercado Pago (`init_point`) |
| Pix | Checkout Transparente / Orders API. Cobrança mensal iniciada pelo cliente |
| Preço | R$ 19,90/mês, **definido só no servidor** (`PLANO_MENSAL` em `packages/core/src/billing.mjs`) |
| Carência | 3 dias depois do fim do período pago |
| Teste grátis | 24h para contas novas (mantido) |
| Contas antes de 06/09/2026 | Preservadas; **30 dias de cortesia após o lançamento oficial L** (D = L + 30). L ainda **não definido** (§8) |
| Stripe de teste (`assinaturaAtiva:true`) | **Não** é pagamento do Mercado Pago. Fallback de leitura termina **na mesma data D**. Nunca vira acesso pago (§9) |
| Gerenciamento | Configurações → Assinatura: plano, status, forma de pagamento, validade, próxima cobrança, renovação, cancelar (cartão), pagar/renovar (Pix) |
| Campo legado `usuarios/{uid}.assinaturaAtiva` | O backend novo **não grava**. Site e regras só **leem** como compatibilidade (§7) |

O plano criado no painel (`preapproval_plan_id 87e1d79d981940f8a7a2b5a950442c3f`) **não é usado** pela
integração: assinatura com plano exige `card_token_id` (formulário de cartão embutido). O link público do
plano não identifica o usuário; se alguém assinar por ele, o webhook ignora
(`ignorado_referencia_desconhecida`) e o caso precisa de tratamento manual. **Não divulgar esse link.**

## 2. Arquitetura

```
index.html ──(ID token)──► services/billing (Netlify Functions)
                              │  api.mjs        cartão/iniciar, cartão/cancelar, pix/criar, pix/verificar
                              │  webhook.mjs    /billing/webhook/mercadopago
                              │  tarefas.mjs    reconciliar (30 min), lembretes (diário)
                              │  processar.mjs  recurso do MP (lido na API) -> billing* -> recalcular direito
                              ▼
                     packages/core/src/billing.mjs   (regras puras: preço, calendário, status, direito)
                              ▼
Firestore (só backend grava):  assinaturas/{uid}  ◄── app e regras decidem acesso por acessoComCarenciaAte
                               billingAssinaturas / billingPagamentos / billingCheckouts / billingEventos
```

- O webhook da Stripe (`services/stripe-webhook*`) continua separado e intacto.
- `services/billing` reaproveita `services/stripe-webhook/lib/firestore-rest.mjs` e `firebase-id-token.mjs`
  (o cliente REST ganhou, de forma **aditiva**, `buscar`, `emTransacao` e `exigirInexistente`).
  Extrair isso para um pacote comum é uma limpeza futura.
- Apple In-App Purchase / Google Play Billing entram como novos adaptadores gravando em
  `billingAssinaturas`/`billingPagamentos` com `provedor: "apple"|"google"`; o cálculo do direito não muda.

## 3. Modelo de dados

**`assinaturas/{uid}`** — direito de acesso (fonte da verdade). Campos do billing:
`uid, planoCodigo, estado (ativa|pausada|cancelada_no_fim|em_atraso|expirada|pendente|sem_assinatura),
acessoAte, acessoComCarenciaAte, periodoPagoInicio, periodoPagoFim, renovacaoAutomatica, provedorAtual,
metodoAtual (cartao_recorrente|pix_avulso), assinaturaProvedorRef, ultimoPagamentoRef, ultimoPagamentoEm,
pagamentosAprovados, versaoBilling, billingAtualizadoEm`.
Os campos da Stripe (`ativa, status, stripe*, periodoAtualFim, ...`) **não são tocados**.

**`acessoAte` é recalculado** da lista de pagamentos aprovados (`calcularPeriodosPagos`): cada pagamento
estende 1 mês a partir do fim do período anterior se chegou até o fim da carência; senão, a partir da data
do pagamento. Mesma entrada → mesmo resultado (duplicata, reenvio, ordem trocada, estorno: basta recalcular).

| Coleção (só backend) | Conteúdo |
|---|---|
| `billingCheckouts/chk_…` | `external_reference` do cartão → `uid`, `preapprovalId`, `initPoint`, estado |
| `billingAssinaturas/mp_{preapproval}` | `uid`, estado normalizado, status do provedor, próxima cobrança |
| `billingPagamentos/pix_…` | Pix: `uid`, valor, `orderId`, `paymentId`, `qrCode`, `qrCodeBase64`, `ticketUrl`, `expiraEm`, estado, `aprovadoEm` |
| `billingPagamentos/mpap_{id}` | Parcela do cartão (authorized_payment) |
| `billingEventos/mp_{hash}` | Auditoria de notificações (tipo, id do recurso, resultado; sem dados pessoais) |

Estados de pagamento são **monotônicos** (`proximoEstadoPagamento`): aprovado não volta a pendente;
estornado e divergente são finais.

## 4. Cartão

1. `POST /billing/cartao/iniciar` → cria `billingCheckouts/chk_…` → `POST /preapproval`
   (`reason`, `external_reference = chk_…`, `payer_email` do token, `auto_recurring` 1 mês / 19.9 / BRL,
   `back_url = APP_URL/?assinatura=retorno`, `status: pending`) → devolve `init_point`.
   Reaproveita checkout aberto há < 30 min. Recusa (409) se já houver cartão renovando.
2. Webhook `subscription_preapproval` → `GET /preapproval/{id}` → confere referência, valor, moeda,
   frequência → `billingAssinaturas`. **Autorização sozinha não libera acesso.**
3. Webhook `subscription_authorized_payment` → `GET /authorized_payments/{id}` → parcela aprovada
   estende o acesso; recusada não estende (estado `em_atraso` na carência); estorno/chargeback remove.
4. Pausa: mantém acesso até o fim do período pago. Cancelar (`POST /billing/cartao/cancelar` → `PUT
   status cancelled`): idem (`cancelada_no_fim`). Reativar cancelada = nova assinatura.

## 5. Pix

1. `POST /billing/pix/criar` → recusa (409) com cartão renovando; reaproveita Pix pendente válido por
   mais de 10 min; limite de 5 cobranças/24h por usuário → grava `billingPagamentos/pix_…` (estado
   `criando`) → `POST /v1/orders` (`total_amount "19.90"`, `payment_method {id: pix, type: bank_transfer}`,
   `expiration_time P1D`, `X-Idempotency-Key = pix_…`) → devolve QR Code, copia e cola, link, validade.
2. Webhook `order` → `GET /v1/orders/{id}` → confere referência, `orderId`, valor, moeda, método →
   `processed/accredited` = aprovado → recalcula o direito.
3. `POST /billing/pix/verificar` ("Já paguei"): só o dono, no máximo 1 vez a cada 10 s.
4. Reconciliação a cada 30 min consulta Pix pendentes dos últimos 3 dias (webhook perdido).
5. Lembretes diários (09:00 BRT) em `usuarios/{uid}/notificacoes`: 3 dias antes do fim e na carência;
   um por vencimento. O site mostra aviso "Renovar com Pix" no mesmo intervalo.
6. Pagar adiantado acumula; pagar atrasado recomeça da data do pagamento; dois pagamentos no mesmo
   período = 2 meses (estorno do excedente é decisão manual).

## 6. Webhook e segurança

- Só `POST`; trava de ambiente (§10); `x-signature` HMAC-SHA256 sobre `id:{data.id};request-id:{x-request-id};ts:{ts};`
  com a chave secreta da aplicação (atual + anterior para rotação), comparação em tempo constante.
- Evento `live_mode: true` com `MP_AMBIENTE=teste` → **503** (o Mercado Pago reenvia a cada 15 min).
- `user_id` diferente de `MP_USER_ID` → ignorado.
- **O corpo da notificação nunca é usado como verdade**: sempre `GET` do recurso com o Access Token.
- Respostas genéricas; detalhes só no log, sem token, sem e-mail.
- Access Token só no backend. O site só conhece `BILLING_API_URL` (público).

## 7. Compatibilidade sem gravar `usuarios/{uid}.assinaturaAtiva`

- O backend novo grava **só** `assinaturas/{uid}` e as coleções `billing*`.
- `index.html` (branch) lê `assinaturas/{uid}` primeiro (`lerDireitoPago` + `direitoLiberaAcessoWeb`) e usa
  `usuarios/{uid}.assinaturaAtiva` apenas como **fallback de leitura** (Stripe de teste). Nunca grava.
- Com as regras **atuais de produção**, ler `assinaturas/{uid}` é negado → o site trata como "sem direito"
  e segue exatamente como hoje. Por isso o billing só pode ser ligado **junto** com as regras V2 e o
  `index.html` novo (Fase E). O `index.html` antigo (`main`) nunca enxerga pagamentos do Mercado Pago.
- `packages/core/src/acesso.mjs`, `firebase/firestore.rules` (`assinaturaLibera`) e o `index.html`
  implementam a mesma regra: se `acessoComCarenciaAte` existe, **só a data decide**; `ativa: true` só vale
  em documento sem esse campo (webhook V2 da Stripe, modo teste).

## 8. Transição das contas anteriores a 06/09/2026 (aprovada — data L pendente)

Regra aprovada: **lançamento oficial = L; contas antigas têm 30 dias de cortesia; D = L + 30 dias;
depois de D precisam de assinatura válida.** Dados e contas são preservados.

Implementado e **desligado** até L ser definido (as três fontes precisam bater — um teste confere):

| Onde | Hoje (pendente) | Na ativação (Fase E) |
|---|---|---|
| `packages/core/src/esquema.mjs` | `LANCAMENTO_BILLING_MS = null` | `Date.parse("<L>")` |
| `index.html` | `const LANCAMENTO_BILLING_ISO = null;` | `"<L em ISO, UTC>"` |
| `firebase/firestore.rules` → `transicaoEncerrada()` | `return false; // LANCAMENTO_BILLING: pendente` | `return request.time >= timestamp.value(<L ms>) + duration.value(30, 'd');` |

- `packages/core/test/situacao.test.mjs` falha se as três divergirem.
- `firebase/test/firestore.rules.test.mjs` testa L no passado (cortesia aberta e encerrada) sem mexer no arquivo.
- Interface: com L definido e antes de D, aviso "acesso de cortesia até {D}" e status "Cortesia de
  transição" em Configurações; depois de D, paywall "O período de cortesia terminou".
- Antes de ativar: inventário offline (`migration/src/cli-inventario-billing.mjs`, backup fresco) para
  saber quantas contas entram na cortesia. Sugestão: notificar no app em D-30, D-7 e D-1.
- Rollback: voltar as três constantes para "pendente" e republicar. Nenhum dado é alterado.

## 9. Usuários com `assinaturaAtiva: true` (Stripe de teste)

- Continuam liberados pelo fallback de **leitura** até a **mesma data D** (mesma `transicaoEncerrada()`).
  Depois de D: paywall "O período de cortesia terminou", como as contas antigas.
- O inventário marca `stripe_teste_ativo` e `assinatura_ativa_sem_cliente_stripe` (indício de alteração
  pelo navegador). **Nada é concedido** no billing (`proposta.concederAcessoPago = false`).
- Histórico e campos Stripe nunca são apagados nem alterados.

## 9b. Textos por situação (paywall, aviso na tela inicial, Configurações → Assinatura)

Função pura `situacaoAssinatura` (`packages/core/src/situacao.mjs`) e cópia `situacaoAssinaturaWeb` no
`index.html` (marcadores `<situacao-assinatura>`), comparadas em 210 combinações por teste.

| Código | Onde aparece | Título / texto |
|---|---|---|
| `teste_encerrado` | paywall | "Seu teste grátis de 24 horas terminou" |
| `assinatura_vencida` | paywall | "Sua assinatura venceu" (com a data) |
| `renovacao_cartao_falhou` | paywall (só Pix) | "Não conseguimos renovar sua assinatura" |
| `cancelada_encerrada` | paywall | "Sua assinatura terminou" |
| `pix_pendente` | paywall | "Seu pagamento Pix está pendente" + "Ver meu Pix pendente" |
| `cortesia_encerrada` | paywall | "O período de cortesia terminou" |
| `renovacao_necessaria` | aviso | Pix vence em até 3 dias ou está na carência + "Renovar com Pix" |
| `cartao_em_atraso` | aviso | cobrança do cartão falhou; acesso até o fim da carência |
| `cancelada_ate` | aviso | "Sua assinatura foi cancelada. Você continua com acesso até…" |
| `cortesia_ate` | aviso | "Sua conta tem acesso de cortesia até {D}" |
| `ativa`, `teste_ativo`, `conta_antiga`, `legado` | — | sem aviso |

## 10. Variáveis de ambiente (só nomes)

| Variável | Onde | Observação |
|---|---|---|
| `MP_AMBIENTE` | backend | `teste` ou `producao` |
| `MP_PERMITIR_PRODUCAO` | backend | `sim` libera `producao` (não definir antes da Fase E) |
| `MP_ACCESS_TOKEN` | backend | segredo |
| `MP_WEBHOOK_SECRET` / `MP_WEBHOOK_SECRET_ANTERIOR` | backend | segredo (chave da aplicação em Webhooks) |
| `MP_USER_ID` | backend | ID da conta vendedora (confere `user_id` das notificações) |
| `APP_URL`, `APP_ORIGENS` | backend | URL do site e origens CORS |
| `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` | backend | mesma service account do webhook |
| `BILLING_API_URL` | `index.html` (constante) | público; vazio = billing desligado |

## 11. Regras e índices (arquivos, NÃO publicados)

- `firebase/firestore.rules`: `assinaturaLibera()`, `transicaoEncerrada()` (pendente); coleções `billing*` fechadas.
- `firebase/test/firestore.rules.test.mjs`: 3 testes de billing/transição — **22/22 no emulador**.
- `firebase/firestore.indexes.json`: sem indexação de `qrCode`/`qrCodeBase64`.

## 12. Fases

| Fase | Situação |
|---|---|
| A — implementação local | ✅ concluída (+ transição, Configurações → Assinatura, textos) |
| B1 — testes offline / emulador | ✅ unitários + regras + integração do billing no emulador + teste visual local |
| C — aplicação Mercado Pago (👤 painel) | ⛔ aguardando autorização |
| B2 — sandbox | depois de C |
| D — preparação de produção | backup fresco obrigatório antes do primeiro write |
| E — ativação | regras V2 + `index.html` novo + billing juntos; definir L nas três fontes (§8) |

**Fase C (quando autorizada):** Suas integrações → criar aplicação → credenciais de **teste** → contas de
teste (comprador/vendedor) → Webhooks (modo teste): URL do backend de teste + eventos *Order*,
*Planos e assinaturas* → revelar a chave secreta → **você** cadastra as variáveis na Netlify (site novo,
separado do webhook Stripe).

## 12b. Fase C — laboratório (sandbox + Firestore Emulator)

**Somente sandbox do Mercado Pago e Firestore Emulator (`demo-metaviva`). Nenhuma credencial de produção,
nenhum pagamento real, nenhum acesso ao Firebase de produção.**

- Aplicação de teste criada na conta real: **Meta Viva Billing Teste** (nº 691683889724300, integração
  Assinaturas, credenciais de produção **não** ativadas). A aplicação existente `Meta Viva-20260920-…` não foi tocada.
- Credenciais: **TESTES → Credenciais de teste** dessa aplicação. O token pertence à **conta vendedora de
  teste** (user_id 3690612959, tag `test_user`), confirmado por `GET /users/me`. Guardado em
  `services/billing/.env.teste` (ignorado pelo Git; nunca impresso).
- Laboratório: `cd firebase && npm run sandbox` (`services/billing/sandbox/servidor-sandbox.mjs`) — recusa
  iniciar se o token não for de conta TESTUSER; porta pública 5190 (só webhook e retorno) exposta por túnel
  temporário `cloudflared` (quick tunnel, sem serviço instalado); porta 5191 de comandos só em 127.0.0.1.
- Webhook pelo painel ("Suas integrações") **não salvou**. A documentação oficial de Assinaturas informa:
  *"Este método de configuração não está disponível para integrações com QR Code e nem Assinaturas"* —
  usar a configuração durante a criação do pagamento. A URL de produção não é obrigatória (só recomendada).

### Prova mínima 1 — Pix aprovado (24/09/2026) ✅

| Etapa | Resultado |
|---|---|
| Ambiente | `GET /users/me` → conta TESTUSER vendedora; nenhuma credencial de produção |
| Criação | backend real `POST /billing/pix/criar` → `pix_e71d18e14e3aa273dc6f`, R$ 19,90, QR Code + copia e cola + ticket |
| Aprovação | mecanismo oficial de teste (`payer.first_name = "APRO"`) → order `ORDTST01M3AX7V3FM3TWBNNGN57MB6FW` `processed/accredited` |
| Consulta | backend `pix/verificar` → `GET /v1/orders/{id}` → pagamento `aprovado` |
| Acesso (emulador) | `assinaturas/prova-minima-1`: `ativa`, Pix, acesso até 24/10/2026, carência até 27/10/2026 |
| Webhook | nenhum (não configurado) — resultado obtido por consulta |

### Prova 2 — assinatura de cartão + `notification_url` (24–25/09/2026) ⚠️ parcial

| Etapa | Resultado |
|---|---|
| Pagador no sandbox | `payer_email` precisa ser de **conta de teste** ("Both payer and collector must be real or test users"). Comprador de teste: `test_user_1465132052226297890@testuser.com` |
| Criação | backend `POST /billing/cartao/iniciar` → preapproval `d692925a9c5d4353b538d708201012b1`, `pending`, `external_reference = chk_3e5fd5cc09294f0f3149` (vínculo com o UID gerado pelo servidor) |
| `notification_url` | requisição aceita (201), mas o campo **não é guardado** (`notification_url: null` no `GET /preapproval`) — **ignorado** |
| Checkout | comprador de teste autorizou com cartão de teste → `authorized`; parcela `7032221656` `processed`, pagamento `approved/accredited` |
| Notificação real | **nenhuma recebida** (0 no túnel) |
| Consulta + acesso (emulador) | aplicação da parcela → `assinaturas/prova-assinatura-1` `ativa`, cartão, renovação automática, acesso até 25/10/2026 |
| Idempotência | mesma parcela aplicada 2× → 1 documento `mpap_7032221656`, `pagamentosAprovados: 1` |
| Bug encontrado | `GET /authorized_payments/search?…&limit=50` → HTTP 400 no sandbox; corrigido (sem `limit`) + teste |

Também ficou no sandbox uma assinatura de diagnóstico `pending` (`external_reference = diag_email2`, sem cartão,
sem cobrança), que o backend ignora por não reconhecer a referência.

## 13. A confirmar no sandbox (Fase B2) antes de produção

1. Manifesto do `x-signature` idêntico ao SDK oficial (minúsculas em `data.id`, partes ausentes).
2. Campos da resposta da Orders API (`transactions.payments[0].payment_method.qr_code*`, `ticket_url`,
   `date_of_expiration`, `date_approved`, `currency_id`) e posição de `expiration_time`.
3. Checkout da assinatura **sem plano** aceita pagar **sem conta Mercado Pago** e com e-mail diferente de
   `payer_email`.
4. Campos de `authorized_payments` (`payment.status`, `date_approved`) e `authorized_payments/search`.
5. Nomes dos eventos de assinatura no painel e presença de `live_mode`/`user_id` nas notificações.
6. `X-Idempotency-Key` aceito em `/preapproval`.
7. Deploy na Netlify com imports fora do *base directory* (`../stripe-webhook/lib`, `../../packages/core`).

## 14. Como testar (local, sem produção)

```bash
cd packages/core && npm test            # 38 (billing, acesso, situação, sincronia de L)
cd services/billing && npm test         # 22 (API, webhook, cartão, Pix, tarefas, cliente REST)
cd services/stripe-webhook && npm test  # 14
cd migration && npm test                # 16 (inclui inventário de transição)
cd firebase && npm run test:tudo        # emulador: regras 22 + migração 2 + webhook 1 + billing 3
```

O emulador precisa de **Java 21**, instalado só para o usuário (sem administrador, sem alterar o PATH do
sistema) em `%USERPROFILE%\.jdks\jdk-21.0.12.1+1` (Temurin, ZIP oficial da Adoptium, SHA-256 conferido).
Num terminal: `set JAVA_HOME=%USERPROFILE%\.jdks\jdk-21.0.12.1+1` e `set PATH=%JAVA_HOME%\bin;%PATH%`.

Bot do Telegram (`python -m unittest discover -s .github/scripts/tests`): 4 erros **preexistentes** por
falta do pacote `tzdata` no Windows, fora do escopo do billing.

### Teste visual (sem produção)

```bash
cd firebase && npm run visual           # depois abrir http://localhost:5178
```

- `firebase/visual/servidor.mjs` só inicia dentro do emulador (`demo-metaviva`). Entrega o `index.html`
  real com a configuração trocada pelos emuladores (Auth 9099, Firestore 8085, Storage 9199) e envia um
  **Content-Security-Policy** que bloqueia no navegador qualquer conexão com `*.googleapis.com` e produção.
  Se uma troca falhar, a página não é entregue. O `index.html` não contém código de teste.
- Billing ligado ao backend **real** (`services/billing`) com Mercado Pago **simulado**; checkout de cartão
  simulado em `/__teste/checkout`; QR Code de teste (não é um Pix válido).
- Painel "🧪 Teste local" (canto inferior esquerdo): 14 cenários montados pelos fluxos reais do backend,
  "Simular Pix pago" e simulação da data L (pendente / há 10 dias / há 40 dias).
- Conta de teste: criar pelo próprio site (qualquer e-mail; fica só no emulador).

### Problemas reais encontrados no emulador / teste visual (corrigidos)

1. `GET ?transaction=` de documento inexistente ficava pendurado no emulador: transações agora leem com
   `documents:batchGet`.
2. Transações concorrentes: 409 repetido sem espera. Agora há nova tentativa com espera exponencial e
   aleatória, também quando o conflito acontece numa leitura (com rollback).
3. Criar Pix ou checkout não recalculava o direito, e "Pix pendente" não aparecia. Agora recalcula.
4. Cobrança do cartão falhou e o acesso acabou: o Pix era recusado (409). Agora só é recusado se o cartão
   renova **e** o acesso ainda vale.
5. O aviso da tela inicial cobria o botão "Sair": agora fica antes do `#home` e some quando ele está oculto.

Fontes oficiais: [Assinaturas com plano associado](https://www.mercadopago.com.br/developers/pt/docs/subscriptions/integration-configuration/subscription-associated-plan) ·
[Assinaturas sem plano / pendentes](https://www.mercadopago.com.br/developers/pt/docs/subscriptions/integration-configuration/subscription-no-associated-plan/pending-payments) ·
[POST /preapproval](https://www.mercadopago.com.br/developers/pt/reference/online-payments/subscriptions/create-preapproval/post) ·
[Pix via Orders API](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/payment-integration/pix) ·
[Notificações de Orders e x-signature](https://www.mercadopago.com.br/developers/pt/docs/checkout-api-orders/notifications)
