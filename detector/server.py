# SPDX-FileCopyrightText: 2026 NoonWake.AI
# SPDX-License-Identifier: LGPL-3.0-or-later

"""INPUT: read-only public projection. OUTPUT: static dashboard and sandboxed HTML. POS: credential-free HTTP service."""
import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
import time
from urllib.parse import urlsplit

from .controls import ControlConflict, Controls
from .question_bank import ORIGINAL, grade
from .prompts import INSTRUCTIONS, drawing_accept
from .supplier_prices import Prices, project_price
from . import config, drawing_signals
# 2026-12-19: the 6.3 Astra drawing bank asks for Three.js, which the model
# loads from jsDelivr. The sandbox stays network-less except for that one CDN,
# so a generated page can render its scene but still cannot exfiltrate.
ARTIFACT_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' https://cdn.jsdelivr.net; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
# The dashboard writes a model's answer into this empty frame over postMessage. The frame keeps
# the policy of this response, so scripts in the answer run but reach neither the parent page,
# storage nor the network. Nothing is stored here.
PREVIEW_CSP = ARTIFACT_CSP
PREVIEW_FRAME = (b'<!doctype html><meta charset="utf-8"><title>preview</title><script>'
                 b"addEventListener('message',function(event){var data=event.data;"
                 b"if(event.source!==parent||!data||data.type!=='selftest-preview'||typeof data.html!=='string')return;"
                 b"document.open();document.write(data.html);document.close();"
                 b"parent.postMessage({type:'selftest-preview-rendered'},'*');},false);"
                 b"parent.postMessage({type:'selftest-preview-ready'},'*');</script>")
# One answer, bounded: grading and signal scanning stay cheap even on a public endpoint.
SELF_TEST_BODY_BYTES = 2_000_000
SELF_TEST_TEXT_CHARS = 400_000
DRAWING_PROFILE = 'visible-preface-html-v1'

APP_CSP_PREFIX = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                  "img-src 'self' data:; connect-src 'self'; frame-src 'self'; "
                  "object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors ")
_CSP_NETLOC = re.compile(r'(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::[0-9]{1,5})?')


def app_csp(frame_ancestors=None):
    """Build the app policy from exact HTTP(S) origins in trusted local config."""
    if frame_ancestors is None:
        frame_ancestors = config.get('web.frame_ancestors', ["'self'"])
    if isinstance(frame_ancestors, str):
        frame_ancestors = [frame_ancestors]
    allowed = ["'self'"]
    if isinstance(frame_ancestors, (list, tuple)):
        for value in frame_ancestors:
            if not isinstance(value, str):
                continue
            value = value.strip()
            if value == "'self'":
                continue
            try:
                parsed = urlsplit(value)
                port = parsed.port
            except ValueError:
                continue
            if (parsed.scheme.lower() not in ('http', 'https')
                    or not parsed.hostname
                    or parsed.username is not None
                    or parsed.password is not None
                    or parsed.path not in ('', '/')
                    or parsed.query
                    or parsed.fragment
                    or not _CSP_NETLOC.fullmatch(parsed.netloc)
                    or (port is not None and not 1 <= port <= 65535)):
                continue
            origin = parsed.scheme.lower() + '://' + parsed.netloc
            if origin not in allowed:
                allowed.append(origin)
    return APP_CSP_PREFIX + ' '.join(allowed)


