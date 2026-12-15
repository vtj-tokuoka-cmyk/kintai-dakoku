# テスト用サーバー：/mock/xxx.html は docs/xxx.html にモックを差し込んで返す
import http.server, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8840


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def do_GET(self):
        path = self.path.split('?')[0].split('#')[0]
        if path.startswith('/mock/'):
            name = path[len('/mock/'):] or 'index.html'
            fp = os.path.join(ROOT, 'docs', name)
            if os.path.isfile(fp):
                data = open(fp, 'rb').read()
                if name.endswith('.html'):
                    data = data.replace(b'<script src="config.js"></script>',
                                        b'<script src="/test/mock.js"></script><script src="config.js"></script>', 1)
                self.send_response(200)
                ctype = 'text/html; charset=utf-8' if name.endswith('.html') else 'application/javascript; charset=utf-8'
                self.send_header('Content-Type', ctype)
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(data)
                return
        return super().do_GET()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


http.server.ThreadingHTTPServer(('127.0.0.1', PORT), H).serve_forever()
