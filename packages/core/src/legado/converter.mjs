// Conversor LEGADO (usuarios/{uid}, documento monolítico) -> V2 (subcoleções).
//
// Princípios:
//  - Função PURA: recebe os dados legados e devolve a lista de documentos V2
//    a gravar. Nunca recebe acesso ao banco, então não tem como alterar o legado.
//  - Não normaliza nem "corrige" nada: cada documento V2 carrega o item legado
//    original em `legado`, e toda conversão com perda possível (centavos,
//    datas, moeda) é registrada como aviso.
//  - Saldo, reserva e dívida legados são preservados EXATAMENTE: como o
//    legado não registrava todos os movimentos (ajustes manuais, empréstimos,
//    transferências para a reserva), a diferença entre o valor legado e a
//    soma do histórico entra num movimento "ajuste_migracao" (saldo de
//    abertura), com o valor explicitado no relatório.

import { centavosDeLegado, codigoMoedaDeSimbolo, somarCentavos } from "../dinheiro.mjs";
import { dataISODeTextoLegado, dataISONoFuso, ehDataISO, fusoPadraoParaMoeda, instanteDeDataHoraLocal, mesRefDeItemLegado } from "../datas.mjs";
import { caminhos, VERSAO_SCHEMA } from "../esquema.mjs";
import { ehPerfilValido } from "../perfil.mjs";
import { idsParaLista, idSubcategoria } from "./chaves.mjs";

export const CAMPOS_LISTA_LEGADO = Object.freeze(["entradas", "saidas", "reservaHistorico", "contas", "desafios", "categorias"]);

export const ID_AJUSTE_MIGRACAO = "v1-ajuste-migracao";

/** Saída legada que representa um saque da reserva (sacarDaReserva). */
export function ehRegistroSaqueReservaLegado(item) {
  return item && item.categoria === "Reserva" && typeof item.subcategoria === "string" && item.subcategoria.startsWith("Saque");
}

class Coletor {
  constructor() {
    this.erros = []; // impedem a migração do usuário (falha)
    this.revisao = []; // exigem revisão humana (requer_revisao)
    this.info = []; // apenas informativos
  }
  erro(codigo, detalhe) { this.erros.push({ codigo, ...detalhe }); }
  paraRevisao(codigo, detalhe) { this.revisao.push({ codigo, ...detalhe }); }
  informar(codigo, detalhe) { this.info.push({ codigo, ...detalhe }); }
}

/** Converte um valor legado em centavos registrando qualquer perda. */
function converterValor(valor, onde, col) {
  const r = centavosDeLegado(valor);
  if (!r.ok) {
    col.erro(r.motivo, { onde, valor: String(valor) });
    return null;
  }
  if (!r.exato) {
    col.paraRevisao("valor_com_fracao_de_centavo", { onde, valorOriginal: valor, centavos: r.centavos, residuoCentavos: r.residuo });
  }
  return r.centavos;
}

/** Valor legado opcional com o mesmo default do app (`dados.x || 0`). */
function valorOuZero(valor, onde, col) {
  if (valor === undefined || valor === null || valor === 0 || valor === false || valor === "") return 0;
  return converterValor(valor, onde, col);
}

function listaLegada(dados, campo, col) {
  const v = dados[campo];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) {
    col.erro("campo_nao_eh_lista", { onde: campo, tipo: typeof v });
    return [];
  }
  v.forEach((item, indice) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      col.erro("item_nao_eh_objeto", { onde: `${campo}[${indice}]` });
    }
  });
  return v;
}

function datasDoItem(item, onde, fuso, col) {
  const dataLocal = dataISODeTextoLegado(item.data);
  const mesRef = mesRefDeItemLegado(item);
  let ocorridoEm = null;
  let precisao = "desconhecida";
  if (dataLocal) {
    ocorridoEm = instanteDeDataHoraLocal(dataLocal, item.hora || "00:00:00", fuso);
    precisao = item.hora && ocorridoEm ? "segundo_fuso_estimado" : "dia";
    if (!ocorridoEm) ocorridoEm = instanteDeDataHoraLocal(dataLocal, "12:00:00", fuso);
  }
  if (!dataLocal) col.paraRevisao("data_ilegivel", { onde, data: item.data ?? null });
  if (!mesRef) col.paraRevisao("mes_referencia_ilegivel", { onde });
  if (dataLocal && mesRef && dataLocal.slice(0, 7) !== mesRef) {
    col.paraRevisao("mes_diferente_da_data", { onde, dataLocal, mesRef });
  }
  return { dataLocal, mesRef, ocorridoEm, ocorridoEmPrecisao: precisao };
}

