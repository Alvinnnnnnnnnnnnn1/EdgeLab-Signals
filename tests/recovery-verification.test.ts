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
 intent['sourceMaintenanceToken']='TEST_ONLY_SOURCE';s.execute('INSERT INTO meta VALUES(?,?)',('maintenance:source',json.dumps({'state':'paused','token':'TEST_ONLY_SOURCE','expectedPID':pid})));s.execute("INSERT INTO leases VALUES('live-cycle','TEST_ONLY_SOURCE',?)",(future,));s.commit();m.health(capture,intent,expected)
 s.execute("UPDATE leases SET token='OTHER'WHERE name='live-cycle'");s.commit();rejected('OWNED_SOURCE_MAINTENANCE_ADMISSION_LOST');s.execute("UPDATE leases SET token='TEST_ONLY_SOURCE'WHERE name='live-cycle'");s.commit()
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
 d=pathlib.Path(tmp);a=d/'large';b=d/'small';a.write_bytes(b'A'*100);b.write_bytes(b'B'*20);pa={'backup':str(a),'capturedAt':'A','sourcePageCount':1};pb={'backup':str(b),'capturedAt':'B','sourcePageCount':1};capture={'files':{'source':pa,'other':pb}};good={**pa,'fileSignature':m.signature(a),'verifiedRestoredBytes':True,'integrity':'ok','sha256':'a'*64,'restoredSHA256':'a'*64};assert m.required_headroom(capture,{})==m.GIB+100;assert m.required_headroom(capture,{'source':good})==m.GIB+20;pathlib.Path(str(b)+'-wal').write_bytes(b'W'*200);assert m.required_headroom(capture,{'source':good})==m.GIB+220;a.write_bytes(b'CHANGED'*100);assert m.required_headroom(capture,{'source':good})==m.GIB+700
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
test('one-phase workers preserve integrity receipts and publish a full result only after all four phases',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,sqlite3,json
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_one_phase_')as tmp:
 d=pathlib.Path(tmp);source=d/'source.sqlite';c=sqlite3.connect(source);c.execute('CREATE TABLE evidence(id INTEGER PRIMARY KEY,v TEXT)');c.execute("INSERT INTO evidence VALUES(1,'TEST_ONLY')");c.commit();pages=c.execute('PRAGMA page_count').fetchone()[0];c.close();p=d/'snapshot.sqlite';m.clone(source,p);proof={'source':str(source),'backup':str(p),'sourcePageCount':pages,'capturedAt':'TEST_ONLY'};out=d/'result.json';completed=[]
 for expected in ['primaryIntegrity','primaryHash','restoreIntegrity']:
  try:m.verify_one(proof,out,128,phase_only=True)
  except m.PhaseCheckpoint as e:assert str(e)==expected;completed.append(str(e))
  else:raise AssertionError('PARTIAL_PHASE_NOT_DISTINGUISHED')
  assert not out.exists();assert list(json.loads(pathlib.Path(str(out)+'.phases.json').read_text())['phases'])==completed
 m.verify_one(proof,out,128,phase_only=True);result=json.loads(out.read_text());assert result['verifiedRestoredBytes']and result['sha256']==result['restoredSHA256']and len(result['phaseProofs'])==4
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('window planner defers before starting a phase that cannot fit, without publishing a partial recovery',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,sqlite3,json,sys
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_window_budget_')as tmp:
 d=pathlib.Path(tmp);files={}
 for name in ['source','opportunities','performance','m1','v15','comparison']:
  source=d/(name+'-live.sqlite');c=sqlite3.connect(source);c.execute('CREATE TABLE evidence(id TEXT PRIMARY KEY)');c.commit();pages=c.execute('PRAGMA page_count').fetchone()[0];c.close();p=d/(name+'-snapshot.sqlite');m.clone(source,p);files[name]={'source':str(source),'backup':str(p),'sourcePageCount':pages,'capturedAt':'TEST_ONLY'}
 m.save(d/'capture.json',{'files':files});m.save(d/'intent.json',{'token':'TEST_ONLY'});m.save(d/'baseline.json',{'services':{}});m.health=lambda *a:None
 def forbidden(*a,**kw):raise AssertionError('UNFINISHABLE_PHASE_STARTED')
 m.supervised=forbidden;clockCalls=[0]
 def elapsed():
  clockCalls[0]+=1
  return 0 if clockCalls[0]==1 else 40
 m.time.monotonic=elapsed;sys.argv=['verifier','--capture',str(d/'capture.json'),'--intent',str(d/'intent.json'),'--baseline',str(d/'baseline.json'),'--progress',str(d/'progress.json'),'--output',str(d/'result.json'),'--window-seconds','60']
 try:m.main()
 except m.Deferred as e:assert str(e)=='RECOVERY_PHASE_CHECKPOINT_WINDOW_BUDGET',str(e)
 else:raise AssertionError('BUDGET_NOT_ENFORCED')
 assert not(d/'result.json').exists();assert json.loads((d/'result.json.deferred.json').read_text())['allSixVerified']is False
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('direct hash pacing preserves SHA256 and never accumulates catch-up read credit after a pause',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,hashlib,builtins
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_hash_pacing_')as tmp:
 p=pathlib.Path(tmp)/'bytes';data=b'T'*3*1024**2;p.write_bytes(data);clock=[0.];sleeps=[]
 def sleep(seconds):sleeps.append(seconds);clock[0]+=seconds
 class Reader:
  def __init__(self,f):self.f=f;self.reads=0
  def __enter__(self):return self
  def __exit__(self,*args):self.f.close()
  def fileno(self):return self.f.fileno()
  def read(self,n):
   self.reads+=1
   if self.reads==1:clock[0]+=100
   return self.f.read(n)
 m.open=lambda *a,**kw:Reader(builtins.open(*a,**kw));m.time.monotonic=lambda:clock[0];m.time.sleep=sleep;assert m.digest(p,1)==hashlib.sha256(data).hexdigest();assert sleeps and max(sleeps)<=1 and sum(sleeps)>=1,'PAUSE_CREATED_UNBOUNDED_CATCH_UP_CREDIT'
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('hash-only bypass of physical accounting requires the exact durable hash phase and single-phase boundary',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,sqlite3,json
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_expected_phase_')as tmp:
 d=pathlib.Path(tmp);source=d/'source.sqlite';c=sqlite3.connect(source);c.execute('CREATE TABLE TEST_ONLY_evidence(id TEXT)');c.commit();pages=c.execute('PRAGMA page_count').fetchone()[0];c.close();p=d/'snapshot.sqlite';m.clone(source,p);proof={'source':str(source),'backup':str(p),'sourcePageCount':pages,'capturedAt':'TEST_ONLY'};out=d/'out.json'
 try:m.verify_one(proof,out,64,phase_only=True,expected_phase='primaryHash')
 except AssertionError as e:assert str(e)=='EXPECTED_READ_ONLY_VERIFICATION_PHASE_CHANGED'
 else:raise AssertionError('UNTHROTTLED_NON_HASH_WORK_ACCEPTED')
 try:m.verify_one(proof,out,64,phase_only=True,expected_phase='primaryIntegrity')
 except m.PhaseCheckpoint:pass
 try:m.verify_one(proof,out,64,phase_only=False,expected_phase='primaryHash')
 except AssertionError as e:assert str(e)=='HASH_WORKER_MUST_BE_PHASE_BOUND'
 else:raise AssertionError('HASH_WORKER_ESCAPED_PHASE_BOUNDARY')
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('a live integrity worker counter reversal still fails closed and cancels only the private child',()=>{const code=String.raw`
import importlib.util,sys,subprocess,time
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);calls=0;children=[]
def sample(pid):
 global calls
 calls+=1
 return [0,20*1024**2,10*1024**2][min(calls-1,2)]
def launch(*a,**kw):
 child=subprocess.Popen(*a,**kw);children.append(child);return child
try:m.supervised([sys.executable,'-c','import time;time.sleep(30)'],lambda:None,.5,launch,io_bytes=sample)
except m.Deferred as e:assert str(e).startswith('PRIVATE_IO_COUNTER_REVERSED_LIVE:')
else:raise AssertionError('LIVE_ACCOUNTING_FAILURE_IGNORED')
assert children[0].poll()is not None
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});
test('hash proofs reject premature EOF instead of accepting a matching truncated prefix',()=>{const code=String.raw`
import importlib.util,tempfile,pathlib,builtins
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryDirectory(prefix='TEST_ONLY_short_hash_')as tmp:
 p=pathlib.Path(tmp)/'bytes';p.write_bytes(b'T'*2*1024**2)
 class Reader:
  def __init__(self,f):self.f=f;self.reads=0
  def __enter__(self):return self
  def __exit__(self,*a):self.f.close()
  def fileno(self):return self.f.fileno()
  def read(self,n):
   self.reads+=1
   return self.f.read(n)if self.reads==1 else b''
 m.open=lambda *a,**kw:Reader(builtins.open(*a,**kw))
 try:m.digest(p,64)
 except AssertionError as e:assert str(e)=='INCOMPLETE_FILE_HASH'
 else:raise AssertionError('TRUNCATED_HASH_ACCEPTED')
`;execFileSync('python3',['-c',code],{timeout:10000,stdio:'pipe'});});

test('window estimates learn slow completed scans without treating progress as proof',()=>{const code=String.raw`
import importlib.util
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
size=13369962496;done={'bytes':size,'phaseProofs':{'restoreHash':{'elapsedSeconds':636.48}}};estimate=m.phase_estimate(size,'primaryHash',63,[done]);assert estimate>636.48 and estimate<900
assert m.phase_estimate(size,'primaryIntegrity',63,[done])==m.phase_estimate(size,'primaryIntegrity',63,[])
partial={'processedBytes':size,'elapsedSeconds':900};assert m.phase_estimate(size,'primaryHash',63,[partial])==m.phase_estimate(size,'primaryHash',63,[])
assert m.phase_estimate(size,None,63,[done])==0
`;execFileSync('python3',['-c',code],{timeout:5000,stdio:'pipe'});});

test('directly paced hashes avoid utility timer coalescing while integrity retains its QoS clamp',()=>{const code=String.raw`
import importlib.util
spec=importlib.util.spec_from_file_location('verifier',${JSON.stringify(resolve('scripts/maintenance/verify-recovery.py'))});m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);m.sys.platform='darwin';cmd=['python','private-exact-phase'];assert m.worker_command(cmd,True)==['/usr/sbin/taskpolicy','-d','standard',*cmd];assert m.worker_command(cmd,False)==['/usr/sbin/taskpolicy','-d','standard','-c','utility',*cmd]
`;execFileSync('python3',['-c',code],{timeout:5000,stdio:'pipe'});});
