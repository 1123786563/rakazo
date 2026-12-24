"""Run only against an existing local development PostgreSQL container."""
import json
import os
import queue
import re
import sys
from urllib.parse import urlparse
import subprocess
import threading
from pathlib import Path

if not __debug__:
    raise RuntimeError("Assertions must be enabled")
base = Path(__file__).resolve().parent
container = "rakazo-always-on-pg"
db = ""
cmd = ["docker", "exec", "-i", container, "sh", "-c",
       'exec psql -qXAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$1"', "psql"]

def admin(sql):
    return subprocess.run(cmd+["postgres"],input=sql+"\n",text=True,
                          check=True,timeout=60,capture_output=True).stdout.strip()

class Peer:
    def __init__(self):
        self.p = subprocess.Popen(cmd+[db], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.STDOUT,text=True,bufsize=1)
        self.lines = queue.Queue()
        def collect():
            for line in self.p.stdout:
                self.lines.put(line.rstrip())
            self.lines.put(None)
        threading.Thread(target=collect,daemon=True).start()
        self.send("set lock_timeout='30s'; set statement_timeout='50s'; set idle_in_transaction_session_timeout='60s'; select pg_backend_pid();")
        self.pid = int(self.read())
    def send(self, sql):
        self.p.stdin.write(sql+"\n\\echo --end--\n")
        self.p.stdin.flush()
    def read(self):
        lines = []
        while True:
            line = self.lines.get(timeout=65)
            if line is None:
                raise RuntimeError(lines[-5:])
            if line=="--end--":
                return "\n".join(lines)
            if line and not line.startswith("NOTICE:"):
                lines.append(line)
    def query(self,sql):
        self.send(sql)
        return self.read()
    def close(self):
        if not self.p.stdin.closed:
            self.p.stdin.close()
        self.p.wait(timeout=65)