/**
 * @param {object} dadosLegado  conteúdo de usuarios/{uid} (não é alterado)
 * @param {object} opcoes
 * @param {string} opcoes.uid
 * @param {(texto:string)=>string} opcoes.hash  sha256 hex
 * @param {Date} opcoes.agora
 * @param {string} opcoes.execucaoId
 * @returns {{documentos:{caminho:string,dados:object}[], erros:object[], revisao:object[], info:object[], resumo:object}}
 */
export function converterLegado(dadosLegado, { uid, hash, agora, execucaoId }) {
  if (!uid || typeof hash !== "function" || !(agora instanceof Date) || !execucaoId) {
    throw new TypeError("converterLegado: uid, hash, agora e execucaoId são obrigatórios");
  }
  const dados = dadosLegado || {};
  const col = new Coletor();
  const documentos = [];

  const moedaSimbolo = dados.moeda || "€";
  const moeda = codigoMoedaDeSimbolo(moedaSimbolo);
  if (!moeda) col.paraRevisao("moeda_desconhecida", { moedaSimbolo });
  const moedaCodigo = moeda || "XXX";
  const fuso = fusoPadraoParaMoeda(moedaCodigo);

  const origemBase = (campo, indice, chave) => ({
    tipo: "migracao_v1",
    campo,
    indice,
    chave,
    execucaoId,
    migradoEm: agora,
  });
  const sincronizacao = { presenteNoLegado: true, verificadoEm: agora };

  // ---------- Listas legadas ----------
  const listas = {};
  const ids = {};
  for (const campo of CAMPOS_LISTA_LEGADO) {
    listas[campo] = listaLegada(dados, campo, col);
    ids[campo] = idsParaLista(campo, listas[campo], hash);
  }

  // ---------- Categorias ----------
  const categoriaPorNome = new Map();
  listas.categorias.forEach((cat, indice) => {
    if (!cat || typeof cat !== "object") return;
    const onde = `categorias[${indice}]`;
    const id = ids.categorias[indice];
    const limiteCentavos = valorOuZero(cat.piso, onde + ".piso", col);
    const ocorrenciasSub = new Map();
    const subs = Array.isArray(cat.subcategorias) ? cat.subcategorias : [];
    if (cat.subcategorias !== undefined && !Array.isArray(cat.subcategorias)) {
      col.erro("campo_nao_eh_lista", { onde: onde + ".subcategorias" });
    }
    const subcategorias = subs.map((s) => {
      const nome = s && typeof s === "object" ? s.nome : s;
      const n = (ocorrenciasSub.get(nome) || 0) + 1;
      ocorrenciasSub.set(nome, n);
      return { id: idSubcategoria(cat.nome, nome, n, hash), nome: nome ?? null };
    });
    if (!categoriaPorNome.has(cat.nome)) categoriaPorNome.set(cat.nome, { id, subcategorias });
    else col.informar("categoria_com_nome_repetido", { onde, nome: cat.nome });
    documentos.push({
      caminho: caminhos.categoria(uid, id),
      dados: {
        versaoSchema: VERSAO_SCHEMA,
        nome: cat.nome ?? null,
        ordem: indice,
        limiteCentavos,
        subcategorias,
        arquivada: false,
        origem: origemBase("categorias", indice, id),
        sincronizacao,
        legado: cat,
      },
    });
  });

  function referenciaCategoria(nomeCat, nomeSub, onde) {
    const cat = categoriaPorNome.get(nomeCat);
    if (!cat) {
      if (nomeCat !== undefined) col.informar("categoria_nao_existe_mais", { onde, categoria: nomeCat });
      return { categoriaId: null, subcategoriaId: null };
    }
    const sub = cat.subcategorias.find((s) => s.nome === nomeSub);
    return { categoriaId: cat.id, subcategoriaId: sub ? sub.id : null };
  }

  // ---------- Movimentos ----------
  const efeitosHistorico = { saldo: [], reserva: [], divida: [] };

  function novoMovimento(campo, indice, item, extra) {
    const id = ids[campo][indice];
    const onde = `${campo}[${indice}]`;
    const datas = datasDoItem(item, onde, fuso, col);
    for (const [carteira, v] of Object.entries(extra.efeitos)) efeitosHistorico[carteira].push(v);
    documentos.push({
      caminho: caminhos.movimento(uid, id),
      dados: {
        versaoSchema: VERSAO_SCHEMA,
        moeda: moedaCodigo,
        ...datas,
        contraparte: null,
        descricao: null,
        categoriaId: null,
        subcategoriaId: null,
        categoriaNome: null,
        subcategoriaNome: null,
        contaId: null,
        desafioId: null,
        natureza: null,
        anulado: false,
        criadoEm: agora,
        ...extra,
        origem: origemBase(campo, indice, id),
        sincronizacao,
        legado: item,
      },
    });
  }

  listas.entradas.forEach((item, indice) => {
    if (!item || typeof item !== "object") return;
    const c = converterValor(item.valor, `entradas[${indice}].valor`, col);
    if (c === null) return;
    if (c <= 0) col.paraRevisao("valor_nao_positivo", { onde: `entradas[${indice}]`, centavos: c });
    novoMovimento("entradas", indice, item, {
      tipo: "entrada",
      valorCentavos: c,
      efeitos: { saldo: c },
      contraparte: item.cliente ?? null,
    });
  });

  listas.saidas.forEach((item, indice) => {
    if (!item || typeof item !== "object") return;
    const onde = `saidas[${indice}]`;
    const c = converterValor(item.valor, onde + ".valor", col);
    if (c === null) return;
    if (c <= 0) col.paraRevisao("valor_nao_positivo", { onde, centavos: c });
    const saque = ehRegistroSaqueReservaLegado(item);
    novoMovimento("saidas", indice, item, {
      tipo: "saida",
      valorCentavos: c,
      // O saque da reserva no legado NÃO tirava do saldo; o efeito na reserva
      // já está em reservaHistorico. Aqui ele fica só como registro, para os
      // relatórios continuarem iguais aos do app atual.
      efeitos: saque ? {} : { saldo: -c },
      natureza: saque ? "registro_saque_reserva_legado" : null,
      categoriaNome: item.categoria ?? null,
      subcategoriaNome: item.subcategoria ?? null,
      ...referenciaCategoria(item.categoria, item.subcategoria, onde),
    });
  });

  listas.reservaHistorico.forEach((item, indice) => {
    if (!item || typeof item !== "object") return;
    const c = converterValor(item.valor, `reservaHistorico[${indice}].valor`, col);
    if (c === null) return;
    novoMovimento("reservaHistorico", indice, item, {
      tipo: "reserva_movimento_legado",
      valorCentavos: Math.abs(c),
      efeitos: { reserva: c },
      natureza: c >= 0 ? "entrada_na_reserva" : "saida_da_reserva",
    });
  });

  // ---------- Carteiras (saldo de abertura) ----------
  const legadoCarteiras = {
    saldo: valorOuZero(dados.saldo, "saldo", col),
    reserva: valorOuZero(dados.reserva, "reserva", col),
    divida: valorOuZero(dados.divida, "divida", col),
  };
  const somaHistorico = {
    saldo: somarCentavos(efeitosHistorico.saldo),
    reserva: somarCentavos(efeitosHistorico.reserva),
    divida: somarCentavos(efeitosHistorico.divida),
  };
  const ajuste = {};
  for (const carteira of ["saldo", "reserva", "divida"]) {
    if (legadoCarteiras[carteira] === null) continue;
    ajuste[carteira] = legadoCarteiras[carteira] - somaHistorico[carteira];
  }
  const dataMigracao = dataISONoFuso(agora, fuso);
  documentos.push({
    caminho: caminhos.movimento(uid, ID_AJUSTE_MIGRACAO),
    dados: {
      versaoSchema: VERSAO_SCHEMA,
      tipo: "ajuste_migracao",
      natureza: "saldo_de_abertura",
      descricao: "Diferença entre os valores do app antigo e o histórico registrado",
      valorCentavos: 0,
      moeda: moedaCodigo,
      efeitos: ajuste,
      dataLocal: dataMigracao,
      mesRef: dataMigracao.slice(0, 7),
      ocorridoEm: agora,
      ocorridoEmPrecisao: "execucao_migracao",
      anulado: false,
      criadoEm: agora,
      origem: { tipo: "migracao_v1", campo: "carteiras", indice: null, chave: ID_AJUSTE_MIGRACAO, execucaoId, migradoEm: agora },
      sincronizacao,
      legado: { saldo: dados.saldo ?? null, reserva: dados.reserva ?? null, divida: dados.divida ?? null },
    },
  });
  for (const [carteira, v] of Object.entries(ajuste)) {
    if (v !== 0) col.informar("carteira_nao_explicada_pelo_historico", { carteira, centavos: v });
  }

  // ---------- Contas ----------
  listas.contas.forEach((conta, indice) => {
    if (!conta || typeof conta !== "object") return;
    const onde = `contas[${indice}]`;
    const id = ids.contas[indice];
    const c = converterValor(conta.valor, onde + ".valor", col);
    if (c === null) return;
    const vencimentoValido = ehDataISO(conta.vencimento);
    if (!vencimentoValido) col.paraRevisao("vencimento_ilegivel", { onde, vencimento: conta.vencimento ?? null });
    let pagaEm = null;
    if (conta.pagaEm !== undefined && conta.pagaEm !== null) {
      const ms = typeof conta.pagaEm === "string" ? Date.parse(conta.pagaEm) : NaN;
      if (Number.isNaN(ms)) col.paraRevisao("data_pagamento_ilegivel", { onde, pagaEm: String(conta.pagaEm) });
      else pagaEm = new Date(ms);
    }
    const anexos = [];
    if (conta.anexo && typeof conta.anexo === "object") {
      anexos.push({
        provedor: conta.anexo.provedor || (conta.anexo.url ? "url" : "desconhecido"),
        caminho: conta.anexo.caminho ?? null,
        url: conta.anexo.url ?? null,
        nome: conta.anexo.nome ?? null,
        tipo: conta.anexo.tipo ?? null,
        tamanho: conta.anexo.tamanho ?? null,
        // O projeto Supabase antigo está inacessível: a referência é mantida
        // intacta para uma recuperação futura (ver docs/v2/RECUPERACAO-ANEXOS-SUPABASE.md).
        estado: conta.anexo.provedor === "supabase" ? "legado_indisponivel" : "ok",
      });
    }
    documentos.push({
      caminho: caminhos.conta(uid, id),
      dados: {
        versaoSchema: VERSAO_SCHEMA,
        nome: conta.nome ?? null,
        valorCentavos: c,
        moeda: moedaCodigo,
        vencimento: vencimentoValido ? conta.vencimento : null,
        status: conta.paga === true ? "paga" : "pendente",
        pagaEm,
        movimentoPagamentoId: null,
        tipoPagamento: conta.tipoPagamento ?? null,
        categoriaNome: conta.categoria ?? null,
        subcategoriaNome: conta.subcategoria ?? null,
        ...referenciaCategoria(conta.categoria, conta.subcategoria, onde),
        recorrencia:
          conta.totalParcelas > 1 ? { parcela: conta.parcelaAtual ?? null, total: conta.totalParcelas } : null,
        anexos,
        avisosApp: conta.alertas && typeof conta.alertas === "object" ? conta.alertas : {},
        avisosTelegram: conta.telegramAlertas && typeof conta.telegramAlertas === "object" ? conta.telegramAlertas : {},
        criadoEm: agora,
        origem: origemBase("contas", indice, id),
        sincronizacao,
        legado: conta,
      },
    });
  });

  // ---------- Desafios ----------
  listas.desafios.forEach((d, indice) => {
    if (!d || typeof d !== "object") return;
    const onde = `desafios[${indice}]`;
    const id = ids.desafios[indice];
    const total = converterValor(d.valorTotal, onde + ".valorTotal", col);
    const parcela = converterValor(d.valorParcela, onde + ".valorParcela", col);
    if (total === null || parcela === null) return;
    const partes = Number.isInteger(d.partes) ? d.partes : null;
    const pagas = Number.isInteger(d.parcelasPagas) ? d.parcelasPagas : null;
    if (partes === null || pagas === null) col.paraRevisao("desafio_com_contagem_invalida", { onde });
    documentos.push({
      caminho: caminhos.desafio(uid, id),
      dados: {
        versaoSchema: VERSAO_SCHEMA,
        nome: d.nome ?? null,
        emoji: d.emoji ?? null,
        valorTotalCentavos: total,
        valorParcelaCentavos: parcela,
        partes,
        parcelasPagas: pagas,
        status: partes !== null && pagas !== null && pagas >= partes ? "concluido" : "ativo",
        criadoEm: agora,
        origem: origemBase("desafios", indice, id),
        sincronizacao,
        legado: d,
      },
    });
  });

  // ---------- Configuração (perfil, aparência, carteiras) ----------
  const perfilFinanceiro = dados.perfil ?? null;
  if (perfilFinanceiro !== null && !ehPerfilValido(perfilFinanceiro)) {
    col.paraRevisao("perfil_desconhecido", { perfil: perfilFinanceiro });
  }
  const s10 = dados.sistema10 && typeof dados.sistema10 === "object" ? dados.sistema10 : {};
  documentos.push({
    caminho: caminhos.perfil(uid),
    dados: {
      versaoSchema: VERSAO_SCHEMA,
      nome: dados.nome ?? null,
      email: dados.email ?? null,
      moeda: moedaCodigo,
      moedaSimbolo,
      fusoHorario: fuso,
      fusoHorarioOrigem: "inferido_da_moeda",
      rendaBaseCentavos: valorOuZero(dados.rendaBase, "rendaBase", col),
      perfilFinanceiro,
      metaMensalCentavos: valorOuZero(dados.meta, "meta", col),
      sistema10: {
        ativo: s10.ativo === true,
        pendenteEntradasCentavos: valorOuZero(s10.pendenteEntradas, "sistema10.pendenteEntradas", col),
        pendenteSaidasCentavos: valorOuZero(s10.pendenteSaidas, "sistema10.pendenteSaidas", col),
      },
      criadoEmLegado: dados.criadoEm ?? null,
      atualizadoEm: agora,
      origem: { tipo: "migracao_v1", campo: "perfil", indice: null, chave: "perfil", execucaoId, migradoEm: agora },
      legado: {
        rendaBase: dados.rendaBase ?? null,
        meta: dados.meta ?? null,
        perfil: dados.perfil ?? null,
        moeda: dados.moeda ?? null,
        sistema10: dados.sistema10 ?? null,
        mesReferenciaCategorias: dados.mesReferenciaCategorias ?? null,
        anoReferenciaCategorias: dados.anoReferenciaCategorias ?? null,
      },
    },
  });

  documentos.push({
    caminho: caminhos.aparencia(uid),
    dados: {
      versaoSchema: VERSAO_SCHEMA,
      tema: dados.tema ?? null,
      fotoDataUrl: dados.foto ?? null,
      fundoDataUrl: dados.fundoPersonalizado ?? null,
      atualizadoEm: agora,
      origem: { tipo: "migracao_v1", campo: "aparencia", indice: null, chave: "aparencia", execucaoId, migradoEm: agora },
    },
  });

  documentos.push({
    caminho: caminhos.carteiras(uid),
    dados: {
      versaoSchema: VERSAO_SCHEMA,
      // Cache — a fonte de verdade é a soma dos movimentos.
      saldoCentavos: legadoCarteiras.saldo,
      reservaCentavos: legadoCarteiras.reserva,
      dividaCentavos: legadoCarteiras.divida,
      atualizadoEm: agora,
      origem: { tipo: "migracao_v1", campo: "carteiras", indice: null, chave: "carteiras", execucaoId, migradoEm: agora },
    },
  });

  return {
    documentos,
    erros: col.erros,
    revisao: col.revisao,
    info: col.info,
    resumo: {
      moeda: moedaCodigo,
      fusoHorario: fuso,
      contagens: Object.fromEntries(CAMPOS_LISTA_LEGADO.map((c) => [c, listas[c].length])),
      carteirasLegado: legadoCarteiras,
      somaHistorico,
      ajusteMigracao: ajuste,
    },
  };
}
