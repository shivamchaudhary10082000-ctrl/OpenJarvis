type RotationEnv = { DB: D1Database };
type RotationDevice = { device_id: string };
type RotationEnvelope = { protocol:"neo-memory-envelope/v1"; algorithm:"ECDH-P256/HKDF-SHA256/AES-256-GCM"; account_id:string; recipient_device_id:string; key_version:number; ephemeral_public_key_jwk:JsonWebKey; hkdf_salt:string; nonce:string; ciphertext:string };
type RecoveryEnvelope = { protocol:"neo-memory-recovery/v1"; algorithm:"AES-256-GCM"; account_id:string; key_version:number; nonce:string; ciphertext:string };
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"content-type":"application/json; charset=utf-8","cache-control":"no-store","x-content-type-options":"nosniff","content-security-policy":"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"}});
const fail=(status:number,code:string,message:string)=>json({error:{code,message}},status);
const id=()=>crypto.randomUUID();
const b64=/^[A-Za-z0-9_-]+$/;
async function body(req:Request):Promise<any>{
 try{
  const declared=Number(req.headers.get("content-length")||0);if(declared>1_000_000)return null;
  const raw=await req.text();if(raw.length>1_000_000)return null;return JSON.parse(raw);
 }catch{return null}
}
function bytes(value:string):Uint8Array{
 if(value.length%4===1)throw new Error("invalid base64url length");
 const padded=value.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-value.length%4)%4);
 return Uint8Array.from(atob(padded),c=>c.charCodeAt(0));
}
async function publicP256(value:unknown):Promise<boolean>{
 if(!value||typeof value!=="object")return false;const j=value as JsonWebKey;
 if(j.kty!=="EC"||j.crv!=="P-256"||typeof j.x!=="string"||!b64.test(j.x)||j.x.length!==43||typeof j.y!=="string"||!b64.test(j.y)||j.y.length!==43||typeof j.d==="string")return false;
 try{return (await crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",x:j.x,y:j.y},{name:"ECDH",namedCurve:"P-256"},false,[])).type==="public"}catch{return false}
}
async function deviceEnvelope(v:unknown,account:string,recipient:string):Promise<RotationEnvelope|null>{
 if(!v||typeof v!=="object")return null;const e=v as RotationEnvelope;
 if(e.protocol!=="neo-memory-envelope/v1"||e.algorithm!=="ECDH-P256/HKDF-SHA256/AES-256-GCM"||e.account_id!==account||e.recipient_device_id!==recipient||
 !Number.isSafeInteger(e.key_version)||e.key_version<1||typeof e.hkdf_salt!=="string"||!b64.test(e.hkdf_salt)||e.hkdf_salt.length!==43||
 typeof e.nonce!=="string"||!b64.test(e.nonce)||e.nonce.length!==16||typeof e.ciphertext!=="string"||!b64.test(e.ciphertext)||e.ciphertext.length!==64||
 !await publicP256(e.ephemeral_public_key_jwk))return null;return e;
}
function recoveryEnvelope(v:unknown,account:string):RecoveryEnvelope|null{
 if(!v||typeof v!=="object")return null;const e=v as RecoveryEnvelope;
 return e.protocol==="neo-memory-recovery/v1"&&e.algorithm==="AES-256-GCM"&&e.account_id===account&&Number.isSafeInteger(e.key_version)&&e.key_version>0&&
 typeof e.nonce==="string"&&b64.test(e.nonce)&&e.nonce.length===16&&typeof e.ciphertext==="string"&&b64.test(e.ciphertext)&&e.ciphertext.length===64?e:null;
}
export async function handleMemoryKeyRotationRoute(req:Request,env:RotationEnv,account:string,device:RotationDevice,path:string):Promise<Response|null>{
 const now=Math.floor(Date.now()/1000);
 if(path==="/memory/key/rotation/current"&&req.method==="GET"){
  const current=await env.DB.prepare("SELECT rotation_id,from_key_version,to_key_version,status,expected_approved_count,expected_device_count,created_at,updated_at FROM memory_key_rotations WHERE account_id=? AND status IN ('staging','verified') ORDER BY created_at DESC LIMIT 1").bind(account).first<any>();
  return json({rotation:current||null});
 }
 if(path==="/memory/key/rotation/begin"&&req.method==="POST"){
  const x=await body(req);if(!Number.isSafeInteger(x?.expected_active_key_version)||x.expected_active_key_version<1)return fail(400,"invalid_rotation_request","expected_active_key_version must be a positive integer");
  const state=await env.DB.prepare("SELECT active_key_version FROM account_memory_key_state WHERE account_id=?").bind(account).first<{active_key_version:number}>();
  if(!state)return fail(404,"memory_key_not_initialized","Account memory key is not initialized");
  if(state.active_key_version!==x.expected_active_key_version)return fail(409,"memory_key_version_conflict","The active AMK version changed; refresh before beginning rotation");
  const pending=await env.DB.prepare("SELECT COUNT(*) AS n FROM memory_records m WHERE m.account_id=? AND m.trust_state='pending' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id)").bind(account).first<{n:number}>();
  if(Number(pending?.n||0))return fail(409,"memory_review_pending","Resolve latest pending memory reviews before rotation");
  const approved=await env.DB.prepare("SELECT COUNT(*) AS n FROM memory_records m WHERE m.account_id=? AND m.key_version=? AND m.retired_at IS NULL AND m.trust_state='approved' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id)").bind(account,state.active_key_version).first<{n:number}>();
  const mismatched=await env.DB.prepare("SELECT COUNT(*) AS n FROM memory_records m WHERE m.account_id=? AND m.key_version<>? AND m.retired_at IS NULL AND m.trust_state='approved' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id)").bind(account,state.active_key_version).first<{n:number}>();
  if(Number(mismatched?.n||0))return fail(409,"memory_key_version_inconsistent","Latest approved memories do not all use the active AMK version");
  const devices=await env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id=? AND revoked_at IS NULL AND approval_status='approved'").bind(account).first<{n:number}>();
  const unbound=await env.DB.prepare("SELECT COUNT(*) AS n FROM devices d LEFT JOIN device_key_agreement_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id AND k.revoked_at IS NULL WHERE d.account_id=? AND d.revoked_at IS NULL AND d.approval_status='approved' AND k.device_id IS NULL").bind(account).first<{n:number}>();
  if(Number(devices?.n||0)<1||Number(unbound?.n||0))return fail(409,"trusted_device_key_missing","Every approved active device must have a bound ECDH key");
  const rotationId=id();
  try{await env.DB.prepare("INSERT INTO memory_key_rotations(account_id,rotation_id,from_key_version,to_key_version,status,expected_approved_count,expected_device_count,created_by_device_id,created_at,updated_at) VALUES(?,?,?,?,'staging',?,?,?,?,?)")
   .bind(account,rotationId,state.active_key_version,state.active_key_version+1,Number(approved?.n||0),Number(devices?.n||0),device.device_id,now,now).run()}
  catch{return fail(409,"memory_rotation_conflict","Another rotation is open or this rotation could not be created")}
  const snapshot=await env.DB.prepare("INSERT INTO memory_key_rotation_device_snapshot(account_id,rotation_id,device_id,key_fingerprint) SELECT ?,?,d.device_id,k.fingerprint FROM devices d JOIN device_key_agreement_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id AND k.revoked_at IS NULL WHERE d.account_id=? AND d.revoked_at IS NULL AND d.approval_status='approved' AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='staging')")
   .bind(account,rotationId,account,account,rotationId).run();
  if(snapshot.meta.changes!==Number(devices?.n||0)){
   await env.DB.prepare("UPDATE memory_key_rotations SET status='aborted',updated_at=? WHERE account_id=? AND rotation_id=? AND status='staging'").bind(now,account,rotationId).run();
   return fail(409,"memory_rotation_device_set_changed","Trusted devices changed while the rotation snapshot was being created");
  }
  await env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)")
   .bind(id(),account,device.device_id,"memory_key.rotation_started",JSON.stringify({rotation_id:rotationId,from_key_version:state.active_key_version,to_key_version:state.active_key_version+1}),now).run();
  return json({rotation_id:rotationId,status:"staging",from_key_version:state.active_key_version,to_key_version:state.active_key_version+1,expected_approved_count:Number(approved?.n||0),expected_device_count:Number(devices?.n||0)},201);
 }
 const match=/^\/memory\/key\/rotation\/([A-Za-z0-9_-]{16,64})\/(memories|envelopes|verify|activate|abort|status)$/.exec(path);
 if(!match)return null;
 const rotationId=match[1],action=match[2];
 const r=await env.DB.prepare("SELECT * FROM memory_key_rotations WHERE account_id=? AND rotation_id=?").bind(account,rotationId).first<any>();
 if(!r)return fail(404,"memory_rotation_not_found","Rotation not found");
 if(action==="status"&&req.method==="GET"){
  const counts=await env.DB.prepare("SELECT (SELECT COUNT(*) FROM memory_key_rotation_memory_stage WHERE account_id=? AND rotation_id=?) AS staged_memories,(SELECT COUNT(*) FROM memory_key_rotation_device_stage WHERE account_id=? AND rotation_id=?) AS staged_devices").bind(account,rotationId,account,rotationId).first<any>();
  return json({...r,...counts});
 }
 if(action!=="status"&&r.created_by_device_id!==device.device_id)return fail(403,"memory_rotation_owner_device_required","Only the device that began this rotation may stage, verify, activate or abort it");
 if(action==="abort"&&req.method==="POST"){
  if(r.status==="aborted")return json({rotation_id:rotationId,status:"aborted"});
  if(!["staging","verified"].includes(r.status))return fail(409,"memory_rotation_not_abortable","Only an unactivated rotation can be aborted");
  await env.DB.batch([
   env.DB.prepare("UPDATE memory_key_rotations SET status='aborted',updated_at=? WHERE account_id=? AND rotation_id=? AND status IN ('staging','verified')").bind(now,account,rotationId),
   env.DB.prepare("DELETE FROM memory_key_rotation_memory_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='aborted')").bind(account,rotationId,account,rotationId),
   env.DB.prepare("DELETE FROM memory_key_rotation_device_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='aborted')").bind(account,rotationId,account,rotationId),
   env.DB.prepare("DELETE FROM memory_key_rotation_recovery_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='aborted')").bind(account,rotationId,account,rotationId),
   env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) SELECT ?,?,?,?, ?,? WHERE EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='aborted')").bind(id(),account,device.device_id,"memory_key.rotation_aborted",JSON.stringify({rotation_id:rotationId}),now,account,rotationId)
  ]);
  const finalState=await env.DB.prepare("SELECT status FROM memory_key_rotations WHERE account_id=? AND rotation_id=?").bind(account,rotationId).first<{status:string}>();
  if(finalState?.status!=="aborted")return fail(409,"memory_rotation_state_conflict","Rotation changed before abort could complete");
  return json({rotation_id:rotationId,status:"aborted"});
 }
 if(action==="memories"&&req.method==="POST"){
  if(r.status!=="staging")return fail(409,"memory_rotation_not_staging","Memory revisions can only be staged while rotation is staging");
  const x=await body(req),records=x?.records;if(!Array.isArray(records)||records.length<1||records.length>100)return fail(400,"invalid_rotation_batch","records must contain 1 to 100 encrypted revisions");
  const statements=[];const seenMemoryIds=new Set<string>();
  for(const item of records){
   if(!item||typeof item.memory_id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(item.memory_id)||!Number.isSafeInteger(item.expected_revision)||item.expected_revision<1||
    typeof item.payload_ciphertext!=="string"||!/^[A-Za-z0-9_-]{16,900000}$/.test(item.payload_ciphertext)||typeof item.payload_nonce!=="string"||!/^[A-Za-z0-9_-]{16}$/.test(item.payload_nonce))return fail(400,"invalid_rotation_memory","Each revision requires ID, expected revision, ciphertext and a 96-bit AES-GCM nonce");
   if(seenMemoryIds.has(item.memory_id))return fail(400,"duplicate_rotation_memory","A memory ID may appear only once per staging batch");seenMemoryIds.add(item.memory_id);
   try{bytes(item.payload_ciphertext);bytes(item.payload_nonce)}catch{return fail(400,"invalid_rotation_memory","Ciphertext and nonce must be canonical base64url")}
   statements.push(env.DB.prepare("INSERT INTO memory_key_rotation_memory_stage(account_id,rotation_id,memory_id,expected_revision,payload_ciphertext,payload_nonce,created_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='staging') AND EXISTS(SELECT 1 FROM memory_records m WHERE m.account_id=? AND m.memory_id=? AND m.revision=? AND m.key_version=? AND m.trust_state='approved' AND m.retired_at IS NULL AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id)) ON CONFLICT(account_id,rotation_id,memory_id) DO UPDATE SET created_at=excluded.created_at WHERE memory_key_rotation_memory_stage.expected_revision=excluded.expected_revision AND memory_key_rotation_memory_stage.payload_ciphertext=excluded.payload_ciphertext AND memory_key_rotation_memory_stage.payload_nonce=excluded.payload_nonce")
    .bind(account,rotationId,item.memory_id,item.expected_revision,bytes(item.payload_ciphertext),bytes(item.payload_nonce),now,account,rotationId,account,item.memory_id,item.expected_revision,r.from_key_version));
  }
  try{const out=await env.DB.batch(statements);if(out.some(v=>v.meta.changes!==1))return fail(409,"memory_rotation_snapshot_changed","A memory revision changed, was duplicated or the rotation closed")}
  catch{return fail(409,"memory_rotation_stage_conflict","A staged revision already exists or the batch conflicted")}
  return json({rotation_id:rotationId,staged_count:records.length,status:"staging"},201);
 }
 if(action==="envelopes"&&req.method==="POST"){
  if(r.status!=="staging")return fail(409,"memory_rotation_not_staging","Envelopes can only be staged while rotation is staging");
  const x=await body(req),items=x?.device_envelopes,recovery=recoveryEnvelope(x?.recovery_envelope,account);
  if(!Array.isArray(items)||items.length!==r.expected_device_count||!recovery||recovery.key_version!==r.to_key_version)return fail(400,"invalid_rotation_envelopes","Provide target-version recovery envelope and one envelope per trusted device");
  const seen=new Set<string>(),statements=[];
  for(const raw of items){
   const recipient=typeof raw?.recipient_device_id==="string"?raw.recipient_device_id:"",e=await deviceEnvelope(raw,account,recipient);
   if(!e||e.key_version!==r.to_key_version||seen.has(recipient))return fail(400,"invalid_rotation_envelope","Device envelope identity, version or uniqueness is invalid");
   seen.add(recipient);
   statements.push(env.DB.prepare("INSERT INTO memory_key_rotation_device_stage(account_id,rotation_id,recipient_device_id,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='staging') AND EXISTS(SELECT 1 FROM devices d JOIN device_key_agreement_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id AND k.revoked_at IS NULL WHERE d.account_id=? AND d.device_id=? AND d.revoked_at IS NULL AND d.approval_status='approved' AND EXISTS(SELECT 1 FROM memory_key_rotation_device_snapshot s WHERE s.account_id=d.account_id AND s.rotation_id=? AND s.device_id=d.device_id AND s.key_fingerprint=k.fingerprint)) ON CONFLICT(account_id,rotation_id,recipient_device_id) DO UPDATE SET created_at=excluded.created_at WHERE memory_key_rotation_device_stage.protocol=excluded.protocol AND memory_key_rotation_device_stage.algorithm=excluded.algorithm AND memory_key_rotation_device_stage.ephemeral_public_key_jwk=excluded.ephemeral_public_key_jwk AND memory_key_rotation_device_stage.hkdf_salt=excluded.hkdf_salt AND memory_key_rotation_device_stage.nonce=excluded.nonce AND memory_key_rotation_device_stage.ciphertext=excluded.ciphertext")
    .bind(account,rotationId,recipient,e.protocol,e.algorithm,JSON.stringify(e.ephemeral_public_key_jwk),e.hkdf_salt,e.nonce,e.ciphertext,now,account,rotationId,account,recipient,rotationId));
  }
  statements.push(env.DB.prepare("INSERT INTO memory_key_rotation_recovery_stage(account_id,rotation_id,protocol,algorithm,nonce,ciphertext,created_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='staging') ON CONFLICT(account_id,rotation_id) DO UPDATE SET created_at=excluded.created_at WHERE memory_key_rotation_recovery_stage.protocol=excluded.protocol AND memory_key_rotation_recovery_stage.algorithm=excluded.algorithm AND memory_key_rotation_recovery_stage.nonce=excluded.nonce AND memory_key_rotation_recovery_stage.ciphertext=excluded.ciphertext").bind(account,rotationId,recovery.protocol,recovery.algorithm,recovery.nonce,recovery.ciphertext,now,account,rotationId));
  try{const out=await env.DB.batch(statements);if(out.some(v=>v.meta.changes!==1))return fail(409,"memory_rotation_device_set_changed","A trusted device changed or an envelope was duplicated")}
  catch{return fail(409,"memory_rotation_envelope_conflict","A device envelope already exists for this rotation")}
  return json({rotation_id:rotationId,staged_device_count:items.length,recovery_envelope_staged:true},201);
 }
 if(action==="verify"&&req.method==="POST"){
  if(r.status==="verified")return json({rotation_id:rotationId,status:"verified",approved_memories:r.expected_approved_count,trusted_devices:r.expected_device_count});
  if(r.status!=="staging")return fail(409,"memory_rotation_not_staging","Only a staging rotation can be verified");
  const [pending,approved,devices,staged,stagedDevices,stale,unstaged,recovery,snapshotCount,deviceSetChanged]=await Promise.all([
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_records m WHERE m.account_id=? AND m.trust_state='pending' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id)").bind(account).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_records m WHERE m.account_id=? AND m.key_version=? AND m.retired_at IS NULL AND m.trust_state='approved' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id)").bind(account,r.from_key_version).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM devices WHERE account_id=? AND revoked_at IS NULL AND approval_status='approved'").bind(account).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_key_rotation_memory_stage WHERE account_id=? AND rotation_id=?").bind(account,rotationId).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_key_rotation_device_stage WHERE account_id=? AND rotation_id=?").bind(account,rotationId).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_key_rotation_memory_stage s LEFT JOIN memory_records m ON m.account_id=s.account_id AND m.memory_id=s.memory_id AND m.revision=s.expected_revision AND m.key_version=? AND m.trust_state='approved' AND m.retired_at IS NULL WHERE s.account_id=? AND s.rotation_id=? AND m.memory_id IS NULL").bind(r.from_key_version,account,rotationId).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_records m WHERE m.account_id=? AND m.key_version=? AND m.retired_at IS NULL AND m.trust_state='approved' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id) AND NOT EXISTS(SELECT 1 FROM memory_key_rotation_memory_stage s WHERE s.account_id=m.account_id AND s.rotation_id=? AND s.memory_id=m.memory_id AND s.expected_revision=m.revision)").bind(account,r.from_key_version,rotationId).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_key_rotation_recovery_stage WHERE account_id=? AND rotation_id=?").bind(account,rotationId).first<any>(),
   env.DB.prepare("SELECT COUNT(*) AS n FROM memory_key_rotation_device_snapshot WHERE account_id=? AND rotation_id=?").bind(account,rotationId).first<any>(),
   env.DB.prepare("SELECT (SELECT COUNT(*) FROM devices d LEFT JOIN device_key_agreement_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id AND k.revoked_at IS NULL LEFT JOIN memory_key_rotation_device_snapshot s ON s.account_id=d.account_id AND s.rotation_id=? AND s.device_id=d.device_id AND s.key_fingerprint=k.fingerprint WHERE d.account_id=? AND d.revoked_at IS NULL AND d.approval_status='approved' AND s.device_id IS NULL)+(SELECT COUNT(*) FROM memory_key_rotation_device_snapshot s LEFT JOIN devices d ON d.account_id=s.account_id AND d.device_id=s.device_id AND d.revoked_at IS NULL AND d.approval_status='approved' LEFT JOIN device_key_agreement_keys k ON k.account_id=s.account_id AND k.device_id=s.device_id AND k.fingerprint=s.key_fingerprint AND k.revoked_at IS NULL WHERE s.account_id=? AND s.rotation_id=? AND (d.device_id IS NULL OR k.device_id IS NULL)) AS n").bind(rotationId,account,account,rotationId).first<any>()
  ]);
  if(Number(pending?.n)||Number(approved?.n)!==r.expected_approved_count||Number(staged?.n)!==r.expected_approved_count||Number(stale?.n)||Number(unstaged?.n)||Number(devices?.n)!==r.expected_device_count||Number(stagedDevices?.n)!==r.expected_device_count||Number(recovery?.n)!==1||Number(snapshotCount?.n)!==r.expected_device_count||Number(deviceSetChanged?.n)!==0)return fail(409,"memory_rotation_verification_failed","Memory revisions, pending reviews, trusted devices or envelopes changed");
  const u=await env.DB.prepare("UPDATE memory_key_rotations SET status='verified',updated_at=? WHERE account_id=? AND rotation_id=? AND status='staging'").bind(now,account,rotationId).run();
  if(u.meta.changes!==1)return fail(409,"memory_rotation_state_conflict","Rotation changed during verification");
  return json({rotation_id:rotationId,status:"verified",approved_memories:Number(staged?.n||0),trusted_devices:Number(stagedDevices?.n||0)});
 }
 if(action==="activate"&&req.method==="POST"){
  if(r.status==="activated")return json({rotation_id:rotationId,status:"activated",active_key_version:r.to_key_version,old_ciphertext_retired:true,old_envelopes_revoked:true});
  if(r.status!=="verified")return fail(409,"memory_rotation_not_verified","Only a verified rotation can be activated");
  const sql=[
   "UPDATE account_memory_key_state SET active_key_version=?,updated_at=? WHERE account_id=? AND active_key_version=? AND EXISTS(SELECT 1 FROM memory_key_rotations r WHERE r.account_id=? AND r.rotation_id=? AND r.status='verified' AND r.expected_approved_count=(SELECT COUNT(*) FROM memory_key_rotation_memory_stage s WHERE s.account_id=r.account_id AND s.rotation_id=r.rotation_id) AND r.expected_device_count=(SELECT COUNT(*) FROM memory_key_rotation_device_stage d WHERE d.account_id=r.account_id AND d.rotation_id=r.rotation_id) AND r.expected_device_count=(SELECT COUNT(*) FROM memory_key_rotation_device_snapshot s WHERE s.account_id=r.account_id AND s.rotation_id=r.rotation_id) AND 1=(SELECT COUNT(*) FROM memory_key_rotation_recovery_stage rs WHERE rs.account_id=r.account_id AND rs.rotation_id=r.rotation_id)) AND NOT EXISTS(SELECT 1 FROM memory_records p WHERE p.account_id=? AND p.trust_state='pending' AND p.revision=(SELECT MAX(q.revision) FROM memory_records q WHERE q.account_id=p.account_id AND q.memory_id=p.memory_id)) AND NOT EXISTS(SELECT 1 FROM memory_records m WHERE m.account_id=? AND m.key_version=? AND m.retired_at IS NULL AND m.trust_state='approved' AND m.revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=m.account_id AND p.memory_id=m.memory_id) AND NOT EXISTS(SELECT 1 FROM memory_key_rotation_memory_stage s WHERE s.account_id=m.account_id AND s.rotation_id=? AND s.memory_id=m.memory_id AND s.expected_revision=m.revision)) AND NOT EXISTS(SELECT 1 FROM memory_key_rotation_memory_stage s LEFT JOIN memory_records m ON m.account_id=s.account_id AND m.memory_id=s.memory_id AND m.revision=s.expected_revision AND m.key_version=? AND m.trust_state='approved' AND m.retired_at IS NULL WHERE s.account_id=? AND s.rotation_id=? AND m.memory_id IS NULL) AND (SELECT COUNT(*) FROM devices WHERE account_id=? AND revoked_at IS NULL AND approval_status='approved')=? AND NOT EXISTS(SELECT 1 FROM memory_key_rotation_device_stage s LEFT JOIN devices d ON d.account_id=s.account_id AND d.device_id=s.recipient_device_id AND d.revoked_at IS NULL AND d.approval_status='approved' WHERE s.account_id=? AND s.rotation_id=? AND d.device_id IS NULL) AND NOT EXISTS(SELECT 1 FROM devices d LEFT JOIN device_key_agreement_keys k ON k.account_id=d.account_id AND k.device_id=d.device_id AND k.revoked_at IS NULL LEFT JOIN memory_key_rotation_device_snapshot s ON s.account_id=d.account_id AND s.rotation_id=? AND s.device_id=d.device_id AND s.key_fingerprint=k.fingerprint WHERE d.account_id=? AND d.revoked_at IS NULL AND d.approval_status='approved' AND s.device_id IS NULL) AND NOT EXISTS(SELECT 1 FROM memory_key_rotation_device_snapshot s LEFT JOIN devices d ON d.account_id=s.account_id AND d.device_id=s.device_id AND d.revoked_at IS NULL AND d.approval_status='approved' LEFT JOIN device_key_agreement_keys k ON k.account_id=s.account_id AND k.device_id=s.device_id AND k.fingerprint=s.key_fingerprint AND k.revoked_at IS NULL WHERE s.account_id=? AND s.rotation_id=? AND (d.device_id IS NULL OR k.device_id IS NULL))",
   "INSERT INTO memory_records(memory_id,revision,account_id,trust_state,payload_ciphertext,payload_nonce,key_version,source_device_id,source_kind,created_at,updated_at,tombstoned_at,retired_at) SELECT s.memory_id,s.expected_revision+1,s.account_id,'approved',s.payload_ciphertext,s.payload_nonce,?,?,'key_rotation',?,?,NULL,NULL FROM memory_key_rotation_memory_stage s WHERE s.account_id=? AND s.rotation_id=? AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?) AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='verified')",
   "UPDATE memory_records SET key_version=?,payload_ciphertext=X'',payload_nonce=X'',retired_at=NULL,updated_at=? WHERE account_id=? AND trust_state='deleted' AND key_version<? AND revision=(SELECT MAX(p.revision) FROM memory_records p WHERE p.account_id=memory_records.account_id AND p.memory_id=memory_records.memory_id) AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "UPDATE memory_records SET payload_ciphertext=X'',payload_nonce=X'',retired_at=?,updated_at=? WHERE account_id=? AND key_version<? AND retired_at IS NULL AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) SELECT ?,recipient_device_id,?,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,?,? FROM memory_key_rotation_device_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "INSERT INTO memory_key_recovery_envelopes(account_id,key_version,protocol,algorithm,nonce,ciphertext,created_at) SELECT ?,?,protocol,algorithm,nonce,ciphertext,? FROM memory_key_rotation_recovery_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "DELETE FROM memory_key_envelopes WHERE account_id=? AND key_version<? AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "DELETE FROM memory_key_recovery_envelopes WHERE account_id=? AND key_version<? AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "UPDATE memory_key_rotations SET status='activated',activated_at=?,updated_at=? WHERE account_id=? AND rotation_id=? AND status='verified' AND EXISTS(SELECT 1 FROM account_memory_key_state WHERE account_id=? AND active_key_version=?)",
   "INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) SELECT ?,?,?,?, ?,? WHERE EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='activated')",
   "DELETE FROM memory_key_rotation_memory_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='activated')",
   "DELETE FROM memory_key_rotation_device_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='activated')",
   "DELETE FROM memory_key_rotation_recovery_stage WHERE account_id=? AND rotation_id=? AND EXISTS(SELECT 1 FROM memory_key_rotations WHERE account_id=? AND rotation_id=? AND status='activated')"
  ];
  const b=[
   [r.to_key_version,now,account,r.from_key_version,account,rotationId,account,account,r.from_key_version,rotationId,r.from_key_version,account,rotationId,account,r.expected_device_count,account,rotationId,rotationId,account,account,rotationId],
   [r.to_key_version,device.device_id,now,now,account,rotationId,account,r.to_key_version,account,rotationId],
   [r.to_key_version,now,account,r.to_key_version,account,r.to_key_version],
   [now,now,account,r.to_key_version,account,r.to_key_version],
   [account,r.to_key_version,device.device_id,now,account,rotationId,account,r.to_key_version],
   [account,r.to_key_version,now,account,rotationId,account,r.to_key_version],
   [account,r.to_key_version,account,r.to_key_version],
   [account,r.to_key_version,account,r.to_key_version],
   [now,now,account,rotationId,account,r.to_key_version],
   [id(),account,device.device_id,"memory_key.rotation_activated",JSON.stringify({rotation_id:rotationId,from_key_version:r.from_key_version,to_key_version:r.to_key_version}),now,account,rotationId],
   [account,rotationId,account,rotationId],[account,rotationId,account,rotationId],[account,rotationId,account,rotationId]
  ];
  try{
   const out=await env.DB.batch(sql.map((q,i)=>env.DB.prepare(q).bind(...b[i])));
   if(out[0].meta.changes!==1)return fail(409,"memory_rotation_activation_conflict","Snapshot or trusted-device set changed; active key was not switched");
  }catch{return fail(409,"memory_rotation_activation_failed","Atomic rotation failed; previous key remains active")}
  return json({rotation_id:rotationId,status:"activated",active_key_version:r.to_key_version,old_ciphertext_retired:true,old_envelopes_revoked:true});
 }
 return fail(405,"method_not_allowed","Unsupported rotation operation");
}
