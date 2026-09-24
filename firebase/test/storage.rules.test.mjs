// Testes das regras do Storage — rodam SÓ no emulador (projeto demo-metaviva).
import test, { before, after } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { ref, uploadBytes, getBytes, deleteObject } from "firebase/storage";

let env;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-metaviva",
    storage: { rules: readFileSync(new URL("../storage.rules", import.meta.url), "utf8") },
  });
});
after(async () => { await env.cleanup(); });

const st = (uid) => env.authenticatedContext(uid).storage();
const pdf = new Uint8Array([37, 80, 68, 70, 45]); // "%PDF-"

test("Storage: dono envia e lê o próprio anexo; outros não", async () => {
  const caminho = "usuarios/alice/anexos/contas/1_fatura.pdf";
  await assertSucceeds(uploadBytes(ref(st("alice"), caminho), pdf, { contentType: "application/pdf" }));
  await assertSucceeds(getBytes(ref(st("alice"), caminho)));
  await assertFails(getBytes(ref(st("bob"), caminho)));
  await assertFails(uploadBytes(ref(st("bob"), "usuarios/alice/anexos/contas/2.pdf"), pdf, { contentType: "application/pdf" }));
  await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), caminho)));
});

test("Storage: nada é apagado nem sobrescrito", async () => {
  const caminho = "usuarios/alice/anexos/contas/3_conta.pdf";
  await assertSucceeds(uploadBytes(ref(st("alice"), caminho), pdf, { contentType: "application/pdf" }));
  await assertFails(uploadBytes(ref(st("alice"), caminho), pdf, { contentType: "application/pdf" }));
  await assertFails(deleteObject(ref(st("alice"), caminho)));
});

test("Storage: tipo, tamanho, pasta e nome de arquivo são validados", async () => {
  const a = st("alice");
  await assertSucceeds(uploadBytes(ref(a, "usuarios/alice/anexos/contas/foto.jpg"), pdf, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(a, "usuarios/alice/anexos/contas/pagina.html"), pdf, { contentType: "text/html" }));
  await assertFails(uploadBytes(ref(a, "usuarios/alice/anexos/contas/grande.pdf"), new Uint8Array(10 * 1024 * 1024 + 1), { contentType: "application/pdf" }));
  await assertFails(uploadBytes(ref(a, "usuarios/alice/anexos/outra-pasta/x.pdf"), pdf, { contentType: "application/pdf" }));
  await assertFails(uploadBytes(ref(a, "usuarios/alice/anexos/contas/nome com espaço.pdf"), pdf, { contentType: "application/pdf" }));
  await assertFails(uploadBytes(ref(a, "usuarios/alice/anexos/legado-supabase/uid/x.pdf"), pdf, { contentType: "application/pdf" }));
  await assertFails(uploadBytes(ref(a, "raiz.pdf"), pdf, { contentType: "application/pdf" }));
});
