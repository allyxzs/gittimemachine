"""Motor de reconstrucao historica do GitTimeMachine.

Le o historico com o git CLI (subprocess, sem executar codigo do
repositorio analisado) e reconstroi estados, eventos e estatisticas
apenas a partir do que os commits comprovam.
"""
import json
import os
import re
import subprocess
from collections import Counter, defaultdict

LANG_BY_EXT = {
    ".py": "Python", ".js": "JavaScript", ".mjs": "JavaScript",
    ".ts": "TypeScript", ".tsx": "TypeScript", ".jsx": "JavaScript",
    ".html": "HTML", ".css": "CSS", ".scss": "CSS", ".json": "JSON",
    ".md": "Markdown", ".rs": "Rust", ".go": "Go", ".java": "Java",
    ".c": "C", ".h": "C", ".cpp": "C++", ".cc": "C++", ".hpp": "C++",
    ".rb": "Ruby", ".php": "PHP", ".sh": "Shell", ".yml": "YAML",
    ".yaml": "YAML", ".toml": "TOML", ".sql": "SQL", ".swift": "Swift",
    ".kt": "Kotlin", ".scala": "Scala", ".lua": "Lua", ".pl": "Perl",
    ".r": "R", ".ex": "Elixir", ".erl": "Erlang", ".hs": "Haskell",
    ".ml": "OCaml", ".clj": "Clojure", ".dart": "Dart", ".vue": "Vue",
    ".svg": "SVG", ".xml": "XML", ".txt": "Texto", ".lock": "Lockfile",
}

DEP_FILES = ("package.json", "requirements.txt", "pyproject.toml",
             "Cargo.toml", "go.mod", "Gemfile", "composer.json",
             "pom.xml", "build.gradle")


def language_of(path):
    _, ext = os.path.splitext(path.lower())
    if os.path.basename(path) in ("Makefile", "Dockerfile"):
        return os.path.basename(path)
    return LANG_BY_EXT.get(ext, "Outros")


def run_git(repo, args, timeout=120):
    env = dict(os.environ)
    env.update({"GIT_CONFIG_NOSYSTEM": "1", "GIT_TERMINAL_PROMPT": "0",
                "LC_ALL": "C"})
    proc = subprocess.run(["git", "-C", repo] + args,
                          capture_output=True, text=True, timeout=timeout,
                          env=env)
    if proc.returncode != 0:
        raise RuntimeError("git %s falhou: %s" % (args[0], proc.stderr.strip()[:400]))
    return proc.stdout


def list_branches(repo):
    out = run_git(repo, ["for-each-ref", "--format=%(refname:short)",
                         "refs/heads", "refs/remotes"])
    branches = []
    for line in out.splitlines():
        name = line.strip()
        if name and not name.endswith("/HEAD"):
            branches.append(name)
    return branches


def default_branch(repo):
    try:
        out = run_git(repo, ["symbolic-ref", "--short", "HEAD"]).strip()
        if out:
            return out
    except RuntimeError:
        pass
    branches = list_branches(repo)
    for cand in ("main", "master", "origin/main", "origin/master"):
        if cand in branches:
            return cand
    return branches[0] if branches else "HEAD"


