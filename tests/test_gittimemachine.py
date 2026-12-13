import json
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))

_TMP = tempfile.mkdtemp(prefix="gtm-test-")
os.environ["GTM_DATA"] = os.path.join(_TMP, "data")

import demo as demo_mod          # noqa: E402
import exporter                  # noqa: E402
import history as hist           # noqa: E402
import server                    # noqa: E402


class HistoryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.repo = demo_mod.build_demo_repo(os.path.join(_TMP, "demo-repo"))
        cls.commits = hist.parse_history(cls.repo, "main")

    def test_demo_history_real(self):
        self.assertGreaterEqual(len(self.commits), 25)
        self.assertEqual(self.commits[0]["author"], "Marina Alves")
        self.assertTrue(all(c["hash"] for c in self.commits))

    def test_renames_detected(self):
        renames = [f for c in self.commits for f in c["files"]
                   if f["status"] == "R"]
        self.assertGreaterEqual(len(renames), 4)

    def test_state_reconstruction(self):
        first = hist.state_at(self.commits, 0)
        paths = {f["path"] for f in first["files"]}
        self.assertIn("src/main.py", paths)
        last = hist.state_at(self.commits, len(self.commits) - 1)
        last_paths = {f["path"] for f in last["files"]}
        self.assertIn("domain/pedido.py", last_paths)
        self.assertNotIn("src/worker.py", last_paths)

    def test_stats_and_developers(self):
        stats = hist.stats_of(self.commits)
        self.assertEqual(stats["authors"], 4)
        self.assertGreater(stats["additions"], 0)
        devs = hist.developers_of(self.commits)
        self.assertEqual(sum(d["commits"] for d in devs["developers"]),
                         stats["commits"] - stats["merges"])
        self.assertAlmostEqual(
            sum(d["percent"] for d in devs["developers"]), 100.0, delta=1.0)

    def test_milestones_classified(self):
        milestones = hist.milestones_of(self.commits)
        levels = {m["level"] for m in milestones}
        self.assertIn("Architectural", levels)
        self.assertTrue(all(m["explanation"] for m in milestones))

    def test_architecture_and_dependencies(self):
        arch = hist.architecture_of(self.repo, self.commits,
                                    len(self.commits) - 1)
        dep_names = {d["name"] for d in arch["dependencies"]}
        self.assertIn("flask", dep_names)
        self.assertIn("react", dep_names)
        self.assertTrue(arch["modules"])

    def test_compare(self):
        comp = hist.compare_states(self.commits, 0, len(self.commits) - 1)
        self.assertIn("domain/pedido.py", comp["added"])
        self.assertIn("src/main.py", comp["removed"])


class UrlValidationTest(unittest.TestCase):
    def test_accepts_github(self):
        owner, repo, url = server.validate_github_url(
            "https://github.com/allyxzs/ara399.git")
        self.assertEqual((owner, repo), ("allyxzs", "ara399"))

    def test_rejects_ssrf(self):
        for bad in ("http://github.com/a/b", "https://evil.com/a/b",
                    "https://127.0.0.1/a/b", "https://github.com/a",
                    "file:///etc/passwd", "https://github.com/../etc"):
            with self.assertRaises(ValueError):
                server.validate_github_url(bad)


class ExportTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        repo = demo_mod.build_demo_repo(os.path.join(_TMP, "demo-repo2"))
        cls.commits = hist.parse_history(repo, "main")

    @unittest.skipUnless(exporter.ffmpeg_available(), "ffmpeg ausente")
    def test_export_gif_and_mp4(self):
        for fmt in ("gif", "mp4"):
            out = os.path.join(_TMP, "replay." + fmt)
            exporter.export_video(self.commits, out, fmt=fmt, ratio="1:1",
                                  resolution=720, duration=3,
                                  title="demo/pedidos")
            self.assertGreater(os.path.getsize(out), 1000)


class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from http.server import ThreadingHTTPServer
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever,
                                      daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()

    def call(self, method, path, payload=None):
        req = urllib.request.Request(
            "http://127.0.0.1:%d%s" % (self.port, path), method=method,
            data=json.dumps(payload).encode() if payload is not None else None,
            headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode())

    def wait_job(self, job_id):
        for _ in range(120):
            _, job = self.call("GET", "/api/jobs/" + job_id)
            if job["status"] in ("done", "error"):
                return job
            time.sleep(0.25)
        self.fail("job nao terminou")

    def test_demo_end_to_end(self):
        status, health = self.call("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertTrue(health["ok"])
        _, started = self.call("POST", "/api/projects/demo", {})
        job = self.wait_job(started["job_id"])
        self.assertEqual(job["status"], "done", job.get("error"))
        pid = job["project_id"]
        _, overview = self.call("GET", "/api/projects/" + pid)
        self.assertGreaterEqual(overview["stats"]["commits"], 25)
        _, commits = self.call("GET", "/api/projects/%s/commits" % pid)
        self.assertEqual(len(commits["commits"]),
                         overview["stats"]["commits"])
        _, state = self.call("GET", "/api/projects/%s/state?index=0" % pid)
        self.assertTrue(state["files"])
        _, devs = self.call("GET", "/api/projects/%s/developers" % pid)
        self.assertEqual(len(devs["developers"]), 4)
        _, readme = self.call("GET", "/api/projects/%s/readme" % pid)
        self.assertIn("Total Commits:", readme["markdown"])
        _, projects = self.call("GET", "/api/projects")
        self.assertTrue(any(p["id"] == pid for p in projects["projects"]))

    def test_bundle_import(self):
        repo = demo_mod.build_demo_repo(os.path.join(_TMP, "demo-repo3"))
        bundle = os.path.join(_TMP, "demo.bundle")
        subprocess.run(["git", "-C", repo, "bundle", "create", bundle, "--all"],
                       check=True, capture_output=True)
        import base64
        payload = {"name": "demo-bundle",
                   "data_base64": base64.b64encode(open(bundle, "rb").read()).decode()}
        _, started = self.call("POST", "/api/projects/bundle", payload)
        job = self.wait_job(started["job_id"])
        self.assertEqual(job["status"], "done", job.get("error"))

    def test_import_rejects_bad_url(self):
        try:
            self.call("POST", "/api/projects/import",
                      {"url": "https://127.0.0.1/x/y"})
            self.fail("deveria rejeitar")
        except urllib.error.HTTPError as exc:
            self.assertEqual(exc.code, 400)


if __name__ == "__main__":
    unittest.main()
