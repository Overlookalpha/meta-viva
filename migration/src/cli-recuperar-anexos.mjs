#!/usr/bin/env node
// Recuperação dos anexos presos no Supabase antigo -> Firebase Storage.
// PREPARADO, NÃO EXECUTADO. Só faz sentido se o projeto Supabase voltar a
// responder (ver docs/v2/RECUPERACAO-ANEXOS-SUPABASE.md).
//
//   Simular (só consulta se cada arquivo existe no Supabase):
//     SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... \
//     node src/cli-recuperar-anexos.mjs --projeto meta-viva --inventario relatorios/<inv>/inventario.json
//   Copiar (mesmas travas da migração):
//     ... --gravar --confirmar-projeto meta-viva --backup-manifesto <manifesto.json>
//
// Garantias: nunca apaga nada no Supabase; nunca sobrescreve no Firebase
// (ifGenerationMatch: 0); nunca altera usuarios/{uid}. O vínculo
// anexo antigo -> cópia nova fica em migracaoAnexos/{id} (coleção nova).

import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { getStorage } from "firebase-admin/storage";
import { getApp } from "firebase-admin/app";
import { lerArgumentos, conectarFirestore, sha256, registrar } from "./util.mjs";
import { decidirModo } from "./seguranca.mjs";
import { EscritorSeguro } from "./escritor-seguro.mjs";

export function destinoFirebase(uid, caminhoSupabase) {
  const seguro = String(caminhoSupabase).split("/").map((p) => p.replace(/[^A-Za-z0-9._-]/g, "_")).join("/");
  return `usuarios/${uid}/anexos/legado-supabase/${seguro}`;
}

export function idRegistro(uid, caminhoSupabase) {
  return sha256(uid + "\u0000" + caminhoSupabase).slice(0, 32);
}

/**
 * @param {object} p
 * @param {{uid:string, anexosSupabase:{caminho:string,nome:string}[]}[]} p.usuarios  (do inventário)
 * @param {typeof fetch} p.fetch
 * @param {{file:(caminho:string)=>{save:Function, exists:Function}}|null} p.bucket  null em simular
 */
export async function recuperarAnexos({ usuarios, supabaseUrl, chaveServico, bucketSupabase = "contas", fetch: f = fetch, bucket = null, escritor, agora = new Date() }) {
  const resultados = [];
  const cabecalhos = { Authorization: `Bearer ${chaveServico}`, apikey: chaveServico };
  for (const u of usuarios) {
    for (const anexo of u.anexosSupabase || []) {
      const r = { uid: u.uid, caminhoSupabase: anexo.caminho, destino: destinoFirebase(u.uid, anexo.caminho), estado: null };
      try {
        if (!anexo.caminho || !anexo.caminho.startsWith(u.uid + "/")) {
          r.estado = "caminho_inesperado"; // não pertence ao dono: não copia
        } else if (escritor.modo === "simular") {
          const resp = await f(`${supabaseUrl}/storage/v1/object/info/${bucketSupabase}/${anexo.caminho}`, { headers: cabecalhos });
          r.estado = resp.ok ? "disponivel_no_supabase" : `indisponivel_http_${resp.status}`;
        } else {
          const arquivo = bucket.file(r.destino);
          const [jaExiste] = await arquivo.exists();
          if (jaExiste) {
            r.estado = "ja_copiado";
          } else {
            const resp = await f(`${supabaseUrl}/storage/v1/object/${bucketSupabase}/${anexo.caminho}`, { headers: cabecalhos });
            if (!resp.ok) {
              r.estado = `indisponivel_http_${resp.status}`;
            } else {
              const conteudo = Buffer.from(await resp.arrayBuffer());
              r.sha256 = createHash("sha256").update(conteudo).digest("hex");
              r.tamanho = conteudo.length;
              await arquivo.save(conteudo, {
                resumable: false,
                contentType: resp.headers.get("content-type") || "application/octet-stream",
                metadata: { metadata: { origem: "supabase", caminhoSupabase: anexo.caminho, sha256: r.sha256 } },
                preconditionOpts: { ifGenerationMatch: 0 },
              });
              r.estado = "copiado";
            }
          }
          if (r.estado === "copiado" || r.estado === "ja_copiado") {
            await escritor.gravar([{
              op: "set",
              caminho: `migracaoAnexos/${idRegistro(u.uid, anexo.caminho)}`,
              dados: { uid: u.uid, caminhoSupabase: anexo.caminho, caminhoFirebase: r.destino, sha256: r.sha256 ?? null, tamanho: r.tamanho ?? null, estado: r.estado, atualizadoEm: agora },
            }]);
          }
        }
      } catch (e) {
        r.estado = "erro";
        r.erro = e.message;
      }
      resultados.push(r);
    }
  }
  return resultados;
}

if (process.argv[1]?.endsWith("cli-recuperar-anexos.mjs")) {
  (async () => {
    const args = lerArgumentos(process.argv.slice(2));
    const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
    if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) throw new Error("Defina SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY (nunca no Git).");
    if (!args.inventario) throw new Error("Informe --inventario <inventario.json> (gerado por cli-inventario.mjs)");
    const modo = decidirModo(args);
    const db = conectarFirestore(args.projeto);
    const escritor = new EscritorSeguro({ db: modo === "gravar" ? db : null, modo });
    const bucket = modo === "gravar" ? getStorage(getApp("metaviva-" + args.projeto)).bucket(args["bucket-firebase"] || `${args.projeto}.firebasestorage.app`) : null;
    const { usuarios } = JSON.parse(readFileSync(args.inventario, "utf8"));
    const resultados = await recuperarAnexos({ usuarios, supabaseUrl: SUPABASE_URL, chaveServico: SUPABASE_SERVICE_ROLE_KEY, bucket, escritor });
    const porEstado = {};
    for (const r of resultados) porEstado[r.estado] = (porEstado[r.estado] || 0) + 1;
    process.stdout.write(JSON.stringify({ modo, porEstado, resultados }, null, 2) + "\n");
  })().catch((e) => { registrar("ERRO: " + e.message); process.exitCode = 2; });
}
