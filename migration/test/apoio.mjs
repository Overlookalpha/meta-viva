// Banco em memória para testar a migração sem nenhum Firestore.
export { legadoLimpo, legadoComEsquisitices, congelarProfundo } from "../../packages/core/test/fixtures.mjs";

export class BancoFalso {
  constructor(inicial = {}) {
    this.docs = new Map(Object.entries(inicial).map(([k, v]) => [k, { dados: structuredClone(v), versao: 1 }]));
    this.escritas = 0;
  }
  doc(caminho) { return { caminho }; }
  batch() {
    const ops = [];
    return {
      set: (ref, dados) => ops.push(() => this.#set(ref.caminho, dados)),
      update: (ref, campos) => ops.push(() => this.#update(ref.caminho, campos)),
      commit: async () => { for (const op of ops) op(); },
    };
  }
  #set(caminho, dados) {
    this.escritas++;
    const atual = this.docs.get(caminho);
    this.docs.set(caminho, { dados: structuredClone(dados), versao: (atual ? atual.versao : 0) + 1 });
  }
  #update(caminho, campos) {
    this.escritas++;
    const atual = this.docs.get(caminho);
    if (!atual) throw new Error("update em documento inexistente: " + caminho);
    const d = structuredClone(atual.dados);
    for (const [c, v] of Object.entries(campos)) {
      const partes = c.split(".");
      let alvo = d;
      for (const p of partes.slice(0, -1)) alvo = alvo[p] = alvo[p] && typeof alvo[p] === "object" ? alvo[p] : {};
      alvo[partes.at(-1)] = v;
    }
    this.docs.set(caminho, { dados: d, versao: atual.versao + 1 });
  }
  /** Simula o usuário usando o app antigo (grava direto no legado). */
  alterarLegado(uid, fn) {
    const atual = this.docs.get(`usuarios/${uid}`);
    const d = structuredClone(atual.dados);
    fn(d);
    this.docs.set(`usuarios/${uid}`, { dados: d, versao: atual.versao + 1 });
  }
}

/** Repositório de leitura sobre o BancoFalso (mesma interface do RepositorioFirestore). */
export class RepositorioFalso {
  constructor(banco) { this.banco = banco; this.tipo = "falso"; }
  async *uids() {
    for (const c of [...this.banco.docs.keys()].sort()) if (/^usuarios\/[^/]+$/.test(c)) yield c.split("/")[1];
  }
  async lerLegado(uid) {
    const d = this.banco.docs.get(`usuarios/${uid}`);
    return d ? { dados: structuredClone(d.dados), atualizadoEm: "v" + d.versao } : null;
  }
  async lerV2(uid) {
    const v2 = { movimentos: [], contas: [], categorias: [], desafios: [], config: { perfil: null, aparencia: null, carteiras: null } };
    for (const [c, { dados }] of this.banco.docs) {
      const p = c.split("/");
      if (p[0] !== "usuarios" || p[1] !== uid || p.length !== 4) continue;
      if (p[2] === "config") v2.config[p[3]] = structuredClone(dados);
      else if (v2[p[2]]) v2[p[2]].push({ id: p[3], dados: structuredClone(dados) });
    }
    return v2;
  }
  async lerEstado(uid) {
    const d = this.banco.docs.get(`migracaoV2/${uid}`);
    return d ? structuredClone(d.dados) : null;
  }
}
