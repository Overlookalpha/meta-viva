# Correções preparadas no `index.html` (branch, não publicado)

Regra seguida: **nenhuma correção recalcula ou altera dados já existentes** —
todas valem só daqui para frente.

| # | Bug | Causa | Correção | Efeito em dados existentes |
|---|---|---|---|---|
| 1 | Perfil sempre "Em Evolução" | Login chama `resetarEstadoLocal()` (apaga as respostas do questionário) e `goToHome()` chamava `generateProfile()` **sempre**, sobrescrevendo o perfil salvo a cada acesso | Resultado do questionário guardado em `quizPerfilPendente` (fora do reset); `goToHome` só gera perfil se não houver | Perfis já salvos ficam como estão (muitos já foram gravados como "Em Evolução" pelo bug; não "adivinhamos" o correto) |
| 2 | Tela de renda sobrescrevendo saldo/reserva | `createAccount` abria `setupRenda` sempre (inclusive em login de conta existente, sobre a Home/paywall); `confirmarRenda` gravava saldo/reserva da memória (0) e regenerava categorias | `createAccount` não decide mais a tela; `confirmarRenda` lê o documento antes: conta configurada → só recarrega; conta com histórico → grava só renda/perfil/meta e recarrega; saldo/reserva só criados se não existirem; nunca por cima do paywall | Nenhum |
| 2b | (achado na revisão) Login gravava `contas: []` | Quando `categorias` estava vazio, o login salvava o documento inteiro **antes** de carregar contas e Sistema 10% | Trava global `estadoCarregadoDoServidor`: `salvarEstadoCompleto` só grava depois de tudo carregado; o salvamento das categorias geradas passou para o fim do carregamento | Nenhum |
| 3 | Conta paga apagada | `pagarConta` fazia `splice` e apagava o anexo | Marca `paga: true` + `pagaEm`, mantém anexo; seção "Contas pagas"; bloqueio de clique duplo; o app não apaga mais arquivos | Contas pagas antes já foram removidas pelo app antigo — não há como (nem se tenta) recriá-las |
| 4 | Sistema 10% | Ativar não salvava; checkbox não refletia o estado; "Separar agora" não contava na meta do mês | Salva ao ativar e desativar; checkbox carregado do servidor; `separarManual10` registra o movimento da reserva | Separações antigas continuam fora do "guardado no mês" (não recalculado) |
| 5 | Conflito app × Telegram | O bot regravava o array `contas` inteiro; o app, ao salvar, apagava as marcas do bot | Bot não escreve mais em `usuarios/{uid}`: marcas em `usuarios/{uid}/avisosTelegram/{chave}`; respeita as marcas antigas; só marca se o Telegram confirmou; nome escapado; "hoje" no fuso do usuário | As marcas antigas em `contas[].telegramAlertas` continuam valendo (nenhum aviso repetido) |
| 6 | Anexos (Supabase fora do ar) | — | Novos anexos no Firebase Storage; anexo antigo mostra aviso de indisponibilidade sem apagar a referência; cliente Supabase criado sob demanda (não derruba o app) | Referências antigas intactas |
| 7 | `criadoEm` pelo relógio do aparelho | `new Date()` no cadastro | `serverTimestamp()` | Nenhum |

## Como foi testado

Teste de ponta a ponta no Chrome contra os **emuladores locais** (Auth,
Firestore e Storage com as regras novas), com cópias do site em que só a
configuração do Firebase aponta para o emulador (IsaCred também neutralizado).
Dois usuários idênticos:

| Cenário | Site antigo (`main`) | Site corrigido |
|---|---|---|
| Login de conta com perfil "Estável" | tela e banco viram "Em Evolução" ❌ | "Estável" mantido ✅ |
| Pagar conta (com clique duplo) | conta some do banco ❌ | fica com `paga: true` e data, débito único ✅ |
| Sistema 10% ativado + recarregar | — | continua ativo ✅; separar 10 → guardado do mês 300 → 310 ✅ |
| Usuário novo pelo questionário ("Estável") | — | perfil e meta (20%) corretos na tela e no banco; `criadoEm` do servidor ✅ |
| Tela de renda forçada em conta existente com valor "1" | — | nada sobrescrito (renda, saldo, reserva, contas, entradas iguais) ✅ |
| Nova conta com PDF | — | enviado para `usuarios/{uid}/anexos/contas/…`, abre de volta ✅ |
| Erros de console | — | nenhum ✅ |

## Problemas conhecidos NÃO corrigidos nesta fase

- Depois de "Sair", "Criar Meu Plano Gratuito" não responde até recarregar
  (`appInicializado` nunca volta a `false`).
- XSS (apenas self-XSS hoje): nomes de conta, desafio, cliente e notificação
  vão para `innerHTML` (ex.: `<b>` no nome aparece em negrito). A nova seção
  "Contas pagas" já usa texto puro.
- Datas de vencimento ainda calculadas com `new Date("AAAA-MM-DD")` (UTC) no
  site atual; a versão correta já está em `packages/core` para o V2.
- `verificarContasVencendo` lê `conta.alertas.d3` sem checar: uma conta antiga
  sem o campo `alertas` (se existir) interrompe os avisos do app (lido no
  código, não reproduzido).
- Paywall ainda decidido no navegador (a trava real vem com regras + V2).
