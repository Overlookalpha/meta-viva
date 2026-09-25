# Meta Viva V2 — Fase 1: fundação (branch `meta-viva-v2-foundation`)

**Nada publicado. Nenhum dado de produção lido ou alterado. Sem merge no `main`.**
Produção (Vercel) = `main` @ `509ffac`, conferido byte a byte.

## Documentos

| Tema | Arquivo |
|---|---|
| Arquitetura, camadas e modelo de dados V2 | [ARQUITETURA.md](ARQUITETURA.md) |
| Regras do Firestore/Storage e impacto | [REGRAS-FIRESTORE.md](REGRAS-FIRESTORE.md) |
| Storage (Firebase no lugar do Supabase) | [STORAGE.md](STORAGE.md) |
| Assinatura, webhook e API (Stripe) | [ASSINATURA.md](ASSINATURA.md) |
| Billing Mercado Pago (cartão + Pix), independente de provedor | [BILLING.md](BILLING.md) |
| Backup | [BACKUP.md](BACKUP.md) |
| Migração, validação e rollback | [MIGRACAO-E-ROLLBACK.md](MIGRACAO-E-ROLLBACK.md) |
| Recuperação dos anexos do Supabase | [RECUPERACAO-ANEXOS-SUPABASE.md](RECUPERACAO-ANEXOS-SUPABASE.md) |
| Correções de bugs no site | [CORRECOES-DE-BUGS.md](CORRECOES-DE-BUGS.md) |

## Estrutura do repositório

```
index.html, manifest.json, ...     site atual (com as correções de bugs)
packages/core/                     regras de negócio puras (web + app + backend)
firebase/                          firestore.rules, storage.rules, índices, CORS, testes no emulador
migration/                         backup, inventário, migração copy-only, validador, recuperação de anexos
services/stripe-webhook/           webhook Stripe versionado + API de checkout/portal (Netlify)
services/billing/                  billing Mercado Pago: API cartão/Pix, webhook, reconciliação (Netlify, NÃO publicado)
.github/scripts/                   bot do Telegram (sem conflito de gravação) + testes
docs/v2/                           esta documentação
```

## Como rodar os testes

```bash
cd packages/core && npm test                          # 38 testes
cd migration && npm install && npm test               # 16 testes
cd services/billing && npm test                       # 22 testes
cd services/stripe-webhook && npm test                # 14 testes
python -m unittest discover -s .github/scripts/tests  # 9 testes (pip install tzdata no Windows)
cd firebase && npm install && npm run test:tudo       # 22 regras + 2 migração + 1 webhook + 3 billing no EMULADOR (precisa de Java 21)
```
Os testes com emulador usam o projeto fictício `demo-metaviva` — não há como
eles alcançarem o projeto real.
