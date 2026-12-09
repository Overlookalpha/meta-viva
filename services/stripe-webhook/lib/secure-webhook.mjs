import {verificarAssinaturaStripe} from './stripe-assinatura.mjs';
import {applyEvent} from './test-billing.mjs';
export function createSecureWebhook({secrets,fs,stripe,testAllowed,now=()=>Date.now()}){
 return async req=>{
  if(req.method!=='POST')return new Response('Método não permitido',{status:405});
  if(Number(req.headers.get('content-length')||0)>262144)return new Response('Corpo muito grande',{status:413});
  const body=await req.text();if(body.length>262144)return new Response('Corpo muito grande',{status:413});
  if(!verificarAssinaturaStripe(body,req.headers.get('stripe-signature'),secrets(),Math.floor(now()/1000)))return new Response('Assinatura inválida',{status:400});
  let event;try{event=JSON.parse(body);}catch{return new Response('JSON inválido',{status:400});}
  if(event.livemode!==false)return new Response('Cobranças reais desativadas',{status:503});
  try{const result=await applyEvent(event,{fs:fs(),stripe,testAllowed,now});return Response.json({recebido:true,estado:result.estado});}
  catch{console.error('[stripe-teste] Evento não processado; o provedor deve reenviar.');return new Response('Erro interno',{status:500});}
 };
}
