"""Token-fenced downloader slots. No cookies, shell execution, or arbitrary URLs."""
import json
import math
import os
import re
import signal
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote

slots = {}
slot_lock = threading.Lock()
LIMIT = 500 * 1024 * 1024
# Vimeo's HLS audio reports an unknown codec; its MP4 audio is AAC.
FORMAT = "bv*[height<=720][vcodec^=avc1]+ba[acodec^=mp4a]/bv*[height<=720][vcodec^=avc1]+ba[ext=mp4]/b[height<=720][ext=mp4][vcodec^=avc1]"
COMMON = ["yt-dlp", "--ignore-config", "--no-playlist", "--no-warnings", "--socket-timeout", "30", "-f", FORMAT]
# One line per progress event. The format ID goes last: everything before it is a number or NA.
PROGRESS = [
    "--newline", "--progress-template",
    "download:P %(progress.status)s %(progress.downloaded_bytes)s %(progress.total_bytes)s "
    "%(progress.total_bytes_estimate)s %(progress.speed)s %(progress.fragment_index)s "
    "%(progress.fragment_count)s %(info.format_id)s",
    "--progress-template", "postprocess:PP %(progress.status)s %(progress.postprocessor)s",
]


class Rejected(Exception):
    """A specific, user-facing reason. The Worker matches these phrases."""


def failure(stderr, url):
    if b"DRM protected" in stderr:
        return "Video is DRM-protected"
    if b"HTTP Error 401" in stderr and "player.vimeo.com" in url and "?h=" not in url:
        # Vimeo answers 401 to the player URL of a private or unlisted video without its hash.
        return "Video needs its full share link"
    if any(phrase in stderr for phrase in (b"embed-only video", b"only works when logged-in", b"HTTP Error 401",
                                           b"confirm your age", b"members-only", b"available to this channel's members")):
        # The owner limits playback to their own sites, account or members; we never sign in.
        return "Video is restricted by its owner"
    if b"live stream recording is not available" in stderr or b"live event will begin" in stderr:
        return "Video is a live stream"
    if b"not a bot" in stderr:
        return "Video source refused the request"
    if any(phrase in stderr for phrase in (b"Video unavailable", b"Private video", b"has been removed", b"HTTP Error 404")):
        return "Video is unavailable"
    return "Video could not be downloaded within the pilot limits"


def check(info):
    """Reject from metadata alone, before any media is requested."""
    # A just-ended stream (post_live) has no processed recording yet.
    if info.get("is_live") or info.get("live_status") in ("is_live", "is_upcoming", "post_live"):
        raise Rejected("Video is a live stream")
    duration = info.get("duration")
    if not isinstance(duration, (int, float)):
        raise Rejected("Video could not be downloaded within the pilot limits")
    if duration > 1800:
        raise Rejected("Video is longer than 30 minutes")
    if info.get("availability") in ("needs_auth", "premium_only", "subscriber_only"):
        raise Rejected("Video is restricted by its owner")
    formats = info.get("requested_formats") or [info]
    if any(item.get("has_drm") for item in formats):
        raise Rejected("Video is DRM-protected")
    if not all(item.get("format_id") for item in formats):
        # No 720p H.264 MP4 (the check tolerates this so it can report the reasons above first).
        raise Rejected("Video could not be downloaded within the pilot limits")
    sizes = [item.get("filesize") or item.get("filesize_approx") for item in formats]
    if all(sizes) and sum(sizes) > LIMIT:
        raise Rejected("Video is larger than 500 MiB")
    return {item.get("format_id"): size for item, size in zip(formats, sizes)}


def number(value):
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) and result >= 0 else None


class Progress:
    """Turns yt-dlp's per-file progress lines into one estimate across video and audio."""

    def __init__(self, expected):
        self.expected = expected
        self.done = {}
        # yt-dlp's own speed is instantaneous and spiky, so average over the last five seconds.
        self.samples = []

    def update(self, line):
        parts = line.split(" ", 8)
        if len(parts) < 9:
            return None
        _, status, downloaded, total, estimate, speed, fragment, fragments, format_id = parts
        downloaded = number(downloaded) or 0
        size = number(total) or number(estimate)
        fragment, fragments = number(fragment), number(fragments)
        if not size and fragment and fragments:
            size = downloaded * fragments / fragment
        if status == "finished":
            self.done[format_id] = downloaded
        received = sum(self.done.values()) + (0 if status == "finished" else downloaded)
        sizes = [self.done[key] if key in self.done else (size or expected) if key == format_id else expected
                 for key, expected in self.expected.items()]
        if format_id not in self.expected:
            sizes.append(size)
        total = sum(sizes) if all(sizes) else None
        now = time.monotonic()
        self.samples = [sample for sample in self.samples if now - sample[0] <= 5] + [(now, received)]
        elapsed = now - self.samples[0][0]
        speed = (received - self.samples[0][1]) / elapsed if elapsed >= 1 else number(speed)
        return {
            "stage": "downloading",
            "bytes": int(received),
            "total": int(max(total, received)) if total else None,
            "speed": int(speed) if speed else None,
            "eta": int((total - received) / speed) if total and speed and total > received else None,
        }


