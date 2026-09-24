# Storage de anexos — Firebase Storage no lugar do Supabase

## Situação

O projeto Supabase usado para anexos (`gmvvubhgokrvlirjefra`) não existe mais
no DNS (NXDOMAIN, verificado em 24/09/2026). Envio e visualização de anexos
estão quebrados em produção. As referências antigas (`conta.anexo` com
`provedor: "supabase"`) **continuam intactas** nos documentos.

## O que o branch prepara

- **Novos anexos** vão para o Firebase Storage do projeto `meta-viva`:
  `usuarios/{uid}/anexos/contas/{timestamp}_{nome}` com
  `anexo = {provedor: "firebase", caminho, nome, tipo, tamanho}`.
- Leitura por `getBlob` (respeita as regras do usuário) → URL local `blob:`
  que funciona no visualizador, no PDF e no OCR.
- Anexo antigo do Supabase: o app tenta abrir; se falhar, mostra
  "guardado no serviço antigo, temporariamente indisponível. Ele não foi apagado."
- O app **não apaga mais nenhum arquivo** (antes apagava do Supabase ao pagar
  ou excluir a conta).
- Regras em `firebase/storage.rules` (dono lê/cria; imagem ou PDF; até 10 MB;
  sem sobrescrever; sem apagar; `legado-supabase/` só backend grava).

## Estrutura

```
usuarios/{uid}/anexos/contas/{arquivo}          conta/boleto/fatura
usuarios/{uid}/anexos/comprovantes/{arquivo}    comprovante de pagamento (futuro)
usuarios/{uid}/anexos/legado-supabase/{...}     cópias recuperadas do Supabase
usuarios/{uid}/perfil/{arquivo}                 foto/fundo (futuro; tira base64 do Firestore)
```

## Pré-requisitos (ação sua)

1. **Plano Blaze** no projeto Firebase: desde out/2024, buckets novos do Cloud
   Storage exigem Blaze. Verificar em Console > Storage se o bucket
   `meta-viva.firebasestorage.app` já existe/está ativo.
2. Configurar CORS do bucket (necessário para `getBlob` no navegador):
   `gcloud storage buckets update gs://meta-viva.firebasestorage.app --cors-file=firebase/storage-cors.json`
3. Publicar `storage.rules` (ver REGRAS-FIRESTORE.md §5).

## Recuperação dos anexos antigos

Ver `RECUPERACAO-ANEXOS-SUPABASE.md`.
