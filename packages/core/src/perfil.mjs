// Perfil financeiro, plano por perfil e categorias base.
// Regras idênticas às do index.html legado (generateProfile, planosPerfil,
// gerarCategoriasBase), só que puras e em centavos.

export const ORDEM_PERFIS = Object.freeze(["Crítico", "Iniciante", "Em Evolução", "Intermediário", "Estável"]);

/** Percentual de meta mensal em pontos-base (1% = 100). */
export const PLANOS_PERFIL = Object.freeze({
  "Crítico": { metaPontosBase: 500, titulo: "Plano de Reorganização Financeira" },
  "Iniciante": { metaPontosBase: 800, titulo: "Plano de Construção de Base" },
  "Em Evolução": { metaPontosBase: 1000, titulo: "Plano de Crescimento" },
  "Intermediário": { metaPontosBase: 1500, titulo: "Plano de Consolidação" },
  "Estável": { metaPontosBase: 2000, titulo: "Plano de Independência" },
});

export const PERGUNTAS_QUESTIONARIO = Object.freeze([
  { pergunta: "Qual seu maior objetivo financeiro?", multipla: true, opcoes: ["Criar reserva de emergência", "Fazer uma viagem", "Comprar um carro", "Quitar dívidas", "Ter maior estabilidade financeira"] },
  { pergunta: "Como está sua organização hoje?", multipla: false, opcoes: ["Não consigo guardar nada", "Guardo pouco, mas sem método", "Já guardo, mas quero melhorar", "Tenho controle total"] },
  { pergunta: "Você controla seus gastos mensalmente?", multipla: false, opcoes: ["Não controlo", "Controlo às vezes", "Controlo quase tudo", "Controlo tudo detalhadamente"] },
  { pergunta: "Você possui dívidas atualmente?", multipla: false, opcoes: ["Sim, muitas", "Algumas", "Poucas", "Nenhuma"] },
  { pergunta: "Quanto você consegue guardar por mês?", multipla: false, opcoes: ["Nada", "Até 5%", "Entre 10% e 20%", "Mais de 20%"] },
]);

/**
 * Perfil a partir das respostas do questionário (array de arrays, como no
 * legado: respostas[i] = opções escolhidas na pergunta i).
 */
export function gerarPerfil(respostas) {
  const r = Array.isArray(respostas) ? respostas : [];
  const dividas = (r[3] && r[3][0]) || "";
  const guardar = (r[4] && r[4][0]) || "";
  const controle = (r[2] && r[2][0]) || "";

  if (dividas === "Sim, muitas" && guardar === "Nada" && controle === "Não controlo") return "Crítico";
  if (dividas === "Algumas" && (guardar === "Nada" || guardar === "Até 5%")) return "Iniciante";
  if (guardar === "Entre 10% e 20%") return "Intermediário";
  if (guardar === "Mais de 20%" && dividas === "Nenhuma") return "Estável";
  return "Em Evolução";
}

export function ehPerfilValido(perfil) {
  return ORDEM_PERFIS.includes(perfil);
}

function aplicarPontosBase(centavos, pontosBase) {
  return Math.round((centavos * pontosBase) / 10000);
}

/** Meta mensal (centavos) = renda base × percentual do plano do perfil. */
export function metaMensalCentavos(rendaBaseCentavos, perfil) {
  const plano = PLANOS_PERFIL[perfil];
  if (!plano) return 0;
  return aplicarPontosBase(rendaBaseCentavos, plano.metaPontosBase);
}

/** Próximo perfil na escada de evolução, ou null se já é o último. */
export function proximoPerfil(perfil) {
  const i = ORDEM_PERFIS.indexOf(perfil);
  if (i === -1 || i === ORDEM_PERFIS.length - 1) return null;
  return ORDEM_PERFIS[i + 1];
}

const DISTRIBUICAO = Object.freeze({
  "Crítico": { Essencial: 6000, Fixos: 2500, Lazer: 500, "Esporádicos": 500 },
  "Iniciante": { Essencial: 5000, Fixos: 2500, Lazer: 1000, "Esporádicos": 700 },
  "Intermediário": { Essencial: 4000, Fixos: 2500, Lazer: 1000, "Esporádicos": 1000 },
  "Estável": { Essencial: 3500, Fixos: 2500, Lazer: 1000, "Esporádicos": 1000 },
  "Em Evolução": { Essencial: 4500, Fixos: 2500, Lazer: 1000, "Esporádicos": 1000 },
});

const SUBCATEGORIAS_PADRAO = Object.freeze({
  Essencial: ["Mercado", "Farmácia"],
  Fixos: ["Aluguel", "Luz", "Água", "Internet"],
  Lazer: ["Restaurante", "Cinema"],
  "Esporádicos": ["Roupas", "Manutenção"],
});

/** Categorias iniciais de um usuário novo (limites em centavos). */
export function categoriasBase(rendaBaseCentavos, perfil) {
  const dist = DISTRIBUICAO[perfil] || DISTRIBUICAO["Em Evolução"];
  return Object.keys(dist).map((nome, ordem) => ({
    nome,
    ordem,
    limiteCentavos: aplicarPontosBase(rendaBaseCentavos, dist[nome]),
    subcategorias: (SUBCATEGORIAS_PADRAO[nome] || []).map((s) => ({ nome: s })),
  }));
}
