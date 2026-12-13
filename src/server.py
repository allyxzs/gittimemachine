"""GitTimeMachine — servidor local (somente 127.0.0.1).

Backend Python stdlib (http.server) + git CLI via subprocess.
Sem executar codigo dos repositorios analisados; dados de runtime
(clones, SQLite, exportacoes, token) vivem fora da arvore do projeto.
"""
import base64
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import history as hist
import exporter
import demo as demo_mod

VERSION = "1.0.0"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB = os.path.join(ROOT, "web")
DATA = os.environ.get(
    "GTM_DATA",
    os.path.join(os.path.expanduser("~"), ".local", "share", "gittimemachine"))
MAX_COMMITS_DEFAULT = 2000
MAX_BUNDLE_BYTES = 200 * 1024 * 1024

JOBS = {}
JOBS_LOCK = threading.Lock()


def data_path(*parts):
    path = os.path.join(DATA, *parts)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return path


def db():
    conn = sqlite3.connect(data_path("gittimemachine.db"))
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS projects(
            id TEXT PRIMARY KEY, name TEXT, url TEXT, branch TEXT,
            created_at REAL, commits INTEGER, authors INTEGER,
            files INTEGER, first_date TEXT, last_date TEXT,
            additions INTEGER, deletions INTEGER, repo_dir TEXT);
        CREATE TABLE IF NOT EXISTS exports(
            id TEXT PRIMARY KEY, project_id TEXT, format TEXT, ratio TEXT,
            resolution INTEGER, created_at REAL, size INTEGER, file TEXT);
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    """)
    return conn


def get_setting(key, default=None):
    conn = db()
    row = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    conn.close()
    return row["value"] if row else default


def set_setting(key, value):
    conn = db()
    conn.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, value))
    conn.commit()
    conn.close()


def token_path():
    return data_path("token.txt")


def save_token(token):
    path = token_path()
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write(token)
    os.chmod(path, 0o600)


def load_token():
    try:
        with open(token_path()) as fh:
            return fh.read().strip() or None
    except OSError:
        return None


GITHUB_RE = re.compile(
    r"^https://github\.com/([A-Za-z0-9_.-]+)/([A-Za-z0-9_.-]+?)(\.git)?/?$")


def validate_github_url(url):
    """Anti-SSRF: somente https://github.com/<dono>/<repo>."""
    if not isinstance(url, str) or len(url) > 300:
        raise ValueError("URL invalida.")
    m = GITHUB_RE.match(url.strip())
    if not m:
        raise ValueError("Somente URLs https://github.com/<dono>/<repo> "
                         "sao aceitas (protecao anti-SSRF).")
    owner, repo = m.group(1), m.group(2)
    if owner in (".", "..") or repo in (".", ".."):
        raise ValueError("URL invalida.")
    return owner, repo, "https://github.com/%s/%s.git" % (owner, repo)


def new_job():
    job_id = uuid.uuid4().hex[:12]
    with JOBS_LOCK:
        JOBS[job_id] = {"id": job_id, "status": "running", "progress": 0,
                        "message": "iniciando", "project_id": None,
                        "export_id": None, "error": None}
    return job_id


def update_job(job_id, **kw):
    with JOBS_LOCK:
        if job_id in JOBS:
            JOBS[job_id].update(kw)


def project_json_path(pid):
    return data_path("projects", pid + ".json")


def load_project(pid):
    if not re.fullmatch(r"[a-f0-9]{8,32}", pid or ""):
        return None
    try:
        with open(project_json_path(pid), encoding="utf-8") as fh:
            return json.load(fh)
    except OSError:
        return None


def analyze_and_store(pid, name, url, repo_dir, branch, since, until, limit,
                      job_id):
    update_job(job_id, progress=55, message="lendo historico de commits")
    commits = hist.parse_history(repo_dir, branch, since, until, limit)
    if not commits:
        raise RuntimeError("Nenhum commit encontrado (branch/periodo?).")
    branch = branch or hist.default_branch(repo_dir)
    stats = hist.stats_of(commits)
    payload = {"id": pid, "name": name, "url": url, "branch": branch,
               "repo_dir": repo_dir, "commits": commits, "stats": stats,
               "milestones": hist.milestones_of(commits)}
    with open(project_json_path(pid), "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False)
    conn = db()
    conn.execute(
        "INSERT OR REPLACE INTO projects VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (pid, name, url, branch, time.time(), stats["commits"],
         stats["authors"], stats["files"], stats["first_date"],
         stats["last_date"], stats["additions"], stats["deletions"], repo_dir))
    conn.commit()
    conn.close()
    update_job(job_id, status="done", progress=100,
               message="analise concluida", project_id=pid)
    return pid


