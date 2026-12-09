#!/usr/bin/env python3
"""Guarded independent verification of atomically captured SQLite/WAL files.
Only private recovery inodes are writable. No acquisition/delivery capability.
Run one background-I/O child, time-sliced by an independent foreground guardian.
A failed/lost maintenance or worker lease immediately stops verification.
"""
import argparse,ctypes,datetime,hashlib,json,os,pathlib,signal,sqlite3,subprocess,sys,time
GIB=1024**3
HASH_PROGRESS=None
class Deferred(Exception):pass
class PhaseCheckpoint(Exception):pass
class HeartbeatLag(Deferred):pass
def now():return datetime.datetime.now(datetime.timezone.utc).isoformat()
def stamp(x):return datetime.datetime.fromisoformat(x.replace('Z','+00:00')).timestamp()
def save(path,value):
 p=pathlib.Path(path);p.parent.mkdir(parents=True,exist_ok=True);tmp=p.with_suffix(p.suffix+'.tmp');
 with open(tmp,'w')as f:
  os.chmod(tmp,0o600);json.dump(value,f,indent=2);f.flush();os.fsync(f.fileno())
 tmp.replace(p)
 fd=os.open(p.parent,os.O_RDONLY)
 try:os.fsync(fd)
 finally:os.close(fd)
def signature(path):
 s=pathlib.Path(path).stat();return[s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns]
def valid_checksum(value):return isinstance(value,str)and len(value)==64 and all(c in'0123456789abcdef'for c in value)
def required_headroom(capture,proofs):
 # One private database is materialised/restored at a time. A completed,
 # unchanged proof never allocates another restore, so exclude it only when
 # all identity and independent-restore checks still bind to that capture.
 pending=[]
 for name,proof in capture['files'].items():
  p=pathlib.Path(proof['backup']);v=proofs.get(name,{});wal=pathlib.Path(str(p)+'-wal');walBytes=wal.stat().st_size if wal.exists()else 0
  verified=(v.get('backup')==proof['backup']and v.get('capturedAt')==proof.get('capturedAt')and v.get('sourcePageCount')==proof['sourcePageCount']and v.get('fileSignature')==signature(p)and v.get('verifiedRestoredBytes')and v.get('integrity')=='ok'and valid_checksum(v.get('sha256'))and v.get('sha256')==v.get('restoredSHA256')and walBytes==0)
  if not verified:pending.append(p.stat().st_size+walBytes)
 return max(pending,default=0)+GIB
def phase_estimate(byte_count,phase,rate,states):
 if not phase:return 0
 integrity='Integrity'in phase;speed=24 if integrity else min(48,min(rate,63)*.75)
 # Use measured complete phases, never partial progress, to avoid optimistic
 # estimates repeatedly abandoning a slow full hash at the window boundary.
 for state in states:
  size=state.get('bytes')or state.get('primarySignature',[0,0,0])[2]
  for name,value in (state.get('phaseProofs')or state.get('phases')or{}).items():
   elapsed=value.get('elapsedSeconds',0)
   if ('Integrity'in name)==integrity and size>0 and elapsed>0:
    speed=min(speed,size/(elapsed*1024**2)*.85)
 return byte_count/(speed*1024**2)+30
def digest(path,rate):
 h=hashlib.sha256();nextRead=time.monotonic();count=0;reported=0
 with open(path,'rb',buffering=0)as f:
  # Darwin cache bypass prevents streaming hashes evicting production pages.
  if sys.platform=='darwin':
   import fcntl
   fcntl.fcntl(f.fileno(),48,1) # F_NOCACHE, sys/fcntl.h
  while True:
   readAt=time.monotonic()
   if nextRead>readAt:time.sleep(nextRead-readAt)
   readAt=time.monotonic();b=f.read(1024*1024)
   if not b:break
   h.update(b);count+=len(b);nextRead=max(readAt,nextRead)+len(b)/(rate*1024**2)
   if HASH_PROGRESS and count-reported>=128*1024**2:save(HASH_PROGRESS,{'at':now(),'state':'HASHING_NOT_A_RESTORE_PROOF','file':str(path),'processedBytes':count,'totalBytes':pathlib.Path(path).stat().st_size,'logicalMiBPerSecond':rate,'maximumReadBurstMiB':1});reported=count
  assert count==os.fstat(f.fileno()).st_size,'INCOMPLETE_FILE_HASH'
 return h.hexdigest()
