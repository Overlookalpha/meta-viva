"""
Script de notificacoes do Telegram para o Meta Viva.

Roda periodicamente via GitHub Actions (ver .github/workflows/telegram-contas.yml),
100% na nuvem - nao depende do computador de ninguem estar ligado.

O que este script faz, a cada execucao:
1. Le mensagens novas enviadas ao bot do Telegram (via getUpdates) e liga a conta
   de quem mandou "/start <codigo>" ao respectivo usuario no Firestore.
2. Para cada usuario ja ligado ao Telegram, verifica as contas cadastradas dele
   e envia um aviso quando uma conta esta a vencer em 3, 2 ou 1 dia(s), vence
   hoje, ou ja esta vencida - sem repetir o mesmo aviso duas vezes.

V2 (correcao do conflito de gravacao com o app):
- O script NAO reescreve mais o array `contas` do documento do usuario. Antes ele
  regravava o array inteiro, o que podia apagar uma alteracao feita no app nos
  mesmos segundos (e o app, ao salvar, apagava as marcas do bot -> aviso repetido).
- As marcas de "aviso ja enviado" ficam em usuarios/{uid}/avisosTelegram/{chave}
  (subcolecao so do backend; o app so le). As marcas antigas gravadas dentro de
  contas[].telegramAlertas continuam sendo respeitadas (nenhum aviso repetido).
- Uma marca so e gravada se o Telegram confirmou o envio.
- O nome da conta e escapado (parse_mode HTML): um "<" no nome nao faz mais o
  envio falhar em silencio.
- "Hoje" e calculado no fuso do usuario (Brasil ou Portugal), nao em UTC.
"""

import hashlib
import html
import json
import os
from datetime import date, datetime, timezone

CHAVES_AVISO = ("d3", "d2", "d1", "hoje", "vencida")


# ---------------------------------------------------------------------------
# Regras puras (testadas em tests/test_telegram_contas.py)
# ---------------------------------------------------------------------------

def fuso_do_usuario(moeda):
    """Mesmo criterio do app V2: R$ -> Sao Paulo, qualquer outra -> Lisboa."""
    return "America/Sao_Paulo" if moeda == "R$" else "Europe/Lisbon"


def hoje_no_fuso(fuso, agora=None):
    from zoneinfo import ZoneInfo

    agora = agora or datetime.now(timezone.utc)
    return agora.astimezone(ZoneInfo(fuso)).date()


def chaves_das_contas(contas):
    """Chave estavel por conta (mesmo nome/vencimento/valor -> mesma chave,
    com numero de ocorrencia para contas identicas)."""
    ocorrencias = {}
    chaves = []
    for conta in contas:
        identidade = json.dumps(
            [conta.get("nome"), conta.get("vencimento"), conta.get("valor"), conta.get("categoria"), conta.get("subcategoria")],
            ensure_ascii=False, sort_keys=True, default=str,
        )
        base = hashlib.sha256(identidade.encode("utf-8")).hexdigest()[:28]
        n = ocorrencias.get(base, 0) + 1
        ocorrencias[base] = n
        chaves.append("%s-%d" % (base, n))
    return chaves


def aviso_devido(diff_dias, enviados):
    """Qual aviso mandar agora (ou None). Mesma escada do app."""
    if diff_dias == 3:
        chave = "d3"
    elif diff_dias == 2:
        chave = "d2"
    elif diff_dias == 1:
        chave = "d1"
    elif diff_dias == 0:
        chave = "hoje"
    elif diff_dias < 0:
        chave = "vencida"
    else:
        return None
    return None if enviados.get(chave) else chave


def formatar_valor(moeda, valor):
    try:
        return "%s %.2f" % (moeda, float(valor))
    except (TypeError, ValueError):
        return "%s %s" % (moeda, valor)


def texto_do_aviso(chave, nome, linha_valor, diff_dias):
    nome_seguro = "<b>" + html.escape(str(nome)) + "</b>"
    valor_seguro = html.escape(linha_valor)
    if chave == "d3":
        return "Em 3 dias vence: %s - %s" % (nome_seguro, valor_seguro)
    if chave == "d2":
        return "Em 2 dias vence: %s - %s" % (nome_seguro, valor_seguro)
    if chave == "d1":
        return "Amanha vence: %s - %s" % (nome_seguro, valor_seguro)
    if chave == "hoje":
        return "Vence HOJE: %s - %s" % (nome_seguro, valor_seguro)
    return "Conta VENCIDA ha %d dia(s): %s - %s" % (abs(diff_dias), nome_seguro, valor_seguro)


