import {afterEach,describe,expect,it} from "vitest";
// @ts-ignore — Node API доступен в тестовой среде, типы Workers его не включают.
import {execFileSync} from "node:child_process";
// @ts-ignore
import {mkdtempSync,rmSync} from "node:fs";
// @ts-ignore
import {tmpdir} from "node:os";
// @ts-ignore
import {join} from "node:path";
import {RESERVE_COMMENT_SQL,confirmCommentBranch,releaseCommentBranch,reserveCommentBranch} from "../src/commerceCommentQuota";
const dirs:string[]=[];
afterEach(()=>{for(const path of dirs.splice(0))rmSync(path,{recursive:true,force:true});});
function fixture():D1Database {
  const dir=mkdtempSync(join(tmpdir(),"quota-test-"));dirs.push(dir);const path=join(dir,"test.sqlite");
  const init="import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.executescript(open('migrations/0002_commerce_foundation.sql').read()); c.close()";
  execFileSync("python3",["-c",init,path]);
  const code=String.raw`
import sys,sqlite3,json
c=sqlite3.connect(sys.argv[1]);c.row_factory=sqlite3.Row
cur=c.execute(sys.argv[2],json.loads(sys.argv[3]))
row=cur.fetchone() if cur.description else None
c.commit()
print(json.dumps({'row':dict(row) if row else None,'changes':c.total_changes}))
`;
  const fake={prepare:(sql:string)=>({bind:(...args:unknown[])=>({
    first:async()=>JSON.parse(execFileSync("python3",["-c",code,path,sql,JSON.stringify(args)],{encoding:"utf8"})).row,
    run:async()=>({meta:{changes:JSON.parse(execFileSync("python3",["-c",code,path,sql,JSON.stringify(args)],{encoding:"utf8"})).changes}}),
  })})};
  return fake as unknown as D1Database;
}
describe("атомарная модель бесплатных веток",()=>{
  it("не тратит повторную ветку, освобождает ошибки и освобождает место на следующий день",async()=>{
    const db=fixture(),now=1_000_000;
    expect(await reserveCommentBranch(db,"owner","Post_A","t1",now)).toEqual({kind:"reserved"});
    expect(await reserveCommentBranch(db,"owner","Post_A","t2",now)).toEqual({kind:"pending"});
    expect(await confirmCommentBranch(db,"owner","Post_A","t2",now)).toBe(false);
    expect(await confirmCommentBranch(db,"owner","Post_A","t1",now+1000)).toBe(true);
    expect(await reserveCommentBranch(db,"owner","Post_A","t3",now+1001)).toEqual({kind:"opened"});
    expect(await reserveCommentBranch(db,"owner","Post_B","t4",now+1001)).toEqual({kind:"reserved"});
    expect(await releaseCommentBranch(db,"owner","Post_B","wrong",now+1001)).toBe(false);
    expect(await releaseCommentBranch(db,"owner","Post_B","t4",now+1001)).toBe(true);
    expect(await reserveCommentBranch(db,"owner","Post_B","t5",now+1001)).toEqual({kind:"reserved"});
    expect(await reserveCommentBranch(db,"owner","Post_C","t6",now+1001)).toEqual({kind:"reserved"});
    for(const code of ["Post_E","Post_F"])expect((await reserveCommentBranch(db,"owner",code,code,now+1001)).kind).toBe("reserved");
    expect((await reserveCommentBranch(db,"owner","Post_D","t7",now+1001)).kind).toBe("limit");
    expect(await reserveCommentBranch(db,"owner","Post_D","t7",now+121_002)).toEqual({kind:"reserved"});
    expect(await confirmCommentBranch(db,"owner","Post_B","t5",now+121_002)).toBe(false);
    expect(await reserveCommentBranch(db,"other","Post_A","t8",now)).toEqual({kind:"reserved"});
    expect((await reserveCommentBranch(db,"owner","Post_A","t9",now+86_401_000)).kind).toBe("reserved");
  });
  it("SQLite сериализует одновременные резервирования разных и одинаковых веток",()=>{
    const program=String.raw`
import sys,sqlite3,threading,concurrent.futures,tempfile,os
fd,path=tempfile.mkstemp();os.close(fd)
try:
 c=sqlite3.connect(path);c.executescript(open('migrations/0002_commerce_foundation.sql').read());c.close()
 def race(owner,same):
  barrier=threading.Barrier(12)
  def job(i):
   con=sqlite3.connect(path,timeout=15)
   barrier.wait()
   row=con.execute(sys.argv[1],(owner,'Post_X' if same else 'Post_'+str(i),'token'+str(i),121000,owner,1000,5,1000)).fetchone()
   con.commit();con.close();return bool(row)
  with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool: return list(pool.map(job,range(12)))
 assert sum(race('different',False))==5
 assert sum(race('same',True))==1
 c=sqlite3.connect(path)
 assert c.execute("select count(*) from commerce_comment_branches where owner_id='different'").fetchone()[0]==5
 assert c.execute("select count(*) from commerce_comment_branches where owner_id='same'").fetchone()[0]==1
 c.close();print('ok')
finally: os.unlink(path)
`;
    expect(execFileSync("python3",["-c",program,RESERVE_COMMENT_SQL],{encoding:"utf8"}).trim()).toBe("ok");
  });
  it("не принимает индекс вместо кода поста",async()=>{
    await expect(reserveCommentBranch(fixture(),"owner","1234","token",1000)).rejects.toThrow();
  });
});

it("releases all five branches at midnight UTC+3",async()=>{
 const db=fixture(),start=Date.parse("2026-12-21T20:59:00Z");
 for(const post of ["Post_A","Post_B","Post_C","Post_E","Post_F"]){
   await reserveCommentBranch(db,"user",post,post,start);
   await confirmCommentBranch(db,"user",post,post,start+100);
 }
 expect(await reserveCommentBranch(db,"user","Post_D","d",start+59999)).toEqual({kind:"limit",retryAt:start+60000});
 expect(await reserveCommentBranch(db,"user","Post_D","d",start+60000)).toEqual({kind:"reserved"});
});
