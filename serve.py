# -*- coding: utf-8 -*-
"""욕쟁이 할매 공부 감시방 로컬 정적 서버 (HTTP Range 206 지원, 표준 라이브러리 전용).

실행:
  python serve.py            -> http://localhost:8791
  python serve.py 8795       -> http://localhost:8795
  python serve.py 8791 --lan -> 같은 와이파이 아이패드·폰 접속 (0.0.0.0)
"""
import mimetypes
import os
import re
import sys
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")

for ext, typ in {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".svg": "image/svg+xml",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".mp4": "video/mp4",
    ".webmanifest": "application/manifest+json; charset=utf-8",
}.items():
    mimetypes.add_type(typ, ext)

RANGE_RE = re.compile(r"bytes=(\d*)-(\d*)$")


class RangeHandler(SimpleHTTPRequestHandler):
    """iPad Safari / Chrome 영상 탐색·루프를 위한 HTTP Range(206) 지원 핸들러."""

    def end_headers(self):
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_head(self):
        self._range = None
        range_hdr = self.headers.get("Range")
        if not range_hdr:
            return super().send_head()

        path = self.translate_path(self.path)
        if os.path.isdir(path) or not os.path.isfile(path):
            return super().send_head()

        m = RANGE_RE.match(range_hdr.strip())
        if not m:
            return super().send_head()

        try:
            f = open(path, "rb")
        except OSError:
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return None

        try:
            fs = os.fstat(f.fileno())
            size = fs.st_size
            s_str, e_str = m.group(1), m.group(2)

            if not s_str and not e_str:
                f.close()
                self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                return None

            if not s_str:
                suffix = int(e_str)
                if suffix <= 0:
                    f.close()
                    self.send_error(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    return None
                start = max(0, size - suffix)
                end = size - 1
            else:
                start = int(s_str)
                end = int(e_str) if e_str else size - 1

            if start >= size or start > end or size == 0:
                f.close()
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{size}")
                self.end_headers()
                return None

            end = min(end, size - 1)
            length = end - start + 1
            f.seek(start)
            self._range = (start, end)

            self.send_response(HTTPStatus.PARTIAL_CONTENT)
            self.send_header("Content-Type", self.guess_type(path))
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Content-Length", str(length))
            self.send_header("Last-Modified", self.date_time_string(fs.st_mtime))
            self.end_headers()
            return f
        except Exception:
            f.close()
            raise

    def copyfile(self, source, outputfile):
        if not getattr(self, "_range", None):
            try:
                super().copyfile(source, outputfile)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return

        start, end = self._range
        remaining = end - start + 1
        buf_size = 65536
        try:
            while remaining > 0:
                chunk = source.read(min(buf_size, remaining))
                if not chunk:
                    break
                outputfile.write(chunk)
                remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, fmt, *args):
        pass


def create_server(port: int = 8791, host: str = "127.0.0.1") -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host, port), partial(RangeHandler, directory=ROOT))


if __name__ == "__main__":
    args = sys.argv[1:]
    lan = "--lan" in args
    ports = [int(a) for a in args if a.isdigit()]
    port = ports[0] if ports else 8791
    host = "0.0.0.0" if lan else "127.0.0.1"
    srv = create_server(port=port, host=host)
    print(f"욕쟁이 할매 공부 감시방: http://localhost:{port} (host={host}, 끄기: Ctrl+C)")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
