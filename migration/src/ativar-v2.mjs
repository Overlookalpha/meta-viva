// Ativação do V2 para UM usuário — a "catraca de entrada" do V2.
//
// Passos (qualquer falha = usuário NÃO é ativado):
//  1. se já está em "v2_ativo": nada a fazer (reexecutar é seguro);
//  2. cópia final legado -> V2 com a migração existente (forçada, idempotente);
//  3. validação independente, relendo legado e V2 do banco: precisa ser "ok"
//     ("requer_revisao" ou "falha" não ativam);
//  4. grava migracaoV2/{uid}.fase = "v2_ativo" numa transação que confere
//     que o documento legado não mudou desde a validação.
//
// Só escreve em migracaoV2/{uid} e nas subcoleções V2 do próprio usuário
// (EscritorSeguro). O documento legado usuarios/{uid} é apenas lido.

import { validarUsuario } from "@metaviva/core";
import { migrarUsuario } from "./migrar.mjs";

export async function ativarUsuarioV2({ uid, repo, escritor, hash, agora = new Date(), execucaoId }) {
  const r = { uid, execucaoId, modo: escritor.modo, ativado: false, resultado: null, motivo: null };

  const estadoAntes = await repo.lerEstado(uid);
  if (estadoAntes && estadoAntes.fase === "v2_ativo") {
    return { ...r, ativado: true, resultado: "ja_ativo", motivo: "usuario_ja_estava_no_v2" };
  }

  // 2. Cópia final (forçada: sempre recopia e revalida, mesmo se já estava "ok").
  const migracao = await migrarUsuario({ uid, repo, escritor, hash, agora, execucaoId, forcar: true });
  r.migracao = { resultado: migracao.resultado, motivo: migracao.motivo, validacao: migracao.validacao && migracao.validacao.status };
  if (migracao.resultado !== "migrado" && migracao.resultado !== "simulado") {
    return { ...r, resultado: "nao_ativado", motivo: "migracao_" + (migracao.motivo || migracao.resultado) };
  }

  // 3. Validação independente sobre o que está no banco agora.
  const legado = await repo.lerLegado(uid);
  if (!legado) return { ...r, resultado: "nao_ativado", motivo: "documento_legado_inexistente" };
  const v2 =
    escritor.modo === "gravar"
      ? await repo.lerV2(uid)
      : null; // no modo simular não há V2 gravado para reler
  const validacao = v2 ? validarUsuario(legado.dados, v2, { hash }) : migracao.validacao;
  r.validacao = { status: validacao.status, divergencias: validacao.divergencias.length, revisao: validacao.revisao.length, carteiras: validacao.carteiras };
  if (validacao.status !== "ok") {
    return { ...r, resultado: "nao_ativado", motivo: "validacao_" + validacao.status };
  }

  // 4. Marca de ativação, condicionada ao legado não ter mudado.
  const marca = await escritor.gravarSeInalterado({
    caminhoConferido: `usuarios/${uid}`,
    atualizadoEmEsperado: legado.atualizadoEm,
    escritas: [{
      op: "update",
      caminho: `migracaoV2/${uid}`,
      dados: { fase: "v2_ativo", ativadoEm: agora, ativacaoExecucaoId: execucaoId, legadoAtualizadoEmNaAtivacao: legado.atualizadoEm },
    }],
  });
  if (escritor.modo === "simular") return { ...r, resultado: "seria_ativado" };
  if (!marca.gravado) return { ...r, resultado: "nao_ativado", motivo: marca.motivo };

  const estadoDepois = await repo.lerEstado(uid);
  if (!estadoDepois || estadoDepois.fase !== "v2_ativo") {
    return { ...r, resultado: "nao_ativado", motivo: "marca_nao_confirmada" };
  }
  return { ...r, ativado: true, resultado: "ativado" };
}
