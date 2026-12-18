import json
import mimetypes
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import webbrowser
import zipfile
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit
from urllib.request import urlopen
from urllib.error import HTTPError, URLError

import imageio_ffmpeg

ROOT = Path(__file__).resolve().parent
ASSETS = {"index.html", "style.css", "app.js", "video.js", "downloads.js"}
BUSY = threading.BoundedSemaphore(2)
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()


class MediaError(ValueError):
    pass


def parse_link(raw):
    if not isinstance(raw, str) or len(raw) > 2048:
        raise MediaError("Paste a public YouTube or Instagram link.")
    parts = urlsplit(raw.strip())
    host = parts.netloc.lower()
    path = parts.path.rstrip("/")
    if parts.scheme in ("https", "http"):
        if host in {"instagram.com", "www.instagram.com", "m.instagram.com"}:
            match = re.fullmatch(r"/(p|reel|reels|tv)/([\w-]{1,64})", path, re.ASCII)
            if match:
                category = "reel" if match[1] == "reels" else match[1]
                return "Instagram", match[2], f"https://www.instagram.com/{category}/{match[2]}/"
        video_id = ""
        if host == "youtu.be":
            video_id = path.removeprefix("/")
        elif host in {"youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"}:
            if path == "/watch":
                video_id = parse_qs(parts.query).get("v", [""])[0]
            elif path.startswith(("/shorts/", "/live/", "/embed/")):
                video_id = path.split("/", 2)[2]
        if re.fullmatch(r"[\w-]{11}", video_id, re.ASCII):
            return "YouTube", video_id, f"https://www.youtube.com/watch?v={video_id}"
    raise MediaError("Use a YouTube video or Short link, or an Instagram post or Reel link.")


def run_tool(args, folder, message, show_reason=False, timeout=480):
    result = subprocess.run(args, cwd=folder, stdin=subprocess.DEVNULL,
                            stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=timeout)
    if result.returncode:
        if show_reason:
            errors = result.stderr.decode(errors="replace").splitlines()
            reason = next((line.partition("ERROR:")[2].strip() for line in reversed(errors) if "ERROR:" in line), "")
            if reason:
                message = f"{message} {reason[:400]}"
        raise MediaError(message)


def file_stem(title, fallback):
    # Keep Unicode, spaces and punctuation that Windows permits.
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title).strip().rstrip(". ")
    name = name.encode("utf-16-le")[:320].decode("utf-16-le", errors="ignore").rstrip(". ")
    if not name:
        return fallback
    device = name.split(".", 1)[0].rstrip(" ")
    reserved = re.fullmatch(r"CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9\u00b9\u00b2\u00b3]", device, re.I)
    return "_" + name if reserved else name


def windows_mp4(source, target, title):
    # Inspect the actual streams. An MP4 container can also contain AV1 or VP9.
    probe = subprocess.run([FFMPEG, "-hide_banner", "-i", str(source)], stdin=subprocess.DEVNULL,
                           capture_output=True, timeout=30)
    streams = probe.stderr.decode("utf-8", errors="replace")
    video = re.search(r"^\s*Stream #0:\d+[^\n]*?: Video: ([^\n]+)", streams, re.MULTILINE)
    audio = re.search(r"^\s*Stream #0:\d+[^\n]*?: Audio: ([^\n]+)", streams, re.MULTILINE)
    if not video:
        raise MediaError("The downloaded file has no readable video track.")
    video_args = ["-c:v", "copy"]
    if not (video[1].startswith("h264 ") and re.search(r"\byuv420p\b", video[1])):
        video_args = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
                      "-vf", "pad=ceil(iw/2)*2:ceil(ih/2)*2", "-pix_fmt", "yuv420p"]
    audio_args = ["-c:a", "copy"] if audio and audio[1].startswith("aac ") else ["-c:a", "aac", "-b:a", "192k"]
    run_tool([FFMPEG, "-nostdin", "-hide_banner", "-loglevel", "error", "-i", str(source),
              "-map", "0:v:0", "-map", "0:a:0?", *video_args, *audio_args, "-metadata", "title=" + title,
              "-movflags", "+faststart", str(target)], target.parent, "Could not prepare the MP4.", timeout=None)
    return target


