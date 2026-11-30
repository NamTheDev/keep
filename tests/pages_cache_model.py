"""Test-only model of observed Pages cache headers; not a real CDN or production server."""
from datetime import datetime, timezone
from email.utils import formatdate, parsedate_to_datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit, unquote
import hashlib
import mimetypes

ROOT=Path("/tmp/keep-rollback-site").resolve()
class Handler(BaseHTTPRequestHandler):
    def do_GET(self): self.serve(True)
    def do_HEAD(self): self.serve(False)
    def serve(self,body):
        path=(ROOT/unquote(urlsplit(self.path).path).lstrip("/")).resolve()
        if path==ROOT: path=ROOT/"index.html"
        if not path.is_relative_to(ROOT) or not path.is_file():
            self.send_error(404);return
        data=path.read_bytes()
        stamp=int(path.stat().st_mtime)
        etag='W/"'+hashlib.sha256(data).hexdigest()+'"'
        inm=self.headers.get("If-None-Match")
        ims=self.headers.get("If-Modified-Since")
        not_modified=False
        if inm is not None:
            not_modified=inm=="*" or etag in [v.strip() for v in inm.split(",")]
        elif ims:
            try: not_modified=stamp<=int(parsedate_to_datetime(ims).timestamp())
            except (ValueError,TypeError,OverflowError): pass
        self.send_response(304 if not_modified else 200)
        self.send_header("Cache-Control","max-age=600")
        self.send_header("ETag",etag)
        self.send_header("Last-Modified",formatdate(stamp,usegmt=True))
        self.send_header("Age","0")
        self.send_header("Vary","Accept-Encoding")
        if not not_modified:
            self.send_header("Content-Type",mimetypes.guess_type(str(path))[0] or "application/octet-stream")
            self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        print("MODEL_HTTP",self.path,"status",304 if not_modified else 200,"if-none-match",inm,"etag",etag,flush=True)
        if body and not not_modified:self.wfile.write(data)
if __name__=="__main__":
    ThreadingHTTPServer(("127.0.0.1",8767),Handler).serve_forever()
