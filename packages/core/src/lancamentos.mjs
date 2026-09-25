// Lançamentos V2 no site/app: criar movimentos e montar, a partir da razão,
// a mesma "visão" que as telas antigas usam (saldo, reserva, dívida e as
// listas entradas / saidas / reservaHistorico).
//
// Assim o site troca a FONTE dos dados (documento legado -> movimentos V2)
// sem reescrever cards, relatórios, categorias e diagnóstico.

import { centavosDeLegado, codigoMoedaDeSimbolo } from "./dinheiro.mjs";
import { dataISONoFuso, fusoPadraoParaMoeda } from "./datas.mjs";
import { VERSAO_SCHEMA } from "./esquema.mjs";
import { efeitosPara, movimentoConta, somarCarteiras } from "./razao.mjs";

/** Valor digitado no app antigo (Number em unidades) -> centavos inteiros. */
export function centavosDoValorDigitado(valor) {
  const r = centavosDeLegado(valor);
  return r.ok ? r.centavos : null;
}

/** Moeda ISO e fuso do usuário a partir do símbolo guardado no perfil legado. */
export function moedaEFusoDoSimbolo(simbolo) {
  const moeda = codigoMoedaDeSimbolo(simbolo || "€") || "EUR";
  return { moeda, fuso: fusoPadraoParaMoeda(moeda) };
}

/**
 * Dados de um movimento criado pelo site/app (sem criadoEm: quem grava põe
 * serverTimestamp()). Formato validado por firebase/firestore.rules
 * (movimentoNovoValido).
 */
export function novoMovimentoApp({
  tipo,
  valorCentavos,
  moedaSimbolo,
  agora = new Date(),
  contraparte = null,
  descricao = null,
  categoriaNome = null,
  subcategoriaNome = null,
  natureza = null,
  contaId = null,
  origem = "app_web",
}) {
  const { moeda, fuso } = moedaEFusoDoSimbolo(moedaSimbolo);
  const dataLocal = dataISONoFuso(agora, fuso);
  return {
    versaoSchema: VERSAO_SCHEMA,
    tipo,
    valorCentavos,
    moeda,
    efeitos: efeitosPara(tipo, valorCentavos),
    dataLocal,
    mesRef: dataLocal.slice(0, 7),
    ocorridoEm: agora,
    ocorridoEmPrecisao: "segundo",
    contraparte,
    descricao,
    categoriaId: null,
    subcategoriaId: null,
    categoriaNome,
    subcategoriaNome,
    natureza,
    ...(contaId ? { contaId } : {}),
    anulado: false,
    origem: { tipo: origem },
  };
}

function paraDate(v) {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v.toDate === "function") return v.toDate();
  if (typeof v.seconds === "number") return new Date(v.seconds * 1000);
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Campos de data no formato que as telas antigas esperam. */
function datasNoFormatoAntigo(dados) {
  const quando = paraDate(dados.ocorridoEm) || paraDate(dados.criadoEm) || new Date(0);
  const [ano, mes, dia] = (dados.dataLocal || quando.toISOString().slice(0, 10)).split("-").map(Number);
  return {
    data: String(dia).padStart(2, "0") + "/" + String(mes).padStart(2, "0") + "/" + ano,
    hora: quando.toLocaleTimeString("pt-PT"),
    mes,
    ano,
    _ordem: quando.getTime(),
  };
}

function ordenar(lista) {
  return lista.sort((a, b) => a._ordem - b._ordem).map(({ _ordem, ...item }) => item);
}

/**
 * Visão "antiga" montada a partir dos movimentos V2.
 * @param {{id:string, dados:object}[]} movimentos
 * @returns {{saldo:number, reserva:number, divida:number, saldoCentavos:number,
 *   reservaCentavos:number, dividaCentavos:number, entradas:object[],
 *   saidas:object[], reservaHistorico:object[]}}
 */
export function visaoLegadaDosMovimentos(movimentos) {
  const validos = movimentos.map((m) => m.dados).filter(movimentoConta);
  const carteiras = somarCarteiras(validos);
  const entradas = [];
  const saidas = [];
  const reservaHistorico = [];

  for (const d of validos) {
    const v = d.valorCentavos / 100;
    const migrado = d.origem && d.origem.tipo === "migracao_v1" && d.legado;
    // Itens migrados: a cópia exata do legado (paridade total com o app antigo).
    const ordemMigrado = migrado ? { _ordem: (paraDate(d.ocorridoEm) || new Date(0)).getTime() } : null;

    switch (d.tipo) {
      case "entrada":
        entradas.push(migrado ? { ...d.legado, ...ordemMigrado } : { cliente: d.contraparte || "", valor: v, ...datasNoFormatoAntigo(d) });
        break;
      case "saida":
      case "conta_paga":
        saidas.push(migrado ? { ...d.legado, ...ordemMigrado } : {
          categoria: d.categoriaNome || "", subcategoria: d.subcategoriaNome || "", valor: v, ...datasNoFormatoAntigo(d),
        });
        break;
      case "reserva_movimento_legado":
        reservaHistorico.push({ ...d.legado, ...ordemMigrado });
        break;
      case "reserva_deposito":
      case "desafio_parcela":
      case "emprestimo_pagamento":
        reservaHistorico.push({ valor: v, ...datasNoFormatoAntigo(d) });
        break;
      case "emprestimo_interno":
        reservaHistorico.push({ valor: -v, ...datasNoFormatoAntigo(d) });
        break;
      case "reserva_saque": {
        // Como no app antigo: o saque aparece na reserva (negativo) E como
        // saída da categoria "Reserva" nos relatórios.
        const datas = datasNoFormatoAntigo(d);
        reservaHistorico.push({ valor: -v, ...datas });
        saidas.push({ categoria: d.categoriaNome || "Reserva", subcategoria: d.subcategoriaNome || "Saque", valor: v, ...datas });
        break;
      }
      default:
        // ajuste_migracao / ajuste_saldo_*: só mexem nas carteiras.
        break;
    }
  }

  return {
    saldoCentavos: carteiras.saldo,
    reservaCentavos: carteiras.reserva,
    dividaCentavos: carteiras.divida,
    saldo: carteiras.saldo / 100,
    reserva: carteiras.reserva / 100,
    divida: carteiras.divida / 100,
    entradas: ordenar(entradas),
    saidas: ordenar(saidas),
    reservaHistorico: ordenar(reservaHistorico),
  };
}
