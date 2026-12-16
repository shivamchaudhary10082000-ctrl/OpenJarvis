import {describe,expect,it} from "vitest";
import {createDeviceKeyAgreementIdentity} from "../../clients/web/neo-key-agreement";
import {createMemoryRecoveryEnvelope,initializeAccountMemoryKey,openDeviceMemoryKey,prepareMemoryReencryption,recoverAccountMemoryKey} from "../../clients/web/neo-memory-key";
import {decryptMemoryPayload,encryptMemoryPayload,type MemoryRevisionRecord} from "../../clients/web/neo-memory-crypto";
const account="google:amk-test-account",device="device_0000000000001";
describe("NEO account memory key lifecycle primitives",()=>{
 it("initializes an AMK with device and user-held recovery envelopes",async()=>{
  const identity=await createDeviceKeyAgreementIdentity(),result=await initializeAccountMemoryKey(account,device,identity.publicKeyJwk);
  expect(result.memory_key_material.length).toBe(32);expect(result.device_envelope.recipient_device_id).toBe(device);
  const opened=await openDeviceMemoryKey(result.device_envelope,identity.privateKey,account,device,1);
  const recovered=await recoverAccountMemoryKey(result.recovery_envelope,result.recovery_key,account,1);
  expect(Array.from(opened)).toEqual(Array.from(result.memory_key_material));expect(Array.from(recovered)).toEqual(Array.from(result.memory_key_material));
  opened.fill(0);recovered.fill(0);result.memory_key_material.fill(0);
 });
 it("fails closed on wrong recovery secret and identity substitution",async()=>{
  const identity=await createDeviceKeyAgreementIdentity(),r=await initializeAccountMemoryKey(account,device,identity.publicKeyJwk);
  await expect(recoverAccountMemoryKey(r.recovery_envelope,"A".repeat(43),account,1)).rejects.toThrow();
  await expect(recoverAccountMemoryKey(r.recovery_envelope,r.recovery_key,"google:other-account",1)).rejects.toThrow("identity mismatch");
  await expect(recoverAccountMemoryKey(r.recovery_envelope,r.recovery_key,account,2)).rejects.toThrow("identity mismatch");r.memory_key_material.fill(0);
 });
 it("rejects malformed recovery envelopes and invalid AMK sizes",async()=>{
  await expect(createMemoryRecoveryEnvelope(new Uint8Array(31),account,1)).rejects.toThrow("exactly 32 bytes");
  const identity=await createDeviceKeyAgreementIdentity(),r=await initializeAccountMemoryKey(account,device,identity.publicKeyJwk);
  await expect(recoverAccountMemoryKey({...r.recovery_envelope,ciphertext:"bad"},r.recovery_key,account,1)).rejects.toThrow();r.memory_key_material.fill(0);
 });
 it("prepares a complete new-key ciphertext batch without mutating source records",async()=>{
  const oldKey=crypto.getRandomValues(new Uint8Array(32)),newKey=crypto.getRandomValues(new Uint8Array(32));
  const first=await encryptMemoryPayload({category:"preferences",content:"Keep concise answers"},oldKey,account,"memory_rotate_0001",1);
  const second=await encryptMemoryPayload({category:"goals",content:"Finish NEO safely"},oldKey,account,"memory_rotate_0002",1);
  const rows:MemoryRevisionRecord[]=[
   {memory_id:"memory_rotate_0001",revision:3,trust_state:"approved",payload_ciphertext:first.ciphertext,payload_nonce:first.nonce,key_version:1},
   {memory_id:"memory_rotate_0001",revision:1,trust_state:"rejected",payload_ciphertext:"old",payload_nonce:"old",key_version:1},
   {memory_id:"memory_rotate_0001",revision:2,trust_state:"pending",payload_ciphertext:"pending",payload_nonce:"pending",key_version:1},
   {memory_id:"memory_rotate_0002",revision:2,trust_state:"approved",payload_ciphertext:second.ciphertext,payload_nonce:second.nonce,key_version:1},
  ];
  const plan=await prepareMemoryReencryption(rows,oldKey,newKey,account,1,2);
  expect(plan).toMatchObject({source_key_version:1,target_key_version:2,approved_records_seen:2});
  expect(plan.reencrypted_records).toHaveLength(2);
  for(const item of plan.reencrypted_records){
   const clear=await decryptMemoryPayload({protocol:"neo-memory-payload/v1",account_id:account,memory_id:item.memory_id,key_version:2,nonce:item.payload_nonce,ciphertext:item.payload_ciphertext},newKey,account,item.memory_id,2);
   expect(clear.content).toMatch(/Keep concise answers|Finish NEO safely/);
  }
  expect(rows[0].payload_ciphertext).toBe(first.ciphertext);oldKey.fill(0);newKey.fill(0);
 });
 it("fails closed on pending, mixed-version, ambiguous or corrupt snapshots",async()=>{
  const oldKey=crypto.getRandomValues(new Uint8Array(32)),newKey=crypto.getRandomValues(new Uint8Array(32));
  const encrypted=await encryptMemoryPayload({category:"knowledge",content:"Rotate me"},oldKey,account,"memory_rotate_0003",1);
  const base:MemoryRevisionRecord={memory_id:"memory_rotate_0003",revision:1,trust_state:"approved",payload_ciphertext:encrypted.ciphertext,payload_nonce:encrypted.nonce,key_version:1};
  await expect(prepareMemoryReencryption([{...base,trust_state:"pending"}],oldKey,newKey,account,1,2)).rejects.toThrow("pending memory");
  await expect(prepareMemoryReencryption([{...base,revision:2,trust_state:"approved"},{...base,revision:3,trust_state:"pending"}],oldKey,newKey,account,1,2)).rejects.toThrow("pending memory");
  await expect(prepareMemoryReencryption([base],oldKey,oldKey,account,1,2)).rejects.toThrow("independent AMK");
  await expect(prepareMemoryReencryption([{...base,key_version:2}],oldKey,newKey,account,1,2)).rejects.toThrow("mixed key versions");
  await expect(prepareMemoryReencryption([base,{...base}],oldKey,newKey,account,1,2)).rejects.toThrow("ambiguous latest revisions");
  await expect(prepareMemoryReencryption([{...base,payload_ciphertext:"tampered"}],oldKey,newKey,account,1,2)).rejects.toThrow();
  oldKey.fill(0);newKey.fill(0);
 });

});
