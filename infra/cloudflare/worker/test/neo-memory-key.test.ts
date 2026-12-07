import {describe,expect,it} from "vitest";
import {createDeviceKeyAgreementIdentity} from "../../clients/web/neo-key-agreement";
import {createMemoryRecoveryEnvelope,initializeAccountMemoryKey,openDeviceMemoryKey,recoverAccountMemoryKey} from "../../clients/web/neo-memory-key";
const account="google:amk-test-account",device="device_0000000000001";
describe("NEO account memory key lifecycle primitives",()=>{
 it("initializes a non-exportable AMK and creates device and recovery envelopes",async()=>{
  const identity=await createDeviceKeyAgreementIdentity(),result=await initializeAccountMemoryKey(account,device,identity.publicKeyJwk);
  expect(result.memory_key.extractable).toBe(false);expect(result.memory_key.algorithm.name).toBe("AES-GCM");
  expect(result.device_envelope.recipient_device_id).toBe(device);expect(result.recovery_envelope.account_id).toBe(account);
  const opened=await openDeviceMemoryKey(result.device_envelope,identity.privateKey,account,device,1);
  expect(opened.extractable).toBe(false);
  const recovered=await recoverAccountMemoryKey(result.recovery_envelope,result.recovery_key,account,1);
  expect(recovered.extractable).toBe(false);
 });
 it("fails closed on wrong recovery secret and identity substitution",async()=>{
  const identity=await createDeviceKeyAgreementIdentity(),result=await initializeAccountMemoryKey(account,device,identity.publicKeyJwk);
  await expect(recoverAccountMemoryKey(result.recovery_envelope,"A".repeat(43),account,1)).rejects.toThrow();
  await expect(recoverAccountMemoryKey(result.recovery_envelope,result.recovery_key,"google:other-account",1)).rejects.toThrow("identity mismatch");
  await expect(recoverAccountMemoryKey(result.recovery_envelope,result.recovery_key,account,2)).rejects.toThrow("identity mismatch");
 });
 it("rejects malformed recovery envelopes and invalid AMK sizes",async()=>{
  await expect(createMemoryRecoveryEnvelope(new Uint8Array(31),account,1)).rejects.toThrow("exactly 32 bytes");
  const identity=await createDeviceKeyAgreementIdentity(),result=await initializeAccountMemoryKey(account,device,identity.publicKeyJwk);
  await expect(recoverAccountMemoryKey({...result.recovery_envelope,ciphertext:"bad"},result.recovery_key,account,1)).rejects.toThrow();
 });
});
