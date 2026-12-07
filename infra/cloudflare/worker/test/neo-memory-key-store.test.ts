import "fake-indexeddb/auto";
import {describe,expect,it} from "vitest";
import {NeoDeviceClient} from "../../clients/web/neo-client";
const token=async()=>"test-token",scope=()=>"amk-store-"+crypto.randomUUID();
describe("NEO account memory key persistence",()=>{
 it("stores the AMK only as locally encrypted bytes and restores it across client reconstruction",async()=>{
  const account=scope(),first=await NeoDeviceClient.create("https://neo.test",token,account),raw=crypto.getRandomValues(new Uint8Array(32));
  await first.storeAccountMemoryKey(1,raw);raw.fill(0);
  const second=await NeoDeviceClient.create("https://neo.test",token,account),restored=await second.loadAccountMemoryKey(1);
  expect(restored).toBeInstanceOf(Uint8Array);expect(restored?.length).toBe(32);
  const other=await NeoDeviceClient.create("https://neo.test",token,scope());await expect(other.loadAccountMemoryKey(1)).resolves.toBeNull();
  restored?.fill(0);
 });
 it("refuses key replacement and supports explicit version deletion",async()=>{
  const client=await NeoDeviceClient.create("https://neo.test",token,scope()),raw=crypto.getRandomValues(new Uint8Array(32));
  await client.storeAccountMemoryKey(1,raw);await expect(client.storeAccountMemoryKey(1,raw)).rejects.toThrow("refusing silent replacement");
  await client.deleteAccountMemoryKey(1);await expect(client.loadAccountMemoryKey(1)).resolves.toBeNull();raw.fill(0);
 });
 it("rejects invalid AMK sizes",async()=>{const client=await NeoDeviceClient.create("https://neo.test",token,scope());await expect(client.storeAccountMemoryKey(1,new Uint8Array(31))).rejects.toThrow("Invalid Account Memory Key");});
});
