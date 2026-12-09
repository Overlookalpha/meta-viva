import test from 'node:test';import assert from 'node:assert/strict';
import {criarClienteFirestore} from '../services/stripe-webhook/lib/firestore-rest.mjs';
import {applyEvent} from '../services/stripe-webhook/lib/test-billing.mjs';
const now=Date.now();
test('transação real do emulador impede duplicação concorrente e mantém o cadastro intacto',async()=>{
 assert.ok(process.env.FIRESTORE_EMULATOR_HOST);const fs=criarClienteFirestore({projectId:'demo-meta-stripe-audit',emuladorHost:process.env.FIRESTORE_EMULATOR_HOST,obterToken:async()=>''});
 const original={nome:'Fictício',saldo:123.45,contas:[{nome:'preservada',valor:35}],assinaturaAtiva:false};
 await fs.gravar([{caminho:'usuarios/ficticio',campos:original},{caminho:'stripeTesteClientes/cus_test',campos:{uid:'ficticio'}}]);
 const event={id:'evt_concorrente',created:Math.floor(now/1000),livemode:false,type:'invoice.paid',data:{object:{subscription:'sub_test'}}};
 const deps={fs,now:()=>now,testAllowed:()=>true,stripe:async()=>({id:'sub_test',customer:'cus_test',status:'active',current_period_end:now/1000+3600,latest_invoice:{paid:true},livemode:false})};
 const results=await Promise.all([applyEvent(event,deps),applyEvent(event,deps)]);assert.ok(results.some(r=>r.estado==='duplicado'));assert.ok(results.some(r=>r.estado==='processado'));assert.deepEqual(await fs.ler('usuarios/ficticio'),original);assert.equal((await fs.ler('stripeTesteAssinaturas/ficticio')).ativa,true);
});
