"""Deterministic offline checks for the design bundle, not a production conformance certificate."""
import copy,csv,datetime,decimal,hashlib,http.client,json,os,pathlib,shutil,sqlite3,subprocess,tempfile,threading
from jsonschema import Draft202012Validator, FormatChecker
from arduino import pick_core,pick_board
from mock_server import ThreadingHTTPServer,handler,TEST_TOKEN
from reference import ROOT, CAL, read, session, focus, scenes, bp
api=read("contracts/openapi.json")
assert api["openapi"]=="3.1.0"
def validate_type(name):
    schema={"components":api["components"],"$ref":"#/components/schemas/"+name}
    Draft202012Validator.check_schema(api["components"]["schemas"][name])
    return Draft202012Validator(schema,format_checker=FormatChecker())
validators={k:validate_type(k) for k in api["components"]["schemas"]}
def walk(d):
    if isinstance(d,dict):
        if "$ref" in d:
            item=api
            for path in d["$ref"].split("/")[1:]:item=item[path]
        for v in d.values():walk(v)
    elif isinstance(d,list):
        for v in d:walk(v)
walk(api)
def semantic(d):
    validators["Board"].validate(d)
    assert len(json.dumps(d,separators=(",",":")).encode())<=32768
    assert [q["id"] for q in d["quotes"]]==[k["id"] for k in read("config/symbols.json")[:10 if d["extra_us"] else 7]]
    for key in ("jp","us"):
        assert (d[key]["next_event"] == "unknown")== (d[key]["next_at"] is None)
        if d[key]["next_at"]: assert d[key]["next_at"]>d["generated_at"]
    assert d["focus"]==focus(d["jp"]["phase"],d["us"]["phase"])
    for q in d["quotes"]:
        assert len(q["series"])==len(set(v["d"] for v in q["series"]))
        assert q["series"]==sorted(q["series"],key=lambda v:v["d"])
        if q["kind"]=="missing":
            assert q["quality"]=="missing" and q["source"]=="none" and not q["series"]
            assert all(q[v] is None for v in ["price_e4","prev_e4","change_bp","as_of","fetched_at","day"])
            continue
        assert q["quality"]!="missing" and q["source"]!="none" and q["day"] and q["price_e4"]
        assert q["fetched_at"]<=d["generated_at"]
        assert (q["source"]=="fixture")== (d["mode"]=="replay")
        if q["kind"]=="daily":
            assert q["as_of"] is None
            assert q["series"][-1]=={"d":q["day"],"c":q["price_e4"]}
        else:
            assert q["as_of"] and q["as_of"]<=q["fetched_at"]
            if q["series"]:assert q["series"][-1]["d"]<q["day"]
        assert q["change_bp"]==(bp(q["price_e4"],q["prev_e4"]) if q["prev_e4"] else None)
if not __debug__: raise SystemExit("Remove -O")
device=read("contracts/device-config.schema.json")
Draft202012Validator.check_schema(device)
Draft202012Validator(device).validate(read("config/device.example.json"))
for name,val in scenes():
    assert val==read(f"fixtures/board/{name}.json")
    semantic(val)
bad=copy.deepcopy(val);bad["quotes"][1]=bad["quotes"][0]
try:semantic(bad)
except AssertionError:pass
else:raise AssertionError("duplicate accepted")
print("OpenAPI local refs, schema, 6 synthetic boards and config: OK")
dates=list(csv.DictReader((ROOT/"fixtures/session-tests.csv").read_text(encoding="utf-8").splitlines()))
for row in dates:
    instant=datetime.datetime.fromisoformat(row["utc"].replace("Z","+00:00"))
    j=session("JP",instant);u=session("US",instant)
    assert (j["phase"],u["phase"],focus(j["phase"],u["phase"]))==(row["jp"],row["us"],row["focus"]),(row,j,u)
    for s in (j,u):
        if s["next_at"]:assert s["next_at"]>row["utc"]
assert bp(20001,20000)==1 and bp(19999,20000)==-1
assert session("US",datetime.datetime.fromisoformat("2026-11-27T16:00:00+00:00"))["next_at"]=="2026-11-27T18:00:00Z"
print(f"{len(dates)} market session cases and rounding: OK")
db=sqlite3.connect(":memory:")
db.execute("PRAGMA foreign_keys=ON")
db.executescript((ROOT/"server/migrations/0001_init.sql").read_text(encoding="utf-8"))
assert db.execute("SELECT generation FROM board_state").fetchone()==(0,)
db.execute("INSERT INTO job_attempts VALUES('eodhd','daily','N225',0,0,0,'2026-12-11',1,1,NULL,'reserved')")
assert db.execute("SELECT used FROM budget").fetchone()==(1,)
for sql in ["INSERT INTO job_attempts SELECT * FROM job_attempts","INSERT INTO bars VALUES('TOPX','2026-12-11',-1,'jquants',1)","UPDATE budget SET used=-1"]:
    try:db.execute(sql)
    except sqlite3.IntegrityError:pass
    else:raise AssertionError(sql)
assert db.execute("PRAGMA integrity_check").fetchone()==("ok",)
db.close()
print("D1 schema SQL, uniqueness, invalid close and quota accounting: OK")
srv=ThreadingHTTPServer(("127.0.0.1",0),handler("tokyo",TEST_TOKEN))
th=threading.Thread(target=srv.serve_forever,daemon=True);th.start()
try:
    for path,token,status in [("/healthz","",200),("/v1/board","bad",401),("/v1/board",TEST_TOKEN,200),("/bogus","",404)]:
        c=http.client.HTTPConnection("127.0.0.1",srv.server_port,timeout=3)
        c.request("GET",path,headers={"Authorization":"Bearer "+token})
        r=c.getresponse();payload=json.loads(r.read());c.close();assert r.status==status
        if path=="/v1/board" and status==200:semantic(payload)
        else:validators["Health" if status==200 else "Error"].validate(payload)
finally:srv.shutdown();srv.server_close();th.join()
print("Loopback HTTP 200/401/404: OK")
core=pick_core({"packages":[{"name":"m5stack","platforms":[{"architecture":"esp32","version":v} for v in ["3.2.1","3.2.2","3.2.10","3.2.11-rc"]]}]})
assert core.endswith("3.2.10")
assert pick_board({"boards":[{"name":"M5Tab5","fqbn":"m5stack:esp32:example"}]},core).endswith("example")
print("Board resolution with synthetic metadata: OK")
with tempfile.TemporaryDirectory() as d:
    for name in ["selection","layout","network_recovery","traffic","render_quality","smooth_glyphs"]:
        out=str(pathlib.Path(d)/(name+"_test"))
        subprocess.run([os.getenv("CXX","c++"),"-std=c++17","-Wall","-Wextra","-Werror",str(ROOT/("tests/"+name+".cpp")),"-o",out],check=True)
        subprocess.run([out],check=True)
        print(f"Host C++ {name}: OK")
    decoder=str(pathlib.Path(d)/"decoder_test")
    subprocess.run([os.getenv("CXX","c++"),"-std=c++17","-Wall","-Wextra","-Werror",str(ROOT/"tests/decoder.cpp"),"-o",decoder],check=True)
    for scene in ("tokyo", "morning", "lunch", "partial", "us", "weekend"):
        subprocess.run([decoder,str(ROOT/f"fixtures/board/{scene}.json")],check=True)
    print("Host C++ board decoder: OK")
