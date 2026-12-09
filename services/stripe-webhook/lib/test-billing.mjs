import {createHash} from 'node:crypto';
import {lerEnv} from './config.mjs';
export const COLLECTIONS={subscriptions:'stripeTesteAssinaturas',customers:'stripeTesteClientes',events:'stripeTesteEventos'};
export const tester=(uid,env=lerEnv)=>String(env('STRIPE_TEST_UIDS')||'').split(',').map(s=>s.trim()).includes(uid);
export function stripeClient(env=lerEnv,f=fetch){
 const key=env('STRIPE_SECRET_KEY');
 if(!key||!(/^(sk|rk)_test_/.test(key)))throw Error('Chave Stripe de TESTE não configurada; produção bloqueada.');
 return async function request(path,{method='GET',body,idempotency}={}){
  if(!path.startsWith('/')||path.includes('://'))throw Error('Caminho inválido');
  const r=await f('https://api.stripe.com/v1'+path,{method,signal:AbortSignal.timeout(12000),headers:{Authorization:'Bearer '+key,...(body?{'Content-Type':'application/x-www-form-urlencoded'}:{}),...(idempotency?{'Idempotency-Key':idempotency}:{})},...(body?{body}:{})});
  if(!r.ok)throw Error('Stripe HTTP '+r.status);const data=await r.json();
  if(data.livemode===true)throw Error('Objeto LIVE recusado');return data;
 };
}
const id=value=>typeof value==='string'?value:value?.id;
export function subscriptionId(event){const x=event.data?.object||{};return event.type.startsWith('customer.subscription.')?x.id:id(x.subscription)||id(x.parent?.subscription_details?.subscription);}
export function accessSnapshot(sub,now=Date.now()){
 if(sub.livemode!==false)throw Error('Assinatura fora do modo teste');
 const item=sub.items?.data?.[0],periodEnd=Number(sub.current_period_end??item?.current_period_end??0)*1000;
 const cancelAt=Number(sub.cancel_at||0)*1000;
 const end=cancelAt>0?Math.min(periodEnd,cancelAt):periodEnd;
 const paid=sub.latest_invoice?.paid===true||sub.latest_invoice?.status==='paid';
 const active=sub.status==='active'&&paid&&end>now;
 const trial=sub.status==='trialing'&&Number(sub.trial_end)*1000>now;
 return {stripeCriadoEm:Number(sub.created||0),ativa:active||trial,status:String(sub.status||'desconhecido'),stripeCustomerId:id(sub.customer),stripeSubscriptionId:sub.id,periodoAtualFim:new Date(end||0),cancelarNoFimDoPeriodo:!!sub.cancel_at_period_end||cancelAt>0,precoId:item?.price?.id||null,livemode:false};
}
export async function resolveSubscription(event,stripe){
 if(event.livemode!==false)throw Error('Evento LIVE ou sem modo explícito recusado');
 let sid=subscriptionId(event);
 if(event.type.startsWith('checkout.session.')){
  const session=await stripe('/checkout/sessions/'+encodeURIComponent(event.data.object.id));
  if(session.mode!=='subscription'||session.livemode!==false)throw Error('Checkout incompatível');sid=id(session.subscription);
 }
 if(!sid||!/^sub_[A-Za-z0-9_]+$/.test(sid))return null;
 return stripe('/subscriptions/'+encodeURIComponent(sid)+'?expand[]=latest_invoice');
}
export async function applyEvent(event,{fs,stripe,testAllowed=tester,now=()=>Date.now()}){
 const accepted=['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.async_payment_failed','customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','invoice.paid','invoice.payment_failed','invoice.payment_action_required'];
 if(!/^evt_[A-Za-z0-9_]+$/.test(event.id||'')||!Number.isFinite(event.created))throw Error('Evento inválido');
 if(event.livemode!==false)throw Error('Modo LIVE bloqueado');
 if(!accepted.includes(event.type))return {estado:'ignorado_tipo'};
 const sub=await resolveSubscription(event,stripe);if(!sub)return {estado:'ignorado_sem_assinatura'};
 const snapshot=accessSnapshot(sub,now()),cid=snapshot.stripeCustomerId;
 if(!/^cus_[A-Za-z0-9_]+$/.test(cid||''))throw Error('Cliente inválido');
 return fs.emTransacao(async tx=>{
  const previous=await tx.ler(COLLECTIONS.events+'/'+event.id);if(previous)return {escritas:[],estado:'duplicado'};
  const map=await tx.ler(COLLECTIONS.customers+'/'+cid),uid=map?.uid;
  // UID/customer mapping is created only by authenticated checkout, never by event metadata.
  if(!uid||!testAllowed(uid))return {escritas:[],estado:'ignorado_sem_vinculo'};
  const current=await tx.ler(COLLECTIONS.subscriptions+'/'+uid);
  if(current?.stripeCustomerId&&current.stripeCustomerId!==cid)return {escritas:[],estado:'ignorado_outro_cliente'};
  if(current?.stripeSubscriptionId&&current.stripeSubscriptionId!==sub.id&&current.ativa)return {escritas:[],estado:'ignorado_outra_assinatura'};
  if(current&&Number(current.ultimoEventoCriadoEm)>event.created)return {escritas:[],estado:'ignorado_antigo'};
  return {estado:'processado',escritas:[{caminho:COLLECTIONS.subscriptions+'/'+uid,mesclar:true,campos:{...snapshot,uid,ultimoEventoId:event.id,ultimoEventoCriadoEm:event.created,atualizadoEm:new Date(now())}},{caminho:COLLECTIONS.events+'/'+event.id,exigirInexistente:true,campos:{tipo:event.type,uid,criadoNoStripeEm:event.created,livemode:false,processadoEm:new Date(now())}}]};
 });
}
export const idem=value=>'meta-viva-test-'+createHash('sha256').update(value).digest('hex');
