"""
Local HTTP Server on 127.0.0.1:8080 for Meta Quest 3S via `adb reverse tcp:8080 tcp:8080`.
http://localhost:8080 is a secure context in Meta Quest Browser (WebXR enabled, zero SSL warnings).
"""
import http.server
import os
import sys

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class WebXRHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def end_headers(self):
        path = self.path.split('?', 1)[0]
        if path.endswith('.br'):
            self.send_header('Content-Encoding', 'br')
        elif path.endswith('.gz'):
            self.send_header('Content-Encoding', 'gzip')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def guess_type(self, path):
        clean = path[:-3] if path.endswith(('.br', '.gz')) else path
        if clean.endswith('.wasm'):
            return 'application/wasm'
        if clean.endswith('.glb'):
            return 'model/gltf-binary'
        if clean.endswith('.js'):
            return 'application/javascript'
        if clean.endswith('.data'):
            return 'application/octet-stream'
        return super().guess_type(clean)

    def log_message(self, format, *args):
        pass  # Keep stdout quiet during benchmark


if __name__ == '__main__':
    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), WebXRHandler)
    print(f'Local WebXR HTTP Server running at http://localhost:{PORT}/ (serving {ROOT_DIR})', flush=True)
    httpd.serve_forever()
