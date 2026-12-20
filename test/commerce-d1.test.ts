import {describe,expect,it} from "vitest";
// @ts-ignore — Node API доступен Vitest, но не включён в типы Worker.
import {execFileSync} from "node:child_process";
describe("локальный D1 (Miniflare)",()=>{
 it("атомарно восстанавливает сессию и подтверждает привязку",()=>{
  const out=execFileSync("node",["scripts/test-commerce-d1.mjs"],{encoding:"utf8",timeout:25000});
  expect(out).toContain("Local D1:");
 },30000);
});
