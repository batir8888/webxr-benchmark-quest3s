"""
Local HTTPS Server for WebXR Benchmark (Meta Quest 3S)
- Generates a self-signed TLS certificate automatically (via cryptography or PowerShell fallback)
- Serves project/ over HTTPS on 0.0.0.0:8443
- Sets proper Content-Encoding (br/gz) and Content-Type (.wasm, .glb, .json) for Unity WebGL & A-Frame
"""
import http.server
import os
import socket
import ssl
import subprocess
import sys

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CERT_FILE = os.path.join(os.path.dirname(__file__), 'cert.pem')
KEY_FILE = os.path.join(os.path.dirname(__file__), 'key.pem')
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8443


def get_local_ip():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(('8.8.8.8', 80))
        ip = s.getsockname()[0]
        s.close()
        return ip
    except Exception:
        return '127.0.0.1'


def ensure_cert():
    if os.path.exists(CERT_FILE) and os.path.exists(KEY_FILE):
        return
    try:
        from cryptography import x509
        from cryptography.x509.oid import NameOID
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        import datetime, ipaddress

        key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        local_ip = get_local_ip()
        subject = issuer = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, u'WebXR-Benchmark-Local')])
        san = x509.SubjectAlternativeName([
            x509.DNSName(u'localhost'),
            x509.IPAddress(ipaddress.ip_address('127.0.0.1')),
            x509.IPAddress(ipaddress.ip_address(local_ip)),
        ])
        cert = (
            x509.CertificateBuilder()
            .subject_name(subject)
            .issuer_name(issuer)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(datetime.datetime.utcnow() - datetime.timedelta(days=1))
            .not_valid_after(datetime.datetime.utcnow() + datetime.timedelta(days=365))
            .add_extension(san, critical=False)
            .sign(key, hashes.SHA256())
        )
        with open(KEY_FILE, 'wb') as f:
            f.write(key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.TraditionalOpenSSL,
                serialization.NoEncryption(),
            ))
        with open(CERT_FILE, 'wb') as f:
            f.write(cert.public_bytes(serialization.Encoding.PEM))
        print(f'[HTTPS] Generated self-signed certificate for localhost & {local_ip}')
    except ImportError:
        print('[HTTPS] Missing "cryptography" package. Install with: pip install cryptography')
        sys.exit(1)


class WebXRHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    def end_headers(self):
        path = self.path.split('?', 1)[0]
        if path.endswith('.br'):
            self.send_header('Content-Encoding', 'br')
        elif path.endswith('.gz'):
            self.send_header('Content-Encoding', 'gzip')
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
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


if __name__ == '__main__':
    ensure_cert()
    local_ip = get_local_ip()
    httpd = http.server.ThreadingHTTPServer(('0.0.0.0', PORT), WebXRHandler)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(certfile=CERT_FILE, keyfile=KEY_FILE)
    httpd.socket = ctx.wrap_socket(httpd.socket, server_side=True)

    print('=' * 64)
    print(f'WebXR Benchmark HTTPS Server running on port {PORT}')
    print(f'  A-Frame: https://{local_ip}:{PORT}/aframe-benchmark/')
    print(f'  Unity:   https://{local_ip}:{PORT}/unity-build/')
    print('  (On Meta Quest 3S Browser, accept the self-signed cert warning)')
    print('=' * 64)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\nServer stopped.')
