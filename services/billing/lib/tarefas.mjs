// Tarefas agendadas (Netlify Scheduled Functions).
//
// reconciliar(): se um webhook se perdeu, consulta o Mercado Pago diretamente
//   - Pix pendentes criados nos últimos 3 dias;
//   - assinaturas de cartão vivas (e suas parcelas).
// gerarLembretes(): avisa quem paga com Pix (sem renovação automática) que o
//   acesso vence em até 3 dias ou que está na carência. Uma notificação por
//   vencimento (id determinístico + "só cria se não existir").
//
// O acesso EXPIRA SOZINHO pela data (acessoComCarenciaAte); estas tarefas não
// são necessárias para bloquear ninguém, só para corrigir atrasos e avisar.

import { aplicarOrder, aplicarAssinatura, aplicarPagamentoAutorizado } from "./processar.mjs";

const DIA = 86_400_000;
const ms = (v) => (v instanceof Date ? v.getTime() : v == null ? null : Date.parse(v));

export async function reconciliar(ctx, { limite = 40 } = {}) {
  const r = { pix: 0, assinaturas: 0, parcelas: 0, erros: 0 };
  const agoraMs = ctx.agora.getTime();

  const pendentes = (await ctx.fs.buscar("billingPagamentos", [["estado", "==", "pendente"]], { limite: 200 }))
    .filter((p) => p.dados.metodo === "pix_avulso" && p.dados.orderId && agoraMs - ms(p.dados.criadoEm) < 3 * DIA)
    .slice(0, limite);
  for (const p of pendentes) {
    try {
      await aplicarOrder(ctx, await ctx.mp.lerOrder(p.dados.orderId));
      r.pix++;
    } catch (e) {
      r.erros++;
      ctx.log.error(`[billing-reconciliar] pix ${p.id}: ${e && e.message}`);
    }
  }

  const vivas = [];
  for (const estado of ["autorizada", "pausada", "pendente"]) {
    vivas.push(...(await ctx.fs.buscar("billingAssinaturas", [["estado", "==", estado]], { limite: 200 })));
  }
  const alvo = vivas
    .filter((a) => a.dados.estado !== "pendente" || agoraMs - ms(a.dados.criadoEm) < 7 * DIA)
    .sort((a, b) => (ms(a.dados.atualizadoEm) || 0) - (ms(b.dados.atualizadoEm) || 0))
    .slice(0, limite);
  for (const a of alvo) {
    try {
      await aplicarAssinatura(ctx, await ctx.mp.lerAssinatura(a.dados.idProvedor));
      r.assinaturas++;
      if (a.dados.estado !== "pendente") {
        const busca = await ctx.mp.buscarPagamentosAutorizados(a.dados.idProvedor);
        for (const ap of (busca && Array.isArray(busca.results) ? busca.results : []).slice(0, 12)) {
          await aplicarPagamentoAutorizado(ctx, ap);
          r.parcelas++;
        }
      }
    } catch (e) {
      r.erros++;
      ctx.log.error(`[billing-reconciliar] assinatura ${a.id}: ${e && e.message}`);
    }
  }
  return r;
}

function dataCurtaBR(d) {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
}

/** Qual lembrete (se algum) cabe agora para este direito. */
export function lembreteDevido(direito, agoraMs) {
  if (!direito || direito.renovacaoAutomatica === true) return null;
  const ate = ms(direito.acessoAte);
  const carencia = ms(direito.acessoComCarenciaAte);
  if (ate === null || carencia === null) return null;
  if (agoraMs < ate && ate - agoraMs <= 3 * DIA) return "vence_em_breve";
  if (agoraMs >= ate && agoraMs < carencia) return "carencia";
  return null;
}

export async function gerarLembretes(ctx) {
  const agoraMs = ctx.agora.getTime();
  const docs = await ctx.fs.buscar("assinaturas", [["renovacaoAutomatica", "==", false]], { limite: 500 });
  let criados = 0;
  for (const { id: uid, dados } of docs) {
    const chave = lembreteDevido(dados, agoraMs);
    if (!chave) continue;
    const ate = new Date(ms(dados.acessoAte));
    const idNotif = `billing_${ate.toISOString().slice(0, 10)}_${chave}`;
    const mensagem = chave === "vence_em_breve"
      ? `Seu acesso Premium vai até ${dataCurtaBR(ate)}. Para continuar, renove com Pix (R$ 19,90) em Assinatura.`
      : `Seu acesso Premium venceu em ${dataCurtaBR(ate)}. Você ainda tem alguns dias para renovar com Pix antes do bloqueio.`;
    try {
      await ctx.fs.gravar([{ caminho: `usuarios/${uid}/notificacoes/${idNotif}`, exigirInexistente: true, campos: { tipo: "alerta", mensagem, criadoEm: ctx.agora, lida: false } }]);
      criados++;
    } catch (e) {
      if (![400, 409, 412].includes(e && e.status)) ctx.log.error(`[billing-lembretes] ${uid}: ${e && e.message}`);
    }
  }
  return { avaliados: docs.length, criados };
}