def clone(a,b):
 if sys.platform=='darwin':
  lib=ctypes.CDLL('/usr/lib/libSystem.B.dylib',use_errno=True)
  if lib.clonefile(os.fsencode(a),os.fsencode(b),0):raise OSError(ctypes.get_errno(),'PRIVATE_RESTORE_CLONE_FAILED')
 else:
  import shutil
  shutil.copyfile(a,b)
 os.chmod(b,0o600)
def verify_one(proof,out,rate,prior=None,phase_only=False,expected_phase=None):
 p=pathlib.Path(proof['backup']);source=pathlib.Path(proof['source']);assert p.resolve()!=source.resolve()and p.stat().st_ino!=source.stat().st_ino,'PRIVATE_INDEPENDENT_SNAPSHOT_REQUIRED'
 if prior is None and pathlib.Path(out).exists():prior=json.loads(pathlib.Path(out).read_text())
 if prior and prior.get('backup')==proof['backup']and prior.get('capturedAt')==proof.get('capturedAt')and prior.get('sourcePageCount')==proof['sourcePageCount']and prior.get('verifiedRestoredBytes')and prior.get('integrity')=='ok'and valid_checksum(prior.get('sha256'))and prior.get('sha256')==prior.get('restoredSHA256')and(not pathlib.Path(str(p)+'-wal').exists()or pathlib.Path(str(p)+'-wal').stat().st_size==0):
  # Old receipts without stat binding must be rehashed, never blindly trusted.
  if prior.get('fileSignature')==signature(p)or digest(p,rate)==prior['sha256']:
   result={**proof,**prior,'fileSignature':signature(p),'reusedIdenticalVerifiedFile':True};save(out,result);return
 ledger=pathlib.Path(str(out)+'.phases.json');state=json.loads(ledger.read_text())if ledger.exists()else{};restore=p.with_name(p.stem+'-restore-check.sqlite');intent=restore.with_suffix(restore.suffix+'.intent.json')
 if state:
  assert state['proof']==proof and state['primarySignature']==signature(p),'PRIMARY_PHASE_BINDING_CHANGED'
  assert not pathlib.Path(str(p)+'-wal').exists()or pathlib.Path(str(p)+'-wal').stat().st_size==0,'PRIVATE_WAL_CHANGED_AFTER_CHECKPOINT'
 nextPhase=next((x for x in ['primaryIntegrity','primaryHash','restoreIntegrity','restoreHash']if x not in state.get('phases',{})),None)
 if expected_phase:
  assert nextPhase==expected_phase,'EXPECTED_READ_ONLY_VERIFICATION_PHASE_CHANGED'
  if expected_phase.endswith('Hash'):assert phase_only,'HASH_WORKER_MUST_BE_PHASE_BOUND'
 def record(phase,started,**values):
  if state:assert state['primarySignature']==signature(p),'PRIMARY_CHANGED_DURING_PHASE'
  state.update(values);state.update({'proof':proof,'primarySignature':signature(p),'lastPhase':phase,'at':now()});state.setdefault('phases',{})[phase]={'completedAt':now(),'elapsedSeconds':time.monotonic()-started};save(ledger,state);print('RECOVERY_PHASE_VERIFIED',p.name,phase,state['phases'][phase]['elapsedSeconds'],flush=True)
  if phase_only and phase!='restoreHash':raise PhaseCheckpoint(phase)
 if 'primaryIntegrity'not in state.get('phases',{}):
  started=time.monotonic();c=sqlite3.connect(p,timeout=.15)
  try:
   c.execute('PRAGMA cache_size=-4096');c.execute('PRAGMA mmap_size=0');checkpoint=c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone();assert checkpoint[0]==0,'PRIVATE_RECOVERY_CHECKPOINT_BUSY'
   assert c.execute('PRAGMA quick_check').fetchall()==[('ok',)],'PRIVATE_RECOVERY_INTEGRITY_FAILED';assert c.execute('PRAGMA page_count').fetchone()[0]==proof['sourcePageCount'],'SNAPSHOT_PAGE_COUNT_CHANGED';c.commit()
  finally:c.close()
  record('primaryIntegrity',started)
 assert signature(p)==state['primarySignature'],'PRIMARY_CHANGED_AFTER_INTEGRITY'
 if 'primaryHash'not in state.get('phases',{}):
  started=time.monotonic();before=signature(p);checksum=digest(p,rate);assert signature(p)==before,'PRIMARY_CHANGED_DURING_HASH';record('primaryHash',started,sha256=checksum)
 checksum=state['sha256']
 if restore.exists():
  old=json.loads(intent.read_text())if intent.exists()else{}
  assert old.get('primarySHA256')==checksum and old.get('restoreSignature')==signature(restore),'UNREVIEWED_RESTORE_SCRATCH_EXISTS'
 else:
  assert 'restoreIntegrity'not in state.get('phases',{}),'VERIFIED_RESTORE_DISAPPEARED'
  clone(p,restore);save(intent,{'primarySHA256':checksum,'restoreSignature':signature(restore)})
 assert restore.stat().st_ino!=p.stat().st_ino,'INDEPENDENT_RESTORE_INODE_REQUIRED'
 if state.get('restoreSignature'):assert state['restoreSignature']==signature(restore),'RESTORE_PHASE_BINDING_CHANGED'
 if 'restoreIntegrity'not in state.get('phases',{}):
  started=time.monotonic();before=signature(restore);r=sqlite3.connect('file:'+str(restore)+'?mode=ro&immutable=1',uri=True)
  try:
   r.execute('PRAGMA cache_size=-4096');r.execute('PRAGMA mmap_size=0');assert r.execute('PRAGMA quick_check').fetchall()==[('ok',)],'RESTORE_INTEGRITY_FAILED'
  finally:r.close()
  assert signature(restore)==before,'RESTORE_CHANGED_DURING_CHECK';record('restoreIntegrity',started,restoreSignature=signature(restore))
 if 'restoreHash'not in state.get('phases',{}):
  started=time.monotonic();before=signature(restore);restored=digest(restore,rate);assert signature(restore)==before,'RESTORE_CHANGED_DURING_HASH';assert restored==checksum,'RESTORED_BYTES_DIFFER';record('restoreHash',started,restoredSHA256=restored)
 assert valid_checksum(state['sha256'])and state['sha256']==state['restoredSHA256']and signature(p)==state['primarySignature'],'FINAL_RECOVERY_BINDING_FAILED'
 result={**proof,'bytes':p.stat().st_size,'sha256':checksum,'restoredSHA256':state['restoredSHA256'],'verifiedRestoredBytes':True,'integrity':'ok','format':'sqlite-apfs-clone','fileSignature':signature(p),'finishedAt':now(),'phaseProofs':state['phases'],'provenance':'Complete private committed-WAL recovery, full quick_check; independent restored inode full quick_check and rate-limited full SHA256 equality; durable per-phase resume, no production checkpoint/restore.'};save(out,result);restore.unlink();intent.unlink()

