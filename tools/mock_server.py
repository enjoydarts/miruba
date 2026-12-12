"""Local, read-only fixture server. No upstream access. See the specification."""
import argparse, hmac, json, os, re, ssl, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]/"fixtures"/"board"
SCENES={p.stem:p.read_bytes().strip() for p in ROOT.glob("*.json")}
TEST_TOKEN="Z"*43
def handler(scene,token):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self,*args): pass
        def reply(self,code,obj):
            payload=obj if isinstance(obj,bytes) else json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("Content-Type","application/json")
            self.send_header("Cache-Control","private, no-store")
            self.send_header("Content-Length",str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        def do_GET(self):
            if self.path in ("/healthz","/readyz"): return self.reply(200,{"status":"ok"})
            if self.path!="/v1/board":return self.reply(404,{"error":"not_found"})
            if not hmac.compare_digest(self.headers.get("Authorization","").encode(),("Bearer "+token).encode()):
                return self.reply(401,{"error":"unauthorized"})
            return self.reply(200,SCENES[scene])
    return Handler
def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--scene",choices=sorted(SCENES),default="tokyo")
    ap.add_argument("--bind",default="127.0.0.1")
    ap.add_argument("--port",type=int,default=8787)
    ap.add_argument("--cert");ap.add_argument("--key")
    a=ap.parse_args()
    if bool(a.cert)!=bool(a.key):ap.error("provide --cert and --key together")
    token=os.getenv("MOCK_TOKEN",TEST_TOKEN)
    if a.bind not in ("localhost","127.0.0.1") and (not a.cert or token==TEST_TOKEN or not re.fullmatch(r"[A-Za-z0-9_-]{43}",token)):
        ap.error("LAN mode requires TLS and a non-default MOCK_TOKEN of length 43")
    with ThreadingHTTPServer((a.bind,a.port),handler(a.scene,token)) as srv:
        if a.cert:
            ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(a.cert,a.key)
            srv.socket=ctx.wrap_socket(srv.socket,server_side=True)
        print(f"replay {a.scene}, port {srv.server_port}",file=sys.stderr,flush=True)
        try:srv.serve_forever()
        except KeyboardInterrupt:pass
if __name__=="__main__":main()
