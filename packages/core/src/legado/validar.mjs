// Validador da migração legado -> V2.
//
// Recalcula TUDO o que deveria existir a partir do documento legado e compara
// com os documentos V2 efetivamente lidos do banco. Não usa a saída do
// conversor: se o conversor, a gravação ou o banco errarem, a validação pega.
//
// Resultado por usuário:
//   "ok"             — tudo bate, apto para a troca de leitura para o V2;
//   "requer_revisao" — tudo bate, mas há conversões que precisam de olho
//                      humano (fração de centavo, data ilegível, moeda...);
//   "falha"          — qualquer divergência. Nunca corrigir mexendo no legado.

import { centavosDeLegado, somarCentavos } from "../dinheiro.mjs";
import { mesRefDeItemLegado } from "../datas.mjs";
import { somarCarteiras } from "../razao.mjs";
import { canonico, iguaisCanonicamente, idsParaLista } from "./chaves.mjs";
import { CAMPOS_LISTA_LEGADO, ehRegistroSaqueReservaLegado, ID_AJUSTE_MIGRACAO } from "./converter.mjs";

const COLECAO_POR_CAMPO = Object.freeze({
  entradas: "movimentos",
  saidas: "movimentos",
  reservaHistorico: "movimentos",
  contas: "contas",
  desafios: "desafios",
  categorias: "categorias",
});

const CAMPO_VALOR = Object.freeze({
  entradas: "valor",
  saidas: "valor",
  reservaHistorico: "valor",
  contas: "valor",
  desafios: "valorTotal",
  categorias: "piso",
});

function ativoNoLegado(dados) {
  return !(dados.sincronizacao && dados.sincronizacao.presenteNoLegado === false);
}

/**
 * @param {object} legado  dados de usuarios/{uid}
 * @param {object} v2      { movimentos:[{id,dados}], contas:[...], categorias:[...], desafios:[...],
 *                           config:{ perfil:dados|null, aparencia:dados|null, carteiras:dados|null } }
 * @param {{hash:(t:string)=>string}} opcoes
 */
