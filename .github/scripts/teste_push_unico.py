"""One-off user-authorized test. Opt-in only; no database writes or identifiers in logs."""
import json,os,tempfile
import firebase_admin,requests
from firebase_admin import credentials,firestore
from pywebpush import webpush,WebPushException
from push_contas import valid_subscription,valid_endpoint
class SafeSession(requests.Session):
 def request(self,method,url,**kwargs):
  if not valid_endpoint(url):raise ValueError('Destino inválido')
  kwargs['allow_redirects']=False
  return super().request(method,url,**kwargs)
firebase_admin.initialize_app(credentials.Certificate(json.loads(os.environ['FIREBASE_SERVICE_ACCOUNT_JSON'])))
db=firestore.client();sent=failed=0;seen=set()
with tempfile.NamedTemporaryFile(mode='w',suffix='.pem',delete=False) as f:f.write(os.environ['WEB_PUSH_PRIVATE_KEY']);path=f.name
try:
 os.chmod(path,0o600)
 for user in db.collection('usuarios').stream():
  devices=(user.to_dict() or {}).get('webPushSubscriptions') or {}
  if not isinstance(devices,dict):continue
  for did,device in devices.items():
   if not isinstance(device,dict) or device.get('active') is not True:continue
   sub=device.get('subscription')
   if not valid_subscription(sub) or sub['endpoint'] in seen:continue
   seen.add(sub['endpoint'])
   latest=user.reference.get().to_dict() or {}
   if (latest.get('webPushSubscriptions',{}).get(did) or {}).get('active') is not True:continue
   try:
    with SafeSession() as session:
     webpush(subscription_info=sub,data=json.dumps({'kind':'teste'}),vapid_private_key=path,vapid_claims={'sub':'https://overlookalpha.github.io/meta-viva/'},ttl=300,timeout=15,requests_session=session)
    sent+=1
   except WebPushException:failed+=1
 print('TESTE_UNICO aparelhos='+str(len(seen))+' aceitos='+str(sent)+' falhas='+str(failed))
finally:os.unlink(path)
