import {describe,expect,it} from "vitest";
import {createDeviceKeyAgreementIdentity} from "../../clients/web/neo-key-agreement";
import {createMemoryRecoveryEnvelope,initializeAccountMemoryKey,openDeviceMemoryKey,recoverAccountMemoryKey} from "../../clients/web/neo-memory-key";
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
});