def clone_repo(url, dest, token=None):
    if os.path.isdir(dest):
        shutil.rmtree(dest)
    env = dict(os.environ)
    env.update({"GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C"})
    clone_url = url
    if token:
        # Token so no processo de clone; nunca gravado na URL persistida.
        clone_url = url.replace("https://github.com/",
                                "https://x-access-token:%s@github.com/" % token)
    proc = subprocess.run(
        ["git", "clone", "--bare", "--filter=blob:none", clone_url, dest],
        capture_output=True, text=True, timeout=900, env=env)
    if proc.returncode != 0:
        # alguns servidores nao aceitam filtro parcial: tenta clone comum
        if os.path.isdir(dest):
            shutil.rmtree(dest)
        proc = subprocess.run(["git", "clone", "--bare", clone_url, dest],
                              capture_output=True, text=True, timeout=900,
                              env=env)
    if proc.returncode != 0:
        msg = proc.stderr.strip()
        if token:
            msg = msg.replace(token, "***")
        raise RuntimeError("Clone falhou: " + msg[-400:])
    # remove credencial de qualquer config gravada
    subprocess.run(["git", "-C", dest, "remote", "set-url", "origin", url],
                   capture_output=True, env=env)


def job_import(job_id, payload):
    try:
        owner, repo, clone_url = validate_github_url(payload.get("url", ""))
        pid = hashlib.md5(clone_url.encode()).hexdigest()[:16]
        dest = data_path("repos", pid + ".git")
        update_job(job_id, progress=10, message="clonando repositorio (bare)")
        token = payload.get("token") or load_token()
        clone_repo(clone_url, dest, token)
        limit = int(payload.get("limit") or
                    get_setting("max_commits", MAX_COMMITS_DEFAULT))
        analyze_and_store(pid, "%s/%s" % (owner, repo), clone_url, dest,
                          payload.get("branch") or None,
                          payload.get("since") or None,
                          payload.get("until") or None, limit, job_id)
    except Exception as exc:  # noqa: BLE001 - reportado ao cliente
        update_job(job_id, status="error", error=str(exc),
                   message="falha na importacao")


def job_demo(job_id):
    try:
        update_job(job_id, progress=15, message="gerando repositorio demo")
        repo_dir = data_path("demo-repo")
        demo_mod.build_demo_repo(repo_dir)
        pid = hashlib.md5(b"gittimemachine-demo").hexdigest()[:16]
        analyze_and_store(pid, "demo/pedidos (demonstracao)", "demo://local",
                          repo_dir, "main", None, None, 500, job_id)
    except Exception as exc:  # noqa: BLE001
        update_job(job_id, status="error", error=str(exc),
                   message="falha na demo")


def job_bundle(job_id, payload):
    try:
        raw = base64.b64decode(payload.get("data_base64", ""), validate=True)
        if len(raw) > MAX_BUNDLE_BYTES:
            raise ValueError("Bundle acima do limite de 200 MB.")
        name = re.sub(r"[^A-Za-z0-9_.-]", "-", payload.get("name") or "bundle")
        pid = hashlib.md5(raw[:65536] + name.encode()).hexdigest()[:16]
        bundle_path = data_path("bundles", pid + ".bundle")
        with open(bundle_path, "wb") as fh:
            fh.write(raw)
        dest = data_path("repos", pid + ".git")
        if os.path.isdir(dest):
            shutil.rmtree(dest)
        update_job(job_id, progress=25, message="clonando do bundle")
        proc = subprocess.run(["git", "clone", "--bare", bundle_path, dest],
                              capture_output=True, text=True, timeout=600)
        if proc.returncode != 0:
            raise RuntimeError("Bundle invalido: " + proc.stderr.strip()[-300:])
        limit = int(payload.get("limit") or MAX_COMMITS_DEFAULT)
        analyze_and_store(pid, name, "bundle://local", dest,
                          payload.get("branch") or None, None, None,
                          limit, job_id)
    except Exception as exc:  # noqa: BLE001
        update_job(job_id, status="error", error=str(exc),
                   message="falha no bundle")