export function validarUsuario(legado, v2, { hash }) {
  const L = legado || {};
  const divergencias = [];
  const revisao = [];
  const info = [];
  const contagens = {};
  const somas = {};
  const div = (codigo, detalhe = {}) => divergencias.push({ codigo, ...detalhe });

  function centavos(valor, onde, { zeroSeVazio = false } = {}) {
    if (zeroSeVazio && (valor === undefined || valor === null || valor === 0 || valor === false || valor === "")) return 0;
    const r = centavosDeLegado(valor);
    if (!r.ok) {
      div("valor_legado_invalido", { onde, valor: String(valor) });
      return null;
    }
    if (!r.exato) revisao.push({ codigo: "valor_com_fracao_de_centavo", onde, valorOriginal: valor, residuoCentavos: r.residuo });
    return r.centavos;
  }

  const docsMigrados = (colecao) =>
    (v2[colecao] || []).filter((d) => d.dados && d.dados.origem && d.dados.origem.tipo === "migracao_v1");

  // ---------- Listas: presença, conteúdo e valores item a item ----------
  const listas = {};
  for (const campo of CAMPOS_LISTA_LEGADO) {
    const bruto = L[campo];
    let lista = [];
    if (bruto !== undefined && bruto !== null) {
      if (Array.isArray(bruto)) lista = bruto;
      else div("campo_legado_nao_eh_lista", { campo });
    }
    listas[campo] = lista;
    const idsEsperados = idsParaLista(campo, lista, hash);
    const docsCampo = docsMigrados(COLECAO_POR_CAMPO[campo]).filter(
      (d) => d.dados.origem.campo === campo && ativoNoLegado(d.dados),
    );
    const porId = new Map(docsCampo.map((d) => [d.id, d.dados]));
    const esperados = new Set(idsEsperados);

    let somaLegado = 0;
    let somaV2 = 0;
    idsEsperados.forEach((id, indice) => {
      const item = lista[indice];
      const onde = `${campo}[${indice}]`;
      const dados = porId.get(id);
      const c = item && typeof item === "object"
        ? centavos(item[CAMPO_VALOR[campo]], onde, { zeroSeVazio: campo === "categorias" })
        : null;
      if (c !== null) somaLegado += c;
      if (!dados) {
        div("documento_ausente_no_v2", { campo, indice, id });
        return;
      }
      if (!iguaisCanonicamente(dados.legado, item)) div("copia_do_item_legado_diferente", { campo, indice, id });
      if (c === null) return;
      const esperado = valoresEsperados(campo, item, c);
      for (const [chave, valorEsperado] of Object.entries(esperado)) {
        if (canonico(dados[chave]) !== canonico(valorEsperado)) {
          div("valor_diferente", { campo, indice, id, chave, esperado: valorEsperado, encontrado: dados[chave] ?? null });
        }
      }
    });
    for (const d of docsCampo) {
      if (!esperados.has(d.id)) div("documento_a_mais_no_v2", { campo, id: d.id });
      const v = campo === "desafios" ? d.dados.valorTotalCentavos
        : campo === "categorias" ? d.dados.limiteCentavos
        : campo === "reservaHistorico" ? (d.dados.efeitos && d.dados.efeitos.reserva)
        : d.dados.valorCentavos;
      if (Number.isSafeInteger(v)) somaV2 += v;
    }
    contagens[campo] = { legado: lista.length, v2: docsCampo.length };
    somas[campo] = { legadoCentavos: somaLegado, v2Centavos: somaV2 };
    if (lista.length !== docsCampo.length) div("contagem_diferente", { campo, legado: lista.length, v2: docsCampo.length });
    if (somaLegado !== somaV2) div("soma_diferente", { campo, legadoCentavos: somaLegado, v2Centavos: somaV2 });
  }

  // ---------- Totais por mês (o que o app mostra na Home e nos relatórios) ----------
  for (const campo of ["entradas", "saidas"]) {
    const legadoPorMes = {};
    for (const item of listas[campo]) {
      if (!item || typeof item !== "object") continue;
      const r = centavosDeLegado(item.valor);
      if (!r.ok) continue;
      const mes = mesRefDeItemLegado(item) || "sem_mes";
      legadoPorMes[mes] = (legadoPorMes[mes] || 0) + r.centavos;
    }
    const v2PorMes = {};
    for (const d of docsMigrados("movimentos")) {
      if (d.dados.origem.campo !== campo || !ativoNoLegado(d.dados)) continue;
      const mes = d.dados.mesRef || "sem_mes";
      v2PorMes[mes] = (v2PorMes[mes] || 0) + (d.dados.valorCentavos || 0);
    }
    if (canonico(legadoPorMes) !== canonico(v2PorMes)) {
      div("totais_mensais_diferentes", { campo, legado: legadoPorMes, v2: v2PorMes });
    }
  }

  // ---------- Carteiras: saldo, reserva e dívida ----------
  const legadoCarteiras = {
    saldo: centavos(L.saldo, "saldo", { zeroSeVazio: true }),
    reserva: centavos(L.reserva, "reserva", { zeroSeVazio: true }),
    divida: centavos(L.divida, "divida", { zeroSeVazio: true }),
  };
  const movimentos = (v2.movimentos || []).map((d) => d.dados);
  let v2Carteiras = null;
  try {
    v2Carteiras = somarCarteiras(movimentos);
  } catch (e) {
    div("efeitos_invalidos_no_v2", { mensagem: e.message });
  }
  if (!(v2.movimentos || []).some((d) => d.id === ID_AJUSTE_MIGRACAO)) div("ajuste_de_migracao_ausente");
  if (v2Carteiras) {
    for (const carteira of ["saldo", "reserva", "divida"]) {
      if (legadoCarteiras[carteira] !== null && legadoCarteiras[carteira] !== v2Carteiras[carteira]) {
        div("carteira_diferente", { carteira, legadoCentavos: legadoCarteiras[carteira], v2Centavos: v2Carteiras[carteira] });
      }
    }
  }
  const cache = v2.config && v2.config.carteiras;
  if (!cache) div("cache_de_carteiras_ausente");
  else if (
    cache.saldoCentavos !== legadoCarteiras.saldo ||
    cache.reservaCentavos !== legadoCarteiras.reserva ||
    cache.dividaCentavos !== legadoCarteiras.divida
  ) {
    div("cache_de_carteiras_diferente", { cache: { s: cache.saldoCentavos, r: cache.reservaCentavos, d: cache.dividaCentavos } });
  }
  const ajuste = (v2.movimentos || []).find((d) => d.id === ID_AJUSTE_MIGRACAO);
  if (ajuste && ajuste.dados.efeitos) {
    for (const [carteira, v] of Object.entries(ajuste.dados.efeitos)) {
      if (v !== 0) info.push({ codigo: "carteira_nao_explicada_pelo_historico", carteira, centavos: v });
    }
  }

  // ---------- Perfil e configurações ----------
  const perfil = v2.config && v2.config.perfil;
  if (!perfil) {
    div("perfil_ausente");
  } else {
    const s10 = L.sistema10 && typeof L.sistema10 === "object" ? L.sistema10 : {};
    const esperado = {
      rendaBaseCentavos: centavos(L.rendaBase, "rendaBase", { zeroSeVazio: true }),
      metaMensalCentavos: centavos(L.meta, "meta", { zeroSeVazio: true }),
      perfilFinanceiro: L.perfil ?? null,
      moedaSimbolo: L.moeda || "€",
      nome: L.nome ?? null,
      email: L.email ?? null,
      sistema10: {
        ativo: s10.ativo === true,
        pendenteEntradasCentavos: centavos(s10.pendenteEntradas, "sistema10.pendenteEntradas", { zeroSeVazio: true }),
        pendenteSaidasCentavos: centavos(s10.pendenteSaidas, "sistema10.pendenteSaidas", { zeroSeVazio: true }),
      },
    };
    for (const [chave, v] of Object.entries(esperado)) {
      if (canonico(perfil[chave]) !== canonico(v)) div("perfil_diferente", { chave, esperado: v, encontrado: perfil[chave] ?? null });
    }
  }
  const aparencia = v2.config && v2.config.aparencia;
  if (!aparencia) div("aparencia_ausente");
  else if (aparencia.tema !== (L.tema ?? null) || aparencia.fotoDataUrl !== (L.foto ?? null) || aparencia.fundoDataUrl !== (L.fundoPersonalizado ?? null)) {
    div("aparencia_diferente");
  }

  const status = divergencias.length ? "falha" : revisao.length ? "requer_revisao" : "ok";
  return {
    status,
    contagens,
    somas,
    carteiras: { legado: legadoCarteiras, v2: v2Carteiras },
    divergencias,
    revisao,
    info,
  };
}

