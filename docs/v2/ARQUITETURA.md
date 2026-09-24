# Meta Viva V2 — Arquitetura e modelo de dados

> Status: **proposta preparada no branch `meta-viva-v2-foundation`**. Nada foi
> publicado, nenhum dado de produção foi lido ou alterado.

## 1. Objetivo

Preparar uma fundação única para **Web/PWA + iOS + Android** (Expo/React
Native) usando o **mesmo backend e os mesmos dados**, sem perder nada do que
os usuários atuais já têm.

## 2. Camadas

```
┌──────────────────────────── Interfaces ────────────────────────────┐
│  index.html (PWA atual)        app Expo (futuro, iOS/Android)       │
└───────────────┬───────────────────────────────┬─────────────────────┘
                │ usam                          │ usam
┌───────────────▼───────────────────────────────▼─────────────────────┐
│ packages/core  — regras de negócio PURAS (sem DOM, sem Firebase)    │
│  dinheiro (centavos) · datas (fuso) · perfil/planos · acesso pago   │
│  razão (efeitos) · contas/avisos · conversor e validador do legado  │
└───────────────┬───────────────────────────────┬─────────────────────┘
                │                               │
┌───────────────▼──────────┐   ┌────────────────▼────────────────────┐
│ Dados: Firestore          │   │ Backend (Netlify Functions)         │
│  regras em firebase/      │   │  services/stripe-webhook            │
│ Arquivos: Firebase Storage│   │  webhook Stripe · checkout · portal │
└───────────────────────────┘   └─────────────────────────────────────┘
┌──────────────────────────────────────────────────────────────────────┐
│ Notificações: .github/scripts/telegram_contas.py (GitHub Actions)    │
│ Operações: migration/ (backup, inventário, migração, validação)      │
└──────────────────────────────────────────────────────────────────────┘
```

| Responsabilidade | Onde | Quem pode escrever |
|---|---|---|
| Dados financeiros do usuário | Firestore `usuarios/{uid}/...` | o próprio usuário (regras validam) |
| Autenticação | Firebase Auth (inalterado) | Firebase |
| Regras de negócio | `packages/core` | — (código) |
| Assinatura / Premium | `assinaturas/{uid}` | **só backend** (webhook) |
| Pagamentos | Stripe + `services/stripe-webhook` | **só backend** |
| Notificações Telegram | `usuarios/{uid}/avisosTelegram` | **só backend** (bot) |
| Estado da migração | `migracaoV2/{uid}` | **só ferramenta de migração** |
| Interface | `index.html` / app | — |

`packages/core` foi escrito em JavaScript ESM sem dependências de plataforma:
roda no navegador, no Node e no Hermes (React Native). Datas usam só `Intl`.

## 3. Por que não simplesmente copiar a sugestão inicial

A sugestão era `lancamentos`, `contas`, `categorias`, `desafios`,
`reservaMovimentos`. Analisando o legado, mudei dois pontos:

1. **`movimentos` (razão única) em vez de `lancamentos` + `reservaMovimentos`.**
   No app atual, várias operações mexem em duas "carteiras" ao mesmo tempo
   (guardar na reserva tira do saldo e põe na reserva; empréstimo interno
   mexe em reserva, saldo e dívida). Com coleções separadas, uma operação vira
   duas gravações que podem se desencontrar. Com uma razão, cada operação é
   **um** documento com `efeitos: {saldo, reserva, divida}` — atômico e
   validado pelas regras.