def parse_history(repo, branch=None, since=None, until=None, limit=2000,
                  progress=None):
    """Retorna lista de commits (mais antigo -> mais novo) com arquivos."""
    branch = branch or default_branch(repo)
    args = ["log", "--reverse", "--topo-order", "-M",
            "--date=iso-strict",
            "--pretty=format:%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%ad%x1f%s",
            "--numstat", "--summary"]
    if since:
        args.append("--since=" + since)
    if until:
        args.append("--until=" + until)
    if limit:
        args.append("--max-count=%d" % int(limit))
    args.append(branch)
    raw = run_git(repo, args, timeout=600)
    commits = []
    for block in raw.split("\x1e"):
        block = block.strip("\n")
        if not block.strip():
            continue
        lines = block.splitlines()
        head = lines[0].split("\x1f")
        if len(head) < 6:
            continue
        h, parents, author, email, date, message = head[:6]
        files = []
        renames = {}
        creates = set()
        deletes = set()
        for line in lines[1:]:
            line = line.strip()
            if not line:
                continue
            m = re.match(r"rename (.+?) => (.+?) \(\d+%\)$", line)
            if m:
                renames[m.group(2)] = m.group(1)
                continue
            m = re.match(r"create mode \d+ (.+)$", line)
            if m:
                creates.add(m.group(1))
                continue
            m = re.match(r"delete mode \d+ (.+)$", line)
            if m:
                deletes.add(m.group(1))
                continue
            parts = line.split("\t")
            if len(parts) >= 3 and (parts[0].isdigit() or parts[0] == "-"):
                add = int(parts[0]) if parts[0].isdigit() else 0
                dele = int(parts[1]) if parts[1].isdigit() else 0
                path = parts[2]
                old = None
                if " => " in path:
                    # formatos: dir/{old => new}/f ou old => new
                    m2 = re.match(r"(.*)\{(.+?) => (.+?)\}(.*)$", path)
                    if m2:
                        old = m2.group(1) + m2.group(2) + m2.group(4)
                        path = m2.group(1) + m2.group(3) + m2.group(4)
                    else:
                        old, path = [p.strip() for p in path.split(" => ", 1)]
                files.append({"path": path, "old_path": old,
                              "additions": add, "deletions": dele,
                              "status": "M"})
        seen = {f["path"] for f in files}
        for f in files:
            if f["old_path"] or f["path"] in renames:
                f["status"] = "R"
                f["old_path"] = f["old_path"] or renames[f["path"]]
            elif f["path"] in creates:
                f["status"] = "A"
            elif f["path"] in deletes:
                f["status"] = "D"
        for path in deletes - seen:
            files.append({"path": path, "old_path": None, "additions": 0,
                          "deletions": 0, "status": "D"})
        for path in creates - seen:
            files.append({"path": path, "old_path": None, "additions": 0,
                          "deletions": 0, "status": "A"})
        parents = parents.split() if parents else []
        commits.append({
            "hash": h, "short": h[:8], "message": message,
            "author": author, "email": email, "date": date,
            "parents": parents, "is_merge": len(parents) > 1,
            "additions": sum(f["additions"] for f in files),
            "deletions": sum(f["deletions"] for f in files),
            "files": files,
        })
        if progress and len(commits) % 200 == 0:
            progress(len(commits))
    return commits


def state_at(commits, index):
    """Arvore de arquivos apos o commit `index` (reconstruida dos diffs)."""
    index = max(0, min(index, len(commits) - 1))
    files = {}
    for commit in commits[:index + 1]:
        for f in commit["files"]:
            if f["status"] == "D":
                files.pop(f["path"], None)
            elif f["status"] == "R" and f["old_path"]:
                files.pop(f["old_path"], None)
                files[f["path"]] = f
            else:
                files[f["path"]] = f
    out = []
    for path in sorted(files):
        out.append({"path": path, "language": language_of(path),
                    "dir": os.path.dirname(path) or ".",
                    "size": None})
    dirs = sorted({os.path.dirname(p) for p in files if os.path.dirname(p)})
    return {"index": index, "commit": public_commit(commits[index]),
            "files": out, "dirs": dirs}


def tree_sizes(repo, commit_hash):
    """Tamanhos reais via ls-tree (quando o clone esta disponivel)."""
    try:
        out = run_git(repo, ["ls-tree", "-r", "-l", commit_hash], timeout=60)
    except RuntimeError:
        return {}
    sizes = {}
    for line in out.splitlines():
        m = re.match(r"\d+ blob [0-9a-f]+\s+(\d+|-)\t(.+)$", line)
        if m and m.group(1) != "-":
            sizes[m.group(2)] = int(m.group(1))
    return sizes


def public_commit(c):
    return {k: c[k] for k in ("hash", "short", "message", "author",
                              "email", "date", "parents", "is_merge",
                              "additions", "deletions", "files")}