function valoresEsperados(campo, item, c) {
  switch (campo) {
    case "entradas":
      return { tipo: "entrada", valorCentavos: c, efeitos: { saldo: c }, mesRef: mesRefDeItemLegado(item) };
    case "saidas":
      return {
        tipo: "saida",
        valorCentavos: c,
        efeitos: ehRegistroSaqueReservaLegado(item) ? {} : { saldo: -c },
        mesRef: mesRefDeItemLegado(item),
      };
    case "reservaHistorico":
      return { tipo: "reserva_movimento_legado", valorCentavos: Math.abs(c), efeitos: { reserva: c } };
    case "contas":
      return { valorCentavos: c, status: item.paga === true ? "paga" : "pendente" };
    case "desafios":
      return { valorTotalCentavos: c, partes: Number.isInteger(item.partes) ? item.partes : null, parcelasPagas: Number.isInteger(item.parcelasPagas) ? item.parcelasPagas : null };
    case "categorias":
      return { limiteCentavos: c, nome: item.nome ?? null };
    default:
      return {};
  }
}

/** Soma simples usada nos relatórios (exposta para os testes). */
export function somaCentavosDeLegado(lista, campoValor = "valor") {
  return somarCentavos(
    lista.map((i) => centavosDeLegado(i && i[campoValor])).filter((r) => r.ok).map((r) => r.centavos),
  );
}
