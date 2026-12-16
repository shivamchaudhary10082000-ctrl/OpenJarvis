import {wrapAccountMemoryKey,unwrapAccountMemoryKey,type AccountKeyEnvelope} from "./neo-key-agreement";
import {decryptMemoryPayload,encryptMemoryPayload,type MemoryRevisionRecord} from "./neo-memory-crypto";
export const MEMORY_RECOVERY_PROTOCOL="neo-memory-recovery/v1" as const;
export const MEMORY_RECOVERY_ALGORITHM="AES-256-GCM" as const;
export type MemoryRecoveryEnvelope={protocol:typeof MEMORY_RECOVERY_PROTOCOL;algorithm:typeof MEMORY_RECOVERY_ALGORITHM;account_id:string;key_version:number;nonce:string;ciphertext:string};
export type InitializedAccountMemoryKey={key_version:number;memory_key_material:Uint8Array;device_envelope:AccountKeyEnvelope;recovery_envelope:MemoryRecoveryEnvelope;recovery_key:string};
const enc=new TextEncoder();
const b64u=(v:Uint8Array)=>{let s="";for(const b of v)s+=String.fromCharCode(b);return btoa(s).replaceAll("+","-").replaceAll("/","_").replaceAll("=","");};
const unb64u=(s:string)=>{if(!/^[A-Za-z0-9_-]{43}$/.test(s))throw new Error("Recovery key must be a 256-bit base64url value");return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0));};
const buf=(v:Uint8Array)=>{const c=new Uint8Array(v.length);c.set(v);return c.buffer;};
function aad(a:string,k:number){if(!a||a.length>255||!Number.isSafeInteger(k)||k<1)throw new Error("Invalid recovery identity");return enc.encode([MEMORY_RECOVERY_PROTOCOL,a,String(k),MEMORY_RECOVERY_ALGORITHM].join("\n"));}
export async function createMemoryRecoveryEnvelope(raw:Uint8Array,accountId:string,keyVersion:number):Promise<{envelope:MemoryRecoveryEnvelope;recoveryKey:string}>{
 if(!(raw instanceof Uint8Array)||raw.length!==32)throw new Error("Account Memory Key must be exactly 32 bytes");
 const recovery=crypto.getRandomValues(new Uint8Array(32)),nonce=crypto.getRandomValues(new Uint8Array(12)),key=await crypto.subtle.importKey("raw",buf(recovery),{name:"AES-GCM",length:256},false,["encrypt"]);
 const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv:buf(nonce),additionalData:buf(aad(accountId,keyVersion)),tagLength:128},key,buf(raw));
 return {envelope:{protocol:MEMORY_RECOVERY_PROTOCOL,algorithm:MEMORY_RECOVERY_ALGORITHM,account_id:accountId,key_version:keyVersion,nonce:b64u(nonce),ciphertext:b64u(new Uint8Array(cipher))},recoveryKey:b64u(recovery)};
}
export async function recoverAccountMemoryKey(e:MemoryRecoveryEnvelope,recoveryKey:string,expectedAccountId:string,expectedVersion:number):Promise<Uint8Array>{
 if(!e||e.protocol!==MEMORY_RECOVERY_PROTOCOL||e.algorithm!==MEMORY_RECOVERY_ALGORITHM||e.account_id!==expectedAccountId||e.key_version!==expectedVersion)throw new Error("Memory recovery envelope identity mismatch");
 const secret=unb64u(recoveryKey),nonce=Uint8Array.from(atob(e.nonce.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-e.nonce.length%4)%4)),c=>c.charCodeAt(0));
 const cipher=Uint8Array.from(atob(e.ciphertext.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-e.ciphertext.length%4)%4)),c=>c.charCodeAt(0));
 if(nonce.length!==12||cipher.length!==48)throw new Error("Malformed memory recovery envelope");
 const key=await crypto.subtle.importKey("raw",buf(secret),{name:"AES-GCM",length:256},false,["decrypt"]);secret.fill(0);
 const clear=new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:buf(nonce),additionalData:buf(aad(expectedAccountId,expectedVersion)),tagLength:128},key,buf(cipher)));
 if(clear.length!==32){clear.fill(0);throw new Error("Recovered Account Memory Key has invalid length");}
 return clear;
}
export async function initializeAccountMemoryKey(accountId:string,deviceId:string,devicePublicJwk:JsonWebKey,keyVersion=1):Promise<InitializedAccountMemoryKey>{
 const raw=crypto.getRandomValues(new Uint8Array(32));
 try{const deviceEnvelope=await wrapAccountMemoryKey(raw,devicePublicJwk,accountId,deviceId,keyVersion),recovery=await createMemoryRecoveryEnvelope(raw,accountId,keyVersion);
 return {key_version:keyVersion,memory_key_material:new Uint8Array(raw),device_envelope:deviceEnvelope,recovery_envelope:recovery.envelope,recovery_key:recovery.recoveryKey};}
 finally{raw.fill(0);}
}
export async function openDeviceMemoryKey(e:AccountKeyEnvelope,privateKey:CryptoKey,accountId:string,deviceId:string,keyVersion:number):Promise<Uint8Array>{
 return unwrapAccountMemoryKey(e,privateKey,accountId,deviceId,keyVersion);
}