def stats_of(commits):
    authors = {c["email"] for c in commits}
    final = state_at(commits, len(commits) - 1) if commits else {"files": []}
    langs = Counter(f["language"] for f in final["files"])
    monthly = {}
    for c in commits:
        month = c["date"][:7]
        m = monthly.setdefault(month, {"month": month, "commits": 0,
                                       "additions": 0, "deletions": 0})
        m["commits"] += 1
        m["additions"] += c["additions"]
        m["deletions"] += c["deletions"]
    days = 0
    if len(commits) >= 2:
        from datetime import datetime
        try:
            d0 = datetime.fromisoformat(commits[0]["date"])
            d1 = datetime.fromisoformat(commits[-1]["date"])
            days = max(0, (d1 - d0).days)
        except ValueError:
            days = 0
    return {
        "commits": len(commits), "authors": len(authors),
        "files": len(final["files"]),
        "additions": sum(c["additions"] for c in commits),
        "deletions": sum(c["deletions"] for c in commits),
        "merges": sum(1 for c in commits if c["is_merge"]),
        "period_days": days,
        "first_date": commits[0]["date"] if commits else None,
        "last_date": commits[-1]["date"] if commits else None,
        "languages": dict(langs.most_common()),
        "monthly": [monthly[k] for k in sorted(monthly)],
    }


def developers_of(commits, include_merges=False):
    by = {}
    total = 0
    for c in commits:
        if c["is_merge"] and not include_merges:
            continue
        total += 1
        d = by.setdefault(c["email"], {
            "name": c["author"], "email": c["email"], "commits": 0,
            "additions": 0, "deletions": 0, "files_set": set(),
            "first": c["date"], "last": c["date"], "monthly": Counter()})
        d["commits"] += 1
        d["additions"] += c["additions"]
        d["deletions"] += c["deletions"]
        d["files_set"].update(f["path"] for f in c["files"])
        d["last"] = c["date"]
        d["monthly"][c["date"][:7]] += 1
    out = []
    for d in by.values():
        out.append({
            "name": d["name"], "email": d["email"], "commits": d["commits"],
            "additions": d["additions"], "deletions": d["deletions"],
            "files": len(d["files_set"]), "first": d["first"],
            "last": d["last"],
            "percent": round(100.0 * d["commits"] / total, 1) if total else 0,
            "monthly": [{"month": k, "commits": d["monthly"][k]}
                        for k in sorted(d["monthly"])],
        })
    out.sort(key=lambda x: -x["commits"])
    return {"developers": out,
            "merges": sum(1 for c in commits if c["is_merge"])}