def job_local(job_id, path, name):
    """Importacao de caminho local (fixture/demo/testes; API interna)."""
    try:
        pid = hashlib.md5(os.path.abspath(path).encode()).hexdigest()[:16]
        analyze_and_store(pid, name, "file://local", path, None, None, None,
                          MAX_COMMITS_DEFAULT, job_id)
    except Exception as exc:  # noqa: BLE001
        update_job(job_id, status="error", error=str(exc), message="falha")


def job_export(job_id, pid, payload):
    try:
        project = load_project(pid)
        if not project:
            raise ValueError("Projeto nao encontrado.")
        fmt = payload.get("format", "mp4")
        if fmt not in ("mp4", "webm", "gif"):
            raise ValueError("Formato nao suportado no backend: %s" % fmt)
        ratio = payload.get("ratio", "16:9")
        resolution = int(payload.get("resolution", 720))
        export_id = uuid.uuid4().hex[:12]
        filename = "%s-%s.%s" % (project["name"].replace("/", "-"),
                                 export_id, fmt)
        out = data_path("exports", filename)
        update_job(job_id, progress=5, message="renderizando quadros")
        exporter.export_video(
            project["commits"], out, fmt=fmt, ratio=ratio,
            resolution=resolution,
            duration=float(payload.get("duration", 12)),
            title=payload.get("title") or project["name"],
            show_stats=bool(payload.get("show_stats", True)),
            intro=bool(payload.get("intro", True)),
            credits=bool(payload.get("credits", True)),
            progress=lambda p: update_job(job_id, progress=p,
                                          message="codificando video"))
        conn = db()
        conn.execute("INSERT INTO exports VALUES (?,?,?,?,?,?,?,?)",
                     (export_id, pid, fmt, ratio, resolution, time.time(),
                      os.path.getsize(out), filename))
        conn.commit()
        conn.close()
        update_job(job_id, status="done", progress=100,
                   message="exportacao concluida", project_id=pid,
                   export_id=export_id)
    except Exception as exc:  # noqa: BLE001
        update_job(job_id, status="error", error=str(exc),
                   message="falha na exportacao")


def readme_markdown(project, title=None, show_stats=True,
                    show_milestones=True):
    stats = project["stats"]
    name = title or project["name"]
    lines = ["## %s — retrospectiva" % name, "",
             "![GitTimeMachine Replay](gittimemachine-replay.gif)", "",
             "### Repository Evolution", ""]
    if show_stats:
        lines += [
            "- Total Commits: %d" % stats["commits"],
            "- Contributors: %d" % stats["authors"],
            "- Files (estado atual): %d" % stats["files"],
            "- Development Period: %s a %s (%d dias)" % (
                (stats["first_date"] or "")[:10],
                (stats["last_date"] or "")[:10], stats["period_days"]),
            "- Lines: +%d / -%d" % (stats["additions"], stats["deletions"]),
            "- Major Refactorings: %d" % sum(
                1 for m in project["milestones"]
                if m["level"] in ("Major", "Architectural")),
            ""]
    langs = ", ".join("%s (%d)" % kv for kv in
                      list(stats["languages"].items())[:6])
    if langs:
        lines += ["**Linguagens (arquivos):** " + langs, ""]
    if show_milestones and project["milestones"]:
        lines += ["### Project Milestones", ""]
        for m in project["milestones"][-12:]:
            lines.append("- `%s` **%s** — %s (%s)" % (
                m["date"][:10], m["level"], m["message"], m["explanation"]))
        lines.append("")
    lines += ["_Gerado pelo GitTimeMachine a partir do historico real "
              "de commits._", ""]
    return "\n".join(lines)


