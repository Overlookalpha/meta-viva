// Migração COPY-ONLY do documento legado para a estrutura V2.
//
// Garantias (cada uma coberta por teste):
//  - o legado só é LIDO (repositórios não têm escrita; o EscritorSeguro recusa
//    usuarios/{uid});
//  - idempotente: IDs determinísticos -> rodar de novo sobrescreve os mesmos
//    documentos V2 em vez de duplicar;
//  - reiniciável: usuários já copiados, validados e sem mudança no legado são
//    pulados; um erro num usuário não interrompe os outros;
//  - nunca sobrescreve um documento V2 que não foi criado pela migração;
//  - nunca mexe em usuário que já passou a usar o V2 (fase "v2_ativo");
//  - auditável: cada documento guarda origem.execucaoId + cópia do item legado,
//    e cada usuário recebe um relatório com contagens, totais e divergências.

import { canonico, converterLegado, validarUsuario } from "@metaviva/core";
import { aplicarEmMemoria } from "./repositorios.mjs";

const COLECOES_MIGRADAS = ["movimentos", "contas", "categorias", "desafios"];
const LIMITE_ITENS_NO_ESTADO = 50;

/**
 * @returns {Promise<object>} relatório do usuário
 */
export async function migrarUsuario({ uid, repo, escritor, hash, agora, execucaoId, forcar = false }) {
  const relatorio = { uid, execucaoId, modo: escritor.modo, resultado: null, motivo: null };

  const estado = await repo.lerEstado(uid);
  if (estado && estado.fase === "v2_ativo") {
    return { ...relatorio, resultado: "pulado", motivo: "usuario_ja_usa_v2" };
  }

  const legado = await repo.lerLegado(uid);
  if (!legado) return { ...relatorio, resultado: "pulado", motivo: "documento_legado_inexistente" };
  const hashLegado = hash(canonico(legado.dados));
  relatorio.hashLegado = hashLegado;
  relatorio.legadoAtualizadoEm = legado.atualizadoEm;

  if (!forcar && estado && estado.hashLegado === hashLegado && estado.validacao === "ok") {
    return { ...relatorio, resultado: "pulado", motivo: "ja_migrado_sem_mudancas" };
  }

  const conversao = converterLegado(legado.dados, { uid, hash, agora, execucaoId });
  relatorio.conversao = { erros: conversao.erros, revisao: conversao.revisao, info: conversao.info, resumo: conversao.resumo };

  if (conversao.erros.length) {
    await gravarEstado(escritor, uid, {
      fase: "falha_conversao", validacao: "falha", hashLegado, legadoAtualizadoEm: legado.atualizadoEm,
      execucaoId, atualizadoEm: agora, erros: conversao.erros.slice(0, LIMITE_ITENS_NO_ESTADO),
    });
    return { ...relatorio, resultado: "falha", motivo: "erro_na_conversao" };
  }

  const existentes = await repo.lerV2(uid);

  // Nunca sobrescrever um documento V2 que não foi a migração que criou.
  const existentePorCaminho = new Map();
  for (const c of COLECOES_MIGRADAS) for (const d of existentes[c]) existentePorCaminho.set(`usuarios/${uid}/${c}/${d.id}`, d.dados);
  for (const [id, dados] of Object.entries(existentes.config)) if (dados) existentePorCaminho.set(`usuarios/${uid}/config/${id}`, dados);
  const conflitos = conversao.documentos
    .filter((d) => existentePorCaminho.has(d.caminho))
    .filter((d) => { const o = existentePorCaminho.get(d.caminho).origem; return !o || o.tipo !== "migracao_v1"; })
    .map((d) => d.caminho);
  if (conflitos.length) {
    await gravarEstado(escritor, uid, {
      fase: "conflito", validacao: "falha", hashLegado, execucaoId, atualizadoEm: agora, conflitos: conflitos.slice(0, LIMITE_ITENS_NO_ESTADO),
    });
    return { ...relatorio, resultado: "falha", motivo: "conflito_com_dados_v2_nao_migrados", conflitos };
  }

  // Itens que já foram copiados antes mas sumiram do legado (ex.: conta paga no
  // app antigo): NÃO são apagados, só marcados como ausentes do legado.
  const planejados = new Set(conversao.documentos.map((d) => d.caminho));
  const orfaos = [];
  for (const c of COLECOES_MIGRADAS) {
    for (const d of existentes[c]) {
      const caminho = `usuarios/${uid}/${c}/${d.id}`;
      const migrado = d.dados.origem && d.dados.origem.tipo === "migracao_v1";
      const aindaMarcadoPresente = !(d.dados.sincronizacao && d.dados.sincronizacao.presenteNoLegado === false);
      if (migrado && aindaMarcadoPresente && !planejados.has(caminho)) {
        orfaos.push({
          op: "update",
          caminho,
          dados: { "sincronizacao.presenteNoLegado": false, "sincronizacao.ausenteDesde": agora, "sincronizacao.verificadoEm": agora },
        });
      }
    }
  }

  const escritas = [...conversao.documentos.map((d) => ({ op: "set", caminho: d.caminho, dados: d.dados })), ...orfaos];
  await escritor.gravar(escritas);
  relatorio.escritas = conversao.documentos.length;
  relatorio.orfaosMarcados = orfaos.length;

  // Validação: no modo gravar, relê do banco (legado E V2) — nada do que está
  // em memória é considerado prova.
  let legadoParaValidar = legado;
  let v2ParaValidar;
  if (escritor.modo === "gravar") {
    legadoParaValidar = await repo.lerLegado(uid);
    v2ParaValidar = await repo.lerV2(uid);
  } else {
    v2ParaValidar = aplicarEmMemoria(existentes, escritas);
  }
  const validacao = validarUsuario(legadoParaValidar ? legadoParaValidar.dados : null, v2ParaValidar, { hash });
  if (legadoParaValidar && legadoParaValidar.atualizadoEm !== legado.atualizadoEm) {
    validacao.status = "falha";
    validacao.divergencias.push({ codigo: "legado_mudou_durante_a_copia", antes: legado.atualizadoEm, depois: legadoParaValidar.atualizadoEm });
  }
  relatorio.validacao = validacao;

  await gravarEstado(escritor, uid, {
    fase: "copiado",
    validacao: validacao.status,
    hashLegado,
    legadoAtualizadoEm: legado.atualizadoEm,
    execucaoId,
    atualizadoEm: agora,
    contagens: validacao.contagens,
    somas: validacao.somas,
    carteiras: validacao.carteiras,
    divergencias: validacao.divergencias.slice(0, LIMITE_ITENS_NO_ESTADO),
    totalDivergencias: validacao.divergencias.length,
    revisao: validacao.revisao.slice(0, LIMITE_ITENS_NO_ESTADO),
    totalRevisao: validacao.revisao.length,
    ajusteMigracao: conversao.resumo.ajusteMigracao,
  });

  relatorio.resultado = escritor.modo === "gravar" ? "migrado" : "simulado";
  return relatorio;
}

