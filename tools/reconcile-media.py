#!/usr/bin/env python3
# Read-only: reconcile portal mediaTasks vs Totas task API. No writes, no secrets printed.
import json,subprocess,urllib.request,sys,datetime,collections
S=json.load(open('/opt/my-model-hub/portal/data/store.json'))
K=subprocess.check_output(['docker','exec','my-model-hub-portal','printenv','TOTAS_MEDIA_API_KEY'],text=True).strip()
B='https://api.totas.cn/api/v3/contents/generations/tasks'
def get(u):
  r=urllib.request.Request(u,headers={'Authorization':'Bearer '+K})
  try: return json.load(urllib.request.urlopen(r,timeout=20))
  except Exception as e: return {'_err':str(e)[:80]}
U={u['id']:u['email'] for u in S['users']}
since=sys.argv[1] if len(sys.argv)>1 else (datetime.datetime.utcnow()-datetime.timedelta(days=2)).isoformat()
mine={};per=collections.defaultdict(lambda:[0,0]);bad=[]
for t in S['mediaTasks']:
  pid=t.get('providerId'); 
  if pid: mine[pid]=t
  if t['createdAt']<since: continue
  b=t.get('billing') or {}; per[U.get(t['userId'],'?')][0]+=1
  if b.get('status')=='settled': per[U.get(t['userId'],'?')][1]+=b.get('cost',0)
  if t['status']=='succeed' and pid:
    up=get(B+'/'+pid); tok=(up.get('usage') or {}).get('total_tokens')
    if tok!=b.get('units'): bad.append((t['id'],U.get(t['userId']),'units',b.get('units'),'remote',tok,up.get('_err')))
  elif t['status']=='succeed' and not pid: bad.append((t['id'],'no providerId'))
L=get(B+'?page_num=1&page_size=100'); orphan=[x['id'] for x in L.get('items',[]) if x['id'] not in mine]
print('since',since); [print('acct',k,'tasks',v[0],'settledCost',v[1]) for k,v in per.items()]
print('mismatch',len(bad)); [print(' ',*x) for x in bad]
print('remote list visible',len(L.get('items',[])),'of total',L.get('total'),'orphans(not in portal):',orphan)
