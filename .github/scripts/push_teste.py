"""Targeted manual diagnostics and ONE opt-in push test. No bill writes."""
import hashlib,json,os,tempfile
from urllib.parse import urlparse
from push_contas import valid_subscription,valid_endpoint

def main():
 import firebase_admin,requests
 from firebase_admin import credentials,firestore
 from pywebpush import webpush,WebPushException
 firebase_admin.initialize_app(credentials.Certificate(json.loads(os.environ['FIREBASE_SERVICE_ACCOUNT_JSON'])))
 db=firestore.client();target=os.environ.get('TARGET_ACCOUNT_HASH','');device_id=os.environ.get('TARGET_DEVICE','');mode=os.environ.get('PUSH_MODE','diagnostico')
 if len(target)!=64:raise RuntimeError('Conta de destino obrigatória')
 matches=[]
 for user in db.collection('usuarios').stream():
  data=user.to_dict() or {}
  if hashlib.sha256(str(data.get('email','')).strip().lower().encode()).hexdigest()!=target:continue
  devices=data.get('webPushSubscriptions') or {}
  if not isinstance(devices,dict):continue
  for did,device in devices.items():
   if not isinstance(device,dict) or device.get('active') is not True:continue
   sub=device.get('subscription')
   if not valid_subscription(sub) or hashlib.sha256(sub['endpoint'].encode()).hexdigest()!=did:continue
   matches.append((user.reference,did,sub,device.get('enabledAt')))
 if mode=='diagnostico':
  print('PUSH_RESULT '+json.dumps({'active_devices':len(matches),'devices':[{'id':did,'apple':(urlparse(sub['endpoint']).hostname or '').endswith('.push.apple.com'),'enabledAt':enabled} for ref,did,sub,enabled in matches]}));return
 chosen=[m for m in matches if m[1]==device_id]
 if mode!='teste' or len(chosen)!=1:raise RuntimeError('Nenhum aparelho único autorizado corresponde ao destino')
 ref,did,sub,enabled=chosen[0]
 class SafeSession(requests.Session):
  def request(self,method,url,**kwargs):
   if not valid_endpoint(url):raise ValueError('Destino inválido')
   kwargs['allow_redirects']=False;return super().request(method,url,**kwargs)
 with tempfile.NamedTemporaryFile(mode='w',suffix='.pem',delete=False) as f:f.write(os.environ['WEB_PUSH_PRIVATE_KEY']);path=f.name
 try:
  os.chmod(path,0o600)
  with SafeSession() as session:
   response=webpush(subscription_info=sub,data=json.dumps({'kind':'teste'}),vapid_private_key=path,vapid_claims={'sub':'https://overlookalpha.github.io/meta-viva/'},ttl=300,timeout=15,requests_session=session)
  print('PUSH_RESULT '+json.dumps({'accepted':True,'http_status':response.status_code,'sent':1}))
 except WebPushException as error:
  code=error.response.status_code if error.response is not None else None
  print('PUSH_RESULT '+json.dumps({'accepted':False,'http_status':code,'sent':0}))
  raise RuntimeError('O serviço não aceitou a notificação de teste') from None
 finally:os.unlink(path)
if __name__=='__main__':main()