APP_CSP = app_csp()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self,request,client_address,server):
        super().__init__(request,client_address,server,directory=str(server.dist))

    def log_message(self,*args):
        pass

    def end_headers(self):
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Referrer-Policy','no-referrer')
        self.send_header('X-Robots-Tag','noindex, nofollow, noarchive')
        self.send_header('Permissions-Policy','camera=(), microphone=(), geolocation=(), payment=()')
        self.send_header('Content-Security-Policy', ARTIFACT_CSP if getattr(self,'is_artifact',False) else PREVIEW_CSP if getattr(self,'is_preview',False) else APP_CSP)
        super().end_headers()

    def send_bytes(self,data,content_type,cache='no-store'):
        self.send_response(200)
        self.send_header('Content-Type',content_type)
        self.send_header('Cache-Control',cache)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        if self.command!='HEAD':
            self.wfile.write(data)

    def send_file(self,path,content_type,cache='no-store'):
        try:
            data=path.read_bytes()
        except OSError:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type',content_type)
        self.send_header('Cache-Control',cache)
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        if self.command!='HEAD':
            self.wfile.write(data)

    def send_json(self, value, status=200):
        data=json.dumps(value,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header('Content-Type','application/json; charset=utf-8')
        self.send_header('Cache-Control','no-store')
        self.send_header('Content-Length',str(len(data)))
        self.end_headers()
        if self.command!='HEAD':
            self.wfile.write(data)

    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        self.is_artifact=False
        self.is_preview=False
        path=urlsplit(self.path).path
        if path=='/healthz':
            data=json.dumps({'status':'ok','state_ready':(self.server.public/'state.json').exists()}).encode()
            self.send_response(200)
            self.send_header('Content-Type','application/json')
            self.send_header('Cache-Control','no-store')
            self.send_header('Content-Length',str(len(data)))
            self.end_headers()
            if self.command!='HEAD':
                self.wfile.write(data)
            return
        if path=='/api/selftest/preview-frame':
            self.is_preview=True
            return self.send_bytes(PREVIEW_FRAME,'text/html; charset=utf-8')
        if path=='/api/state':
            try:
                state=json.loads((self.server.public/'state.json').read_text())
                controls=self.server.controls.read()
                prices=self.server.prices.read()
                for account in state['accounts']:
                    account.update(controls.get(account['id'], {'paused':False,'resume_at':0}))
                    if config.supplier_mask():
                        account['price'] = None
                    else:
                        account['price']=prices.get(account['id'],project_price())
                state['controls_enabled']=self.server.controls_enabled
                # Answer contracts for the published questions, so a self-test sends the same shape as the board.
                state['instructions']=dict(INSTRUCTIONS)
            except (ValueError,OSError,KeyError):
                return self.send_json({'error':'STATE_UNAVAILABLE'},503)
            return self.send_json(state)
        match=re.fullmatch(r'/(api/runs|artifacts)/([a-f0-9]{32})(\.html)?',path)
        if match:
            kind,ident,ext=match.groups()
            if (kind=='artifacts') != bool(ext):
                return self.send_error(404)
            detail_path=self.server.public/(ident+'.json')
            try:
                detail=json.loads(detail_path.read_text())
            except (ValueError,OSError):
                return self.send_error(404)
            if detail.get('slot',0)<time.time()-86400:
                return self.send_error(410,'History expired')
            if kind=='artifacts':
                if detail.get('status')!='pass' or detail.get('kind')!='drawing':
                    return self.send_error(404)
                self.is_artifact=True
                return self.send_file(self.server.public/(ident+'.html'),'text/html; charset=utf-8')
            return self.send_file(detail_path,'application/json; charset=utf-8')
        if path in ('/','/index.html'):
            return self.send_file(self.server.dist/'index.html','text/html; charset=utf-8')
        if re.fullmatch(r'/assets/[a-zA-Z0-9._-]+\.(js|css|woff2|png|svg|jpg|jpeg)',path):
            target=self.server.dist/path.lstrip('/')
            return self.send_file(target,self.guess_type(str(target)),'public, max-age=31536000, immutable')
        # Root-level static helpers (theme-init.js, favicon): exact filename, no subdirectories.
        if re.fullmatch(r'/[a-zA-Z0-9._-]+\.(js|css|svg|png|jpg|jpeg|ico|woff2)',path):
            target=self.server.dist/path.lstrip('/')
            if target.is_file():
                return self.send_file(target,self.guess_type(str(target)))
        return self.send_error(404)

    def inspect_answer(self):
        """Grade or analyse one finished self-test answer with the board's own grader.

        The browser sends the answer text only; no key ever reaches this service.
        """
        if self.command!='POST':
            return self.send_error(405,'Read-only service')
        origin=self.headers.get('Origin','')
        try:
            same_origin=bool(origin) and urlsplit(origin).netloc==self.headers.get('Host') \
                and urlsplit(origin).scheme in ('http','https')
        except ValueError:
            same_origin=False
        if not same_origin:
            return self.send_json({'error':'ORIGIN_REJECTED'},403)
        if self.headers.get('Content-Type')!='application/json' or self.headers.get('Transfer-Encoding'):
            return self.send_json({'error':'JSON_REQUIRED'},415)
        try:
            length=int(self.headers.get('Content-Length','0'))
        except ValueError:
            length=0
        if not 0<length<=SELF_TEST_BODY_BYTES:
            return self.send_json({'error':'INVALID_BODY_SIZE'},413)
        try:
            self.connection.settimeout(10)
            body=json.loads(self.rfile.read(length))
        except (ValueError,TypeError,OSError):
            return self.send_json({'error':'INVALID_BODY'},400)
        text=body.get('text') if isinstance(body,dict) else None
        kind=body.get('kind') if isinstance(body,dict) else None
        if not isinstance(text,str) or kind not in ('candy','drawing','custom'):
            return self.send_json({'error':'INVALID_BODY'},400)
        text=text[:SELF_TEST_TEXT_CHARS]
        try:
            if kind=='candy':
                verdict,answer=grade(ORIGINAL,text)
                return self.send_json({'grade':{'status':verdict,'answer':answer}})
            # Same document boundary and delivery contract as monitor.extract_html.
            html=drawing_signals.extract_html_document(text)
            svg=bool(re.search(r'<svg\b',text,re.I) and re.search(r'</svg\s*>',text,re.I))
            result={'html':{'document':bool(html),'svg':svg}}
            if kind=='drawing':
                prompt_id=body.get('prompt_id')
                if not isinstance(prompt_id,str) or not re.fullmatch(r'[a-z0-9-]{1,64}',prompt_id):
                    prompt_id=None
                try:
                    drawing_signals.extract_drawing_html(text,prompt_id)
                    complete=True
                except drawing_signals.ProbeError:
                    complete=False
                result['drawing']={'complete':complete,
                                   'expect':drawing_accept(prompt_id),
                                   'signals':drawing_signals.analyze(text,DRAWING_PROFILE,prompt_id)}
            return self.send_json(result)
        except Exception:
            return self.send_json({'error':'INSPECT_FAILED'},500)

    def do_POST(self):
        self.is_artifact=False
        self.is_preview=False
        if urlsplit(self.path).path=='/api/selftest/inspect':
            return self.inspect_answer()
        match=re.fullmatch(r'/api/accounts/([a-f0-9]{12})/(pause|price)',urlsplit(self.path).path)
        if self.command!='POST' or not match or not self.server.controls_enabled:
            return self.send_error(405,'Read-only service')
        origin=self.headers.get('Origin','')
        try:
            parsed_origin=urlsplit(origin)
        except ValueError:
            return self.send_json({'error':'ORIGIN_REJECTED'},403)
        if not origin or parsed_origin.netloc!=self.headers.get('Host') or parsed_origin.scheme not in ('http','https'):
            return self.send_json({'error':'ORIGIN_REJECTED'},403)
        if self.headers.get('Content-Type')!='application/json' or self.headers.get('Transfer-Encoding'):
            return self.send_json({'error':'JSON_REQUIRED'},415)
        try:
            length=int(self.headers.get('Content-Length','0'))
            if not 0<length<=(4096 if match[2]=='price' else 512):
                return self.send_json({'error':'INVALID_BODY_SIZE'},413)
            self.connection.settimeout(5)
            body=json.loads(self.rfile.read(length))
            state=json.loads((self.server.public/'state.json').read_text())
            if match[1] not in {a['id'] for a in state['accounts']}:
                return self.send_json({'error':'UNKNOWN_ACCOUNT'},404)
            if match[2]=='pause':
                if not isinstance(body,dict) or set(body)!={'paused','expected_paused'} or any(type(v) is not bool for v in body.values()):
                    raise ValueError('INVALID_CONTROL')
                result=self.server.controls.set_paused(match[1],body['paused'],body['expected_paused'])
            else:
                if isinstance(body,dict) and set(body)=={'config','expected_revision'}:
                    result=self.server.prices.set_config(match[1],body['config'],body['expected_revision'])
                elif isinstance(body,dict) and set(body)=={'multiplier','expected_multiplier'}:
                    result=self.server.prices.set(match[1],body['multiplier'],body['expected_multiplier'])
                else:
                    raise ValueError('INVALID_PRICE')
            return self.send_json(result)
        except ControlConflict:
            return self.send_json({'error':'CONTROL_CHANGED'},409)
        except (ValueError,TypeError):
            return self.send_json({'error':'INVALID_CONTROL'},400)
        except OSError:
            return self.send_json({'error':'CONTROL_UNAVAILABLE'},503)

    do_PUT=do_POST
    do_DELETE=do_POST
    do_PATCH=do_POST


def make_server(host,port,dist,public,controls_enabled=False):
    server=ThreadingHTTPServer((host,port),Handler)
    server.daemon_threads=True
    server.dist=Path(dist)
    server.public=Path(public)
    server.controls=Controls(server.public.parent/'controls')
    server.prices=Prices(server.public.parent/'controls')
    server.controls_enabled=controls_enabled
    return server


if __name__=='__main__':
    from . import config
    parser=argparse.ArgumentParser()
    parser.add_argument('--host',default=config.get('web.host') or '127.0.0.1')
    parser.add_argument('--port',type=int,default=int(config.get('web.port') or 4191))
    # The Vite build lands in web/dist; deployments may override this with --dist.
    parser.add_argument('--dist',default=str(Path(__file__).resolve().parent.parent/'web'/'dist'))
    parser.add_argument('--public',default=str(config.data_dir()/'public'))
    parser.add_argument('--enable-public-controls',action='store_true',help='Only enable after explicitly authorizing anonymous pause/resume')
    args=parser.parse_args()
    if not args.enable_public_controls and config.get('web.public_controls'):
        args.enable_public_controls = True
    make_server(args.host,args.port,args.dist,args.public,args.enable_public_controls).serve_forever()
