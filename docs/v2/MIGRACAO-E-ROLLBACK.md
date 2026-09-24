# Migração legado → V2 e plano de rollback

## Princípios (todos testados)

| Requisito | Como é garantido |
|---|---|
| **Copy-only** | Os repositórios de leitura não têm escrita; o `EscritorSeguro` só aceita caminhos V2 e recusa `usuarios/{uid}`; **não existe método de apagar**. Teste no emulador confirma que o `updateTime` dos documentos legados não muda. |
| **Idempotente** | IDs determinísticos (hash do conteúdo + ocorrência): rodar de novo sobrescreve os mesmos documentos. |
| **Reiniciável** | `migracaoV2/{uid}` guarda o hash do legado; usuário `ok` e sem mudança é pulado. Erro num usuário não para os demais. `--apos <uid>` retoma de um ponto. |
| **Auditável** | Cada documento V2 tem `origem.execucaoId`, campo/índice de origem e a cópia exata do item (`legado`). Relatório por execução (JSONL + CSV + resumo). |
| **Validável** | Validador independente (recalcula tudo do legado) roda na hora e a qualquer momento depois (`cli-validar.mjs`, só leitura). |
| **Nunca apaga** | Itens que sumiram do legado (ex.: conta paga no app antigo) ficam com `sincronizacao.presenteNoLegado = false`. |
| **Não pisa no V2** | Documento V2 não criado pela migração → conflito → usuário falha, nada gravado. Usuário com `fase = "v2_ativo"` nunca é tocado. |
| **Travas** | Padrão = **simular**. Gravar em projeto real exige `--gravar` + `--confirmar-projeto meta-viva` + `METAVIVA_PERMITIR_GRAVACAO=sim` + manifesto de backup **verificado** com < 24h. |

## Relatório por usuário

Colunas do `usuarios.csv`: resultado, validação, contagens legado×V2 de
entradas, saídas, movimentos de reserva, contas, categorias e desafios; totais
de entradas e saídas em centavos; saldo, reserva e dívida legado×V2; ajuste de
abertura (quanto do saldo/reserva não é explicado pelo histórico); número de
divergências e de itens para revisão. O JSONL tem o detalhe de cada divergência.

Status:
- `ok` — tudo bate ao centavo;
- `requer_revisao` — tudo bate, mas houve conversão que merece olho humano
  (fração de centavo real, data ilegível, moeda desconhecida). **Não** é apto
  para a troca automática;
- `falha` — qualquer divergência (contagem, soma, total mensal, saldo, reserva,
  dívida, cópia do item, documento a mais/a menos, legado alterado durante a
  cópia). **Nunca** se mexe no legado para "fazer bater".

## Roteiro de execução (cada passo exige sua autorização)

1. Backup A + B + C (`BACKUP.md`) e verificação.
2. Inventário (só leitura): `node src/cli-inventario.mjs --arquivo <backup>`.
3. Simulação **offline** a partir do backup (não toca em banco nenhum):
   `node src/cli-migrar.mjs --projeto meta-viva --arquivo <backup>/documentos.ndjson --todos`
4. Revisar o relatório com você.
5. Gravação real (copy-only), primeiro com 1 usuário de teste seu (`--uid`),
   depois todos:
   `METAVIVA_PERMITIR_GRAVACAO=sim node src/cli-migrar.mjs --projeto meta-viva --todos --gravar --confirmar-projeto meta-viva --backup-manifesto <manifesto.json>`
6. `node src/cli-validar.mjs --projeto meta-viva --todos` (só leitura).
7. Enquanto o site usa o legado, rodar 5–6 periodicamente (o V2 acompanha).

## Troca de leitura para o V2 (fase futura, não implementada)

Por usuário, só com `validacao = ok`: congelar escrita legada do usuário →
última cópia + validação → `migracaoV2/{uid}.fase = "v2_ativo"` (só a
ferramenta grava) → o app passa a ler/escrever V2 para esse usuário.

## Rollback

| Momento | Como voltar | Perda |
|---|---|---|
| Após copiar (antes da troca) | Nada a fazer: o site nunca deixou de usar o legado. Os documentos V2 podem ser ignorados. | Nenhuma |
| Regras publicadas | Republicar as regras anteriores guardadas (`REGRAS-FIRESTORE.md` §5) | Nenhuma |
| Webhook publicado | Na Netlify, "Publish deploy" no deploy anterior (`6aabf8fa…`) — ⚠️ volta a porta de diagnóstico | Nenhuma |
| `index.html` corrigido publicado | Vercel: "Promote to Production" no deploy anterior (`main` @ `509ffac`) | Nenhuma (os dados gravados continuam no formato legado) |
| Usuário já trocado para V2 | `fase` volta para `copiado`; o app volta a ler o legado. Escritas feitas no V2 depois da troca **não** estão no legado → antes de habilitar a troca será preciso escolher entre: (a) gravação dupla V2+legado durante um período de estabilização, ou (b) um script de exportação reversa V2→legado. Decisão para a próxima fase. | Depende da opção escolhida |
| Desastre | Restaurar o export gerenciado num projeto novo, conferir e só então decidir a restauração | — |
