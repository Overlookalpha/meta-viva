// Razão (ledger) do Meta Viva V2.
//
// Cada movimento é um documento imutável em usuarios/{uid}/movimentos/{id}
// com "efeitos" em centavos sobre três carteiras: saldo, reserva e divida.
// Saldo, reserva e dívida deixam de ser números soltos que o navegador
// sobrescreve: passam a ser a SOMA dos efeitos dos movimentos.
//
// Vantagens para web + iOS + Android usando o mesmo backend:
//  - cada operação vira UM documento novo (append-only) -> dois aparelhos
//    não sobrescrevem o trabalho um do outro (o problema do array único);
//  - uma operação que mexe em duas carteiras (ex.: guardar na reserva) é
//    atômica por natureza;
//  - as regras do Firestore validam que os efeitos batem com o tipo
//    (ver efeitosValidos em firebase/firestore.rules — mesma tabela).

export const CARTEIRAS = Object.freeze(["saldo", "reserva", "divida"]);

/**
 * Tabela de efeitos por tipo, para movimentos criados pelo site/app.
 * v = valorCentavos (sempre > 0). Mantenha IGUAL a firebase/firestore.rules.
 */
const TABELA_EFEITOS = Object.freeze({
  entrada: (v) => ({ saldo: v }),
  saida: (v) => ({ saldo: -v }),
  conta_paga: (v) => ({ saldo: -v }),
  reserva_deposito: (v) => ({ saldo: -v, reserva: v }),
  desafio_parcela: (v) => ({ saldo: -v, reserva: v }),
  reserva_saque: (v) => ({ reserva: -v }),
  emprestimo_interno: (v) => ({ reserva: -v, saldo: v, divida: v }),
  emprestimo_pagamento: (v) => ({ saldo: -v, reserva: v, divida: -v }),
  ajuste_saldo_credito: (v) => ({ saldo: v }),
  ajuste_saldo_debito: (v) => ({ saldo: -v }),
});

/** Tipos que o site/app podem criar (regras do Firestore aceitam só estes). */
export const TIPOS_MOVIMENTO_CLIENTE = Object.freeze(Object.keys(TABELA_EFEITOS));

/** Tipos que só a migração (Admin SDK) cria. */
export const TIPOS_MOVIMENTO_MIGRACAO = Object.freeze(["entrada", "saida", "reserva_movimento_legado", "ajuste_migracao"]);

export function efeitosPara(tipo, valorCentavos) {
  const f = TABELA_EFEITOS[tipo];
  if (!f) throw new Error("Tipo de movimento desconhecido: " + tipo);
  if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) {
    throw new RangeError("valorCentavos deve ser inteiro positivo");
  }
  return f(valorCentavos);
}

/** Um movimento entra na soma se não foi anulado e (se migrado) ainda existe no legado. */
export function movimentoConta(mov) {
  if (!mov || mov.anulado === true) return false;
  if (mov.sincronizacao && mov.sincronizacao.presenteNoLegado === false) return false;
  return true;
}

/** Soma dos efeitos de uma lista de movimentos -> { saldo, reserva, divida } em centavos. */
export function somarCarteiras(movimentos) {
  const total = { saldo: 0, reserva: 0, divida: 0 };
  for (const mov of movimentos) {
    if (!movimentoConta(mov)) continue;
    const efeitos = mov.efeitos || {};
    for (const carteira of CARTEIRAS) {
      const v = efeitos[carteira];
      if (v === undefined) continue;
      if (!Number.isSafeInteger(v)) throw new TypeError(`Efeito inválido em ${carteira}: ${v}`);
      total[carteira] += v;
    }
  }
  return total;
}
