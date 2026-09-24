# Regras do Firestore e Storage — impacto antes de publicar

Arquivos: `firebase/firestore.rules`, `firebase/storage.rules`,
`firebase/firestore.indexes.json`. **Não publicados.** As regras que estão em
produção hoje não estão em nenhum repositório — antes de publicar é preciso
**copiar as regras atuais do Console** (ver seção 5) para ter como voltar.

## 1. O que as novas regras garantem

| Garantia | Testado |
|---|---|
| Ninguém lê, lista ou altera dados de outro usuário | ✔ |
| Não logado não lê nada | ✔ |
| Cliente **não** grava `assinaturaAtiva`, `stripeCustomerId`, `criadoEm`, `email`, `telegramChatId`, `telegramConectadoEm`, `premium`, `plano`, `assinatura` | ✔ |
| `criadoEm` na criação precisa estar a ±1h do relógio do servidor (não dá para "voltar no tempo" e escapar do paywall) | ✔ |
| Ninguém apaga o documento legado nem dados V2 | ✔ |
| `assinaturas/{uid}`: dono só lê; `stripeClientes`, `stripeEventos`, `sistema`: fechados | ✔ |
| V2: valores só inteiros em centavos; efeitos da razão batem com o tipo | ✔ |
| V2: movimentos imutáveis (só descrição/categoria editáveis; anular sem desanular) | ✔ |
| V2: escrever exige acesso (assinatura ativa, conta antiga ou 24h de teste); **ler, nunca** | ✔ |
| V2: dados vindos da migração (`legado`, `origem`, `sincronizacao`) não podem ser reescritos pelo cliente | ✔ |
| Storage: só o dono; imagem/PDF até 10 MB; sem sobrescrever e sem apagar | ✔ |

## 2. Impacto no site ATUAL (produção, sem as correções do branch)

Testado com as gravações exatas que o `index.html` do `main` faz:

| Fluxo do site atual | Resultado com as novas regras |
|---|---|
| Criar conta (`setDoc` com `nome`, `email`, `criadoEm: new Date()`) | ✅ funciona (se o relógio do aparelho estiver a menos de 1h do correto) |
| Confirmar renda (`setDoc merge`) em documento existente | ✅ funciona |
| `salvarEstadoCompleto` (`updateDoc` com todos os campos) | ✅ funciona |
| Código do Telegram (`telegramLinkCode`) | ✅ funciona |
| Ler o próprio documento | ✅ funciona |
| Confirmar renda quando o documento **não existe** (acontece se a criação do documento falhou no cadastro) | ❌ **passa a falhar** (falta `criadoEm`). O site corrigido do branch já envia `criadoEm`. |
| Aparelho com relógio errado em mais de 1h criando conta | ❌ falha no cadastro. O site corrigido usa `serverTimestamp()` e não tem esse problema. |
| Qualquer tentativa de se dar assinatura pelo console do navegador | ❌ bloqueado (objetivo) |

**Recomendação:** publicar as regras **junto** com o `index.html` corrigido
(ou depois dele), nunca antes.

## 3. Impacto no backend

- Webhook, bot do Telegram e migração usam credencial de serviço (Admin SDK /
  REST com OAuth) e **não passam pelas regras** — sem impacto.
- A regra de acesso pago (`temAcesso`) faz até 3 leituras extras por escrita V2
  (cobradas). Só vale para as coleções V2, que ainda não são usadas.

## 4. Índices

`firestore.indexes.json` cria índices para movimentos por mês/categoria e contas
por status/vencimento, e **desliga** a indexação do campo `legado` (economia).

## 5. Como publicar (quando autorizado)

```bash
# 0) Guardar as regras atuais: Console Firebase > Firestore > Regras > copiar
#    para firebase/firestore.rules.producao-anterior (e o mesmo para Storage)
cd firebase
npm test                          # 19 testes no emulador
npx firebase deploy --project meta-viva --only firestore:rules
npx firebase deploy --project meta-viva --only storage
npx firebase deploy --project meta-viva --only firestore:indexes
```
Rollback: publicar de volta o arquivo `.producao-anterior` (efeito em ~1 minuto).
