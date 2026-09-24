// Relatórios de execução: um JSONL completo por usuário + CSV resumido +
// resumo.json. Contêm dados financeiros reais -> ficam fora do Git
// (ver .gitignore) e devem ser tratados como dados pessoais.

import { mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const COLUNAS = [
  "uid", "resultado", "motivo", "validacao",
  "entradas_legado", "entradas_v2", "saidas_legado", "saidas_v2", "reserva_mov_legado", "reserva_mov_v2",
  "contas_legado", "contas_v2", "categorias_legado", "categorias_v2", "desafios_legado", "desafios_v2",
  "total_entradas_legado_centavos", "total_entradas_v2_centavos", "total_saidas_legado_centavos", "total_saidas_v2_centavos",
  "saldo_legado_centavos", "saldo_v2_centavos", "reserva_legado_centavos", "reserva_v2_centavos",
  "divida_legado_centavos", "divida_v2_centavos", "ajuste_saldo_centavos", "ajuste_reserva_centavos",
  "divergencias", "itens_para_revisao",
];

function csv(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export class GravadorDeRelatorio {
  constructor(pasta) {
    this.pasta = pasta;
    mkdirSync(pasta, { recursive: true });
    this.arquivoJsonl = join(pasta, "usuarios.jsonl");
    this.arquivoCsv = join(pasta, "usuarios.csv");
    writeFileSync(this.arquivoCsv, COLUNAS.join(",") + "\n");
  }

  registrarUsuario(r) {
    appendFileSync(this.arquivoJsonl, JSON.stringify(r) + "\n");
    const v = r.validacao || {};
    const c = v.contagens || {};
    const s = v.somas || {};
    const leg = (v.carteiras && v.carteiras.legado) || {};
    const nov = (v.carteiras && v.carteiras.v2) || {};
    const aj = (r.conversao && r.conversao.resumo && r.conversao.resumo.ajusteMigracao) || {};
    const linha = [
      r.uid, r.resultado, r.motivo, v.status,
      c.entradas?.legado, c.entradas?.v2, c.saidas?.legado, c.saidas?.v2, c.reservaHistorico?.legado, c.reservaHistorico?.v2,
      c.contas?.legado, c.contas?.v2, c.categorias?.legado, c.categorias?.v2, c.desafios?.legado, c.desafios?.v2,
      s.entradas?.legadoCentavos, s.entradas?.v2Centavos, s.saidas?.legadoCentavos, s.saidas?.v2Centavos,
      leg.saldo, nov.saldo, leg.reserva, nov.reserva, leg.divida, nov.divida, aj.saldo, aj.reserva,
      (v.divergencias || []).length, (v.revisao || []).length,
    ];
    appendFileSync(this.arquivoCsv, linha.map(csv).join(",") + "\n");
  }

  finalizar(resumo) {
    writeFileSync(join(this.pasta, "resumo.json"), JSON.stringify(resumo, null, 2));
  }
}
