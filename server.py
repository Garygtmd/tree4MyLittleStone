# -*- coding: utf-8 -*-
"""局域网服务：打开圣诞树，并从手机上传照片和音乐。"""
from __future__ import annotations

import json
import os
import re
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

HOST = "0.0.0.0"
PORT = 8766
ROOT = Path(__file__).resolve().parent
IMAGE_DIR = ROOT / "images"
AUDIO_DIR = ROOT / "audio"
MANIFEST = IMAGE_DIR / "manifest.json"
CURRENT_MUSIC = AUDIO_DIR / "current.json"
MAX_BYTES = 100 * 1024 * 1024

PHOTO_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".heic", ".heif"}
MUSIC_EXTS = {".mp3", ".m4a", ".wav", ".aac", ".ogg", ".flac", ".webm"}
SKIP_IMAGE_NAMES = {".gitkeep", "manifest.json", "manifest.example.json"}


def safe_name(name: str) -> str:
    name = os.path.basename(name.replace("\\", "/"))
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    return name or "upload.bin"


def unique_path(directory: Path, name: str) -> Path:
    candidate = directory / name
    if not candidate.exists():
        return candidate
    stem, ext = os.path.splitext(name)
    i = 2
    while True:
        candidate = directory / f"{stem}-{i}{ext}"
        if not candidate.exists():
            return candidate
        i += 1


def list_photos() -> list[str]:
    if MANIFEST.exists():
        try:
            data = json.loads(MANIFEST.read_text(encoding="utf-8"))
            if isinstance(data, list):
                names = [n for n in data if isinstance(n, str) and (IMAGE_DIR / n).is_file()]
                if names:
                    return names
        except (OSError, json.JSONDecodeError):
            pass
    names = []
    if IMAGE_DIR.is_dir():
        for path in IMAGE_DIR.iterdir():
            if path.is_file() and path.name not in SKIP_IMAGE_NAMES and path.suffix.lower() in PHOTO_EXTS:
                names.append(path.name)
    names.sort()
    return names