def conta_v2_para_bot(dados):
    """Conta V2 (usuarios/{uid}/contas) -> mesmo formato das contas legadas.
    Mantém nome/vencimento/valor/categoria iguais aos do legado, então as
    marcas de aviso já gravadas continuam valendo depois da ativação."""
    return {
        "nome": dados.get("nome"),
        "valor": (dados.get("valorCentavos") or 0) / 100,
        "vencimento": dados.get("vencimento"),
        "paga": dados.get("status") == "paga",
        "categoria": dados.get("categoriaNome"),
        "subcategoria": dados.get("subcategoriaNome"),
        "telegramAlertas": dados.get("avisosTelegram") or {},
    }


def conta_v2_visivel(dados):
    if not dados or dados.get("status") == "cancelada":
        return False
    return (dados.get("sincronizacao") or {}).get("presenteNoLegado") is not False


def contas_do_usuario(db, doc, dados):
    """Usuário ativado no V2 -> contas V2; senão, o array do documento legado."""
    estado = db.collection("migracaoV2").document(doc.id).get()
    if estado.exists and (estado.to_dict() or {}).get("fase") == "v2_ativo":
        return [conta_v2_para_bot(c.to_dict() or {}) for c in doc.reference.collection("contas").stream() if conta_v2_visivel(c.to_dict())]
    return dados.get("contas") or []


def planejar_avisos(dados_usuario, marcas, hoje):
    """Decide o que avisar para um usuario.

    marcas: {chave: {"d3": True, ...}} lidas de avisosTelegram.
    Retorna lista de (chave_conta, chave_aviso, texto, resumo_conta).
    """
    moeda = dados_usuario.get("moeda", "€")
    contas = dados_usuario.get("contas") or []
    if not isinstance(contas, list):
        return []
    planos = []
    for conta, chave_conta in zip(contas, chaves_das_contas(contas)):
        if not isinstance(conta, dict) or conta.get("paga"):
            continue
        try:
            vencimento = datetime.strptime(conta.get("vencimento") or "", "%Y-%m-%d").date()
        except ValueError:
            continue
        diff = (vencimento - hoje).days
        enviados = {}
        legado = conta.get("telegramAlertas")
        if isinstance(legado, dict):
            enviados.update({k: bool(v) for k, v in legado.items() if k in CHAVES_AVISO})
        for k, v in (marcas.get(chave_conta) or {}).items():
            if k in CHAVES_AVISO and v:
                enviados[k] = True
        chave_aviso = aviso_devido(diff, enviados)
        if not chave_aviso:
            continue
        texto = texto_do_aviso(chave_aviso, conta.get("nome", "Conta"), formatar_valor(moeda, conta.get("valor", 0)), diff)
        resumo = {"nome": conta.get("nome"), "vencimento": conta.get("vencimento"), "valor": conta.get("valor")}
        planos.append((chave_conta, chave_aviso, texto, resumo))
    return planos


# ---------------------------------------------------------------------------
# Integracoes (Firebase / Telegram)
# ---------------------------------------------------------------------------

def _api():
    return "https://api.telegram.org/bot" + os.environ["TELEGRAM_BOT_TOKEN"]


def inicializar_firebase():
    import firebase_admin
    from firebase_admin import credentials, firestore

    info = json.loads(os.environ["FIREBASE_SERVICE_ACCOUNT_JSON"])
    cred = credentials.Certificate(info)
    if not firebase_admin._apps:
        firebase_admin.initialize_app(cred)
    return firestore.client()


def enviar_mensagem(chat_id, texto, post=None):
    """Envia e devolve True so se o Telegram confirmou."""
    if post is None:
        import requests

        post = requests.post
    try:
        resposta = post(_api() + "/sendMessage", json={"chat_id": chat_id, "text": texto, "parse_mode": "HTML"}, timeout=15)
        if not resposta.ok:
            print("Falha ao enviar mensagem para " + str(chat_id) + ": " + resposta.text)
            return False
        return True
    except Exception as erro:
        print("Erro ao enviar mensagem para " + str(chat_id) + ": " + str(erro))
        return False


