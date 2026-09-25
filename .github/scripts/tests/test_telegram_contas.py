"""Testes do bot do Telegram (sem Firebase e sem Telegram de verdade).

Rodar:  python -m unittest discover -s .github/scripts/tests -v
(requer o pacote tzdata no Windows: pip install tzdata)
"""

import copy
import os
import sys
import unittest
from datetime import date, datetime, timezone

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import telegram_contas as tg  # noqa: E402


class DocFalso:
    def __init__(self, banco, caminho):
        self.banco = banco
        self.caminho = caminho
        self.id = caminho.split("/")[-1]
        self.reference = self

    @property
    def exists(self):
        return self.caminho in self.banco.docs

    def get(self):
        return self

    def to_dict(self):
        return copy.deepcopy(self.banco.docs.get(self.caminho))

    def collection(self, nome):
        return ColecaoFalsa(self.banco, self.caminho + "/" + nome)

    def set(self, dados, merge=False):
        self.banco.escritas.append(("set", self.caminho, dados))
        atual = self.banco.docs.get(self.caminho, {}) if merge else {}
        atual = dict(atual)
        atual.update(dados)
        self.banco.docs[self.caminho] = atual

    def update(self, dados):
        self.banco.escritas.append(("update", self.caminho, dados))


class ColecaoFalsa:
    def __init__(self, banco, caminho):
        self.banco = banco
        self.caminho = caminho

    def stream(self):
        prefixo = self.caminho + "/"
        for c in sorted(self.banco.docs):
            if c.startswith(prefixo) and "/" not in c[len(prefixo):]:
                yield DocFalso(self.banco, c)

    def document(self, doc_id):
        return DocFalso(self.banco, self.caminho + "/" + doc_id)


class BancoFalso:
    def __init__(self, docs):
        self.docs = copy.deepcopy(docs)
        self.escritas = []

    def collection(self, nome):
        return ColecaoFalsa(self, nome)


def usuario(contas, moeda="€"):
    return {"nome": "Ana", "moeda": moeda, "telegramChatId": 111, "contas": contas}


AGORA = datetime(2026, 9, 24, 10, 0, tzinfo=timezone.utc)


class TestRegras(unittest.TestCase):
    def test_escada_de_avisos(self):
        self.assertEqual(tg.aviso_devido(3, {}), "d3")
        self.assertIsNone(tg.aviso_devido(3, {"d3": True}))
        self.assertEqual(tg.aviso_devido(0, {}), "hoje")
        self.assertEqual(tg.aviso_devido(-5, {}), "vencida")
        self.assertIsNone(tg.aviso_devido(10, {}))

    def test_html_escapado(self):
        t = tg.texto_do_aviso("hoje", "Luz <EDP> & Cia", "€ 10.00", 0)
        self.assertIn("Luz &lt;EDP&gt; &amp; Cia", t)
        self.assertNotIn("<EDP>", t)

    def test_fuso_do_usuario(self):
        # 01:00 UTC do dia 24 ainda e dia 23 em Sao Paulo
        madrugada = datetime(2026, 9, 24, 1, 0, tzinfo=timezone.utc)
        self.assertEqual(tg.hoje_no_fuso("America/Sao_Paulo", madrugada), date(2026, 9, 23))
        self.assertEqual(tg.hoje_no_fuso("Europe/Lisbon", madrugada), date(2026, 9, 24))

    def test_chaves_estaveis_e_distintas_para_contas_iguais(self):
        c = {"nome": "Luz", "vencimento": "2026-09-27", "valor": 30}
        k1 = tg.chaves_das_contas([c, dict(c)])
        k2 = tg.chaves_das_contas([c, dict(c)])
        self.assertEqual(k1, k2)
        self.assertNotEqual(k1[0], k1[1])

    def test_marcas_antigas_dentro_da_conta_sao_respeitadas(self):
        conta = {"nome": "Luz", "vencimento": "2026-09-27", "valor": 30, "telegramAlertas": {"d3": True}}
        self.assertEqual(tg.planejar_avisos(usuario([conta]), {}, date(2026, 9, 24)), [])