def health(capture,intent,expected):
 source=capture['files']['source']['source'];s=sqlite3.connect('file:'+source+'?mode=ro',uri=True,timeout=.1)
 try:
  def get(k):
   row=s.execute('SELECT value FROM meta WHERE key=?',(k,)).fetchone();return json.loads(row[0])if row else None
  t=time.time();iso=now();lag=[];lease=s.execute("SELECT token,expires_at FROM leases WHERE name='experimental-cycle'").fetchone()
  if not lease or lease[0]!=intent['token']or stamp(lease[1])-t<30:raise Deferred('OWNED_MAINTENANCE_ADMISSION_LOST_OR_EXPIRING')
  if intent.get('sourceMaintenanceToken'):
   pause=get('maintenance:source');sourceAdmission=s.execute("SELECT token,expires_at FROM leases WHERE name='live-cycle'").fetchone()
   if not pause or pause.get('state')!='paused'or pause.get('token')!=intent['sourceMaintenanceToken']or pause.get('expectedPID')!=expected['research']['pid']or not sourceAdmission or sourceAdmission[0]!=intent['sourceMaintenanceToken']or stamp(sourceAdmission[1])-t<30:raise Deferred('OWNED_SOURCE_MAINTENANCE_ADMISSION_LOST_OR_EXPIRING')
   if(get('reliable:worker')or{}).get('source')is not None:raise Deferred('SOURCE_WORK_ACTIVE_DURING_OWNED_PAUSE')
  for key,name in [('recurring:worker','markets'),('reliable:worker','research')]:
   h=get(key)
   owned=s.execute('SELECT token,expires_at FROM leases WHERE name=?',('recurring-market-worker' if name=='markets' else 'live-worker',)).fetchone()
   if not owned or owned[0]!=expected[name]['leaseToken']or stamp(owned[1])-t<30:raise Deferred('WORKER_LEASE_CHANGED_OR_EXPIRING:'+name)
   # Market execution writes a transient PID-less heartbeat; its exact bound
   # lease and process birth still have to match. This never acknowledges idle.
   if not h or h.get('state')=='stopped'or h.get('pid')not in([None,expected[name]['pid']]if name=='markets'else[expected[name]['pid']]):raise Deferred('WORKER_OWNER_CHANGED:'+name)
   if t-stamp(h['at'])>30:lag.append('WORKER_HEARTBEAT_LAG:'+name)
  sourceLease=s.execute("SELECT expires_at FROM leases WHERE name='live-worker'").fetchone()
  if not sourceLease or stamp(sourceLease[0])-t<30:raise Deferred('SOURCE_LEASE_UNVERIFIED')
  if s.execute("SELECT id FROM recurring_market_jobs WHERE state='requesting'OR(state IN('queued','deferred','observed')AND deadline>?AND due_at<=?)LIMIT 1",(iso,datetime.datetime.fromtimestamp(t+900,datetime.timezone.utc).isoformat())).fetchone():raise Deferred('PROTECTED_ACQUISITION_WINDOW')
  if s.execute("SELECT id FROM experimental_outbox WHERE state IN('pending','retryable_failed','sending','uncertain')LIMIT 1").fetchone():raise Deferred('CORE_DELIVERY_PRIORITY')
  if s.execute("SELECT id FROM quota WHERE provider='odds'AND outcome='reserved'LIMIT 1").fetchone()or get('recurring:uncertain-debit'):raise Deferred('UNRESOLVED_PAID_REQUEST')
 finally:s.close()
 j=sqlite3.connect('file:'+capture['files']['m1']['source']+'?mode=ro',uri=True,timeout=.1)
 try:
  def runtime(k):
   r=j.execute('SELECT value FROM engineering_runtime WHERE key=?',(k,)).fetchone();return json.loads(r[0])if r else None
  o=runtime('trial-owner');h=runtime('trial-controller-heartbeat')
  if not o or o.get('pid')!=expected['m1-trial']['pid']or stamp(o['expiresAt'])-t<30:raise Deferred('M1_OWNER_UNVERIFIED')
  if not h or h.get('token')!=o['token']or h.get('pid')!=o['pid']:raise Deferred('M1_CONTROLLER_OWNER_MISMATCH')
  if t-stamp(h['at'])>30:lag.append('M1_CONTROLLER_HEARTBEAT_LAG')
 finally:j.close()
 # Process birth/command identity prevents accepting a reused PID.
 for name,v in expected.items():
  r=subprocess.run(['ps','-p',str(v['pid']),'-o','lstart=,command='],capture_output=True,text=True)
  if r.returncode or r.stdout.strip()!=v['identity']:raise Deferred('PROCESS_IDENTITY_CHANGED:'+name)
 if lag:raise HeartbeatLag(';'.join(lag))