def carregar_offset(db):
    doc = db.collection("sistema").document("telegram_bot").get()
    if doc.exists:
        return doc.to_dict().get("offset", 0)
    return 0


def salvar_offset(db, novo_offset):
    db.collection("sistema").document("telegram_bot").set({"offset": novo_offset}, merge=True)


def processar_conexoes(db):
    """Le mensagens novas do bot e liga a conta de quem mandou /start <codigo>."""
    import requests
    from firebase_admin import firestore

    offset = carregar_offset(db)
    resposta = requests.get(_api() + "/getUpdates", params={"offset": offset, "timeout": 0}, timeout=20)
    resposta.raise_for_status()
    dados = resposta.json()

    if not dados.get("ok"):
        print("getUpdates falhou: " + str(dados))
        return

    maior_update_id = offset - 1

    for update in dados.get("result", []):
        update_id = update.get("update_id", 0)
        if update_id > maior_update_id:
            maior_update_id = update_id

        mensagem = update.get("message") or {}
        texto = (mensagem.get("text") or "").strip()
        chat = mensagem.get("chat") or {}
        chat_id = chat.get("id")

        if chat_id is None or not texto.startswith("/start"):
            continue

        # Aceita tanto "/start CODIGO" quanto "/startCODIGO" (sem espaco).
        resto = texto[len("/start"):].strip()
        if not resto:
            enviar_mensagem(
                chat_id,
                "Ola! Para ligar sua conta, toque no botao 'Acompanhar no Telegram' "
                "dentro do Meta Viva, na aba Contas.",
            )
            continue

        codigo = resto.split(maxsplit=1)[0].strip()
        consulta = db.collection("usuarios").where("telegramLinkCode", "==", codigo).limit(1).stream()
        usuario_encontrado = next(iter(consulta), None)

        if usuario_encontrado is None:
            enviar_mensagem(chat_id, "Codigo invalido ou expirado. Gere um novo codigo no Meta Viva e tente de novo.")
            continue

        # Atualiza SO estes campos (nao reescreve o documento).
        usuario_encontrado.reference.update(
            {
                "telegramChatId": chat_id,
                "telegramLinkCode": firestore.DELETE_FIELD,
                "telegramConectadoEm": datetime.utcnow().isoformat(),
            }
        )
        enviar_mensagem(
            chat_id,
            "Conta ligada com sucesso! A partir de agora voce recebe aqui os avisos "
            "de contas a vencer, vencendo hoje ou ja vencidas.",
        )

    if maior_update_id >= offset:
        salvar_offset(db, maior_update_id + 1)


def avisar_contas_a_vencer(db, enviar=enviar_mensagem, agora=None):
    """Nunca escreve no documento usuarios/{uid}: so em usuarios/{uid}/avisosTelegram."""
    for doc in db.collection("usuarios").stream():
        dados = doc.to_dict() or {}
        chat_id = dados.get("telegramChatId")
        if not chat_id:
            continue

        colecao_marcas = doc.reference.collection("avisosTelegram")
        marcas = {m.id: (m.to_dict() or {}) for m in colecao_marcas.stream()}
        hoje = hoje_no_fuso(fuso_do_usuario(dados.get("moeda", "€")), agora)
        planos = planejar_avisos({**dados, "contas": contas_do_usuario(db, doc, dados)}, marcas, hoje)
        if not planos:
            continue

        texto = "Meta Viva - avisos de contas:\n\n" + "\n".join(p[2] for p in planos)
        if not enviar(chat_id, texto):
            continue  # nada marcado: tenta de novo na proxima execucao

        momento = datetime.now(timezone.utc).isoformat()
        for chave_conta, chave_aviso, _texto, resumo in planos:
            colecao_marcas.document(chave_conta).set(
                {chave_aviso: True, "conta": resumo, "atualizadoEm": momento}, merge=True
            )


def main():
    db = inicializar_firebase()
    processar_conexoes(db)
    avisar_contas_a_vencer(db)


if __name__ == "__main__":
    main()