def run(peers):
    a,b,c = peers
    events = {}
    def expect(key, actual, expected):
        assert actual==expected, (key, actual, expected)
        events[key]=actual
    def wait_locked(observer, holder, waiter):
        # 只在实验中观察阻塞。产品客户端没有该查询。
        observer.query(f"""DO $$ BEGIN FOR n IN 1..300 LOOP
          IF {holder.pid} = ANY(pg_blocking_pids({waiter.pid})) THEN RETURN; END IF;
          PERFORM pg_sleep(0.01);
        END LOOP; RAISE EXCEPTION 'missing contention'; END $$;""")
    events["server"]=a.query("show server_version;")
    for path in [base/"base.sql",base/"../../always-on/lab/schema.sql",
                 base/"../../06-contracts/plan.sql",base/"fixture.sql"]:
        a.query(path.read_text())
    expect("distinctConnections",len({a.pid,b.pid,c.pid}),3)
    def visible(who,space):
        return c.query(f"""BEGIN; SET LOCAL ROLE pg_read_all_data;
         SET LOCAL app.user_id='{who}'; SET LOCAL app.space_id='{space}';
         SELECT (select count(*) from agent_plans),(select count(*) from agent_steps),
                (select count(*) from agent_step_dependencies),(select count(*) from agent_evidence);
         ROLLBACK;""")
    expect("owner",visible("u","s"),"1|2|1|1")
    expect("otherMember",visible("other","s"),"0|0|0|0")
    expect("otherSpace",visible("u","other"),"0|0|0|0")
    a.query("delete from space_members where id='m'; insert into space_members values('rejoin','s','u');")
    expect("membershipReplaced",visible("u","s"),"0|0|0|0")
    a.query("update space_members set id='m';")
    a.query("""DO $$ BEGIN
      BEGIN INSERT INTO agent_step_dependencies VALUES ('root',1,'verify','absent');
        RAISE EXCEPTION 'missing dependency accepted'; EXCEPTION WHEN foreign_key_violation THEN NULL; END;
      BEGIN INSERT INTO agent_step_dependencies VALUES ('root',1,'read','read');
        RAISE EXCEPTION 'self edge accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
      BEGIN INSERT INTO ao.batches VALUES ('g','parallel','later',1,'open');
        RAISE EXCEPTION 'double open'; EXCEPTION WHEN unique_violation THEN NULL; END;
      BEGIN INSERT INTO agent_plans(task_id,revision,goal_id,batch_id,generation,phase,criteria_ref)
        VALUES ('root',2,'g','b',1,'active','criteria');
        RAISE EXCEPTION 'double active'; EXCEPTION WHEN unique_violation THEN NULL; END;
      END $$;""")
    events["invalidWritesRejected"]=["orphan","self","secondBatch","secondPlan"]
    # 危险对照。两次分离的读取同时看见待发送，两端均可能提交。
    stale = "select count(*) from ao.outbox where state='pending';"
    expect("unsafeReadThenWritePermits",[a.query(stale),b.query(stale)],["1","1"])
    lock = "begin; select id from ao.goals where id='g' for update;"
    claim = """with changed as (update ao.outbox o set state='sending',attempt=attempt+1,
       lease_until=now()+interval '10 minutes' from ao.goals g
       where g.id=o.goal_id and g.phase='running' and o.delivery_key='key1'
       and o.generation=g.generation and o.grant_epoch=g.grant_epoch and o.state='pending'
       returning o.delivery_key) select count(*) from changed;"""
    assert a.query(lock)=="g"
    first = a.query(claim)
    b.send(lock + claim + "commit;")
    wait_locked(c,a,b)
    a.query("commit;")
    expect("claimWins",[first,b.read().splitlines()[-1]],["1","0"])
    # 接收端独立提交，发送进程在更新本地前断开。租约由测试时钟置为已过期。
    c.query("insert into receiver values ('key1','hash1','receipt1');")
    a.query("begin; update ao.outbox set state='accepted',receipt_ref='receipt1';")
    a.close()
    expect("rolledBackSender",b.query("select state,receipt_ref from ao.outbox;"),"sending|")
    b.query("""update ao.outbox set lease_until=now()-interval '1 second';
               update ao.outbox set state='uncertain' where state='sending' and lease_until<now();
               update ao.actions set state='uncertain' where action_id='a';""")
    expect("notReplayed",b.query(claim),"0")
    # 即使另一条动作还显示批准，也必须先等撤权提交，再在新语句里观察最新代数。
    peer=Peer()
    peers.append(peer)
    b.query(lock+"""update ao.goals set generation=2,grant_epoch=2,revision=revision+1,phase='paused';
        update agent_plans set phase='superseded' where revision=1;""")
    c.send(lock+"""with changed as (update ao.actions a set state='sending'
       from ao.goals g where g.id=a.goal_id and a.state='approved' and a.action_id='a2'
       and g.grant_epoch=a.grant_epoch and g.phase='running' returning a.action_id)
       select count(*) from changed; commit;""")
    wait_locked(peer,b,c)
    b.query("commit;")
    expect("revokedDispatch",c.read().splitlines()[-1],"0")
    expect("unguardedWouldSend",c.query("select count(*) from ao.actions where state='approved';"),"1")
    receipt="""with changed as (update ao.outbox o set state='accepted',receipt_ref=r.receipt
         from receiver r where o.delivery_key=r.delivery_key and o.payload_hash=r.payload_hash
         and o.state='uncertain' returning o.delivery_key) select count(*) from changed;"""
    b.query("update receiver set payload_hash='other';")
    expect("wrongReceipt",b.query(receipt),"0")
    b.query("update receiver set payload_hash='hash1';")
    expect("lateReceiptAppliedOnce",[b.query(receipt),c.query(receipt)],["1","0"])
    expect("lateChild",b.query("""with changed as (update agent_steps s set state='succeeded'
        from agent_plans p, ao.goals g where p.task_id=s.task_id and p.revision=s.revision
        and p.goal_id=g.id and p.generation=g.generation and p.phase='active'
        and s.state='running' and s.child_run_id='child' returning s.step_key)
        select count(*) from changed;"""),"0")
    expect("independentFacts",b.query("select g.phase,o.state,(select count(*) from receiver) from ao.goals g join ao.outbox o on o.goal_id=g.id;"),"paused|accepted|1")
    return events

def main():
    global db
    if sys.argv[1:]!=["--disposable"]:
        result = subprocess.run(["node",str(base/"shared.mjs"),"A",sys.executable,__file__,"--disposable"],
                                text=True,capture_output=True)
        if result.returncode:
            raise RuntimeError(re.sub(r"postgres(?:ql)?://\S+", "[redacted]", result.stderr[-1600:]))
        report=json.loads(result.stdout)
        temporary=report.pop("temporary")
        assert re.fullmatch(r"rakazo_a_[0-9a-f]{32}",temporary)
        assert admin("SELECT count(*) FROM pg_database WHERE datname='"+temporary+"';")=="0"
        print(json.dumps({**report,"databaseRemoved":True},indent=2))
        return
    url=urlparse(os.environ["RAKAZO_BOARD_POSTGRES_URL"])
    assert url.hostname=="127.0.0.1" and url.port==5541 and url.scheme=="postgres"
    db=url.path[1:]
    assert re.fullmatch(r"rakazo_a_[0-9a-f]{32}",db)
    peers=[]
    try:
        for _ in range(3):
            peers.append(Peer())
        result=run(peers)
    finally:
        for p in peers:
            p.close()
    print(json.dumps({**result,"temporary":db}))

if __name__=="__main__":
    main()
