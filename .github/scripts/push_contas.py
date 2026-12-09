"""Opt-in Web Push. Reads bills; never changes bills, balances or payments."""
import base64,hashlib,ipaddress,json,os,tempfile
from datetime import datetime
from urllib.parse import urlparse
from zoneinfo import ZoneInfo

def valid_endpoint(url):
 try:
  p=urlparse(url);host=p.hostname or ''
  return p.scheme=='https' and p.port in (None,443) and not p.username and not p.password and not p.fragment and (
   host=='fcm.googleapis.com' or host=='updates.push.services.mozilla.com' or host=='web.push.apple.com' or host.endswith('.push.apple.com'))
 except (ValueError,TypeError):return False

def valid_subscription(sub):
 if not isinstance(sub,dict) or not valid_endpoint(sub.get('endpoint','')):return False
 try:
  keys=sub['keys'];decode=lambda x:base64.urlsafe_b64decode(x+'='*(-len(x)%4))
  return len(sub['endpoint'])<=4096 and len(decode(keys['p256dh']))==65 and len(decode(keys['auth']))==16
 except (KeyError,ValueError,TypeError):return False

def due_summary(bills,now):
 selected=[]
 for b in (bills if isinstance(bills,list) else []):
  if not isinstance(b,dict):continue
  if b.get('paga') or b.get('status') in ('paga','pago','cancelada','cancelado','anulada','anulado'):continue
  try:
   due=datetime.strptime(b['vencimento'],'%Y-%m-%d').date();days=(due-now.date()).days
  except (ValueError,TypeError,KeyError):continue
  if days not in (0,1,2,3) and days>=0:continue
  stage='vencida' if days<0 else str(days)
  selected.append((str(b.get('_id') or b.get('id') or b.get('nome') or ''),str(b.get('valorCentavos',b.get('valor',''))),due.isoformat(),stage))
 if not selected:return None
 digest=hashlib.sha256(json.dumps(sorted(selected),ensure_ascii=True).encode()).hexdigest()
 return {'count':len(selected),'signature':digest}

def main():
 import firebase_admin,requests
 from firebase_admin import credentials,firestore
 from pywebpush import webpush,WebPushException
 class SafeSession(requests.Session):
  def request(self,method,url,**kwargs):
   if not valid_endpoint(url):raise ValueError('Destino de push não permitido')
   kwargs['allow_redirects']=False
   return super().request(method,url,**kwargs)
 key=os.environ.get('WEB_PUSH_PRIVATE_KEY')
 if not key:raise RuntimeError('Chave de notificações não configurada')
 firebase_admin.initialize_app(credentials.Certificate(json.loads(os.environ['FIREBASE_SERVICE_ACCOUNT_JSON'])))
 # Verify the private key matches the public client configuration without exposing it.
 from cryptography.hazmat.primitives import serialization
 private=serialization.load_pem_private_key(key.encode(),password=None)
 public=private.public_key().public_bytes(serialization.Encoding.X962,serialization.PublicFormat.UncompressedPoint)
 with open('push-config.json',encoding='utf-8-sig') as config_file:configured=json.load(config_file)['publicKey']
 if base64.urlsafe_b64encode(public).decode().rstrip('=')!=configured:raise RuntimeError('Chaves de notificações incompatíveis')
 db=firestore.client();sent=failed=0
 # PEM exists only in the temporary runner, with private filesystem permissions.
 with tempfile.NamedTemporaryFile(mode='w',suffix='.pem',delete=False) as f:f.write(key);path=f.name
 try:
  os.chmod(path,0o600)
  for user in db.collection('usuarios').stream():
   data=user.to_dict() or {};devices=data.get('webPushSubscriptions') or {}
   if not isinstance(devices,dict) or not any(isinstance(v,dict) and v.get('active') is True for v in devices.values()):continue
   now=datetime.now(ZoneInfo('America/Sao_Paulo' if data.get('moeda')=='R$' else 'Europe/Lisbon'))
   if not 9<=now.hour<20:continue
   bills=data.get('contas') or []
   if data.get('v2_ativo') is True:
    bills=[dict(s.to_dict(),_id=s.id) for s in user.reference.collection('contas').stream()]
   summary=due_summary(bills,now)
   if not summary:continue
   for device_id,device in list(devices.items())[:20]:
    if not isinstance(device,dict) or device.get('active') is not True:continue
    sub=device.get('subscription');expected=hashlib.sha256(str((sub or {}).get('endpoint','')).encode()).hexdigest()
    if device_id!=expected or not valid_subscription(sub):continue
    ledger=user.reference.collection('webPushDeliveries').document(device_id);previous=ledger.get();old=previous.to_dict() or {} if previous.exists else {}
    day=now.date().isoformat()
    if old.get('day')==day:continue  # no more than one discreet reminder per device/day
    try:
     # Recheck opt-in just before delivery. No financial details enter the payload.
     latest=user.reference.get().to_dict() or {}
     if (latest.get('webPushSubscriptions',{}).get(device_id) or {}).get('active') is not True:continue
     with SafeSession() as session:
      webpush(subscription_info=sub,data=json.dumps({'kind':'contas','count':summary['count']}),vapid_private_key=path,
       vapid_claims={'sub':'https://overlookalpha.github.io/meta-viva/'},ttl=3600,timeout=15,requests_session=session)
     ledger.set({'day':day,'signature':summary['signature'],'sentAt':firestore.SERVER_TIMESTAMP});sent+=1
    except WebPushException as error:
     failed+=1
     if error.response is not None and error.response.status_code in (404,410):user.reference.update({'webPushSubscriptions.'+device_id+'.active':False})
    except Exception:failed+=1
 finally:os.unlink(path)
 print(json.dumps({'sent':sent,'failed':failed}))
 if failed:print('Algumas entregas falharam; os dados financeiros não foram alterados.')
if __name__=='__main__':main()
