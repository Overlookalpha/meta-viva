import importlib.util,unittest,copy
from datetime import datetime
from zoneinfo import ZoneInfo
spec=importlib.util.spec_from_file_location('push','.github/scripts/push_contas.py');p=importlib.util.module_from_spec(spec);spec.loader.exec_module(p)
class PushTests(unittest.TestCase):
 def test_filters_preserve_bills(self):
  bills=[{'nome':'Fictícia','vencimento':'2026-12-10','valor':100},{'vencimento':'2026-12-09'},{'vencimento':'2026-12-08'},{'vencimento':'2026-12-12'},{'vencimento':'2026-12-13'},{'paga':True,'vencimento':'2026-12-08'},{'vencimento':'invalido'},None]
  before=copy.deepcopy(bills);r=p.due_summary(bills,datetime(2026,12,9,12));self.assertEqual(r['count'],4);self.assertEqual(bills,before);self.assertNotIn('Fictícia',str(r));self.assertNotIn('100',str(r))
 def test_empty_paid_and_v2(self):
  for bills in ([],None,{},[{'status':'paga','vencimento':'2026-12-08'}],[{'status':'cancelada','vencimento':'2026-12-08'}]):self.assertIsNone(p.due_summary(bills,datetime(2026,12,9)))
  self.assertEqual(p.due_summary([{'_id':'test','status':'pendente','vencimento':'2026-12-10'}],datetime(2026,12,9))['count'],1)
 def test_destination_blocks_ssrf(self):
  for url in ['http://fcm.googleapis.com/x','https://127.0.0.1/x','https://evil.test','https://fcm.googleapis.com.evil.test/x','https://fcm.googleapis.com:444/x','https://u:p@fcm.googleapis.com/x','https://web.push.apple.com.evil.test']:self.assertFalse(p.valid_endpoint(url),url)
  for url in ['https://fcm.googleapis.com/fcm/send/test','https://updates.push.services.mozilla.com/wpush/v2/test','https://web.push.apple.com/test']:self.assertTrue(p.valid_endpoint(url))
if __name__=='__main__':unittest.main()
