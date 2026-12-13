"""Serves /<anything>?title=X as a small page titled X, so tabs are real http pages that can be parked.

With &draft=1 the page has a text box and, once something is typed in it, asks before it is closed (beforeunload).
"""

from html import escape
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

DRAFT = (
    '<textarea id="draft" aria-label="Draft"></textarea>'
    "<script>addEventListener('beforeunload', e => { if (draft.value) e.preventDefault(); });</script>"
)


class Handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        url = urlsplit(self.path)
        query = parse_qs(url.query)
        title = escape(query.get("title", [unquote(url.path[1:]) or "Page"])[0])
        draft = DRAFT if query.get("draft") == ["1"] else ""
        body = f"<!doctype html><title>{title}</title><h1>{title}</h1>{draft}".encode()
        self.send_response(200)
        self.send_header("content-type", "text/html; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", 8000), Handler).serve_forever()
