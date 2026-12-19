import { handleMemoryKeyRotationRoute } from "./memory-key-rotation-routes";
type MemoryKeyEnv = { DB: D1Database };
type MemoryKeyDevice = { device_id: string; account_id: string; revoked_at: number | null; approval_status: "pending" | "approved" | "rejected" };
type DeviceEnvelope = { protocol:"neo-memory-envelope/v1"; algorithm:"ECDH-P256/HKDF-SHA256/AES-256-GCM"; account_id:string; recipient_device_id:string; key_version:number; ephemeral_public_key_jwk:JsonWebKey; hkdf_salt:string; nonce:string; ciphertext:string };
type RecoveryEnvelope = { protocol:"neo-memory-recovery/v1"; algorithm:"AES-256-GCM"; account_id:string; key_version:number; nonce:string; ciphertext:string };
const mkHeaders:Record<string,string>={"content-security-policy":"default-src 'none'; base-uri 'none'; frame-ancestors 'none'","strict-transport-security":"max-age=31536000","x-content-type-options":"nosniff","x-frame-options":"DENY","referrer-policy":"strict-origin-when-cross-origin"};
const mkJson=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{...mkHeaders,"content-type":"application/json; charset=utf-8","cache-control":"no-store"}});
const mkFail=(status:number,code:string,message:string)=>mkJson({error:{code,message}},status);
const mkId=()=>crypto.randomUUID();
const b64uRe=/^[A-Za-z0-9_-]+$/;
async function isPublicP256(value:unknown):Promise<boolean>{
 if(!value||typeof value!=="object")return false;
 const j=value as JsonWebKey;
 if(j.kty!=="EC"||j.crv!=="P-256"||typeof j.x!=="string"||!b64uRe.test(j.x)||j.x.length!==43||typeof j.y!=="string"||!b64uRe.test(j.y)||j.y.length!==43||typeof j.d==="string")return false;
 try{return (await crypto.subtle.importKey("jwk",{kty:"EC",crv:"P-256",x:j.x,y:j.y},{name:"ECDH",namedCurve:"P-256"},false,[])).type==="public";}catch{return false;}
}
async function parseDeviceEnvelope(v:unknown,account:string,recipient:string):Promise<DeviceEnvelope|null>{
 if(!v||typeof v!=="object")return null;
 const e=v as DeviceEnvelope;
 if(e.protocol!=="neo-memory-envelope/v1"||e.algorithm!=="ECDH-P256/HKDF-SHA256/AES-256-GCM"||e.account_id!==account||e.recipient_device_id!==recipient||
    !Number.isSafeInteger(e.key_version)||e.key_version<1||typeof e.hkdf_salt!=="string"||!b64uRe.test(e.hkdf_salt)||e.hkdf_salt.length!==43||
    typeof e.nonce!=="string"||!b64uRe.test(e.nonce)||e.nonce.length!==16||typeof e.ciphertext!=="string"||!b64uRe.test(e.ciphertext)||e.ciphertext.length!==64||
    !await isPublicP256(e.ephemeral_public_key_jwk))return null;
 return e;
}
function parseRecoveryEnvelope(v:unknown,account:string):RecoveryEnvelope|null{
 if(!v||typeof v!=="object")return null;
 const e=v as RecoveryEnvelope;
 if(e.protocol!=="neo-memory-recovery/v1"||e.algorithm!=="AES-256-GCM"||e.account_id!==account||!Number.isSafeInteger(e.key_version)||e.key_version<1||
    typeof e.nonce!=="string"||!b64uRe.test(e.nonce)||e.nonce.length!==16||typeof e.ciphertext!=="string"||!b64uRe.test(e.ciphertext)||e.ciphertext.length!==64)return null;
 return e;
}
async function parseBody(req:Request):Promise<any>{try{return await req.json();}catch{return null;}}
export async function handleMemoryKeyRoute(req:Request,env:MemoryKeyEnv,account:string,device:MemoryKeyDevice,path:string):Promise<Response|null>{
 const ts=Math.floor(Date.now()/1000);
 const rotationResponse=await handleMemoryKeyRotationRoute(req,env,account,device,path);
 if(rotationResponse)return rotationResponse;
 if(path==="/memory/key/state"&&req.method==="GET"){
  const row=await env.DB.prepare("SELECT active_key_version,initialized_by_device_id,created_at,updated_at FROM account_memory_key_state WHERE account_id=?").bind(account).first<any>();
  return mkJson({initialized:!!row,...(row||{})});
 }
 if(path==="/memory/key/bootstrap"&&req.method==="POST"){
  const x=await parseBody(req),envelope=await parseDeviceEnvelope(x?.device_envelope,account,device.device_id),recovery=parseRecoveryEnvelope(x?.recovery_envelope,account);
  if(!envelope||!recovery||envelope.key_version!==1||recovery.key_version!==1)return mkFail(400,"invalid_memory_key_bootstrap","A valid version-1 device envelope and recovery envelope are required");
  const agreement=await env.DB.prepare("SELECT fingerprint FROM device_key_agreement_keys WHERE account_id=? AND device_id=? AND revoked_at IS NULL").bind(account,device.device_id).first();
  if(!agreement)return mkFail(409,"device_key_agreement_required","Bind this device's ECDH public key before initializing account memory");
  const state=await env.DB.prepare("SELECT active_key_version FROM account_memory_key_state WHERE account_id=?").bind(account).first();
  if(state)return mkFail(409,"memory_key_already_initialized","Account memory key is already initialized");
  try{
   await env.DB.batch([
    env.DB.prepare("INSERT INTO account_memory_key_state(account_id,active_key_version,initialized_by_device_id,created_at,updated_at) VALUES(?,1,?,?,?)").bind(account,device.device_id,ts,ts),
    env.DB.prepare("INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(account,device.device_id,1,envelope.protocol,envelope.algorithm,JSON.stringify(envelope.ephemeral_public_key_jwk),envelope.hkdf_salt,envelope.nonce,envelope.ciphertext,device.device_id,ts),
    env.DB.prepare("INSERT INTO memory_key_recovery_envelopes(account_id,key_version,protocol,algorithm,nonce,ciphertext,created_at) VALUES(?,1,?,?,?,?,?)").bind(account,recovery.protocol,recovery.algorithm,recovery.nonce,recovery.ciphertext,ts),
    env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)").bind(mkId(),account,device.device_id,"memory_key.initialized",JSON.stringify({key_version:1}),ts)
   ]);
  }catch{return mkFail(409,"memory_key_bootstrap_conflict","Memory key initialization conflicted; refresh key state before retrying");}
  return mkJson({initialized:true,key_version:1,recovery_envelope_stored:true},201);
 }
 if(path==="/memory/key/envelope"&&req.method==="GET"){
  const state=await env.DB.prepare("SELECT active_key_version FROM account_memory_key_state WHERE account_id=?").bind(account).first<{active_key_version:number}>();
  if(!state)return mkFail(404,"memory_key_not_initialized","Account memory key is not initialized");
  const row=await env.DB.prepare("SELECT protocol,algorithm,account_id,recipient_device_id,key_version,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext FROM memory_key_envelopes WHERE account_id=? AND recipient_device_id=? AND key_version=? AND revoked_at IS NULL").bind(account,device.device_id,state.active_key_version).first<any>();
  if(!row)return mkFail(404,"memory_key_envelope_missing","No active account memory key envelope exists for this device");
  return mkJson({...row,ephemeral_public_key_jwk:JSON.parse(row.ephemeral_public_key_jwk)});
 }
 if(path==="/memory/key/recovery-envelope"&&req.method==="GET"){
  const state=await env.DB.prepare("SELECT active_key_version FROM account_memory_key_state WHERE account_id=?").bind(account).first<{active_key_version:number}>();
  if(!state)return mkFail(404,"memory_key_not_initialized","Account memory key is not initialized");
  const row=await env.DB.prepare("SELECT protocol,algorithm,account_id,key_version,nonce,ciphertext FROM memory_key_recovery_envelopes WHERE account_id=? AND key_version=? AND revoked_at IS NULL").bind(account,state.active_key_version).first<any>();
  return row?mkJson(row):mkFail(404,"memory_recovery_envelope_missing","No active recovery envelope exists");
 }
 if(path==="/memory/key/envelopes"&&req.method==="POST"){
  const x=await parseBody(req),recipient=typeof x?.recipient_device_id==="string"?x.recipient_device_id:"";
  if(!/^[A-Za-z0-9_-]{16,128}$/.test(recipient)||recipient===device.device_id)return mkFail(400,"invalid_recipient","A different enrolled device ID is required");
  const target=await env.DB.prepare("SELECT approval_status,revoked_at FROM devices WHERE account_id=? AND device_id=?").bind(account,recipient).first<{approval_status:string;revoked_at:number|null}>();
  if(!target||target.revoked_at!==null||target.approval_status!=="approved")return mkFail(403,"recipient_not_trusted","Memory keys may only be distributed to approved, non-revoked devices");
  const publicKey=await env.DB.prepare("SELECT fingerprint FROM device_key_agreement_keys WHERE account_id=? AND device_id=? AND revoked_at IS NULL").bind(account,recipient).first();
  if(!publicKey)return mkFail(409,"recipient_key_unavailable","Recipient must bind an ECDH public key first");
  const envelope=await parseDeviceEnvelope(x?.envelope,account,recipient);
  if(!envelope)return mkFail(400,"invalid_memory_key_envelope","Envelope identity, algorithm, key version or ciphertext is invalid");
  const state=await env.DB.prepare("SELECT active_key_version FROM account_memory_key_state WHERE account_id=?").bind(account).first<{active_key_version:number}>();
  if(!state||state.active_key_version!==envelope.key_version)return mkFail(409,"memory_key_version_conflict","Only the active account memory key version may be distributed");
  try{
   await env.DB.batch([
    env.DB.prepare("INSERT INTO memory_key_envelopes(account_id,recipient_device_id,key_version,protocol,algorithm,ephemeral_public_key_jwk,hkdf_salt,nonce,ciphertext,created_by_device_id,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)").bind(account,recipient,envelope.key_version,envelope.protocol,envelope.algorithm,JSON.stringify(envelope.ephemeral_public_key_jwk),envelope.hkdf_salt,envelope.nonce,envelope.ciphertext,device.device_id,ts),
    env.DB.prepare("INSERT INTO audit_events(event_id,account_id,device_id,event_type,event_metadata_json,created_at) VALUES(?,?,?,?,?,?)").bind(mkId(),account,recipient,"memory_key.envelope.distributed",JSON.stringify({key_version:envelope.key_version,created_by_device_id:device.device_id}),ts)
   ]);
  }catch{return mkFail(409,"memory_key_envelope_conflict","An envelope already exists for this device and key version");}
  return mkJson({recipient_device_id:recipient,key_version:envelope.key_version,status:"distributed"},201);
 }
 const match=new RegExp("^/devices/([A-Za-z0-9_-]{16,128})/key-agreement$").exec(path);
 if(match&&req.method==="GET"){
  const target=await env.DB.prepare("SELECT approval_status,revoked_at FROM devices WHERE account_id=? AND device_id=?").bind(account,match[1]).first<{approval_status:string;revoked_at:number|null}>();
  if(!target||target.revoked_at!==null||target.approval_status!=="approved")return mkFail(404,"trusted_device_not_found","Approved device not found");
  const row=await env.DB.prepare("SELECT protocol,algorithm,public_key_jwk,fingerprint FROM device_key_agreement_keys WHERE account_id=? AND device_id=? AND revoked_at IS NULL").bind(account,match[1]).first<any>();
  if(!row)return mkFail(404,"device_key_agreement_missing","Device has not bound an ECDH public key");
  return mkJson({...row,public_key_jwk:JSON.parse(row.public_key_jwk)});
 }
 return null;
}
