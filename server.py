import http.server
import socketserver
import json
import os
import re
from urllib.parse import unquote

PORT = 3000
DIRECTORY = "/home/leigh/projects/svgMerge"
SVG_DIR = os.path.join(DIRECTORY, "openpaint-measurement-guides", "measurement-guides")
SEMANTIC_DIR = os.path.join(DIRECTORY, "semantic-data")

# Ensure semantic data directory exists
os.makedirs(SEMANTIC_DIR, exist_ok=True)


def safe_filename(name):
    """Sanitize filename to prevent path traversal."""
    name = unquote(name)
    name = os.path.basename(name)
    name = re.sub(r'[^\w\-. ]', '_', name)
    return name


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def end_headers(self):
        # Disable caching for JS/CSS/HTML during development
        if self.path and any(self.path.endswith(ext) for ext in ('.js', '.css', '.html', '/')):
            self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate')
        super().end_headers()

    def do_GET(self):
        if self.path == '/api/svgs':
            svg_files = []
            if os.path.exists(SVG_DIR):
                for filename in sorted(os.listdir(SVG_DIR)):
                    if filename.endswith('.svg'):
                        svg_files.append(filename)

            self.send_response(200)
            self.send_header('Content-type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(svg_files).encode())

        elif self.path.startswith('/api/semantic/'):
            # GET /api/semantic/<filename> - retrieve semantic tags for a file
            filename = safe_filename(self.path[len('/api/semantic/'):])
            json_path = os.path.join(SEMANTIC_DIR, filename + '.json')

            if os.path.exists(json_path):
                with open(json_path, 'r') as f:
                    data = json.load(f)
            else:
                data = {}

            self.send_response(200)
            self.send_header('Content-type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())

        elif self.path == '/api/semantic':
            # GET /api/semantic - list all files with semantic data
            files = {}
            if os.path.exists(SEMANTIC_DIR):
                for fname in sorted(os.listdir(SEMANTIC_DIR)):
                    if fname.endswith('.json'):
                        svg_name = fname[:-5]  # remove .json
                        json_path = os.path.join(SEMANTIC_DIR, fname)
                        try:
                            with open(json_path, 'r') as f:
                                data = json.load(f)
                            files[svg_name] = len(data)  # count of tagged elements
                        except (json.JSONDecodeError, IOError):
                            pass

            self.send_response(200)
            self.send_header('Content-type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps(files).encode())

        else:
            super().do_GET()

    def do_POST(self):
        if self.path.startswith('/api/semantic/'):
            # POST /api/semantic/<filename> - save semantic tags for a file
            filename = safe_filename(self.path[len('/api/semantic/'):])
            content_length = int(self.headers.get('Content-Length', 0))
            body = self.rfile.read(content_length)

            try:
                data = json.loads(body)
            except json.JSONDecodeError:
                self.send_response(400)
                self.send_header('Content-type', 'application/json')
                self.end_headers()
                self.wfile.write(json.dumps({'error': 'Invalid JSON'}).encode())
                return

            json_path = os.path.join(SEMANTIC_DIR, filename + '.json')
            with open(json_path, 'w') as f:
                json.dump(data, f, indent=2)

            self.send_response(200)
            self.send_header('Content-type', 'application/json')
            self.end_headers()
            self.wfile.write(json.dumps({'ok': True, 'file': filename, 'count': len(data)}).encode())

        else:
            self.send_response(404)
            self.end_headers()


socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("", PORT), Handler) as httpd:
    print(f"Serving at http://localhost:{PORT}")
    httpd.serve_forever()
