import {describe,it,expect} from "vitest";
import {allowStoreSession} from "../src/storeRateLimit";
describe("session creation best-effort rate limits",()=>{
 it("isolates clients and actions, expires buckets and does not group missing addresses",()=>{
  for(let i=0;i<20;i++)expect(allowStoreSession("fixture-client","init",100)).toBe(true);
  expect(allowStoreSession("fixture-client","init",100)).toBe(false);
  expect(allowStoreSession("another-client","init",100)).toBe(true);
  for(let i=0;i<10;i++)expect(allowStoreSession("fixture-client","recover",100)).toBe(true);
  expect(allowStoreSession("fixture-client","recover",100)).toBe(false);
  expect(allowStoreSession("fixture-client","init",600100)).toBe(true);
  for(let i=0;i<30;i++)expect(allowStoreSession("","init",100)).toBe(true);
 });
});
