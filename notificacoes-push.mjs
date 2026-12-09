export function motivoIndisponivel(w=window,n=navigator){
 const ios=/iPad|iPhone|iPod/.test(n.userAgent)||(n.platform==='MacIntel'&&n.maxTouchPoints>1);
 if(ios&&!w.matchMedia('(display-mode: standalone)').matches&&!n.standalone)return 'No iPhone, adicione o Meta Viva à Tela de Início e abra pelo ícone para permitir notificações.';
 if(!w.isSecureContext||!('Notification'in w)||!('serviceWorker'in n)||!('PushManager'in w))return 'Este navegador não oferece notificações neste aparelho. Você pode usar os avisos pelo Telegram.';
 if(w.Notification.permission==='denied')return 'As notificações estão bloqueadas. Permita-as nas definições do navegador ou do aparelho.';
 return '';
}
export function criarControlesPush(api){
 const {auth,db,doc,updateDoc}=api;
 const button=document.getElementById('permitirNotificacoes'),off=document.getElementById('desativarNotificacoes'),status=document.getElementById('estadoNotificacoes');let busy=false;
 const key='meta-viva-push-device-v1';
 const stored=()=>{try{return JSON.parse(localStorage.getItem(key)||'null');}catch{return null;}};
 const say=s=>{status.textContent=s;};
 async function refresh(){
  const reason=motivoIndisponivel();const info=stored();const enabled=info&&info.uid===auth.currentUser?.uid&&window.Notification?.permission==='granted';
  button.disabled=busy||!!reason;off.hidden=!info;off.disabled=busy;
  button.textContent=enabled?'Atualizar permissão neste aparelho':'Permitir notificações neste aparelho';
  say(reason|| (enabled?'Notificações ativadas neste aparelho. Avisos de contas a vencer e atrasadas, sem valores na tela bloqueada.':'Ative para receber lembretes mesmo com o aplicativo fechado. A entrega depende da conexão e das definições do aparelho.'));
 }
 async function deactivate(){
  const info=stored();const registration=await navigator.serviceWorker.ready;const sub=await registration.pushManager.getSubscription();
  if(sub)await sub.unsubscribe();
  if(info&&auth.currentUser?.uid===info.uid)await updateDoc(doc(db,'usuarios',info.uid),{['webPushSubscriptions.'+info.id+'.active']:false});
  localStorage.removeItem(key);
 }
 async function activate(){
  if(busy)return;const user=auth.currentUser;if(!user){say('Entre na sua conta antes de ativar.');return;}
  const reason=motivoIndisponivel();if(reason){say(reason);return;}
  busy=true;button.disabled=true;
  try{
   const permission=await Notification.requestPermission();if(permission!=='granted'){say('Permissão não concedida. Nenhum aviso foi ativado.');return;}
   const response=await fetch('./push-config.json',{cache:'no-store'});if(!response.ok)throw Error('Configuração indisponível.');const config=await response.json();
   if(auth.currentUser?.uid!==user.uid)throw Error('A conta mudou. Tente novamente.');
   const registration=await navigator.serviceWorker.ready;
   const previous=stored();if(previous&&previous.uid!==user.uid){const old=await registration.pushManager.getSubscription();if(old)await old.unsubscribe();localStorage.removeItem(key);}
   const raw=config.publicKey.replace(/-/g,'+').replace(/_/g,'/');const publicKey=Uint8Array.from(atob(raw+'='.repeat((4-raw.length%4)%4)),c=>c.charCodeAt(0));
   const sub=await registration.pushManager.getSubscription()||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKey});
   const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(sub.endpoint));const id=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
   if(auth.currentUser?.uid!==user.uid){await sub.unsubscribe();throw Error('A conta mudou. Tente novamente.');}
   try{await updateDoc(doc(db,'usuarios',user.uid),{['webPushSubscriptions.'+id]:{active:true,subscription:sub.toJSON(),enabledAt:new Date().toISOString()}});}catch{await sub.unsubscribe();throw Error('Não foi possível guardar a permissão na sua conta. Nenhum aviso foi ativado.');}
   localStorage.setItem(key,JSON.stringify({uid:user.uid,id}));await refresh();
  }catch(e){say(e.message||'Não foi possível ativar. Tente novamente.');}
  finally{busy=false;button.disabled=false;}
 }
 button.addEventListener('click',activate);off.addEventListener('click',async()=>{if(busy)return;busy=true;off.disabled=true;try{await deactivate();say('Notificações desativadas neste aparelho.');off.hidden=true;}catch{say('Não foi possível concluir. Confira a conexão e tente novamente.');}finally{busy=false;off.disabled=false;}});
 void refresh();return {refresh,deactivate};
}