class RUsage(ctypes.Structure):
 _fields_=[('uuid',ctypes.c_ubyte*16)]+[(name,ctypes.c_uint64)for name in ['user','system','pkg','interrupt','pageins','wired','resident','footprint','start','exit','childuser','childsystem','childpkg','childinterrupt','childpageins','childelapsed','read','written']]
def private_io_bytes(pid):
 if sys.platform=='darwin':
  value=RUsage();lib=ctypes.CDLL('/usr/lib/libproc.dylib')
  if lib.proc_pid_rusage(pid,2,ctypes.byref(value))!=0:raise Deferred('PRIVATE_IO_ACCOUNTING_UNAVAILABLE')
  return value.read+value.written
 if sys.platform.startswith('linux'):
  values=dict(line.split(':',1)for line in pathlib.Path('/proc/'+str(pid)+'/io').read_text().splitlines());return int(values['read_bytes'])+int(values['write_bytes'])
 raise Deferred('PRIVATE_IO_ACCOUNTING_UNAVAILABLE')
def supervised(cmd,check,duty=.5,popen=subprocess.Popen,io_bytes=private_io_bytes,io_mib=64,telemetry=None,account_io=True):
 check();child=popen(cmd,stdin=subprocess.DEVNULL);stopping=False
 def stop(*_):
  nonlocal stopping
  stopping=True
 old={sig:signal.signal(sig,stop)for sig in [signal.SIGTERM,signal.SIGINT]}
 try:
  ioLast=io_bytes(child.pid)if account_io else 0;ioAt=time.monotonic();credits=16*1024**2;lastReport=ioAt
  while child.poll()is None:
   if stopping:raise Deferred('MAINTENANCE_INTERRUPTED')
   
   try:check()
   except HeartbeatLag:
    os.kill(child.pid,signal.SIGSTOP);paused=time.monotonic()
    try:
     while True:
      if stopping or time.monotonic()-paused>15:raise Deferred('BOUNDED_HEARTBEAT_RECOVERY_DEFERRED')
      time.sleep(1)
      try:check();break
      except HeartbeatLag:continue
    finally:
     if child.poll()is None:os.kill(child.pid,signal.SIGCONT)
   if not account_io:
    time.sleep(.1*duty)
    if child.poll()is not None:break
    os.kill(child.pid,signal.SIGSTOP)
    try:time.sleep(.1*(1-duty))
    finally:
     if child.poll()is None:os.kill(child.pid,signal.SIGCONT)
    continue
   currentAt=time.monotonic()
   try:currentIO=io_bytes(child.pid)
   except(Exception,Deferred):
    if child.poll()is not None:break
    raise
   if currentIO<ioLast:
    if child.poll()is not None:break
    raise Deferred('PRIVATE_IO_COUNTER_REVERSED_LIVE:'+str(child.pid)+':'+str(ioLast)+':'+str(currentIO))
   credits=min(16*1024**2,credits+(currentAt-ioAt)*io_mib*1024**2)-(currentIO-ioLast);ioAt=currentAt;ioLast=currentIO
   if telemetry and currentAt-lastReport>=5:telemetry({'at':now(),'pid':child.pid,'readWriteBytes':currentIO,'budgetBytes':credits,'maxMiBPerSecond':io_mib,'burstMiB':16});lastReport=currentAt
   if credits<0:
    os.kill(child.pid,signal.SIGSTOP)
    try:
     while credits<0:
      if stopping:raise Deferred('MAINTENANCE_INTERRUPTED')
      check();time.sleep(min(.1,-credits/(io_mib*1024**2)));currentAt=time.monotonic();currentIO=io_bytes(child.pid)
      if currentIO<ioLast:
       if child.poll()is not None:break
       raise Deferred('PRIVATE_IO_COUNTER_REVERSED_LIVE:'+str(child.pid)+':'+str(ioLast)+':'+str(currentIO))
      credits=min(16*1024**2,credits+(currentAt-ioAt)*io_mib*1024**2)-(currentIO-ioLast);ioAt=currentAt;ioLast=currentIO
    finally:
     if child.poll()is None:os.kill(child.pid,signal.SIGCONT)
    continue
   time.sleep(.1*duty)
   if child.poll()is not None:break
   os.kill(child.pid,signal.SIGSTOP)
   try:time.sleep(.1*(1-duty))
   finally:
    if child.poll()is None:os.kill(child.pid,signal.SIGCONT)
  if child.returncode!=0:raise RuntimeError('PRIVATE_VERIFICATION_FAILED:'+str(child.returncode))
 finally:
  if child.poll()is None:
   # Only this private verification child is ever signalled, never a worker.
   try:os.kill(child.pid,signal.SIGCONT)
   except ProcessLookupError:pass
   child.terminate()
   try:child.wait(timeout=3)
   except subprocess.TimeoutExpired:child.kill();child.wait()
  for sig,handler in old.items():signal.signal(sig,handler)
