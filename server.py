import http.server
import socketserver
import json
import os

PORT = 3000
DIRECTORY = "/home/leigh/projects/svgMerge"
SVG_DIR = os.path.join(DIRECTORY, "openpaint-measurement-guides", "measurement-guides")

class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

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
        else:
            super().do_GET()

socketserver.TCPServer.allow_reuse_address = True
with socketserver.TCPServer(("", PORT), Handler) as httpd:
    print(f"Serving at http://localhost:{PORT}")
    httpd.serve_forever()
