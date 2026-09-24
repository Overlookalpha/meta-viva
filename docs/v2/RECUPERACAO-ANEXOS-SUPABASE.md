# Recuperação dos anexos do Supabase antigo

**Não considerar perdidos.** O domínio do projeto não resolve, o que é
compatível com projeto **pausado** ou **excluído** — só o painel do Supabase diz qual.

## Passo 1 — descobrir o estado (ação sua, 5 minutos)

1. Entrar em https://supabase.com/dashboard com a conta que criou o projeto
   `gmvvubhgokrvlirjefra`.
2. Se aparecer **"Paused"**: projetos gratuitos pausados podem ser restaurados
   pelo botão *Restore* dentro da janela que o Supabase permite (historicamente
   90 dias após a pausa). **Não restaure ainda** — me avise; a restauração pode
   reativar cobranças/limites e queremos a cópia planejada em seguida.
3. Se passou da janela, o painel costuma oferecer download do backup do banco;
   os arquivos do Storage podem exigir contato com o suporte
   (support@supabase.com) — pedir export do bucket `contas`.
4. Se o projeto não aparecer: verificar outras organizações/contas; só depois
   considerar perda.

## Passo 2 — inventário (só leitura, pode ser feito já com o backup)

```bash
cd migration
node src/cli-inventario.mjs --arquivo ../backups/<pasta>/documentos.ndjson
```
Lista, por usuário, quais contas têm anexo no Supabase (`anexosSupabase`).

## Passo 3 — cópia (preparada, NÃO executada)

Com o projeto de volta e a **service role key** (nunca no Git):

```bash
# simular: só consulta se cada arquivo existe
SUPABASE_URL=https://gmvvubhgokrvlirjefra.supabase.co SUPABASE_SERVICE_ROLE_KEY=... \
node src/cli-recuperar-anexos.mjs --projeto meta-viva --inventario relatorios/<inv>/inventario.json

# copiar (mesmas travas da migração: autorização + backup verificado)
METAVIVA_PERMITIR_GRAVACAO=sim ... --gravar --confirmar-projeto meta-viva --backup-manifesto <manifesto.json>
```

Garantias (testadas): nunca apaga nada no Supabase; nunca sobrescreve no
Firebase (`ifGenerationMatch: 0`); só copia arquivos cujo caminho começa pelo
uid do dono; nunca altera `usuarios/{uid}`; registra cada cópia (com sha256) em
`migracaoAnexos/{id}`. Depois, a migração V2 pode apontar `contas/{id}.anexos`
para a cópia nova, mantendo a referência antiga.