class PostCover(HTMLParser):
    image = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "meta" and attrs.get("property") == "og:image":
            self.image = attrs.get("content")


def instagram_cover(url, stem, folder):
    message = "Instagram did not provide a public photo for this link."
    try:
        with urlopen(url, timeout=20) as page:
            parser = PostCover()
            parser.feed(page.read(4000000).decode("utf-8", errors="replace"))
        image = urlsplit(parser.image or "")
        if image.scheme != "https" or not (image.hostname or "").endswith((".cdninstagram.com", ".fbcdn.net")):
            raise MediaError(message)
        with urlopen(parser.image, timeout=30) as response:
            extension = {"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}.get(
                response.headers.get_content_type())
            if not extension:
                raise MediaError(message)
            target = folder / (stem + "-cover" + extension)
            with target.open("wb") as out:
                shutil.copyfileobj(response, out)
        return target
    except (URLError, OSError) as error:
        raise MediaError(message) from error


def prepare(raw, kind, folder, quality=None):
    platform, media_id, url = parse_link(raw)
    stem = f"{platform}-{media_id}"
    if kind == "photo" and platform == "YouTube":
        target = folder / (stem + ".jpg")
        for quality in ("maxresdefault", "sddefault", "hqdefault"):
            try:
                with urlopen(f"https://i.ytimg.com/vi/{media_id}/{quality}.jpg", timeout=20) as src:
                    with target.open("wb") as dest:
                        shutil.copyfileobj(src, dest)
                return target
            except HTTPError as error:
                if error.code != 404:
                    raise
        raise MediaError("This video has no available thumbnail.")
    if kind == "photo":
        try:
            run_tool([sys.executable, "-m", "gallery_dl", "--config-ignore", "-D", str(folder),
                      "-o", "extractor.instagram.videos=false", "-f", stem + "-{num}.{extension}", url],
                     folder, "Instagram could not provide photos. Check that the post is public and try again.")
        except MediaError:
            return instagram_cover(url, stem, folder)
        photos = sorted(p for p in folder.iterdir() if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp", ".avif"})
        if not photos:
            return instagram_cover(url, stem, folder)
        if len(photos) == 1:
            return photos[0]
        target = folder / (stem + ".zip")
        with zipfile.ZipFile(target, "w") as archive:
            for photo in photos:
                archive.write(photo, photo.name)
        return target
    if kind not in ("audio", "video"):
        raise MediaError("Choose video, photo, or audio.")
    if quality is None:
        quality = "best" if kind == "video" else "legacy-mp3"
    if kind == "video":
        if quality not in ("best", "2160", "1440", "1080", "720", "480", "360"):
            raise MediaError("Choose one of the listed video qualities.")
        if quality == "best":
            selector = "bv*+ba/b/bv"
        else:
            # Use the shorter side for landscape and portrait video.
            selector = "/".join(
                f"{fmt}[{dimension}<={quality}]{suffix}"
                for fmt, suffix in (("bv*", "+ba"), ("b", ""), ("bv", ""))
                for dimension in ("height", "width")
            )
    else:
        if quality not in ("best", "320", "192", "128", "64", "legacy-mp3"):
            raise MediaError("Choose one of the listed audio qualities.")
        selector = "ba/b"
    run_tool([sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-playlist", "--playlist-items", "1",
              "--no-cache-dir", "--js-runtimes", "node", "--ffmpeg-location", FFMPEG,
              "--print-to-file", "after_move:%(title)j", "title.json", "--no-simulate",
              *(["-S", "res,fps,vcodec:h264,acodec:aac"] if kind == "video" else []),
              "--match-filter", "!is_live", "-f", selector, "-o", stem + ".%(ext)s", url],
             folder, f"{platform} could not provide this {kind}.", show_reason=True)
    files = list(folder.glob(stem + ".*"))
    if len(files) != 1:
        raise MediaError("No downloadable media was available for this link.")
    title_file = folder / "title.json"
    title = json.loads(title_file.read_text(encoding="utf-8")) if title_file.exists() else stem
    output = folder / "ready"
    output.mkdir()
    name = file_stem(title, stem)
    source = files[0]
    if kind == "video":
        return windows_mp4(source, output / (name + ".mp4"), title)
    if quality == "best":
        # Matroska can carry the original audio codec even from a video container.
        audio = output / (name + ".mka")
        encoding = ["-c:a", "copy"]
    else:
        audio = output / (name + ".mp3")
        rate = ["-q:a", "3"] if quality == "legacy-mp3" else ["-b:a", quality + "k"]
        encoding = ["-c:a", "libmp3lame", *rate]
    run_tool([FFMPEG, "-nostdin", "-i", str(source), "-vn", "-map", "0:a:0",
              *encoding, str(audio)], folder, "This video has no available audio track.")
    return audio


class Handler(BaseHTTPRequestHandler):
    def reply(self, code, message):
        data = json.dumps({"error": message}).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def send_file(self, file, download=False):
        with file.open("rb") as source:
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(file.name)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(file.stat().st_size))
            if download:
                fallback = re.sub(r'[^a-zA-Z0-9 ._-]', "_", file.name)
                encoded = quote(file.name, safe="")
                self.send_header("Content-Disposition", f"""attachment; filename="{fallback}"; filename*=UTF-8''{encoded}""")
                self.send_header("Cache-Control", "no-store")
            self.end_headers()
            shutil.copyfileobj(source, self.wfile)

    def do_GET(self):
        name = urlsplit(self.path).path[1:] or "index.html"
        if name in ASSETS:
            self.send_file(ROOT / name)
        else:
            self.send_error(404)

    def do_POST(self):
        if self.path != "/api/download":
            return self.reply(404, "Unknown endpoint.")
        host = self.headers.get("Host", "")
        port = self.server.server_port
        if (host not in {f"127.0.0.1:{port}", f"localhost:{port}"} or
                self.headers.get("Origin", "http://" + host) != "http://" + host):
            return self.reply(403, "Open MediaPress on its local address.")
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, "Send a JSON download request.")
        if not BUSY.acquire(blocking=False):
            return self.reply(429, "Two downloads are running. Try again when one finishes.")
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 8192:
                return self.reply(400, "Paste a valid media link.")
            payload = json.loads(self.rfile.read(length))
            if not isinstance(payload, dict):
                return self.reply(400, "Invalid download request.")
            with tempfile.TemporaryDirectory() as temp:
                file = prepare(payload.get("url"), payload.get("kind"), Path(temp), payload.get("quality"))
                self.send_file(file, download=True)
        except MediaError as error:
            self.reply(422, str(error))
        except ValueError:
            self.reply(400, "Invalid link or download request.")
        except (BrokenPipeError, ConnectionResetError):
            pass
        except (URLError, OSError, subprocess.TimeoutExpired):
            self.reply(502, "The download was interrupted. Check your connection and try again.")
        finally:
            BUSY.release()


if __name__ == "__main__":
    try:
        listener = ThreadingHTTPServer(("127.0.0.1", 8765), Handler)
    except OSError:
        # The launcher can still open a working instance if the default port is occupied.
        listener = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    with listener as server:
        address = f"http://127.0.0.1:{server.server_port}/"
        print(f"Open {address} in your browser. Press Ctrl+C to stop MediaPress.", flush=True)
        if "--open" in sys.argv:
            webbrowser.open(address)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