async function gravarEstado(escritor, uid, estado) {
  // Firestore não aceita undefined/objetos complexos de validação: serializa.
  const limpo = JSON.parse(JSON.stringify(estado, (k, v) => (v === undefined ? null : v)));
  limpo.atualizadoEm = estado.atualizadoEm;
  await escritor.gravar([{ op: "set", caminho: `migracaoV2/${uid}`, dados: limpo }]);
}

/**
 * Roda a migração para uma lista de usuários, sem parar no primeiro erro.
 * @param {(relatorio:object)=>void|Promise<void>} aoConcluirUsuario
 */
export async function executarMigracao({ uids, repo, escritor, hash, execucaoId, forcar = false, aoConcluirUsuario = () => {} }) {
  const resumo = { execucaoId, modo: escritor.modo, total: 0, porResultado: {}, porValidacao: {} };
  for await (const uid of uids) {
    let r;
    try {
      r = await migrarUsuario({ uid, repo, escritor, hash, agora: new Date(), execucaoId, forcar });
    } catch (e) {
      r = { uid, execucaoId, resultado: "falha", motivo: "excecao", erro: String(e && e.stack || e) };
    }
    resumo.total++;
    resumo.porResultado[r.resultado] = (resumo.porResultado[r.resultado] || 0) + 1;
    const v = r.validacao ? r.validacao.status : "sem_validacao";
    resumo.porValidacao[v] = (resumo.porValidacao[v] || 0) + 1;
    await aoConcluirUsuario(r);
  }
  return resumo;
}
