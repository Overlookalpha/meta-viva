import test from "node:test";
import assert from "node:assert/strict";
import { criarClienteFirestore } from "../../stripe-webhook/lib/firestore-rest.mjs";

function clienteCom(respostas) {
  const chamadas = [];
  const fs = criarClienteFirestore({
    projectId: "demo-metaviva",
    obterToken: async () => "tok",
    fetch: async (url, op) => {
      chamadas.push({ url, corpo: op.body ? JSON.parse(op.body) : null });
      const r = respostas.shift();
      return { ok: r.status < 300, status: r.status, json: async () => r.json };
    },
  });
  return { fs, chamadas };
}

test("firestore-rest: buscar monta filtro composto e decodifica documentos", async () => {
  const { fs, chamadas } = clienteCom([{ status: 200, json: [{ document: { name: "x/billingPagamentos/p1", fields: { uid: { stringValue: "ana" }, valorCentavos: { integerValue: "1990" } } } }, { readTime: "t" }] }]);
  const r = await fs.buscar("billingPagamentos", [["uid", "==", "ana"], ["estado", "==", "pendente"]]);
  assert.deepEqual(r, [{ id: "p1", dados: { uid: "ana", valorCentavos: 1990 } }]);
  const q = chamadas[0].corpo.structuredQuery;
  assert.equal(q.where.compositeFilter.op, "AND");
  assert.deepEqual(q.where.compositeFilter.filters[1].fieldFilter, { field: { fieldPath: "estado" }, op: "EQUAL", value: { stringValue: "pendente" } });
});

test("firestore-rest: transação repete em conflito (409) e usa o id da transação em leituras e commit", async () => {
  const { fs, chamadas } = clienteCom([
    { status: 200, json: { transaction: "T1" } },
    { status: 200, json: [{ missing: "x/assinaturas/ana" }] }, // ler via batchGet (não existe)
    { status: 409, json: {} },               // commit conflitou
    { status: 200, json: { transaction: "T2" } },
    { status: 200, json: [{ found: { name: "x/assinaturas/ana", fields: { versaoBilling: { integerValue: "4" } } } }] },
    { status: 200, json: {} },               // commit ok
  ]);
  let rodadas = 0;
  const r = await fs.emTransacao(async (tx) => {
    rodadas++;
    const atual = await tx.ler("assinaturas/ana");
    return { escritas: [{ caminho: "assinaturas/ana", mesclar: true, campos: { versaoBilling: (atual ? atual.versaoBilling : 0) + 1 } }], valor: rodadas };
  });
  assert.equal(r.valor, 2);
  assert.ok(chamadas[1].url.endsWith("/documents:batchGet"));
  assert.deepEqual(chamadas[1].corpo, { documents: ["projects/demo-metaviva/databases/(default)/documents/assinaturas/ana"], transaction: "T1" });
  assert.equal(chamadas[5].corpo.transaction, "T2");
  assert.deepEqual(chamadas[5].corpo.writes[0].updateMask, { fieldPaths: ["versaoBilling"] });
  assert.equal(chamadas[5].corpo.writes[0].update.fields.versaoBilling.integerValue, "5"); // leu 4 na 2ª rodada
});

test("firestore-rest: exigirInexistente vira pré-condição exists=false; erro de commit carrega o status", async () => {
  const { fs, chamadas } = clienteCom([{ status: 400, json: {} }]);
  const erro = await fs.gravar([{ caminho: "billingCheckouts/chk_1", exigirInexistente: true, campos: { uid: "ana" } }]).catch((e) => e);
  assert.equal(erro.status, 400);
  assert.deepEqual(chamadas[0].corpo.writes[0].currentDocument, { exists: false });
});
