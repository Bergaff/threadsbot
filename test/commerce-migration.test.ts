import {describe,expect,it} from "vitest";
// @ts-ignore — Node API доступен тестовому Vitest; типы Workers его не включают.
import {execFileSync} from "node:child_process";

describe("миграция нового каталога на SQLite",()=>{
  it("повторна, сохраняет старые подписки и защищает снимок и уникальность событий/прав",()=>{
    const script=String.raw`
import sqlite3
c=sqlite3.connect(':memory:')
c.execute('PRAGMA foreign_keys=ON')
c.executescript(open('migrations/0001_initial.sql',encoding='utf-8').read())
c.execute("INSERT INTO subscriptions(user_id,expires_at,total_paid,payments_count) VALUES(1,'2030-01-01T00:00:00.000Z',129,1)")
sql=open('migrations/0002_commerce_foundation.sql',encoding='utf-8').read()
c.executescript(sql)
c.executescript(sql)
assert c.execute('SELECT total_paid,payments_count FROM subscriptions WHERE user_id=1').fetchone()==(129,1)
c.execute("INSERT INTO commerce_orders VALUES(?,?,?,?,?,?,?,?,?,?,?)",('o1','owner','watch',9900,'RUB','v1','{}','a','created','2026-01-01','2026-01-01'))
c.execute("UPDATE commerce_orders SET status='paid',updated_at='2026-01-02' WHERE id='o1'")
def reject(sql,args=()):
  try: c.execute(sql,args)
  except sqlite3.IntegrityError: return
  raise AssertionError('expected integrity rejection: '+sql)
reject("UPDATE commerce_orders SET amount_minor=1 WHERE id='o1'")
reject("UPDATE commerce_orders SET owner_id='other' WHERE id='o1'")
c.execute("INSERT INTO commerce_payment_events VALUES(?,?,?,?,?,?)",('e1','provider','event1','o1','paid','2026-01-01'))
reject("INSERT INTO commerce_payment_events VALUES(?,?,?,?,?,?)",('e2','provider','event1','o1','paid','2026-01-01'))
reject("INSERT INTO commerce_payment_events VALUES(?,?,?,?,?,?)",('e2','provider','event2','missing','paid','2026-01-01'))
c.execute("INSERT INTO commerce_entitlements VALUES(?,?,?,?,?,?,?,?)",('r1','o1','owner','watch','a','2026-01-01','2026-02-01',None))
`;
    const checks=String.raw`
reject("INSERT INTO commerce_entitlements VALUES(?,?,?,?,?,?,?,?)",('r2','o1','owner','watch','a','2026-01-01','2026-02-01',None))
assert c.execute("SELECT status,amount_minor FROM commerce_orders WHERE id='o1'").fetchone()==('paid',9900)
print('ok')
`;
    expect(execFileSync("python3",["-c",script+checks],{encoding:"utf8"}).trim()).toBe("ok");
  });
});
