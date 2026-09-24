# Backup do Firestore — procedimento

> Nada disto foi executado. **Permissões não puderam ser verificadas**: esta
> máquina não tem `gcloud`, Firebase CLI logado nem credencial do Google, e o
> plano do projeto (Spark/Blaze) não é visível sem acesso ao Console.

## Estratégia recomendada: duas cópias independentes

| # | Método | Exige | Preserva | Para quê |
|---|---|---|---|---|
| A | **Export gerenciado do Google** (`gcloud firestore export`) | plano **Blaze** + bucket GCS | tudo, com tipos exatos (int vs double) | restauração oficial |
| B | **Backup lógico** (`migration/src/cli-backup.mjs`) | só leitura + credencial | todos os documentos e subcoleções, em NDJSON + sha256 | verificação documento a documento, simulação offline da migração, trava da migração |

Mais duas proteções contínuas (Blaze): **backups agendados** diários do
Firestore e **PITR** (recuperação para qualquer minuto dos últimos 7 dias).

E não esquecer: o backup do Firestore **não inclui as contas de login**.
Exportar também o Firebase Auth (C).

## Passo a passo (ações suas marcadas com 👤)

### 0. 👤 Verificar plano e acesso
Console Firebase > ⚙️ Configurações do projeto > Uso e faturamento: **Spark** ou
**Blaze**. Sem Blaze, só o método B funciona.

### A. 👤 Export gerenciado (Blaze)
```bash
gcloud auth login
gcloud config set project meta-viva
gcloud storage buckets create gs://meta-viva-backups --location=europe-west1 --uniform-bucket-level-access
gcloud firestore export gs://meta-viva-backups/2026-09-XX-antes-migracao
gcloud firestore operations list    # aguardar "SUCCESSFUL"
```
Permissões: papel **Cloud Datastore Import Export Admin** + **Storage Admin**
no bucket (quem é Owner do projeto já tem).
⚠️ Verificação: importar num **projeto separado** (ex.: `meta-viva-restauracao`),
**nunca** no `meta-viva` — o import sobrescreve documentos com o mesmo ID.

Proteções contínuas (recomendado):
```bash
gcloud firestore backups schedules create --database='(default)' --recurrence=daily --retention=14d
gcloud firestore databases update --database='(default)' --enable-pitr
```

### B. Backup lógico (só leitura)
👤 Credencial (uma das duas):
- `gcloud auth application-default login` com a conta dona do projeto; ou
- Console > Configurações > Contas de serviço > *Gerar nova chave privada*,
  guardada FORA do repositório (`GOOGLE_APPLICATION_CREDENTIALS=C:\seguro\chave.json`),
  e apagada depois.

```bash
cd migration && npm install
node src/cli-backup.mjs exportar --projeto meta-viva --saida ../backups
node src/cli-backup.mjs verificar --manifesto ../backups/<pasta>/manifesto.json
```
O comando só lê (`get`/`list`). O verificador confere sha256, contagem e cada
linha; com o emulador ligado, `--carregar-no-emulador` restaura tudo no
emulador e compara documento a documento (testado).

### C. 👤 Contas de login
```bash
npx firebase login
npx firebase auth:export auth-usuarios.json --format=json --project meta-viva
```
Contém hashes de senha e e-mails: guardar criptografado, fora do Git e fora de
nuvem pública.

## Onde guardar

`backups/` está no `.gitignore` (o repositório é **público**). Guardar numa
pasta criptografada (BitLocker/VeraCrypt) ou num bucket privado. São dados
financeiros pessoais (RGPD/LGPD).

## Frequência mínima

- Antes de publicar regras novas.
- Antes de **cada** execução de migração com gravação (a ferramenta exige um
  manifesto verificado com menos de 24h).
- Antes de trocar a leitura de qualquer usuário para o V2.
