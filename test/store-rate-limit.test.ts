import {it,expect} from 'vitest';
// @ts-ignore
import {execFileSync} from 'node:child_process';
it('enforces global rate limits concurrently on local D1',()=>{
 expect(execFileSync('node',['scripts/test-store-rate.mjs'],{encoding:'utf8'})).toContain('rate limit passed');
});
