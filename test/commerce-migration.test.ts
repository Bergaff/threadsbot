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
for p in ['migrations/0003_watch_link_intents.sql','migrations/0004_commerce_integrity.sql','migrations/0005_commerce_sessions.sql','migrations/0006_commerce_watch_links.sql']:
  extra=open(p,encoding='utf-8').read();c.executescript(extra);c.executescript(extra)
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
reject("INSERT INTO commerce_entitlements VALUES(?,?,?,?,?,?,?,?)",('wrong','o1','other','watch','a','2026-01-01','2026-02-01',None))
reject("INSERT INTO commerce_entitlements VALUES(?,?,?,?,?,?,?,?)",('wrong','o1','owner','watch','other','2026-01-01','2026-02-01',None))
c.execute("INSERT INTO commerce_entitlements VALUES(?,?,?,?,?,?,?,?)",('r1','o1','owner','watch','a','2026-01-01','2026-02-01',None))
reject("UPDATE commerce_entitlements SET owner_id='other' WHERE id='r1'")
c.execute("UPDATE commerce_entitlements SET revoked_at='2026-01-03' WHERE id='r1'")
reject("INSERT INTO commerce_payment_charges VALUES(?,?,?,?,?,?)",('provider','bad','o1',1,'RUB','2026-01-02'))
reject("INSERT INTO commerce_payment_charges VALUES(?,?,?,?,?,?)",('provider','bad','o1',9900,'XTR','2026-01-02'))
c.execute("INSERT INTO commerce_payment_charges VALUES(?,?,?,?,?,?)",('provider','charge1','o1',9900,'RUB','2026-01-02'))
reject("UPDATE commerce_payment_charges SET amount_minor=1 WHERE charge_id='charge1'")
reject("INSERT INTO commerce_payment_charges VALUES(?,?,?,?,?,?)",('provider','charge1','o1',9900,'RUB','2026-01-02'))
`;
    const checks=String.raw`
reject("INSERT INTO commerce_entitlements VALUES(?,?,?,?,?,?,?,?)",('r2','o1','owner','watch','a','2026-01-01','2026-02-01',None))
assert c.execute("SELECT status,amount_minor FROM commerce_orders WHERE id='o1'").fetchone()==('paid',9900)
print('ok')
`;
    expect(execFileSync("python3",["-c",script+checks],{encoding:"utf8"}).trim()).toBe("ok");
  });
});

it("preserves linked accounts and store views when enabling multiple Telegram links",()=>{
 const script=String.raw`
import sqlite3
c=sqlite3.connect(':memory:')
c.execute('PRAGMA foreign_keys=ON')
for i in range(1,8):
 import glob
 c.executescript(open(glob.glob('migrations/%04d_*.sql'%i)[0]).read())
c.execute("INSERT INTO commerce_owners VALUES('a',0)")
c.execute("INSERT INTO commerce_owners VALUES('b',0)")
c.execute("INSERT INTO commerce_watch_links VALUES('a',42,123)")
c.commit()
c.executescript(open('migrations/0013_telegram_multiple_sessions.sql').read())
assert c.execute('SELECT * FROM commerce_watch_links').fetchall()==[('a',42,123)]
c.execute("INSERT INTO commerce_watch_links VALUES('b',42,456)")
assert c.execute('SELECT count(*) FROM commerce_watch_links WHERE telegram_user_id=42').fetchone()[0]==2
assert c.execute('SELECT count(*) FROM store_following').fetchone()[0]==0
assert not c.execute('PRAGMA foreign_key_check').fetchall()
try: c.execute("INSERT INTO commerce_watch_links VALUES('a',43,789)")
except sqlite3.IntegrityError: pass
else: raise AssertionError('owner can only be linked to one Telegram')
print('ok')
`;
 expect(execFileSync("python3",["-c",script],{encoding:"utf8"}).trim()).toBe("ok");
});
