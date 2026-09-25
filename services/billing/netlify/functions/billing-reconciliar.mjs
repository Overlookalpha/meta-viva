// Tarefa agendada: reconcilia Pix pendentes e assinaturas com o Mercado Pago. NÃO publicada.
import { reconciliar } from "../../lib/tarefas.mjs";
import { config as lerCfg, firestore, mercadoPago } from "../../lib/dependencias.mjs";

export default async () => {
  const cfg = lerCfg();
  if (!cfg.ok) {
    console.error(`[billing-reconciliar] configuração: ${cfg.erro}`);
    return new Response("indisponível", { status: 503 });
  }
  const r = await reconciliar({ fs: firestore(), mp: mercadoPago(cfg), agora: new Date(), log: console });
  console.log(`[billing-reconciliar] ${JSON.stringify(r)}`);
  return new Response("ok");
};

export const config = { schedule: "*/30 * * * *" };
