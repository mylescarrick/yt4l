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
video = sys.argv[-1].split('=')[-1]
(root / (video + '.started')).touch()
while not (root / 'release').exists(): time.sleep(0.01)
output = pathlib.Path(sys.argv[sys.argv.index('-o') + 1].replace('%(ext)s', 'mp4'))
output.write_bytes(b'private mp4 fixture')
output.with_suffix('.info.json').write_text(json.dumps({'title': 'Fixture'}))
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
    def test_reports_drm_and_owner_restrictions_separately(self):
        for stderr, expected in (
            ("ERROR: This format is DRM protected; Try selecting another format", b"Video is DRM-protected"),
            ("ERROR: [vimeo] 1: Cannot download embed-only video without embedding URL.", b"Video is restricted by its owner"),
            ("ERROR: [vimeo] 1: The web client only works when logged-in.", b"Video is restricted by its owner"),
            ("ERROR: Unable to download webpage", b"Video could not be downloaded within the pilot limits"),
        ):
            with self.subTest(stderr=stderr), tempfile.TemporaryDirectory() as tmp:
                executable = Path(tmp) / "yt-dlp"
                executable.write_text(f"#!/usr/bin/env python3\nimport sys\nprint({stderr!r}, file=sys.stderr)\nsys.exit(1)\n")
                executable.chmod(0o755)
                server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
                thread = threading.Thread(target=server.serve_forever)
                thread.start()
                try:
                    with patch.dict(os.environ, {"PATH": tmp + os.pathsep + os.environ["PATH"]}):
                        request = urllib.request.Request(
                            f"http://127.0.0.1:{server.server_port}/download",
                            json.dumps({"url": "https://player.vimeo.com/video/76979871"}).encode(),
                            {"Content-Type": "application/json"})
                        with self.assertRaises(urllib.error.HTTPError) as failure:
                            urllib.request.urlopen(request, timeout=10)
                    self.assertEqual(failure.exception.status, 422)
                    self.assertIn(expected, failure.exception.read())
                finally:
                    server.shutdown()
                    thread.join()
                    server.server_close()
