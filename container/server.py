"""Token-fenced downloader slots. No cookies, shell execution, or arbitrary URLs."""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

slots = {}
slot_lock = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    timeout = 60  # A stalled response reader must not occupy a reusable slot forever.

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ready")

    def do_POST(self):
        if self.path not in ("/download", "/claim", "/release"):
            self.send_error(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 2048:
                raise ValueError("Invalid request size")
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError("Expected an object")
            slot, job = body.get("slot"), body.get("job")
            if slot is not None and (slot not in ("slot-0", "slot-1") or not isinstance(job, str) or not re.fullmatch(r"[a-f0-9-]{36}", job)):
                raise ValueError("Invalid slot")
            url = body.get("url")
            if self.path == "/download" and (not isinstance(url, str) or not re.fullmatch(r"https://www\.youtube\.com/watch\?v=[\w-]{11}|https://player\.vimeo\.com/video/\d{1,12}(\?h=[\da-f]{6,32})?", url)):
                raise ValueError("Invalid video URL")
            if self.path != "/download" and slot is None:
                raise ValueError("Missing slot")
        except (ValueError, KeyError, TypeError):
            self.send_error(400)
            return
        with slot_lock:
            current = slots.get(slot)
            if self.path == "/claim":
                if current and current["job"] == job:
                    pass  # An interrupted claim must not reset an already-started attempt.
                elif current and current["busy"]:
                    self.send_error(409, "Slot busy")
                    return
                else:
                    slots[slot] = {"job": job, "busy": False, "used": False}
            elif self.path == "/release":
                if current and current["job"] == job:
                    if current["busy"]:
                        self.send_error(409, "Slot busy")
                        return
                    del slots[slot]
            elif slot is not None:
                if not current or current["job"] != job or current["used"]:
                    self.send_error(409, "Attempt is not admitted or already started")
                    return
                current["busy"] = current["used"] = True
        if self.path != "/download":
            self.send_response(200)
            self.end_headers()
            return
        try:
            self.download(url)
        finally:
            if slot is not None:
                with slot_lock:
                    if slots.get(slot) is current:
                        current["busy"] = False

    def download(self, url):
        with tempfile.TemporaryDirectory() as directory:
            output = os.path.join(directory, "video.%(ext)s")
            command = [
                "yt-dlp", "--ignore-config", "--no-playlist", "--no-progress",
                "--no-warnings", "--max-filesize", "500M", "--socket-timeout", "30",
                "--retries", "2", "--fragment-retries", "2",
                "--match-filters", "duration <= 1800 & !is_live",
                # Vimeo's HLS audio reports an unknown codec; its MP4 audio is AAC.
                "-f", "bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720][vcodec^=avc1]+ba[ext=mp4]/b[height<=720][ext=mp4][vcodec^=avc1]",
                "--merge-output-format", "mp4", "--remux-video", "mp4",
                "--write-info-json",
                "-o", output, "--", url,
            ]
            log_path = os.path.join(directory, "yt-dlp.log")
            try:
                with open(log_path, "wb") as log, subprocess.Popen(command, start_new_session=True, stdout=subprocess.DEVNULL, stderr=log) as process:
                    try:
                        if process.wait(timeout=1200):
                            raise subprocess.CalledProcessError(process.returncode, command)
                    finally:
                        # Kill ffmpeg/other descendants too, before reporting the slot idle.
                        try:
                            os.killpg(process.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                        process.wait()
                path = os.path.join(directory, "video.mp4")
                size = os.path.getsize(path)
                if size == 0 or size > 500 * 1024 * 1024:
                    raise ValueError("Output exceeds limit")
                with open(os.path.join(directory, "video.info.json"), encoding="utf-8") as info:
                    metadata = json.load(info)
            except (subprocess.SubprocessError, OSError, ValueError):
                with open(log_path, "rb") as log:
                    stderr = log.read()
                # The Worker matches these phrases to explain why it can't save the video.
                if b"DRM protected" in stderr:
                    self.send_error(422, "Video is DRM-protected")
                elif b"embed-only video" in stderr or b"only works when logged-in" in stderr:
                    # The owner limits playback to their own sites or account; we never sign in.
                    self.send_error(422, "Video is restricted by its owner")
                else:
                    self.send_error(422, "Video could not be downloaded within the pilot limits")
                return
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(size))
            self.send_header("X-Video-Title", quote(str(metadata.get("title") or "")[:300], safe=""))
            self.send_header("X-Video-Creator", quote(str(metadata.get("uploader") or "")[:160], safe=""))
            self.send_header("X-Video-Duration", str(metadata.get("duration") or ""))
            self.end_headers()
            with open(path, "rb") as video:
                shutil.copyfileobj(video, self.wfile)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    ThreadingHTTPServer((os.environ.get("HOST", "0.0.0.0"), int(os.environ.get("PORT", "8080"))), Handler).serve_forever()
