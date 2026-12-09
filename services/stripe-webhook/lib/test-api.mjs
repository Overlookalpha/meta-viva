import {verificarIdToken,tokenDoCabecalho,criarProvedorDeChaves,TokenInvalidoError} from './firebase-id-token.mjs';
import {formularioStripe} from './assinatura-api.mjs';
import {COLLECTIONS,tester,stripeClient,accessSnapshot,idem} from './test-billing.mjs';
export function createTestAPI({action,env,fs,keys=criarProvedorDeChaves(),stripe=(...a)=>stripeClient(env)(...a),now=()=>Date.now()}){
 const respond=(req,status,data)=>{const origin=req.headers.get('origin'),allowed=String(env('APP_ORIGENS')||'').split(',').map(x=>x.trim());return Response.json(data,{status,headers:{'Cache-Control':'no-store',...(allowed.includes(origin)?{'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS',Vary:'Origin'}:{})}});};
 return async req=>{
  const origin=req.headers.get('origin'),allowed=String(env('APP_ORIGENS')||'').split(',').map(x=>x.trim());
  if(origin&&!allowed.includes(origin))return respond(req,403,{erro:'origem_nao_permitida'});
  if(req.method==='OPTIONS')return new Response(null,{status:204,headers:{'Access-Control-Allow-Origin':origin||'', 'Access-Control-Allow-Headers':'Authorization, Content-Type','Access-Control-Allow-Methods':'POST, OPTIONS',Vary:'Origin'}});
  if(req.method!=='POST')return respond(req,405,{erro:'metodo_nao_permitido'});
  let user;try{user=await verificarIdToken(tokenDoCabecalho(req),{projectId:env('FIREBASE_PROJECT_ID'),chaves:keys});}catch{return respond(req,401,{erro:'nao_autenticado'});}
  if(!/^[A-Za-z0-9_-]{1,128}$/.test(user.uid))return respond(req,401,{erro:'nao_autenticado'});
  const authorized=tester(user.uid,env);
  if(!authorized)return respond(req,action==='status'?200:403,{testMode:true,testAllowed:false,erro:action==='status'?null:'teste_restrito'});
  try{
   const database=fs(),path=COLLECTIONS.subscriptions+'/'+user.uid;let state=await database.ler(path);
   const app=env('APP_URL');if(!app||!app.startsWith('https://'))throw Error('APP_URL ausente');
   if(state?.stripeCustomerId){
    const map=await database.ler(COLLECTIONS.customers+'/'+state.stripeCustomerId);if(map?.uid!==user.uid)throw Error('Cliente divergente');
    const subs=await stripe('/subscriptions?customer='+encodeURIComponent(state.stripeCustomerId)+'&status=all&limit=5&expand[]=data.latest_invoice');
    const latest=(subs.data||[]).filter(s=>s.livemode===false).sort((a,b)=>b.created-a.created)[0];
    if(latest){
     const snapshot=accessSnapshot(latest,now());if(snapshot.stripeCustomerId!==state.stripeCustomerId)throw Error('Cliente divergente');
     const reconciled=await database.emTransacao(async tx=>{
      const current=await tx.ler(path);if(current?.stripeCustomerId!==snapshot.stripeCustomerId)throw Error('Cliente divergente');
      if(Number(current.stripeCriadoEm||0)>snapshot.stripeCriadoEm)return {escritas:[],effective:current};
      const normalized=v=>v instanceof Date?v.getTime():v;
      if(Object.entries(snapshot).every(([k,v])=>normalized(current[k])===normalized(v)))return {escritas:[],effective:current};
      return {effective:{...current,...snapshot},escritas:[{caminho:path,mesclar:true,campos:{...snapshot,atualizadoEm:new Date(now())}}]};
     });state=reconciled.effective||{...state,...snapshot};
    }
   }
   if(action==='status')return respond(req,200,{testMode:true,testAllowed:true,subscription:state?{active:!!state.ativa,status:state.status,periodEnd:state.periodoAtualFim?.toISOString?.()||null,cancelAtPeriodEnd:!!state.cancelarNoFimDoPeriodo}:null});
   if(action==='portal'){
    const customer=state?.stripeCustomerId;if(!customer)return respond(req,404,{erro:'sem_assinatura'});
    const map=await database.ler(COLLECTIONS.customers+'/'+customer);if(map?.uid!==user.uid)throw Error('Cliente divergente');
    const session=await stripe('/billing_portal/sessions',{method:'POST',body:formularioStripe({customer,return_url:app,...(env('STRIPE_TEST_PORTAL_CONFIGURATION')?{configuration:env('STRIPE_TEST_PORTAL_CONFIGURATION')}:{})})});
    if(!/^https:\/\/billing\.stripe\.com\//.test(session.url||''))throw Error('Link inválido');return respond(req,200,{url:session.url,testMode:true});
   }
   if(action!=='checkout')return respond(req,404,{erro:'rota_invalida'});
   let input;try{input=await req.json();}catch{return respond(req,400,{erro:'moeda_invalida'});}
   const currency=input?.currency??'eur';if(!['eur','brl'].includes(currency))return respond(req,400,{erro:'moeda_invalida'});
   if(state?.ativa)return respond(req,409,{erro:'assinatura_ja_ativa'});
   const priceId=env(currency==='brl'?'STRIPE_PRICE_ID_BRL':'STRIPE_PRICE_ID');if(!/^price_[A-Za-z0-9]+$/.test(priceId||''))throw Error('Preço de teste ausente');
   const price=await stripe('/prices/'+priceId);if(price.livemode!==false||price.type!=='recurring'||!price.active||price.unit_amount<=0||price.currency!==currency)throw Error('Preço inválido');
   if(state?.pendingCheckoutId){const pending=await stripe('/checkout/sessions/'+encodeURIComponent(state.pendingCheckoutId));if(pending.status==='open'&&pending.expires_at*1000>now()){
    if((state.pendingCurrency||'eur')===currency&&/^https:\/\/checkout\.stripe\.com\//.test(pending.url||''))return respond(req,200,{url:pending.url,testMode:true});
    await stripe('/checkout/sessions/'+encodeURIComponent(state.pendingCheckoutId)+'/expire',{method:'POST'});
   }}
   const customer=await stripe('/customers',{method:'POST',body:formularioStripe({metadata:{uid:user.uid,app:'meta-viva-teste'}}),idempotency:idem('customer:'+user.uid+':'+currency)});
   if(customer.livemode!==false||!/^cus_[A-Za-z0-9]+$/.test(customer.id||''))throw Error('Cliente inválido');
   await database.emTransacao(async tx=>{const map=await tx.ler(COLLECTIONS.customers+'/'+customer.id);if(map&&map.uid!==user.uid)throw Error('Cliente divergente');return {escritas:[{caminho:COLLECTIONS.customers+'/'+customer.id,mesclar:true,campos:{uid:user.uid,livemode:false}}]};});
   await database.emTransacao(async tx=>{const current=await tx.ler(path);if(current?.ativa)throw Error('Assinatura já ativa');return {escritas:[{caminho:path,mesclar:true,campos:{uid:user.uid,stripeCustomerId:customer.id,livemode:false,...(current?.stripeCustomerId!==customer.id?{ativa:false,status:'aguardando',stripeSubscriptionId:null,stripeCriadoEm:0,ultimoEventoCriadoEm:0,periodoAtualFim:new Date(0),cancelarNoFimDoPeriodo:false}: {})}}]};});
   const session=await stripe('/checkout/sessions',{method:'POST',idempotency:idem('checkout:'+user.uid+':'+priceId+':'+Math.floor(now()/1800000)),body:formularioStripe({mode:'subscription',customer:customer.id,line_items:[{price:priceId,quantity:1}],client_reference_id:user.uid,metadata:{uid:user.uid},subscription_data:{metadata:{uid:user.uid}},success_url:app+'?assinatura=sucesso',cancel_url:app+'?assinatura=cancelada'})});
   if(session.livemode!==false||!/^https:\/\/checkout\.stripe\.com\//.test(session.url||''))throw Error('Checkout inválido');
   await database.emTransacao(async tx=>{await tx.ler(path);return {escritas:[{caminho:path,mesclar:true,campos:{pendingCheckoutId:session.id,pendingCurrency:currency}}]};});
   return respond(req,200,{url:session.url,testMode:true});
  }catch{console.error('[stripe-teste] Consulta ou criação não concluída.');return respond(req,503,{erro:'assinatura_teste_indisponivel',testMode:true});}
 };
}
