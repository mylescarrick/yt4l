"""Exercise the real HTTP admission protocol with a deterministic yt-dlp executable."""
import concurrent.futures
import json
import os
from pathlib import Path
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest.mock import patch

from container.server import Handler


class DownloaderTest(unittest.TestCase):
    def test_busy_release_duplicate_and_stale_attempts(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            executable = directory / "yt-dlp"
            executable.write_text("""#!/usr/bin/env python3
import json, os, pathlib, sys, time
root = pathlib.Path(os.environ['TEST_DOWNLOAD_ROOT'])
if '--dump-single-json' in sys.argv:
    video = sys.argv[-1].split('=')[-1]
    print(json.dumps({'id': video, 'title': 'Fixture', 'duration': 60, 'format_id': '18'}))
    sys.exit()
video = json.loads(pathlib.Path(sys.argv[sys.argv.index('--load-info-json') + 1]).read_text())['id']
(root / (video + '.started')).touch()
while not (root / 'release').exists(): time.sleep(0.01)
output = pathlib.Path(sys.argv[sys.argv.index('-o') + 1].replace('%(ext)s', 'mp4'))
output.write_bytes(b'private mp4 fixture')
""")
            executable.chmod(0o755)
            server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
            thread = threading.Thread(target=server.serve_forever)
            thread.start()
            endpoint = f"http://127.0.0.1:{server.server_port}"

            def post(path, body):
                request = urllib.request.Request(endpoint + path, json.dumps(body).encode(),
                                                 {"Content-Type": "application/json"})
                try:
                    response = urllib.request.urlopen(request, timeout=10)
                except urllib.error.HTTPError as error:
                    response = error
                with response:
                    return response.status, response.read()

            def release_idle(body):
                # Receiving the last byte can precede the handler's finally/cleanup.
                deadline = time.monotonic() + 5
                while time.monotonic() < deadline:
                    status = post("/release", body)[0]
                    if status == 200:
                        return
                    self.assertEqual(status, 409)
                    time.sleep(0.01)
                self.fail("Downloader did not become idle after sending its response")

            first = {"slot": "slot-0", "job": "a" * 36, "url": "https://www.youtube.com/watch?v=First123456"}
            second = {"slot": "slot-1", "job": "b" * 36, "url": "https://www.youtube.com/watch?v=Second12345"}
            replacement = {**first, "job": "c" * 36}
            pool = concurrent.futures.ThreadPoolExecutor(2)
            try:
                with patch.dict(os.environ, {"PATH": tmp + os.pathsep + os.environ["PATH"],
                                             "TEST_DOWNLOAD_ROOT": tmp}):
                    self.assertEqual(post("/claim", [])[0], 400)
                    self.assertEqual(post("/claim", {"slot": "slot-2", "job": "a" * 36})[0], 400)
                    self.assertEqual(post("/download", first)[0], 409)
                    for body in (first, second):
                        self.assertEqual(post("/claim", body)[0], 200)
                    running = [pool.submit(post, "/download", body) for body in (first, second)]
                    deadline = time.monotonic() + 5
                    while len(list(directory.glob("*.started"))) < 2 and time.monotonic() < deadline:
                        time.sleep(0.01)
                    self.assertEqual(len(list(directory.glob("*.started"))), 2)
                    self.assertEqual(post("/release", first)[0], 409)
                    # Progress is readable only with the slot's current token.
                    status, progress = post("/progress", {"slot": "slot-0", "job": first["job"]})
                    self.assertEqual(status, 200)
                    self.assertEqual(json.loads(progress)["title"], "Fixture")
                    self.assertEqual(post("/progress", {"slot": "slot-0", "job": "c" * 36})[0], 409)
                    self.assertEqual(post("/claim", replacement)[0], 409)
                    self.assertEqual(post("/claim", first)[0], 200)
                    self.assertEqual(post("/download", first)[0], 409)
                    (directory / "release").touch()
                    for result in running:
                        self.assertEqual(result.result(timeout=5), (200, b"private mp4 fixture"))
                    self.assertEqual(post("/claim", first)[0], 200)
                    self.assertEqual(post("/download", first)[0], 409)
                    release_idle(first)
                    self.assertEqual(post("/claim", replacement)[0], 200)
                    self.assertEqual(post("/release", first)[0], 200)  # stale callback
                    self.assertEqual(post("/download", first)[0], 409)
                    self.assertEqual(post("/download", replacement), (200, b"private mp4 fixture"))
                    for body in (replacement, second):
                        release_idle(body)
            finally:
                (directory / "release").touch()
                pool.shutdown(wait=True)
                server.shutdown()
                thread.join()
                server.server_close()


class DownloadFailureTest(unittest.TestCase):
    def test_reports_specific_reasons_and_rejects_before_downloading(self):
        drm = {"duration": 60, "requested_formats": [{"format_id": "hls-1", "has_drm": True}, {"format_id": "a"}]}
        for url, stderr, info, expected in (
            # The download itself fails, after a clean check.
            (None, "ERROR: This format is DRM protected; Try selecting another format", None, b"Video is DRM-protected"),
            (None, "ERROR: Unable to download webpage", None, b"Video could not be downloaded within the pilot limits"),
            # The metadata check fails: yt-dlp's own errors.
            (None, "ERROR: [vimeo] 1: Cannot download embed-only video without embedding URL.", {}, b"Video is restricted by its owner"),
            (None, "ERROR: [vimeo] 1: The web client only works when logged-in.", {}, b"Video is restricted by its owner"),
            (None, "ERROR: [vimeo] 1: Unable to download webpage: HTTP Error 401: Unauthorized", {}, b"Video needs its full share link"),
            ("https://player.vimeo.com/video/76979871?h=abcdef1234", "ERROR: HTTP Error 401: Unauthorized", {}, b"Video is restricted by its owner"),
            (None, "ERROR: [youtube] x: Video unavailable", {}, b"Video is unavailable"),
            # The metadata check fails: limits read from the metadata.
            (None, "", {"duration": 1801, "format_id": "18"}, b"Video is longer than 30 minutes"),
            (None, "", {"duration": 60, "live_status": "is_live", "format_id": "18"}, b"Video is a live stream"),
            (None, "", {"duration": 60, "format_id": "18", "filesize": 600 * 1024 * 1024}, b"Video is larger than 500 MiB"),
            (None, "", drm, b"Video is DRM-protected"),
            (None, "", {"duration": 60}, b"Video could not be downloaded within the pilot limits"),
        ):
            with self.subTest(stderr=stderr, info=info), tempfile.TemporaryDirectory() as tmp:
                executable = Path(tmp) / "yt-dlp"
                # info None: the check passes and the download fails. {}: the check itself fails.
                # Any other info: the check prints it, and a download would leave a marker.
                executable.write_text(f"""#!/usr/bin/env python3
import json, pathlib, sys
info = {info!r}
if '--dump-single-json' in sys.argv and info is None:
    print(json.dumps({{'duration': 60, 'format_id': '18'}}))
    sys.exit()
if '--dump-single-json' in sys.argv and info:
    print(json.dumps(info))
    sys.exit()
if '--dump-single-json' not in sys.argv:
    pathlib.Path({tmp!r}, 'downloaded').touch()
print({stderr!r}, file=sys.stderr)
sys.exit(1)
""")
                executable.chmod(0o755)
                server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                try:
                    with patch.dict(os.environ, {"PATH": tmp + os.pathsep + os.environ["PATH"]}):
                        request = urllib.request.Request(
                            f"http://127.0.0.1:{server.server_port}/download",
                            json.dumps({"url": url or "https://player.vimeo.com/video/76979871"}).encode(),
                            {"Content-Type": "application/json"})
                        with self.assertRaises(urllib.error.HTTPError) as failure:
                            urllib.request.urlopen(request, timeout=10)
                    self.assertEqual(failure.exception.status, 422)
                    self.assertIn(expected, failure.exception.read())
                    # A link the check rejects never reaches the media download.
                    self.assertEqual((Path(tmp) / "downloaded").exists(), info is None)
                finally:
                    server.shutdown()
                    thread.join()
                    server.server_close()


class ProgressTest(unittest.TestCase):
    def test_combines_video_and_audio_into_one_share(self):
        from container.server import Progress
        progress = Progress({"137": 900, "140": 100})
        line = "P {} {} {} NA NA NA NA {}".format
        self.assertEqual(progress.update(line("downloading", 450, 900, "137"))["total"], 1000)
        self.assertEqual(progress.update(line("downloading", 450, 900, "137"))["bytes"], 450)
        # The finished video counts in full while the audio starts from zero.
        self.assertEqual(progress.update(line("finished", 920, 920, "137"))["bytes"], 920)
        update = progress.update(line("downloading", 50, "NA", "140"))
        self.assertEqual((update["bytes"], update["total"]), (970, 1020))
        # HLS reports fragments, not a size: estimate it from the share of fragments done.
        hls = Progress({"hls": None})
        update = hls.update("P downloading 300 NA NA NA 3 10 hls")
        self.assertEqual((update["bytes"], update["total"]), (300, 1000))
