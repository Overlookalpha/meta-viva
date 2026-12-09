self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
 // O serviço envia somente contagens. Não aceitar links ou conteúdo arbitrário.
 event.waitUntil(self.registration.showNotification('Meta Viva — lembrete de contas',{
  body:'Você tem contas próximas do vencimento ou atrasadas. Abra o Meta Viva para conferir.',
  icon:'./icons/icon-192-any.png',badge:'./icons/icon-192-any.png',tag:'meta-viva-contas',data:{aba:'contas'}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();const target=new URL('./?aba=contas',self.registration.scope).href;
 event.waitUntil((async()=>{const tabs=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const tab of tabs){if(tab.url.startsWith(self.registration.scope)){await tab.navigate(target);return tab.focus();}}
  return self.clients.openWindow(target);
 })());
});
