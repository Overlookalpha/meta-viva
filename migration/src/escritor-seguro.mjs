// Gravador com trava: a ÚNICA porta de escrita da migração.
//
//  - Não existe método de apagar. Não há como remover nada.
//  - Recusa qualquer caminho fora da lista permitida — em especial o
//    documento legado usuarios/{uid}, que é imutável durante a migração.
//  - Em modo "simular" nada sai do processo: as escritas só são registradas.

const PERMITIDOS = [
  /^usuarios\/[^/]+\/(movimentos|contas|categorias|desafios)\/[^/]+$/,
  /^usuarios\/[^/]+\/config\/(perfil|aparencia|carteiras)$/,
  /^migracaoV2\/[^/]+$/,
  /^migracaoV2Execucoes\/[^/]+$/,
  /^migracaoAnexos\/[^/]+$/,
];

export class EscritaProibidaError extends Error {}

export function caminhoPermitido(caminho) {
  if (typeof caminho !== "string" || caminho.includes("//") || caminho.startsWith("/") || caminho.endsWith("/")) return false;
  return PERMITIDOS.some((re) => re.test(caminho));
}

export class EscritorSeguro {
  /**
   * @param {object} p
   * @param {import('firebase-admin/firestore').Firestore|null} p.db  null em modo simular
   * @param {"simular"|"gravar"} p.modo
   */
  constructor({ db = null, modo = "simular", tamanhoLote = 400 } = {}) {
    if (modo !== "simular" && modo !== "gravar") throw new Error("modo inválido: " + modo);
    if (modo === "gravar" && !db) throw new Error("modo gravar exige conexão com o banco");
    this.db = db;
    this.modo = modo;
    this.tamanhoLote = tamanhoLote;
    this.registro = []; // tudo o que foi (ou seria) gravado
  }

  #verificar(caminho) {
    if (!caminhoPermitido(caminho)) {
      throw new EscritaProibidaError("Escrita recusada fora da área V2: " + caminho);
    }
  }

  /**
   * @param {{op:"set"|"update", caminho:string, dados:object}[]} escritas
   */
  async gravar(escritas) {
    for (const e of escritas) {
      if (e.op !== "set" && e.op !== "update") throw new EscritaProibidaError("Operação não permitida: " + e.op);
      this.#verificar(e.caminho);
    }
    this.registro.push(...escritas.map((e) => ({ op: e.op, caminho: e.caminho })));
    if (this.modo === "simular") return { gravados: 0, simulados: escritas.length };
    let gravados = 0;
    for (let i = 0; i < escritas.length; i += this.tamanhoLote) {
      const lote = this.db.batch();
      for (const e of escritas.slice(i, i + this.tamanhoLote)) {
        const ref = this.db.doc(e.caminho);
        if (e.op === "set") lote.set(ref, e.dados);
        else lote.update(ref, e.dados);
      }
      await lote.commit();
      gravados += Math.min(this.tamanhoLote, escritas.length - i);
    }
    return { gravados, simulados: 0 };
  }

  /**
   * Grava `escritas` numa TRANSAÇÃO, só se o documento `caminhoConferido`
   * (lido, nunca escrito) ainda tiver o updateTime esperado. Usado pela
   * ativação do V2: se o usuário mexeu no app antigo depois da validação,
   * nada é gravado. Retorna { gravado: boolean, motivo }.
   */
  async gravarSeInalterado({ caminhoConferido, atualizadoEmEsperado, escritas }) {
    for (const e of escritas) {
      if (e.op !== "set" && e.op !== "update") throw new EscritaProibidaError("Operação não permitida: " + e.op);
      this.#verificar(e.caminho);
    }
    this.registro.push(...escritas.map((e) => ({ op: e.op, caminho: e.caminho })));
    if (this.modo === "simular") return { gravado: false, motivo: "simulado" };
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(this.db.doc(caminhoConferido));
      const atual = snap.exists ? snap.updateTime.toDate().toISOString() : null;
      if (atual !== atualizadoEmEsperado) return { gravado: false, motivo: "documento_conferido_mudou" };
      for (const e of escritas) {
        const ref = this.db.doc(e.caminho);
        if (e.op === "set") tx.set(ref, e.dados);
        else tx.update(ref, e.dados);
      }
      return { gravado: true, motivo: null };
    });
  }
}