class Handler(BaseHTTPRequestHandler):
    server_version = "GitTimeMachine/" + VERSION

    def log_message(self, *args):
        pass

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > MAX_BUNDLE_BYTES * 2:
            raise ValueError("Corpo acima do limite.")
        raw = self.rfile.read(length) if length else b"{}"
        return json.loads(raw.decode() or "{}")

    def do_GET(self):
        parsed = urlparse(self.path)
        path, qs = parsed.path, parse_qs(parsed.query)
        try:
            self.route_get(path, qs)
        except Exception as exc:  # noqa: BLE001
            self.send_json({"error": str(exc)}, 500)

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            payload = self.read_json()
            self.route_post(parsed.path, payload)
        except (ValueError, json.JSONDecodeError) as exc:
            self.send_json({"error": str(exc)}, 400)
        except Exception as exc:  # noqa: BLE001
            self.send_json({"error": str(exc)}, 500)

    def do_DELETE(self):
        if urlparse(self.path).path == "/api/settings/token":
            try:
                os.remove(token_path())
            except OSError:
                pass
            self.send_json({"ok": True})
        else:
            self.send_json({"error": "rota nao encontrada"}, 404)

    # -- GET ------------------------------------------------------------
    def route_get(self, path, qs):
        if path == "/api/health":
            return self.send_json({"ok": True, "version": VERSION,
                                   "ffmpeg": exporter.ffmpeg_available()})
        if path == "/api/projects":
            conn = db()
            rows = conn.execute(
                "SELECT * FROM projects ORDER BY created_at DESC").fetchall()
            conn.close()
            return self.send_json({"projects": [dict(r) for r in rows]})
        if path == "/api/exports":
            conn = db()
            rows = conn.execute(
                "SELECT * FROM exports ORDER BY created_at DESC").fetchall()
            conn.close()
            exports = []
            for r in rows:
                d = dict(r)
                d["url"] = "/exports/" + d["file"]
                exports.append(d)
            return self.send_json({"exports": exports})
        if path == "/api/settings":
            return self.send_json({
                "data_dir": DATA, "ffmpeg": exporter.ffmpeg_available(),
                "max_commits": int(get_setting("max_commits",
                                               MAX_COMMITS_DEFAULT)),
                "has_token": bool(load_token())})
        m = re.match(r"^/api/jobs/([a-f0-9]+)$", path)
        if m:
            with JOBS_LOCK:
                job = JOBS.get(m.group(1))
            if not job:
                return self.send_json({"error": "job nao encontrado"}, 404)
            return self.send_json(dict(job))
        m = re.match(r"^/api/projects/([a-f0-9]+)(/(\w+))?$", path)
        if m:
            return self.project_get(m.group(1), m.group(3), qs)
        if path.startswith("/exports/"):
            return self.serve_export(unquote(path[len("/exports/"):]))
        return self.serve_static(path)

    def project_get(self, pid, sub, qs):
        project = load_project(pid)
        if not project:
            return self.send_json({"error": "projeto nao encontrado"}, 404)
        commits = project["commits"]
        if sub is None:
            return self.send_json({
                "project": {k: project[k] for k in
                            ("id", "name", "url", "branch")},
                "stats": project["stats"],
                "milestones": project["milestones"]})
        if sub == "commits":
            out = commits
            author = qs.get("author", [None])[0]
            since = qs.get("since", [None])[0]
            until = qs.get("until", [None])[0]
            typ = qs.get("type", [None])[0]
            if author:
                out = [c for c in out if author.lower() in
                       (c["author"] + c["email"]).lower()]
            if since:
                out = [c for c in out if c["date"][:10] >= since]
            if until:
                out = [c for c in out if c["date"][:10] <= until]
            if typ == "merge":
                out = [c for c in out if c["is_merge"]]
            elif typ in ("A", "M", "D", "R"):
                out = [c for c in out
                       if any(f["status"] == typ for f in c["files"])]
            return self.send_json({"commits": out})
        if sub == "state":
            index = int(qs.get("index", [len(commits) - 1])[0])
            state = hist.state_at(commits, index)
            sizes = hist.tree_sizes(project["repo_dir"],
                                    state["commit"]["hash"])
            for f in state["files"]:
                f["size"] = sizes.get(f["path"])
            return self.send_json(state)
        if sub == "architecture":
            index = int(qs.get("index", [len(commits) - 1])[0])
            return self.send_json(hist.architecture_of(
                project["repo_dir"], commits, index))
        if sub == "compare":
            a = int(qs.get("a", [0])[0])
            b = int(qs.get("b", [len(commits) - 1])[0])
            return self.send_json(hist.compare_states(commits, a, b))
        if sub == "developers":
            include = qs.get("include_merges", ["0"])[0] in ("1", "true")
            return self.send_json(hist.developers_of(commits, include))
        if sub == "milestones":
            return self.send_json({"milestones": project["milestones"]})
        if sub == "readme":
            md = readme_markdown(
                project, qs.get("title", [None])[0],
                qs.get("show_stats", ["1"])[0] != "0",
                qs.get("show_milestones", ["1"])[0] != "0")
            return self.send_json({"markdown": md})
        return self.send_json({"error": "rota nao encontrada"}, 404)

    def serve_export(self, filename):
        if "/" in filename or ".." in filename:
            return self.send_json({"error": "arquivo invalido"}, 400)
        path = os.path.join(DATA, "exports", filename)
        if not os.path.isfile(path):
            return self.send_json({"error": "exportacao nao encontrada"}, 404)
        types = {".mp4": "video/mp4", ".webm": "video/webm",
                 ".gif": "image/gif"}
        ctype = types.get(os.path.splitext(filename)[1], "application/octet-stream")
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Content-Disposition",
                         'attachment; filename="%s"' % filename)
        self.end_headers()
        with open(path, "rb") as fh:
            shutil.copyfileobj(fh, self.wfile)

    def serve_static(self, path):
        if path == "/":
            path = "/index.html"
        rel = unquote(path).lstrip("/")
        full = os.path.normpath(os.path.join(WEB, rel))
        if not full.startswith(WEB) or not os.path.isfile(full):
            return self.send_json({"error": "nao encontrado"}, 404)
        types = {".html": "text/html; charset=utf-8",
                 ".css": "text/css; charset=utf-8",
                 ".js": "text/javascript; charset=utf-8",
                 ".svg": "image/svg+xml", ".png": "image/png"}
        body = open(full, "rb").read()
        self.send_response(200)
        self.send_header("Content-Type",
                         types.get(os.path.splitext(full)[1],
                                   "application/octet-stream"))
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    # -- POST -----------------------------------------------------------
    def route_post(self, path, payload):
        if path == "/api/projects/import":
            validate_github_url(payload.get("url", ""))
            job_id = new_job()
            threading.Thread(target=job_import, args=(job_id, payload),
                             daemon=True).start()
            return self.send_json({"job_id": job_id}, 202)
        if path == "/api/projects/demo":
            job_id = new_job()
            threading.Thread(target=job_demo, args=(job_id,),
                             daemon=True).start()
            return self.send_json({"job_id": job_id}, 202)
        if path == "/api/projects/bundle":
            job_id = new_job()
            threading.Thread(target=job_bundle, args=(job_id, payload),
                             daemon=True).start()
            return self.send_json({"job_id": job_id}, 202)
        m = re.match(r"^/api/projects/([a-f0-9]+)/export$", path)
        if m:
            job_id = new_job()
            threading.Thread(target=job_export,
                             args=(job_id, m.group(1), payload),
                             daemon=True).start()
            return self.send_json({"job_id": job_id}, 202)
        if path == "/api/settings":
            if payload.get("token"):
                save_token(str(payload["token"]).strip())
            if payload.get("max_commits"):
                set_setting("max_commits",
                            str(max(10, min(20000, int(payload["max_commits"])))))
            return self.send_json({"ok": True, "has_token": bool(load_token())})
        return self.send_json({"error": "rota nao encontrada"}, 404)


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--version" in argv:
        print("GitTimeMachine %s" % VERSION)
        return 0
    port = int(os.environ.get("GTM_PORT", "4500"))
    if "--port" in argv:
        port = int(argv[argv.index("--port") + 1])
    os.makedirs(DATA, exist_ok=True)
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print("GitTimeMachine %s em http://127.0.0.1:%d (dados em %s)"
          % (VERSION, port, DATA))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
