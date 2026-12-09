import test from'node:test';import assert from'node:assert/strict';import{execFileSync}from'node:child_process';import{resolve}from'node:path';
test('recovery verifier preserves full independent restore integrity, resumes identical receipts and rejects corruption',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,sqlite3,json,os
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_recovery_')as tmp:
 d=pathlib.Path(tmp);source=d/'source.sqlite';c=sqlite3.connect(source);c.execute('CREATE TABLE evidence(id TEXT PRIMARY KEY,value TEXT CHECK(length(value)>0))');c.execute("INSERT INTO evidence VALUES('authentic-test-id','TEST_ONLY')");c.commit();pages=c.execute('PRAGMA page_count').fetchone()[0];c.close();p=d/'snapshot.sqlite';m.clone(source,p);proof={'source':str(source),'backup':str(p),'sourcePageCount':pages,'capturedAt':'TEST_ONLY','sourceSQLChanges':0};out=d/'proof.json';m.verify_one(proof,out,128);a=json.loads(out.read_text());assert a['integrity']=='ok'and a['sha256']==a['restoredSHA256']and a['verifiedRestoredBytes'];assert not list(d.glob('*restore-check.sqlite'));m.verify_one(proof,out,128,a);assert json.loads(out.read_text())['reusedIdenticalVerifiedFile'];assert m.digest(source,128)==m.digest(p,128)
 with p.open('r+b')as f:f.write(b'NOT SQLITE')
 try:m.verify_one(proof,out,128,a)
 except(Exception,AssertionError):pass
 else:raise AssertionError('CORRUPTION_WAS_ACCEPTED')
`;execFileSync('python3',['-c',code],{timeout:15000,stdio:'pipe'});});
test('an expired maintenance admission immediately cancels private computation instead of publishing success',()=>{const code=String.raw`
import importlib.util,sys,time,subprocess
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);calls=0;spawned=[]
def check():
 global calls
 calls+=1
 if calls>2:raise m.Deferred('TEST_ONLY_OWNER_LOST')
def launch(*a,**kw):
 p=subprocess.Popen(*a,**kw);spawned.append(p);return p
start=time.monotonic()
try:m.supervised([sys.executable,'-c','import time;time.sleep(30)'],check,.5,launch)
except m.Deferred:pass
else:raise AssertionError('LOST_OWNER_NOT_DEFERRED')
assert spawned and spawned[0].poll()is not None and time.monotonic()-start<3
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});assert.ok(true);});