2. **Saldo, reserva e dívida deixam de ser números soltos.** Passam a ser a
   soma dos efeitos dos movimentos. Como o legado não registrava todos os
   movimentos (ajuste manual de saldo, empréstimos, transferências para a
   reserva), a migração cria um movimento `ajuste_migracao` ("saldo de
   abertura") com a diferença exata — preservando o valor legado ao centavo.

## 4. Estrutura de dados V2

Tudo é **aditivo**: o documento legado `usuarios/{uid}` não é alterado pela
migração e continua sendo usado pelo site atual até a troca de leitura.

```
usuarios/{uid}                         LEGADO (monolítico) — só leitura na migração
usuarios/{uid}/config/perfil           renda, perfil financeiro, moeda, fuso, sistema10
usuarios/{uid}/config/aparencia        tema, foto/fundo (base64 legado; futuro: Storage)
usuarios/{uid}/config/carteiras        CACHE de saldo/reserva/dívida (não autoritativo)
usuarios/{uid}/movimentos/{id}         razão (entradas, saídas, reserva, empréstimos...)
usuarios/{uid}/contas/{id}             contas a pagar (pendente/paga/cancelada)
usuarios/{uid}/categorias/{id}         categorias com subcategorias embutidas
usuarios/{uid}/desafios/{id}           desafios parcelados
usuarios/{uid}/notificacoes/{id}       notificações do app (hoje somem ao recarregar)
usuarios/{uid}/avisosTelegram/{chave}  marcas do bot (só backend)
assinaturas/{uid}                      estado da assinatura (só backend)
stripeClientes/{customerId}            customerId -> uid (só backend)
stripeEventos/{eventId}                idempotência do webhook (só backend)
migracaoV2/{uid}                       fase/validação da migração (só ferramenta)
migracaoV2Execucoes/{id}               log de execuções da migração
migracaoAnexos/{id}                    vínculo anexo Supabase -> Firebase (recuperação)
```

### Dinheiro
Sempre **inteiro em centavos** (`valorCentavos`, `limiteCentavos`, ...). A
conversão do legado (`centavosDeLegado`) nunca esconde perda: ruído de ponto
flutuante (`0.1 + 0.2`) é aceito; fração real de centavo (ex.: parcela
`100/3`) vira aviso e o usuário fica `requer_revisao`. O valor original fica
guardado em `legado`.

### Datas
Duas naturezas, tratadas diferente:

| Tipo | Formato V2 | Exemplo |
|---|---|---|
| Instante (quando aconteceu) | Timestamp (`ocorridoEm`, `criadoEm`, `pagaEm`) | registro de uma saída |
| Dia de calendário | string ISO `AAAA-MM-DD` (`vencimento`, `dataLocal`) | vencimento de conta |
| Mês de referência | `mesRef` `AAAA-MM` no fuso do usuário | relatórios mensais |

Vencimento como Timestamp à meia-noite UTC é exatamente o que causa o bug de
"vence um dia antes" no Brasil hoje. O fuso do usuário (`config/perfil.fusoHorario`)
é inferido da moeda na migração (R$ → America/Sao_Paulo, demais → Europe/Lisbon)
e fica editável no V2.

### `movimentos/{id}`
| Campo | Tipo | Observação |
|---|---|---|
| `tipo` | string | `entrada`, `saida`, `conta_paga`, `reserva_deposito`, `reserva_saque`, `desafio_parcela`, `emprestimo_interno`, `emprestimo_pagamento`, `ajuste_saldo_credito`, `ajuste_saldo_debito` (+ só migração: `reserva_movimento_legado`, `ajuste_migracao`) |
| `valorCentavos` | int > 0 | |
| `efeitos` | map int | `{saldo?, reserva?, divida?}` — validado contra o tipo nas regras |
| `moeda` | ISO 4217 | `EUR`, `BRL`... |
| `ocorridoEm` | Timestamp | |
| `dataLocal` / `mesRef` | string | dia e mês no fuso do usuário |
| `contraparte`, `descricao` | string? | "cliente" do legado vira `contraparte` |
| `categoriaId`, `subcategoriaId` + `categoriaNome`, `subcategoriaNome` | | nome guardado como "foto" (o legado referencia por nome) |
| `contaId`, `desafioId` | string? | vínculo com conta paga / desafio |
| `anulado`, `anuladoEm` | | erro de lançamento = anular, **nunca apagar** |
| `origem` | map | `{tipo: app_web|app_mobile|migracao_v1, execucaoId, campo, indice, chave}` |
| `legado` | map | cópia exata do item legado (só migrados) |
| `sincronizacao` | map | `presenteNoLegado` — item que sumiu do legado é marcado, não apagado |

### `contas/{id}`
`nome, valorCentavos, moeda, vencimento (AAAA-MM-DD), status (pendente|paga|cancelada),
pagaEm, movimentoPagamentoId, tipoPagamento, categoria*, recorrencia, anexos[],
avisosApp, avisosTelegram (só backend), origem, legado, sincronizacao`.
Conta paga **permanece** (status `paga`); o pagamento gera um movimento `conta_paga`.

### `categorias/{id}`, `desafios/{id}`
Categorias: `nome, ordem, limiteCentavos, subcategorias[{id, nome}], arquivada`.
O gasto do mês por categoria **não é armazenado** (no legado era um cache que
se desatualizava): é calculado a partir dos movimentos.
Desafios: `nome, emoji, valorTotalCentavos, valorParcelaCentavos, partes,
parcelasPagas, status (ativo|concluido|encerrado)` — encerrar não apaga.

## 5. Storage

Ver `docs/v2/STORAGE.md`.

## 6. Transição (resumo)

1. Backup verificado → 2. inventário (só leitura) → 3. migração **copy-only**
→ 4. validação independente por usuário → 5. troca de leitura por usuário
(`migracaoV2/{uid}.fase = "v2_ativo"`) → 6. período com rollback possível.
Detalhes em `MIGRACAO-E-ROLLBACK.md`.

## 7. O que NÃO mudou nesta fase

- O site continua lendo e gravando no documento legado.
- O login (Firebase Auth) é o mesmo.
- Nenhuma tela foi redesenhada.
- `packages/core` ainda **não** é usado pelo `index.html` (será na troca de leitura).
