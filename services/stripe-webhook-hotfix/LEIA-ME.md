# Hotfix mínimo do webhook em produção (Netlify `mv-webhook-isaias-2026`)

Objetivo único: fechar a rota GET de diagnóstico e parar de devolver mensagens
de erro internas. **Mesmas gravações no Firestore que hoje** (testado lado a
lado com o original); nenhuma variável, regra, usuário ou configuração do
Stripe muda. O webhook V2 (`services/stripe-webhook`) fica para depois.

Diferenças em relação ao arquivo local (`Desktop\meta-viva-webhook`):
1. qualquer requisição que não seja POST → 405 (a rota `?debug=` deixa de existir);
2. erro interno → `500 "Erro interno"` (o detalhe continua no log da Netlify).

## Antes de publicar (preservação)
- Deploy atual: `6aabf8fa3090922e130c2a75` (17/09/2026 14:28 UTC). A Netlify
  guarda esse deploy intacto: é o ponto de rollback.
- Cópia fiel da pasta local em
  `Documents\Codex\meta-viva-preservado\webhook-pasta-local-2026-09-17` (com SHA256SUMS).
  ⚠️ O arquivo local foi editado DEPOIS desse deploy — não é prova do que está no ar.
- 👤 Baixar o pacote do deploy atual no painel (Deploys > deploy de 17/09 >
  Download) e guardar ao lado da cópia local.

## Publicar (👤 ou com autorização explícita)
```
cd services/stripe-webhook-hotfix
npx netlify-cli deploy --prod --site f0c6f0ca-fe29-4ebb-98ca-6f14c0c20c61 --functions netlify/functions --dir .
```
Depois: `GET https://mv-webhook-isaias-2026.netlify.app/stripe-webhook?debug=x` → deve dar **405**;
um evento de teste do Stripe (modo teste) → deve dar **200**.

## Rollback imediato
Painel Netlify > mv-webhook-isaias-2026 > Deploys > deploy `6aabf8fa…` >
**Publish deploy** (efeito em segundos, restaura exatamente o que estava no ar).
