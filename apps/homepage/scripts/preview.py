"""Serve the Pages artifact locally, including its branded 404 response."""
import argparse
import json
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

homepage = Path(__file__).resolve().parents[1]
public = homepage / ".output/public"


class PagesHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".md": "text/markdown; charset=utf-8",
        ".txt": "text/plain; charset=utf-8",
        ".xsl": "application/xml; charset=utf-8",
    }

    def list_directory(self, path):
        self.send_error(404)
        return None

    def send_error(self, code, message=None, explain=None):
        if code != 404:
            return super().send_error(code, message, explain)
        body = (public / "404.html").read_bytes()
        self.send_response(404)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bind", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4173)
    args = parser.parse_args()
    if not (public / "404.html").is_file():
        parser.error("Run pnpm generate before starting the preview.")
    handler = partial(PagesHandler, directory=str(public))
    with ThreadingHTTPServer((args.bind, args.port), handler) as server:
        brand_name = json.loads((homepage.parent / "brand.json").read_text(encoding="utf-8"))["name"]
        print(f"{brand_name} preview: http://{args.bind}:{args.port}/", flush=True)
        server.serve_forever()