def milestones_of(commits):
    """Classifica transformacoes apenas pelo que o diff comprova."""
    out = []
    known_dirs = set()
    for i, c in enumerate(commits):
        files = c["files"]
        n = len(files)
        renames = sum(1 for f in files if f["status"] == "R")
        deletes = sum(1 for f in files if f["status"] == "D")
        adds = sum(1 for f in files if f["status"] == "A")
        dirs = {os.path.dirname(f["path"]) for f in files
                if os.path.dirname(f["path"])}
        new_dirs = dirs - known_dirs
        known_dirs |= dirs
        dep_change = [f["path"] for f in files
                      if os.path.basename(f["path"]) in DEP_FILES]
        churn = c["additions"] + c["deletions"]
        score = n + renames * 3 + deletes * 2 + len(new_dirs) * 4
        score += min(churn // 200, 20) + (6 if dep_change else 0)
        if i == 0:
            level, score = "Architectural", max(score, 50)
            why = "Commit inicial: nasce a estrutura do projeto (%d arquivos)." % n
        elif score >= 45 or renames >= 8 or (dep_change and n >= 10):
            level = "Architectural"
            why = _explain(n, renames, deletes, adds, new_dirs, dep_change, churn)
        elif score >= 22 or renames >= 4 or deletes >= 5:
            level = "Major"
            why = _explain(n, renames, deletes, adds, new_dirs, dep_change, churn)
        elif score >= 10 or new_dirs or dep_change:
            level = "Structural"
            why = _explain(n, renames, deletes, adds, new_dirs, dep_change, churn)
        else:
            level = "Minor"
            why = _explain(n, renames, deletes, adds, new_dirs, dep_change, churn)
        if level != "Minor" or i == len(commits) - 1:
            out.append({"index": i, "hash": c["hash"], "short": c["short"],
                        "date": c["date"], "author": c["author"],
                        "message": c["message"], "level": level,
                        "score": int(score), "explanation": why,
                        "files_changed": n, "additions": c["additions"],
                        "deletions": c["deletions"]})
    return out


def _explain(n, renames, deletes, adds, new_dirs, dep_change, churn):
    parts = ["%d arquivos alterados" % n, "%d linhas movimentadas" % churn]
    if adds:
        parts.append("%d criados" % adds)
    if deletes:
        parts.append("%d removidos" % deletes)
    if renames:
        parts.append("%d renomeados/movidos" % renames)
    if new_dirs:
        parts.append("novos diretorios: " + ", ".join(sorted(new_dirs)[:4]))
    if dep_change:
        parts.append("dependencias tocadas: " + ", ".join(dep_change[:3]))
    return "; ".join(parts) + "."


def dependencies_at(repo, commit_hash):
    deps = []
    for name in DEP_FILES:
        try:
            content = run_git(repo, ["show", "%s:%s" % (commit_hash, name)],
                              timeout=30)
        except RuntimeError:
            continue
        deps.extend(_parse_deps(name, content))
    return deps


def _parse_deps(name, content):
    out = []
    try:
        if name == "package.json":
            data = json.loads(content)
            for section in ("dependencies", "devDependencies"):
                for dep, ver in (data.get(section) or {}).items():
                    out.append({"name": dep, "version": str(ver),
                                "source": name})
        elif name == "requirements.txt":
            for line in content.splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    dep = re.split(r"[<>=!~\[]", line)[0].strip()
                    out.append({"name": dep, "version": line, "source": name})
        elif name in ("pyproject.toml", "Cargo.toml"):
            in_deps = False
            for line in content.splitlines():
                s = line.strip()
                if s.startswith("["):
                    in_deps = "dependencies" in s
                    continue
                if in_deps and "=" in s:
                    dep = s.split("=")[0].strip().strip('"')
                    if dep:
                        out.append({"name": dep, "version": s.split("=", 1)[1].strip(),
                                    "source": name})
                m = re.match(r'"([A-Za-z0-9_.-]+)[<>=!~ ]', s)
                if m and "dependencies" in content[:content.find(s) + 1][-200:]:
                    out.append({"name": m.group(1), "version": s, "source": name})
        elif name == "go.mod":
            for line in content.splitlines():
                m = re.match(r"\s*(?:require\s+)?([\w./-]+)\s+(v[\w.+-]+)", line)
                if m and "/" in m.group(1):
                    out.append({"name": m.group(1), "version": m.group(2),
                                "source": name})
        elif name == "Gemfile":
            for m in re.finditer(r"gem\s+['\"]([\w-]+)['\"]", content):
                out.append({"name": m.group(1), "version": "", "source": name})
        elif name == "composer.json":
            data = json.loads(content)
            for dep, ver in (data.get("require") or {}).items():
                out.append({"name": dep, "version": str(ver), "source": name})
    except (ValueError, KeyError):
        pass
    seen, uniq = set(), []
    for d in out:
        if d["name"] not in seen:
            seen.add(d["name"])
            uniq.append(d)
    return uniq[:200]


IMPORT_RE = [
    re.compile(r"^\s*(?:from|import)\s+([\w.]+)", re.M),
    re.compile(r"""(?:require\(|from\s+|import\s+)['"]([^'"]+)['"]"""),
    re.compile(r"^\s*use\s+([\w:]+)", re.M),
    re.compile(r'^\s*import\s+"([^"]+)"', re.M),
]


def imports_at(repo, commit_hash, files, limit_files=120):
    """Analise estatica simples de imports (arquivos lidos como dados)."""
    edges = []
    code = [f["path"] for f in files
            if language_of(f["path"]) in ("Python", "JavaScript",
                                          "TypeScript", "Rust", "Go",
                                          "Ruby", "Java")][:limit_files]
    for path in code:
        try:
            content = run_git(repo, ["show", "%s:%s" % (commit_hash, path)],
                              timeout=30)
        except RuntimeError:
            continue
        found = set()
        for rx in IMPORT_RE:
            for m in rx.finditer(content[:200000]):
                found.add(m.group(1).split(".")[0].split("/")[0])
        for dep in sorted(found)[:20]:
            edges.append({"from": path, "to": dep})
    return edges[:500]


def architecture_of(repo, commits, index):
    state = state_at(commits, index)
    commit = commits[state["index"]]
    sizes = tree_sizes(repo, commit["hash"]) if repo else {}
    for f in state["files"]:
        f["size"] = sizes.get(f["path"])
    tree = {"name": ".", "children": []}
    nodes = {".": tree}
    for f in state["files"]:
        parts = f["path"].split("/")
        cur = "."
        for part in parts[:-1]:
            nxt = part if cur == "." else cur + "/" + part
            if nxt not in nodes:
                node = {"name": part, "path": nxt, "children": []}
                nodes[cur]["children"].append(node)
                nodes[nxt] = node
            cur = nxt
        nodes[cur]["children"].append(
            {"name": parts[-1], "path": f["path"], "size": f["size"],
             "language": f["language"], "children": []})
    modules = defaultdict(lambda: {"name": "", "files": 0, "bytes": 0})
    for f in state["files"]:
        top = f["path"].split("/")[0] if "/" in f["path"] else "(raiz)"
        m = modules[top]
        m["name"] = top
        m["files"] += 1
        m["bytes"] += f["size"] or 0
    langs = Counter(f["language"] for f in state["files"])
    return {
        "index": state["index"], "commit": state["commit"], "tree": tree,
        "languages": dict(langs.most_common()),
        "dependencies": dependencies_at(repo, commit["hash"]) if repo else [],
        "imports": imports_at(repo, commit["hash"], state["files"]) if repo else [],
        "modules": sorted(modules.values(), key=lambda x: -x["files"]),
        "files": state["files"],
    }


def compare_states(commits, a, b):
    sa, sb = state_at(commits, a), state_at(commits, b)
    pa = {f["path"] for f in sa["files"]}
    pb = {f["path"] for f in sb["files"]}
    la = Counter(f["language"] for f in sa["files"])
    lb = Counter(f["language"] for f in sb["files"])
    lang_delta = {k: lb.get(k, 0) - la.get(k, 0)
                  for k in sorted(set(la) | set(lb))
                  if lb.get(k, 0) != la.get(k, 0)}
    def authors(upto):
        return Counter(c["author"] for c in commits[:upto + 1])
    aa, ab = authors(sa["index"]), authors(sb["index"])
    auth_delta = {k: ab.get(k, 0) - aa.get(k, 0)
                  for k in sorted(set(aa) | set(ab))
                  if ab.get(k, 0) != aa.get(k, 0)}
    # crescimento estimado por linhas acumuladas por arquivo (rotulado)
    growth = defaultdict(int)
    for c in commits[sa["index"] + 1:sb["index"] + 1]:
        for f in c["files"]:
            growth[f["path"]] += f["additions"] - f["deletions"]
    grown = [{"path": p, "delta_lines": d} for p, d in
             sorted(growth.items(), key=lambda x: -abs(x[1]))[:20] if d]
    return {
        "a": {"index": sa["index"], "date": sa["commit"]["date"],
              "files": len(pa), "languages": dict(la)},
        "b": {"index": sb["index"], "date": sb["commit"]["date"],
              "files": len(pb), "languages": dict(lb)},
        "added": sorted(pb - pa), "removed": sorted(pa - pb),
        "grown": grown, "languages_delta": lang_delta,
        "authors_delta": auth_delta,
        "note": "delta_lines e estimado a partir dos diffs entre os dois momentos.",
    }