def worker_command(cmd,hash_phase):
 if sys.platform!='darwin':return cmd
 # Utility timer coalescing multiplies every byte-pacing sleep. Hashes are
 # already directly limited to63MiB/s, nice10 and <=80%duty by the guardian.
 # Keep utility QoS for SQLite scans, without applying its timer clamp to hashes.
 return ['/usr/sbin/taskpolicy','-d','standard',*([]if hash_phase else['-c','utility']),*cmd]
def main():
 global HASH_PROGRESS
 a=argparse.ArgumentParser();a.add_argument('--capture');a.add_argument('--intent');a.add_argument('--baseline');a.add_argument('--progress');a.add_argument('--output');a.add_argument('--rate-mib',type=float,default=128);a.add_argument('--duty',type=float,default=.8);a.add_argument('--max-seconds',type=float,default=900);a.add_argument('--window-seconds',type=float,default=900);a.add_argument('--worker-phase-only',action='store_true');a.add_argument('--worker-expected-phase');a.add_argument('--worker-proof');a.add_argument('--worker-output');a.add_argument('--worker-prior');v=a.parse_args()
 if v.worker_proof:
  os.nice(10);HASH_PROGRESS=str(v.worker_output)+'.hash-progress.json'
  try:verify_one(json.loads(pathlib.Path(v.worker_proof).read_text()),v.worker_output,min(v.rate_mib,63),json.loads(pathlib.Path(v.worker_prior).read_text())if v.worker_prior else None,v.worker_phase_only,v.worker_expected_phase)
  except PhaseCheckpoint as e:save(str(v.worker_output)+'.checkpoint.json',{'at':now(),'completedPhase':str(e),'allSixVerified':False})
  return

 assert all([v.capture,v.intent,v.baseline,v.progress,v.output])and 0<v.duty<=.8 and 0<v.rate_mib<=128 and 0<v.max_seconds<=900 and 0<v.window_seconds<=900,'BOUNDED_GUARDED_ARGUMENTS_REQUIRED';capture=json.loads(pathlib.Path(v.capture).read_text());intent=json.loads(pathlib.Path(v.intent).read_text());expected=json.loads(pathlib.Path(v.baseline).read_text())['services'];assert set(capture['files'])=={'source','m1','performance','opportunities','v15','comparison'},'EXACT_SIX_DATABASE_CAPTURE_REQUIRED';progress=pathlib.Path(v.progress);proofs=json.loads(progress.read_text())if progress.exists()else{};lastCheck=[0.];started=time.monotonic();phaseStarted=[started];phaseSignature=[None];activeLedger=[None]
 def check():
  if activeLedger[0]and activeLedger[0].exists():
   current=signature(activeLedger[0])
   if current!=phaseSignature[0]:phaseSignature[0]=current;phaseStarted[0]=time.monotonic()
  if time.monotonic()-started>=v.window_seconds:raise Deferred('BOUNDED_MAINTENANCE_WINDOW_COMPLETE')
  if time.monotonic()-phaseStarted[0]>=v.max_seconds:raise Deferred('BOUNDED_VERIFICATION_PHASE_COMPLETE')
  if time.monotonic()-lastCheck[0]>=1:
   disk=os.statvfs(pathlib.Path(v.capture).parent)
   if disk.f_bavail*disk.f_frsize<required_headroom(capture,proofs):raise Deferred('PENDING_FULL_RESTORE_HEADROOM_REQUIRED')
   health(capture,intent,expected);lastCheck[0]=time.monotonic()
 target=pathlib.Path(v.output)
 if target.exists():
  archive=target.with_name(target.name+'.previous-'+str(time.time_ns()));target.replace(archive)
 try:
  for name,proof in capture['files'].items():
   while True:
    check();one=progress.with_name(name+'-input.json');out=progress.with_name(name+'-verified.json');prior=progress.with_name(name+'-prior.json');ledger=pathlib.Path(str(out)+'.phases.json');state=json.loads(ledger.read_text())if ledger.exists()else{};phases=state.get('phases',{});complete=proofs.get(name,{})
    reusable=(complete.get('backup')==proof['backup']and complete.get('capturedAt')==proof.get('capturedAt')and complete.get('sourcePageCount')==proof['sourcePageCount']and complete.get('fileSignature')==signature(proof['backup'])and complete.get('integrity')=='ok'and complete.get('verifiedRestoredBytes')and valid_checksum(complete.get('sha256'))and complete.get('sha256')==complete.get('restoredSHA256'))
    if reusable:estimate=0
    else:
     nextPhase=next((x for x in ['primaryIntegrity','primaryHash','restoreIntegrity','restoreHash']if x not in phases),None)
     estimate=phase_estimate(pathlib.Path(proof['backup']).stat().st_size,nextPhase,v.rate_mib,[*proofs.values(),state])
    if estimate>v.window_seconds:raise Deferred('INDIVISIBLE_PHASE_EXCEEDS_WINDOW_REQUIRE_SMALLER_INTEGRITY_UNIT:'+name)
    if time.monotonic()-started+estimate>v.window_seconds:raise Deferred('RECOVERY_PHASE_CHECKPOINT_WINDOW_BUDGET')
    hashPhase=not reusable and nextPhase in ['primaryHash','restoreHash']
    save(one,proof);cmd=[sys.executable,str(pathlib.Path(__file__).resolve()),'--worker-proof',str(one),'--worker-output',str(out),'--rate-mib',str(min(v.rate_mib,63)),'--worker-phase-only']
    if not reusable and nextPhase:cmd+=['--worker-expected-phase',nextPhase]
    if name in proofs:save(prior,proofs[name]);cmd+=['--worker-prior',str(prior)]
    cmd=worker_command(cmd,hashPhase)
    activeLedger[0]=ledger;phaseSignature[0]=signature(ledger)if ledger.exists()else None;phaseStarted[0]=time.monotonic()
    def telemetry(value):
     with open(str(out)+'.io.jsonl','a')as f:f.write(json.dumps(value)+'\n')
    supervised(cmd,check,v.duty,telemetry=telemetry,account_io=not hashPhase)
    if out.exists():
     result=json.loads(out.read_text())
     if result.get('backup')==proof['backup']and result.get('capturedAt')==proof.get('capturedAt')and result.get('sourcePageCount')==proof['sourcePageCount']and result.get('fileSignature')==signature(proof['backup'])and result.get('verifiedRestoredBytes')and result.get('integrity')=='ok'and valid_checksum(result.get('sha256'))and result.get('sha256')==result.get('restoredSHA256'):
      proofs[name]=result;save(progress,proofs);print('RECOVERY_FILE_VERIFIED',name,now(),flush=True);break
    # A phase-only child must have durably advanced this exact capture ledger.
    current=json.loads(ledger.read_text());assert current['proof']==proof and current['primarySignature']==signature(proof['backup'])and current.get('lastPhase')not in phases,'NO_DURABLE_VERIFICATION_PROGRESS'
  lastCheck[0]=0;check();save(v.output,{**capture,'at':now(),'files':proofs,'allSixVerified':True,'onlineReadTransactions':True,'currentStateIncludesCommittedWAL':True,'verificationPolicy':{'concurrency':1,'backgroundIO':True,'ioPolicy':'standard-with-explicit-private-process-io-budget','maximumReadWriteMiBPerSecond':64,'maximumIOBurstMiB':16,'maximumPhaseSeconds':v.max_seconds,'maximumWindowSeconds':v.window_seconds,'maximumDuty':v.duty,'maximumHashMiBPerSecond':min(v.rate_mib,63),'hashThrottling':'direct logical read pacing; no accumulated catch-up credit after pause; expected hash phase enforced','hashQoS':'unclamped timer, nice10, direct63MiB/s maximum, guardian duty<=0.8; SQLite integrity remains utility QoS','failFastHeartbeatSeconds':30,'independentGuardian':True,'supportedSourceAdmissionControlled':bool(intent.get('sourceMaintenanceToken')),'noSourceSQLWrites':True}})
 except BaseException as e:
  save(str(v.output)+'.deferred.json',{'at':now(),'state':'DEFERRED_NOT_VERIFIED','reason':str(e),'verifiedFiles':list(proofs),'allSixVerified':False});raise
if __name__=='__main__':main()
