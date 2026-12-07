import { wrapAccountMemoryKey, unwrapAccountMemoryKey, type AccountKeyEnvelope } from "./neo-key-agreement";
export const MEMORY_RECOVERY_PROTOCOL = "neo-memory-recovery/v1" as const;
export const MEMORY_RECOVERY_ALGORITHM = "AES-256-GCM" as const;
export type MemoryRecoveryEnvelope = {
  protocol: typeof MEMORY_RECOVERY_PROTOCOL;
  algorithm: typeof MEMORY_RECOVERY_ALGORITHM;
  account_id: string;
  key_version: number;
  nonce: string;
  ciphertext: string;
};
export type InitializedAccountMemoryKey = {
  key_version: number;
  memory_key: CryptoKey;
  device_envelope: AccountKeyEnvelope;
  recovery_envelope: MemoryRecoveryEnvelope;
  recovery_key: string;
};
const enc = new TextEncoder();
const b64u = (v:Uint8Array) => { let s=""; for(const b of v)s+=String.fromCharCode(b); return btoa(s).replaceAll("+","-").replaceAll("/","_").replaceAll("=",""); };
const unb64u = (s:string) => { if(!/^[A-Za-z0-9_-]{43}$/.test(s))throw new Error("Recovery key must be a 256-bit base64url value"); return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/")+"="),c=>c.charCodeAt(0)); };
const buf = (v:Uint8Array) => { const c=new Uint8Array(v.length); c.set(v); return c.buffer; };
function aad(accountId:string,keyVersion:number){if(!accountId||accountId.length>255||!Number.isSafeInteger(keyVersion)||keyVersion<1)throw new Error("Invalid recovery identity");return enc.encode([MEMORY_RECOVERY_PROTOCOL,accountId,String(keyVersion),MEMORY_RECOVERY_ALGORITHM].join("\n"));}
export async function importNonExportableAccountMemoryKey(raw:Uint8Array):Promise<CryptoKey>{
 if(!(raw instanceof Uint8Array)||raw.length!==32)throw new Error("Account Memory Key must be exactly 32 bytes");
 const key=await crypto.subtle.importKey("raw",buf(raw),{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);
 if(key.extractable||key.algorithm.name!=="AES-GCM")throw new Error("Account Memory Key must be non-exportable AES-GCM");
 return key;
}
export async function createMemoryRecoveryEnvelope(raw:Uint8Array,accountId:string,keyVersion:number):Promise<{envelope:MemoryRecoveryEnvelope;recoveryKey:string}>{
 if(!(raw instanceof Uint8Array)||raw.length!==32)throw new Error("Account Memory Key must be exactly 32 bytes");
 const recovery=crypto.getRandomValues(new Uint8Array(32)),nonce=crypto.getRandomValues(new Uint8Array(12));
 const key=await crypto.subtle.importKey("raw",buf(recovery),{name:"AES-GCM",length:256},false,["encrypt"]);
 const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv:buf(nonce),additionalData:buf(aad(accountId,keyVersion)),tagLength:128},key,buf(raw));
 return {envelope:{protocol:MEMORY_RECOVERY_PROTOCOL,algorithm:MEMORY_RECOVERY_ALGORITHM,account_id:accountId,key_version:keyVersion,nonce:b64u(nonce),ciphertext:b64u(new Uint8Array(cipher))},recoveryKey:b64u(recovery)};
}
export async function recoverAccountMemoryKey(envelope:MemoryRecoveryEnvelope,recoveryKey:string,expectedAccountId:string,expectedKeyVersion:number):Promise<CryptoKey>{
 if(!envelope||envelope.protocol!==MEMORY_RECOVERY_PROTOCOL||envelope.algorithm!==MEMORY_RECOVERY_ALGORITHM||envelope.account_id!==expectedAccountId||envelope.key_version!==expectedKeyVersion)throw new Error("Memory recovery envelope identity mismatch");
 const secret=unb64u(recoveryKey),nonce=Uint8Array.from(atob(envelope.nonce.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-envelope.nonce.length%4)%4)),c=>c.charCodeAt(0));
 const cipher=Uint8Array.from(atob(envelope.ciphertext.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-envelope.ciphertext.length%4)%4)),c=>c.charCodeAt(0));
 if(nonce.length!==12||cipher.length!==48)throw new Error("Malformed memory recovery envelope");
 const key=await crypto.subtle.importKey("raw",buf(secret),{name:"AES-GCM",length:256},false,["decrypt"]);
 secret.fill(0);
 const clear=new Uint8Array(await crypto.subtle.decrypt({name:"AES-GCM",iv:buf(nonce),additionalData:buf(aad(expectedAccountId,expectedKeyVersion)),tagLength:128},key,buf(cipher)));
 try{return await importNonExportableAccountMemoryKey(clear);}finally{clear.fill(0);}
}
/** First-device initialization: creates an AMK, a device-bound ECDH envelope and a user-held recovery package. */
export async function initializeAccountMemoryKey(accountId:string,deviceId:string,devicePublicEcdhJwk:JsonWebKey,keyVersion=1):Promise<InitializedAccountMemoryKey>{
 const raw=crypto.getRandomValues(new Uint8Array(32));
 try{
  const deviceEnvelope=await wrapAccountMemoryKey(raw,devicePublicEcdhJwk,accountId,deviceId,keyVersion);
  const recovery=await createMemoryRecoveryEnvelope(raw,accountId,keyVersion);
  const memoryKey=await importNonExportableAccountMemoryKey(raw);
  return {key_version:keyVersion,memory_key:memoryKey,device_envelope:deviceEnvelope,recovery_envelope:recovery.envelope,recovery_key:recovery.recoveryKey};
 }finally{raw.fill(0);}
}
/** Opens an envelope for the current device and imports the result as a non-exportable AES-GCM key. */
export async function openDeviceMemoryKey(envelope:AccountKeyEnvelope,devicePrivateEcdhKey:CryptoKey,accountId:string,deviceId:string,keyVersion:number):Promise<CryptoKey>{
 const raw=await unwrapAccountMemoryKey(envelope,devicePrivateEcdhKey,accountId,deviceId,keyVersion);
 try{return await importNonExportableAccountMemoryKey(raw);}finally{raw.fill(0);}
}
