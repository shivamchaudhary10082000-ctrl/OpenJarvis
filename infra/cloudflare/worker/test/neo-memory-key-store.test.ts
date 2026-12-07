import "fake-indexeddb/auto";
import {describe,expect,it} from "vitest";
import {NeoDeviceClient} from "../../clients/web/neo-client";
const token=async()=>"test-token",scope=()=>"amk-store-"+crypto.randomUUID();
describe("NEO account memory key persistence",()=>{
 it("persists a non-exportable AMK across client reconstruction and isolates account scopes",async()=>{
  const account=scope(),first=await NeoDeviceClient.create("https://neo.test",token,account),raw=crypto.getRandomValues(new Uint8Array(32));
  const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);raw.fill(0);
  await first.storeAccountMemoryKey(1,key);
  const second=await NeoDeviceClient.create("https://neo.test",token,account),restored=await second.loadAccountMemoryKey(1);
  expect(restored).not.toBeNull();expect(restored?.extractable).toBe(false);expect(restored?.algorithm.name).toBe("AES-GCM");
  const other=await NeoDeviceClient.create("https://neo.test",token,scope());await expect(other.loadAccountMemoryKey(1)).resolves.toBeNull();
 });
 it("refuses key replacement and supports explicit version deletion",async()=>{
  const client=await NeoDeviceClient.create("https://neo.test",token,scope()),raw=crypto.getRandomValues(new Uint8Array(32));
  const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM",length:256},false,["encrypt","decrypt"]);raw.fill(0);
  await client.storeAccountMemoryKey(1,key);await expect(client.storeAccountMemoryKey(1,key)).rejects.toThrow("refusing silent replacement");
  await client.deleteAccountMemoryKey(1);await expect(client.loadAccountMemoryKey(1)).resolves.toBeNull();
 });
 it("rejects exportable account keys",async()=>{
  const client=await NeoDeviceClient.create("https://neo.test",token,scope()),raw=crypto.getRandomValues(new Uint8Array(32));
  const key=await crypto.subtle.importKey("raw",raw,{name:"AES-GCM",length:256},true,["encrypt","decrypt"]);raw.fill(0);
  await expect(client.storeAccountMemoryKey(1,key)).rejects.toThrow("non-exportable");
 });
});