export type ReencryptedMemoryRevision={memory_id:string;expected_revision:number;source_key_version:number;key_version:number;payload_nonce:string;payload_ciphertext:string};
export type PreparedMemoryRotation={source_key_version:number;target_key_version:number;approved_records_seen:number;reencrypted_records:ReencryptedMemoryRevision[]};
/** Prepare (but never upload or activate) a client-side AMK re-encryption batch.
 * The caller must provide a complete, fresh, paginated management snapshot.
 * Pending records and ambiguous latest durable revisions fail closed. This
 * function deliberately does not retire old ciphertext or change server state. */
export async function prepareMemoryReencryption(records:MemoryRevisionRecord[],oldKey:Uint8Array,newKey:Uint8Array,accountId:string,sourceVersion:number,targetVersion:number):Promise<PreparedMemoryRotation>{
 if(!(oldKey instanceof Uint8Array)||oldKey.length!==32||!(newKey instanceof Uint8Array)||newKey.length!==32)throw new Error("Both AMKs must be exactly 32 bytes");
 if(oldKey.every((value,index)=>value===newKey[index]))throw new Error("Rotation requires a newly generated independent AMK");
 if(!Number.isSafeInteger(sourceVersion)||sourceVersion<1||!Number.isSafeInteger(targetVersion)||targetVersion<=sourceVersion)throw new Error("Target AMK version must be greater than the source version");
 if(!Array.isArray(records))throw new Error("A complete memory revision snapshot is required");
 const latest=new Map<string,MemoryRevisionRecord>(),ambiguous=new Set<string>(),pending=new Map<string,number>();
 for(const record of records){
  if(!record||typeof record.memory_id!=="string"||!/^[A-Za-z0-9_-]{1,128}$/.test(record.memory_id)||!Number.isSafeInteger(record.revision)||record.revision<1)throw new Error("Memory snapshot contains an invalid record identity");
  if(!["pending","approved","rejected","quarantined","deleted"].includes(record.trust_state))throw new Error("Memory snapshot contains an unknown trust state");
  if(record.trust_state==="pending"){pending.set(record.memory_id,Math.max(pending.get(record.memory_id)||0,record.revision));continue;}
  const prior=latest.get(record.memory_id);
  if(!prior||record.revision>prior.revision){latest.set(record.memory_id,record);ambiguous.delete(record.memory_id);}
  else if(record.revision===prior.revision)ambiguous.add(record.memory_id);
 }
 if(ambiguous.size)throw new Error("Memory snapshot contains ambiguous latest revisions; refusing partial rotation");
 for(const [memoryId,revision] of pending){const durable=latest.get(memoryId);if(!durable||revision>durable.revision)throw new Error("Resolve pending memory reviews before rotating the account key");}
 const approved=[...latest.values()].filter(r=>r.trust_state==="approved");
 const output:ReencryptedMemoryRevision[]=[];
 for(const record of approved){
  if(record.key_version!==sourceVersion)throw new Error("Approved memories use mixed key versions; recover every required key before rotation");
  if(typeof record.payload_nonce!=="string"||typeof record.payload_ciphertext!=="string"||!record.payload_nonce||!record.payload_ciphertext)throw new Error("Approved memory ciphertext is incomplete; refusing partial rotation");
  const payload=await decryptMemoryPayload({protocol:"neo-memory-payload/v1",account_id:accountId,memory_id:record.memory_id,key_version:sourceVersion,nonce:record.payload_nonce,ciphertext:record.payload_ciphertext},oldKey,accountId,record.memory_id,sourceVersion);
  try{
   const encrypted=await encryptMemoryPayload(payload,newKey,accountId,record.memory_id,targetVersion);
   output.push({memory_id:record.memory_id,expected_revision:record.revision,source_key_version:sourceVersion,key_version:targetVersion,payload_nonce:encrypted.nonce,payload_ciphertext:encrypted.ciphertext});
  }finally{payload.content="";if(payload.source!==undefined)payload.source="";}
 }
 if(output.length!==approved.length)throw new Error("Not every latest approved memory was re-encrypted");
 return {source_key_version:sourceVersion,target_key_version:targetVersion,approved_records_seen:approved.length,reencrypted_records:output};
}