class TestExecucao(unittest.TestCase):
    def test_nao_escreve_no_documento_do_usuario_e_marca_na_subcolecao(self):
        contas = [
            {"nome": "Luz", "vencimento": "2026-09-27", "valor": 30},
            {"nome": "Agua", "vencimento": "2026-09-20", "valor": 12.5},
            {"nome": "Paga", "vencimento": "2026-09-24", "valor": 1, "paga": True},
        ]
        banco = BancoFalso({"usuarios/ana": usuario(contas)})
        original = copy.deepcopy(banco.docs["usuarios/ana"])
        enviados = []
        tg.avisar_contas_a_vencer(banco, enviar=lambda chat, texto: enviados.append(texto) or True, agora=AGORA)

        self.assertEqual(banco.docs["usuarios/ana"], original, "documento do usuario intocado")
        self.assertFalse(any(c == "usuarios/ana" for _op, c, _d in banco.escritas))
        self.assertEqual(len(enviados), 1)
        self.assertIn("Em 3 dias vence", enviados[0])
        self.assertIn("VENCIDA", enviados[0])
        self.assertNotIn("Paga", enviados[0])
        marcas = [c for c in banco.docs if c.startswith("usuarios/ana/avisosTelegram/")]
        self.assertEqual(len(marcas), 2)

        # segunda execucao no mesmo dia: nada novo
        enviados.clear()
        tg.avisar_contas_a_vencer(banco, enviar=lambda chat, texto: enviados.append(texto) or True, agora=AGORA)
        self.assertEqual(enviados, [])

    def test_falha_no_envio_nao_marca_como_enviado(self):
        banco = BancoFalso({"usuarios/ana": usuario([{"nome": "Luz", "vencimento": "2026-09-24", "valor": 30}])})
        tg.avisar_contas_a_vencer(banco, enviar=lambda chat, texto: False, agora=AGORA)
        self.assertEqual([c for c in banco.docs if "avisosTelegram" in c], [])
        tentativas = []
        tg.avisar_contas_a_vencer(banco, enviar=lambda chat, texto: tentativas.append(texto) or True, agora=AGORA)
        self.assertEqual(len(tentativas), 1, "tenta de novo na proxima execucao")

    def test_usuario_sem_telegram_ou_com_contas_invalidas(self):
        banco = BancoFalso({
            "usuarios/sem": {"contas": [{"nome": "X", "vencimento": "2026-09-24", "valor": 1}]},
            "usuarios/ruim": {"telegramChatId": 5, "contas": "nao e lista"},
            "usuarios/data": {"telegramChatId": 6, "contas": [{"nome": "X", "vencimento": "24/09/2026", "valor": 1}]},
        })
        enviados = []
        tg.avisar_contas_a_vencer(banco, enviar=lambda chat, texto: enviados.append(texto) or True, agora=AGORA)
        self.assertEqual(enviados, [])
        self.assertEqual(banco.escritas, [])

    def test_usuario_v2_ativo_usa_contas_v2(self):
        # legado congelado: conta que já foi paga no V2 continua "pendente" lá
        legado = usuario([{"nome": "Luz", "vencimento": "2026-09-24", "valor": 30}])
        banco = BancoFalso({
            "usuarios/ana": legado,
            "migracaoV2/ana": {"fase": "v2_ativo"},
            "usuarios/ana/contas/c1": {"nome": "Luz", "valorCentavos": 3000, "vencimento": "2026-09-24", "status": "paga"},
            "usuarios/ana/contas/c2": {"nome": "Água", "valorCentavos": 1250, "vencimento": "2026-09-27", "status": "pendente"},
            "usuarios/ana/contas/c3": {"nome": "Gás", "valorCentavos": 900, "vencimento": "2026-09-24", "status": "cancelada"},
        })
        enviados = []
        tg.avisar_contas_a_vencer(banco, enviar=lambda chat, texto: enviados.append(texto) or True, agora=AGORA)
        self.assertEqual(len(enviados), 1)
        self.assertIn("Água", enviados[0])
        self.assertNotIn("Luz", enviados[0])
        self.assertNotIn("Gás", enviados[0])
        self.assertEqual(banco.docs["usuarios/ana"], legado, "documento legado intocado")

    def test_envio_real_so_confirma_com_resposta_ok(self):
        os.environ["TELEGRAM_BOT_TOKEN"] = "teste"

        class Resp:
            def __init__(self, ok):
                self.ok = ok
                self.text = "erro"

        self.assertTrue(tg.enviar_mensagem(1, "oi", post=lambda *a, **k: Resp(True)))
        self.assertFalse(tg.enviar_mensagem(1, "oi", post=lambda *a, **k: Resp(False)))

        def explode(*a, **k):
            raise OSError("rede")

        self.assertFalse(tg.enviar_mensagem(1, "oi", post=explode))


if __name__ == "__main__":
    unittest.main()