def write_manifest(names: list[str]) -> None:
    IMAGE_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(names, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def current_music_name() -> str | None:
    if not CURRENT_MUSIC.exists():
        return None
    try:
        data = json.loads(CURRENT_MUSIC.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    src = data.get("src") if isinstance(data, dict) else None
    if not isinstance(src, str) or not src:
        return None
    name = Path(src).name
    return name if (AUDIO_DIR / name).is_file() else None


def write_current_music(name: str | None) -> None:
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    payload = {"src": f"audio/{name}" if name else None}
    CURRENT_MUSIC.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_thumb(path: Path) -> None:
    try:
        from PIL import Image, ImageOps
    except ImportError:
        return
    thumb_dir = IMAGE_DIR / "thumbs"
    thumb_dir.mkdir(parents=True, exist_ok=True)
    image = ImageOps.exif_transpose(Image.open(path)).convert("RGB")
    width, height = image.size
    edge = max(width, height)
    if edge > 640:
        scale = 640 / edge
        image = image.resize(
            (max(1, round(width * scale)), max(1, round(height * scale))),
            Image.Resampling.LANCZOS,
        )
    image.save(thumb_dir / path.name, format="JPEG", quality=78, optimize=True)


def convert_heic_if_needed(path: Path) -> tuple[Path, str | None]:
    if path.suffix.lower() not in {".heic", ".heif"}:
        return path, None
    try:
        from pillow_heif import register_heif_opener
        from PIL import Image

        register_heif_opener()
        image = Image.open(path)
        dest = unique_path(path.parent, path.stem + ".jpg")
        image.convert("RGB").save(dest, format="JPEG", quality=90)
        path.unlink(missing_ok=True)
        return dest, None
    except Exception as err:
        return path, f"{path.name} 仍是 HEIC，树上可能显示不出来（{err}）"


def parse_multipart(body: bytes, content_type: str) -> tuple[dict[str, str], dict[str, tuple[str, bytes]]]:
    if "boundary=" not in content_type:
        raise ValueError("上传格式不对")
    boundary = content_type.split("boundary=", 1)[1].strip().strip('"').encode("utf-8")
    fields: dict[str, str] = {}
    files: dict[str, tuple[str, bytes]] = {}
    for part in body.split(b"--" + boundary):
        if b"Content-Disposition" not in part:
            continue
        header, sep, content = part.partition(b"\r\n\r\n")
        if not sep:
            continue
        if content.endswith(b"\r\n"):
            content = content[:-2]
        if content.endswith(b"--"):
            content = content[:-2]
        name_match = re.search(br'name="([^"]+)"', header)
        if not name_match:
            continue
        field = name_match.group(1).decode("utf-8", "replace")
        file_match = re.search(br'filename="([^"]*)"', header)
        star_match = re.search(br"filename\*=UTF-8''([^\r\n;]+)", header)
        if file_match or star_match:
            if star_match:
                filename = unquote(star_match.group(1).decode("utf-8", "replace"))
            else:
                filename = file_match.group(1).decode("utf-8", "replace")
            files[field] = (filename, content)
        else:
            fields[field] = content.decode("utf-8", "replace")
    return fields, files


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        print("[%s] %s" % (self.log_date_time_string(), fmt % args), flush=True)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/upload", "/upload/"):
            self.path = "/upload.html"
            return super().do_GET()
        if path == "/api/status":
            self.send_json(200, {"photos": list_photos(), "music": current_music_name()})
            return
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        if path == "/api/upload":
            self.handle_upload()
            return
        if path == "/api/delete":
            self.handle_delete()
            return
        self.send_json(404, {"error": "not found"})

    def read_body(self) -> bytes | None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0 or length > MAX_BYTES:
            self.send_json(400, {"error": "文件为空或超过 100MB"})
            return None
        return self.rfile.read(length)

    def handle_upload(self) -> None:
        body = self.read_body()
        if body is None:
            return
        ctype = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in ctype:
            self.send_json(400, {"error": "上传格式不对"})
            return
        try:
            fields, files = parse_multipart(body, ctype)
        except ValueError as err:
            self.send_json(400, {"error": str(err)})
            return
        if "file" not in files:
            self.send_json(400, {"error": "没有收到文件"})
            return
        kind = (fields.get("kind") or "photo").strip().lower()
        filename, content = files["file"]
        filename = safe_name(filename)
        ext = Path(filename).suffix.lower()
        if kind == "music":
            self.save_music(filename, ext, content)
            return
        self.save_photo(filename, ext, content)

    def save_photo(self, filename: str, ext: str, content: bytes) -> None:
        if ext not in PHOTO_EXTS:
            self.send_json(400, {"error": "只接受照片文件"})
            return
        IMAGE_DIR.mkdir(parents=True, exist_ok=True)
        dest = unique_path(IMAGE_DIR, filename)
        dest.write_bytes(content)
        dest, note = convert_heic_if_needed(dest)
        write_thumb(dest)
        names = list_photos()
        if dest.name not in names:
            names.append(dest.name)
        write_manifest(names)
        payload = {"saved": dest.name, "photos": names}
        if note:
            payload["note"] = note
        self.send_json(200, payload)

    def save_music(self, filename: str, ext: str, content: bytes) -> None:
        if ext not in MUSIC_EXTS:
            self.send_json(400, {"error": "只接受音乐文件"})
            return
        AUDIO_DIR.mkdir(parents=True, exist_ok=True)
        old = current_music_name()
        dest_name = "theme" + ext
        dest = AUDIO_DIR / dest_name
        dest.write_bytes(content)
        if old and old != dest_name:
            old_path = AUDIO_DIR / old
            if old_path.is_file() and old_path.name not in {"current.json", ".gitkeep"}:
                old_path.unlink(missing_ok=True)
        write_current_music(dest_name)
        self.send_json(200, {"saved": dest_name, "music": dest_name, "original": filename})

    def handle_delete(self) -> None:
        body = self.read_body()
        if body is None:
            return
        try:
            data = json.loads(body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self.send_json(400, {"error": "删除请求不对"})
            return
        kind = str(data.get("kind") or "")
        name = safe_name(str(data.get("name") or ""))
        if kind != "photo" or not name:
            self.send_json(400, {"error": "只能删除已上传的照片"})
            return
        path = IMAGE_DIR / name
        if path.is_file() and path.name not in SKIP_IMAGE_NAMES:
            path.unlink()
        thumb = IMAGE_DIR / "thumbs" / name
        if thumb.is_file():
            thumb.unlink()
        names = [n for n in list_photos() if n != name]
        write_manifest(names)
        self.send_json(200, {"deleted": name, "photos": names})


if __name__ == "__main__":
    IMAGE_DIR.mkdir(parents=True, exist_ok=True)
    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    if not MANIFEST.exists():
        write_manifest([])
    if not CURRENT_MUSIC.exists():
        write_current_music(None)
    httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"tree4MyLittleStone http://{HOST}:{PORT}", flush=True)
    print(f"upload http://{HOST}:{PORT}/upload", flush=True)
    httpd.serve_forever()
