import {expect,it} from 'vitest';
// @ts-ignore
import {execFileSync} from 'node:child_process';
it('counts per visitor and profile on D1 without recording names or addresses',()=>{
 expect(execFileSync('node',['scripts/test-usage.mjs'],{encoding:'utf8'})).toContain('usage metrics passed');
});
