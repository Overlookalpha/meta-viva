// Tarefa agendada diária (12:00 UTC = 09:00 em Brasília): lembretes de renovação Pix. NÃO publicada.
import { gerarLembretes } from "../../lib/tarefas.mjs";
import { config as lerCfg, firestore } from "../../lib/dependencias.mjs";

export default async () => {
  const cfg = lerCfg();
  if (!cfg.ok) {
    console.error(`[billing-lembretes] configuração: ${cfg.erro}`);
    return new Response("indisponível", { status: 503 });
  }
  const r = await gerarLembretes({ fs: firestore(), agora: new Date(), log: console });
  console.log(`[billing-lembretes] ${JSON.stringify(r)}`);
  return new Response("ok");
};

export const config = { schedule: "0 12 * * *" };
