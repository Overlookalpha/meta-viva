import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
import {motivoIndisponivel,criarControlesPush} from '../notificacoes-push.mjs';
test('iPhone fora da tela inicial e navegador bloqueado recebem instruções claras',()=>{
 assert.match(motivoIndisponivel({matchMedia:()=>({matches:false})},{userAgent:'iPhone'}),/Tela de Início/);
 assert.match(motivoIndisponivel({isSecureContext:true,Notification:{permission:'denied'},PushManager:{}},{userAgent:'x',serviceWorker:{}}),/bloqueadas/);
});
test('não solicita permissão automaticamente nem sem conta; negar não grava dados',async()=>{
 const nodes={};for(const id of ['permitirNotificacoes','desativarNotificacoes','estadoNotificacoes'])nodes[id]={addEventListener(e,fn){this[e]=fn;}};
 globalThis.document={getElementById:id=>nodes[id]};globalThis.localStorage={getItem:()=>null};let asks=0,writes=0;
 globalThis.window={isSecureContext:true,Notification:{permission:'default'},PushManager:{}};globalThis.Notification={requestPermission:async()=>{asks++;return 'denied';}};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'x',serviceWorker:{}}});
 const api={auth:{currentUser:null},updateDoc:()=>writes++};criarControlesPush(api);assert.equal(asks,0);
 await nodes.permitirNotificacoes.click();assert.equal(asks,0);api.auth.currentUser={uid:'fictional'};await nodes.permitirNotificacoes.click();assert.equal(asks,1);assert.equal(writes,0);assert.match(nodes.estadoNotificacoes.textContent,/não concedida/);
});
test('push não expõe conteúdo financeiro e clique só abre o próprio site',async()=>{
 const events={},shown=[];const ctx={URL,self:{addEventListener:(k,fn)=>events[k]=fn,skipWaiting(){},registration:{scope:'https://overlookalpha.github.io/meta-viva/',showNotification:async(...a)=>shown.push(a)},clients:{claim(){}}}};
 vm.createContext(ctx);vm.runInContext(fs.readFileSync('service-worker.js','utf8'),ctx);let task;events.push({data:{json:()=>({body:'SEGREDO',url:'https://evil.test'})},waitUntil:p=>task=p});await task;
 assert.equal(shown.length,1);assert.doesNotMatch(JSON.stringify(shown),/SEGREDO|evil|R\$/);assert.match(shown[0][1].body,/contas/);
});
test('todos os scripts da página continuam sintaticamente válidos',()=>{const html=fs.readFileSync('index.html','utf8');for(const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)){if(m[1].includes('module'))new vm.SourceTextModule(m[2]);else new vm.Script(m[2]);}});
test('aceitar ativa somente o aparelho da conta e desativar revoga sem alterar contas',async()=>{
 const nodes={};for(const id of ['permitirNotificacoes','desativarNotificacoes','estadoNotificacoes'])nodes[id]={addEventListener(e,fn){this[e]=fn;}};
 globalThis.document={getElementById:id=>nodes[id]};const storage=new Map();globalThis.localStorage={getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)};
 globalThis.window={isSecureContext:true,Notification:{permission:'granted'},PushManager:{}};globalThis.Notification={permission:'granted',requestPermission:async()=>'granted'};
 const sub={endpoint:'https://fcm.googleapis.com/fcm/send/fictional',toJSON:()=>({endpoint:sub.endpoint,keys:{auth:'fictional',p256dh:'fictional'}}),unsubscribe:async()=>{unsubscribed++;return true;}};let unsubscribed=0;const writes=[];
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'test',serviceWorker:{ready:Promise.resolve({pushManager:{getSubscription:async()=>sub}})}}});
 globalThis.fetch=async()=>({ok:true,json:async()=>({publicKey:'BA'})});const auth={currentUser:{uid:'fictional-user'}};
 const panel=criarControlesPush({auth,db:{},doc:(_,collection,uid)=>collection+'/'+uid,updateDoc:async(ref,value)=>writes.push({ref,value})});
 await nodes.permitirNotificacoes.click();assert.equal(writes.length,1);assert.equal(writes[0].ref,'usuarios/fictional-user');assert.ok(Object.keys(writes[0].value)[0].startsWith('webPushSubscriptions.'));assert.equal(storage.size,1);
 await panel.deactivate();assert.equal(unsubscribed,1);assert.equal(storage.size,0);assert.equal(Object.values(writes[1].value)[0],false);assert.doesNotMatch(JSON.stringify(writes),/"contas"|saldo|pagamento/);
});
