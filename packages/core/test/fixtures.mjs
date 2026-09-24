// Documentos legados de exemplo, no MESMO formato que o index.html grava
// em usuarios/{uid}. Nenhum dado real: tudo inventado para teste.
import { createHash } from "node:crypto";

export const sha256 = (t) => createHash("sha256").update(t, "utf8").digest("hex");

/** Imita um Timestamp do Firestore (Admin SDK). */
export class TimestampFalso {
  constructor(seconds, nanoseconds = 0) {
    this.seconds = seconds;
    this.nanoseconds = nanoseconds;
  }
  toMillis() { return this.seconds * 1000 + Math.floor(this.nanoseconds / 1e6); }
  toDate() { return new Date(this.toMillis()); }
}

/** Usuário "limpo": todos os valores com no máximo 2 casas. */
export function legadoLimpo() {
  return {
    nome: "Ana Teste",
    email: "ana@example.test",
    criadoEm: new TimestampFalso(1780000000),
    rendaBase: 2000,
    moeda: "€",
    perfil: "Em Evolução",
    meta: 200,
    // saldo não bate com o histórico de propósito: ajuste manual (+50)
    // e transferência para a reserva (-300) nunca geraram lançamentos.
    saldo: 0.1 + 0.2 + 1000 + 250 - 150.25 + 50 - 300 - 0.3,
    reserva: 300,
    divida: 0,
    entradas: [
      { cliente: "Salário", valor: 1000, data: "05/08/2026", hora: "09:15:00", mes: 8, ano: 2026 },
      { cliente: "Troco", valor: 0.1 + 0.2, data: "06/08/2026", hora: "10:00:00", mes: 8, ano: 2026 },
      // lançamento antigo, sem mes/ano (o app atual lê da data em texto)
      { cliente: "Freela", valor: 250, data: "01/07/2026", hora: "08:00:00" },
    ],
    saidas: [
      { data: "10/08/2026", hora: "12:00:00", categoria: "Essencial", subcategoria: "Mercado", valor: 150.25, mes: 8, ano: 2026 },
      { data: "11/08/2026", hora: "12:00:00", categoria: "Contas", subcategoria: "Luz", valor: 0.3, mes: 8, ano: 2026 },
    ],
    reservaHistorico: [{ data: "12/08/2026", hora: "13:00:00", mes: 8, ano: 2026, valor: 300 }],
    categorias: [
      { nome: "Essencial", piso: 900, subcategorias: [{ nome: "Mercado", total: 150.25 }, { nome: "Farmácia", total: 0 }] },
      { nome: "Fixos", piso: 500, subcategorias: [{ nome: "Luz", total: 0 }] },
    ],
    contas: [
      {
        nome: "Internet", valor: 35.9, vencimento: "2026-09-30", paga: false,
        categoria: "Fixos", subcategoria: "Luz", tipoPagamento: "upload",
        anexo: { provedor: "supabase", nome: "fatura.pdf", tipo: "application/pdf", tamanho: 1234, caminho: "uid-teste/1_fatura.pdf" },
        alertas: { d3: false, d2: false, d1: false, hoje: false, vencida: false },
        telegramAlertas: { d3: true, d2: false, d1: false, hoje: false, vencida: false },
      },
    ],
    desafios: [{ nome: "Viagem", valorTotal: 600, partes: 6, valorParcela: 100, parcelasPagas: 2, emoji: "✈️" }],
    sistema10: { ativo: true, pendenteEntradas: 100, pendenteSaidas: 15.03 },
    tema: "azul",
    foto: "data:image/jpeg;base64,AAAA",
    fundoPersonalizado: "",
    mesReferenciaCategorias: 8,
    anoReferenciaCategorias: 2026,
    telegramChatId: 123456,
    assinaturaAtiva: false,
  };
}

/** Usuário com as "esquisitices" reais que o legado permite. */
export function legadoComEsquisitices() {
  const d = legadoLimpo();
  d.moeda = "R$";
  // 100 / 3 = 33.333... (parcela de desafio) -> fração de centavo real
  d.desafios.push({ nome: "Celular", valorTotal: 100, partes: 3, valorParcela: 100 / 3, parcelasPagas: 1, emoji: "📱" });
  d.saldo = d.saldo - 100 / 3;
  d.reserva = d.reserva + 100 / 3 - 40;
  // saque da reserva: aparece em saidas E em reservaHistorico
  d.saidas.push({ data: "15/08/2026", hora: "18:00:00", categoria: "Reserva", subcategoria: "Saque - investimento", valor: 40, mes: 8, ano: 2026 });
  d.reservaHistorico.push({ data: "15/08/2026", hora: "18:00:00", mes: 8, ano: 2026, valor: -40 });
  d.reservaHistorico.push({ data: "14/08/2026", hora: "18:00:00", mes: 8, ano: 2026, valor: 100 / 3 });
  // dois lançamentos idênticos (mesmo segundo) precisam virar dois documentos
  d.entradas.push({ cliente: "Pix", valor: 10, data: "20/08/2026", hora: "10:00:00", mes: 8, ano: 2026 });
  d.entradas.push({ cliente: "Pix", valor: 10, data: "20/08/2026", hora: "10:00:00", mes: 8, ano: 2026 });
  d.saldo += 20;
  return d;
}

/** Congela recursivamente — qualquer tentativa de alterar lança erro. */
export function congelarProfundo(obj) {
  if (obj && typeof obj === "object" && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) congelarProfundo(v);
  }
  return obj;
}

/** Simula a gravação: organiza os documentos convertidos como o banco devolveria. */
export function comoLidoDoBanco(documentos) {
  const v2 = { movimentos: [], contas: [], categorias: [], desafios: [], config: { perfil: null, aparencia: null, carteiras: null } };
  for (const { caminho, dados } of documentos) {
    const partes = caminho.split("/");
    const colecao = partes[2];
    const id = partes[3];
    const copia = structuredClone(dados);
    if (colecao === "config") v2.config[id] = copia;
    else v2[colecao].push({ id, dados: copia });
  }
  return v2;
}