test('temporary heartbeat lag pauses maintenance, then resumes only after an independent healthy check',()=>{const code=String.raw`
import importlib.util,sys,time,subprocess
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);calls=0
def check():
 global calls
 calls+=1
 if calls==2:raise m.HeartbeatLag('TEST_ONLY_LAG')
start=time.monotonic();m.supervised([sys.executable,'-c','import time;time.sleep(.1)'],check,.5);assert calls>=3 and time.monotonic()-start>=1
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('health checks bind real ownership and defer for acquisition or delivery priority',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,sqlite3,json,os,subprocess,datetime
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_guard_')as tmp:
 d=pathlib.Path(tmp);s=sqlite3.connect(d/'source.sqlite');s.executescript('CREATE TABLE meta(key TEXT,value TEXT);CREATE TABLE leases(name TEXT,token TEXT,expires_at TEXT);CREATE TABLE recurring_market_jobs(id TEXT,state TEXT,deadline TEXT,due_at TEXT);CREATE TABLE experimental_outbox(id TEXT,state TEXT);CREATE TABLE quota(id TEXT,provider TEXT,outcome TEXT)');at=m.now();future=(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(seconds=120)).isoformat();pid=os.getpid();identity=subprocess.check_output(['ps','-p',str(pid),'-o','lstart=,command='],text=True).strip();expected={n:{'pid':pid,'identity':identity,'leaseToken':n}for n in ['research','markets','m1-trial']};s.executemany('INSERT INTO leases VALUES(?,?,?)',[('experimental-cycle','TEST_ONLY',future),('live-worker','research',future),('recurring-market-worker','markets',future)]);s.executemany('INSERT INTO meta VALUES(?,?)',[('reliable:worker',json.dumps({'pid':pid,'at':at,'state':'waiting'})),('recurring:worker',json.dumps({'at':at,'state':'running'}))]);s.commit();j=sqlite3.connect(d/'m1.sqlite');j.execute('CREATE TABLE engineering_runtime(key TEXT,value TEXT)');j.executemany('INSERT INTO engineering_runtime VALUES(?,?)',[('trial-owner',json.dumps({'pid':pid,'token':'TEST_ONLY_M1','expiresAt':future})),('trial-controller-heartbeat',json.dumps({'pid':pid,'token':'TEST_ONLY_M1','at':at}))]);j.commit();capture={'files':{'source':{'source':str(d/'source.sqlite')},'m1':{'source':str(d/'m1.sqlite')}}};intent={'token':'TEST_ONLY'};m.health(capture,intent,expected)
 def rejected(reason):
  try:m.health(capture,intent,expected)
  except m.Deferred as e:assert reason in str(e),str(e)
  else:raise AssertionError('UNSAFE_MAINTENANCE_ACCEPTED')
 s.execute("UPDATE leases SET token='OTHER'WHERE name='live-worker'");s.commit();rejected('WORKER_LEASE_CHANGED');s.execute("UPDATE leases SET token='research'WHERE name='live-worker'");s.execute("INSERT INTO recurring_market_jobs VALUES('TEST_ONLY','queued',?,?)",(future,at));s.commit();rejected('PROTECTED_ACQUISITION_WINDOW');s.execute('DELETE FROM recurring_market_jobs');s.execute("INSERT INTO experimental_outbox VALUES('TEST_ONLY','pending')");s.commit();rejected('CORE_DELIVERY_PRIORITY');s.close();j.close()
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('interrupted restored hashing resumes completed integrity and primary hashing; changed files invalidate phase receipts',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,sqlite3,json
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_phases_')as tmp:
 d=pathlib.Path(tmp);source=d/'source.sqlite';c=sqlite3.connect(source);c.execute('CREATE TABLE evidence(id INTEGER PRIMARY KEY,v TEXT)');c.execute("INSERT INTO evidence VALUES(1,'TEST_ONLY')");c.commit();pages=c.execute('PRAGMA page_count').fetchone()[0];c.close();p=d/'snapshot.sqlite';m.clone(source,p);proof={'source':str(source),'backup':str(p),'sourcePageCount':pages,'capturedAt':'TEST_ONLY'};out=d/'result.json';original=m.digest;calls=[]
 def interrupted(path,rate):
  calls.append(str(path))
  if 'restore-check'in str(path):raise m.Deferred('TEST_ONLY_BOUNDED_HASH_PAUSE')
  return original(path,rate)
 m.digest=interrupted
 try:m.verify_one(proof,out,128)
 except m.Deferred:pass
 else:raise AssertionError('INTERRUPTION_IGNORED')
 assert not out.exists();ledger=pathlib.Path(str(out)+'.phases.json');before=json.loads(ledger.read_text());assert set(before['phases'])=={'primaryIntegrity','primaryHash','restoreIntegrity'}
 def resumed(path,rate):
  assert 'restore-check'in str(path),'PRIMARY_HASH_UNNECESSARILY_REPEATED'
  return original(path,rate)
 m.digest=resumed;m.verify_one(proof,out,128);result=json.loads(out.read_text());after=json.loads(ledger.read_text());assert result['verifiedRestoredBytes']and result['sha256']==result['restoredSHA256'];assert all(after['phases'][k]==v for k,v in before['phases'].items())
 # Completed output survives a crash before the aggregate proof was persisted.
 m.verify_one(proof,out,128);assert json.loads(out.read_text())['reusedIdenticalVerifiedFile']
 with p.open('r+b')as f:f.write(b'BROKEN SQLITE')
 try:m.verify_one(proof,out,128)
 except(Exception,AssertionError):pass
 else:raise AssertionError('CHANGED_FILE_ACCEPTED')
`;execFileSync('python3',['-c',code],{timeout:15000,stdio:'pipe'});});
test('verification headroom reserves a full pending restore plus WAL and margin; completed receipts exclude only unchanged captures',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_capacity_')as tmp:
 d=pathlib.Path(tmp);a=d/'large';b=d/'small';a.write_bytes(b'A'*100);b.write_bytes(b'B'*20);pa={'backup':str(a),'capturedAt':'A','sourcePageCount':1};pb={'backup':str(b),'capturedAt':'B','sourcePageCount':1};capture={'files':{'source':pa,'other':pb}};good={**pa,'fileSignature':m.signature(a),'verifiedRestoredBytes':True,'integrity':'ok','sha256':'TEST_HASH','restoredSHA256':'TEST_HASH'};assert m.required_headroom(capture,{})==m.GIB+100;assert m.required_headroom(capture,{'source':good})==m.GIB+20;pathlib.Path(str(b)+'-wal').write_bytes(b'W'*200);assert m.required_headroom(capture,{'source':good})==m.GIB+220;a.write_bytes(b'CHANGED'*100);assert m.required_headroom(capture,{'source':good})==m.GIB+700
`;execFileSync('python3',['-c',code],{timeout:5000,stdio:'pipe'});});
test('private verifier IO debt pauses its child while ownership checks remain responsive',()=>{const code=String.raw`
import importlib.util,sys,time
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);calls=0;checks=0
def sample(pid):
 global calls
 calls+=1
 return 0 if calls==1 else 32*1024**2
def check():
 global checks
 checks+=1
start=time.monotonic();m.supervised([sys.executable,'-c','import time;time.sleep(.15)'],check,.5,io_bytes=sample,io_mib=32);assert time.monotonic()-start>=.4 and checks>=4
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