class Handler(BaseHTTPRequestHandler):
    timeout = 60  # A stalled response reader must not occupy a reusable slot forever.

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"ready")

    def do_POST(self):
        if self.path not in ("/download", "/claim", "/release", "/progress"):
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
            if self.path == "/progress":
                # Read-only, and only for the attempt that holds the slot's token.
                if not current or current["job"] != job:
                    self.send_error(409, "Attempt is not admitted")
                    return
                payload = json.dumps(current.get("progress") or {}).encode()
            elif self.path == "/claim":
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
        if self.path == "/progress":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        if self.path != "/download":
            self.send_response(200)
            self.end_headers()
            return
        try:
            self.download(url, current if slot is not None else {}, job or "unscheduled")
        finally:
            if slot is not None:
                with slot_lock:
                    if slots.get(slot) is current:
                        current["busy"] = False

    def run(self, command, url, directory, deadline, stdout=None, on_line=None):
        """Run yt-dlp in its own process group until it exits or the attempt's deadline passes."""
        log_path = os.path.join(directory, "yt-dlp.log")

        def kill():
            # Kill ffmpeg/other descendants too, before reporting the slot idle.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass

        with open(log_path, "wb") as log, subprocess.Popen(
            command, start_new_session=True, stdout=subprocess.PIPE if on_line else stdout or subprocess.DEVNULL, stderr=log,
        ) as process:
            timer = threading.Timer(max(1, deadline - time.monotonic()), kill)
            timer.start()
            try:
                if on_line:
                    for line in process.stdout:
                        on_line(line.decode("utf-8", "replace").rstrip("\n"))
                code = process.wait()
            finally:
                timer.cancel()
                kill()
                process.wait()
        if code:
            with open(log_path, "rb") as log:
                raise Rejected(failure(log.read(), url))

    def download(self, url, state, job):
        started = time.monotonic()
        deadline = started + 1200
        timings = {}
        with tempfile.TemporaryDirectory() as directory:
            info_path = os.path.join(directory, "info.json")
            try:
                # Check: one metadata extraction, no media. The download reuses its JSON, so
                # YouTube sees no second extraction, and its signed URLs stay with this container.
                state["progress"] = {"stage": "checking"}
                with open(info_path, "wb") as info_file:
                    self.run([*COMMON, "--dump-single-json", "--ignore-no-formats-error", "--", url], url, directory, min(deadline, started + 120),
                             stdout=info_file)
                with open(info_path, encoding="utf-8") as info_file:
                    metadata = json.load(info_file)
                expected = check(metadata)
                title = str(metadata.get("title") or "")[:300]
                timings["check"] = time.monotonic() - started
                state["progress"] = {"stage": "downloading", "title": title, "bytes": 0,
                                     "total": sum(expected.values()) if all(expected.values()) else None}
                progress = Progress(expected)
                mark = time.monotonic()

                def on_line(line):
                    if line.startswith("P "):
                        update = progress.update(line)
                        if update:
                            state["progress"] = {**update, "title": title}
                    elif line.startswith("PP started"):
                        if "processing" not in timings:
                            timings["download"] = time.monotonic() - mark
                            timings["processing"] = time.monotonic()
                        state["progress"] = {**state["progress"], "stage": "processing", "speed": None, "eta": None}

                output = os.path.join(directory, "video.%(ext)s")
                self.run([*COMMON, *PROGRESS, "--max-filesize", "500M", "--retries", "2", "--fragment-retries", "2",
                          "--match-filters", "duration <= 1800 & !is_live",
                          "--merge-output-format", "mp4", "--remux-video", "mp4",
                          "--load-info-json", info_path, "-o", output], url, directory, deadline, on_line=on_line)
                if "processing" in timings:
                    timings["processing"] = time.monotonic() - timings["processing"]
                else:
                    timings["download"] = time.monotonic() - mark
                path = os.path.join(directory, "video.mp4")
                size = os.path.getsize(path)
                if size == 0 or size > LIMIT:
                    raise Rejected("Video could not be downloaded within the pilot limits")
            except (subprocess.SubprocessError, OSError, ValueError, Rejected) as error:
                state["progress"] = {}
                print(f"{job} failed after {time.monotonic() - started:.1f}s", flush=True)
                # The Worker matches these phrases to explain why it can't save the video.
                self.send_error(422, str(error) if isinstance(error, Rejected) else "Video could not be downloaded within the pilot limits")
                return
            self.send_response(200)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Content-Length", str(size))
            self.send_header("X-Video-Title", quote(title, safe=""))
            self.send_header("X-Video-Creator", quote(str(metadata.get("uploader") or "")[:160], safe=""))
            self.send_header("X-Video-Duration", str(metadata.get("duration") or ""))
            self.end_headers()
            # The Worker streams this straight into R2, so bytes sent track the upload.
            mark = time.monotonic()
            sent = 0
            with open(path, "rb") as video:
                while chunk := video.read(1024 * 1024):
                    self.wfile.write(chunk)
                    sent += len(chunk)
                    elapsed = time.monotonic() - mark
                    speed = sent / elapsed if elapsed > 0.5 else None
                    state["progress"] = {"stage": "sending", "title": title, "bytes": sent, "total": size,
                                         "speed": int(speed) if speed else None,
                                         "eta": int((size - sent) / speed) if speed else None}
            timings["send"] = time.monotonic() - mark
            # Where the time goes, without the link or title: job ID, phase durations, size.
            print(f"{job} " + " ".join(f"{key}={value:.1f}s" for key, value in timings.items()) + f" bytes={size}", flush=True)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    ThreadingHTTPServer((os.environ.get("HOST", "0.0.0.0"), int(os.environ.get("PORT", "8080"))), Handler).serve_forever()
