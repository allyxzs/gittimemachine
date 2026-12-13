/* GitTimeMachine — frontend vanilla, offline, sem dependências.
   Contrato de API implementado exatamente como especificado pelo backend. */
"use strict";

/* ================= utilidades ================= */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const esc = (v) => String(v == null ? "" : v)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const fmt = (n) => (n == null || isNaN(n)) ? "—" : Number(n).toLocaleString("pt-BR");
const fmtBytes = (n) => {
  if (n == null || isNaN(n)) return "—";
  const u = ["B", "KB", "MB", "GB"]; let i = 0, v = Number(n);
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(i ? 1 : 0).replace(".", ",") + " " + u[i];
};
const fmtDate = (d) => {
  if (!d) return "—";
  const t = new Date(d);
  return isNaN(t) ? String(d).slice(0, 10)
    : t.toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
};
const fmtDateTime = (d) => {
  if (!d) return "—";
  const t = new Date(d);
  return isNaN(t) ? String(d) : t.toLocaleString("pt-BR", { dateStyle: "medium", timeStyle: "short" });
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
/* hash determinístico (FNV-1a) — layout estável entre sessões */
function hashStr(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) / 4294967295;
}
function extOf(path) {
  const base = String(path).split("/").pop() || "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "(sem ext.)";
}
function dirOf(path) {
  const i = String(path).lastIndexOf("/");
  return i >= 0 ? String(path).slice(0, i) : "(raiz)";
}

let toastTimer = null;
function toast(msg, isError) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("is-error", !!isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 7000 : 4200);
}

/* ================= API ================= */
async function api(path, opts) {
  const res = await fetch(path, Object.assign({ headers: { "Content-Type": "application/json" } }, opts || {}));
  let data = null;
  const text = await res.text();
  if (text) { try { data = JSON.parse(text); } catch (e) { data = { error: text }; } }
  if (!res.ok) {
    const msg = (data && (data.error || data.message)) || ("HTTP " + res.status);
    throw new Error(msg);
  }
  return data || {};
}
const apiGet = (p) => api(p);
const apiPost = (p, body) => api(p, { method: "POST", body: JSON.stringify(body || {}) });

/* polling genérico de job: chama onTick(job) até done/error */
async function pollJob(jobId, onTick) {
  for (;;) {
    const job = await apiGet("/api/jobs/" + encodeURIComponent(jobId));
    if (onTick) onTick(job);
    if (job.status === "done") return job;
    if (job.status === "error") throw new Error(job.error || job.message || "A tarefa falhou.");
    await new Promise((r) => setTimeout(r, 900));
  }
}

/* ================= estado global ================= */
const state = {
  projects: [], exports: [], projectId: localStorage.getItem("gtm.projectId") || "",
  project: null, stats: null, milestones: [], commits: [],
  health: null, page: "home",
};
const currentProject = () => state.projects.find((p) => String(p.id) === String(state.projectId)) || state.project;

/* ================= navegação ================= */
const pageLoaders = {};
function navigate(page) {
  state.page = page;
  $$(".page").forEach((el) => el.classList.toggle("is-active", el.id === "page-" + page));
  $$("#mainNav .nav-item").forEach((el) => el.classList.toggle("is-active", el.dataset.nav === page));
  window.scrollTo({ top: 0 });
  if (page === "home") preview.start(); else preview.stop();
  if (page !== "replay") replay.pause();
  if (pageLoaders[page]) pageLoaders[page]();
}
document.addEventListener("click", (ev) => {
  const t = ev.target.closest("[data-nav]");
  if (t) navigate(t.dataset.nav);
});

/* ================= saúde / projetos ================= */
async function loadHealth() {
  const line = $("#healthLine");
  try {
    const h = await apiGet("/api/health");
    state.health = h;
    line.innerHTML = '<span class="dot dot-ok"></span>Instrumento pronto · v' + esc(h.version || "?") +
      (h.ffmpeg ? " · ffmpeg ✓" : " · sem ffmpeg");
    $("#colophonVersion").textContent = "versão " + (h.version || "—");
  } catch (e) {
    line.innerHTML = '<span class="dot dot-bad"></span>Servidor inacessível';
  }
}

async function loadProjects() {
  const list = $("#recentProjects");
  try {
    const data = await apiGet("/api/projects");
    state.projects = data.projects || [];
  } catch (e) {
    list.innerHTML = '<p class="empty">Não foi possível listar os projetos: ' + esc(e.message) + "</p>";
    renderHomeStats(); return;
  }
  if (state.projectId && !state.projects.some((p) => String(p.id) === String(state.projectId))) {
    state.projectId = "";
  }
  if (!state.projectId && state.projects.length) state.projectId = String(state.projects[0].id);
  renderProjectSelect(); renderRecentProjects(); renderHomeStats();
}
function renderProjectSelect() {
  const sel = $("#projectSelect");
  sel.innerHTML = state.projects.length
    ? state.projects.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.name || p.url || p.id) + "</option>").join("")
    : '<option value="">Nenhum projeto</option>';
  sel.value = state.projectId || "";
}
function renderRecentProjects() {
  const list = $("#recentProjects");
  if (!state.projects.length) {
    list.innerHTML = '<p class="empty">Nenhum projeto ainda. Conecte um repositório ou assista à demonstração.</p>';
    return;
  }
  list.innerHTML = state.projects.map((p) =>
    '<button type="button" class="project-row' + (String(p.id) === String(state.projectId) ? " is-current" : "") +
    '" data-project="' + esc(p.id) + '"><h3>' + esc(p.name || "Projeto sem nome") + "</h3>" +
    '<div class="meta">' + esc(p.url || "") + (p.branch ? " · branch " + esc(p.branch) : "") + "</div>" +
    '<div class="figures"><b>' + fmt(p.commits) + "</b> commits · <b>" + fmt(p.authors) + "</b> autores · <b>" +
    fmt(p.files) + "</b> arquivos · " + fmtDate(p.first_date) + " → " + fmtDate(p.last_date) +
    ' · <span class="add">+' + fmt(p.additions) + '</span> <span class="del">−' + fmt(p.deletions) + "</span></div></button>"
  ).join("");
  $$("[data-project]", list).forEach((el) => el.addEventListener("click", () => {
    selectProject(el.dataset.project, true);
  }));
}
function renderHomeStats() {
  const ps = state.projects;
  const sum = (k) => ps.reduce((a, p) => a + (Number(p[k]) || 0), 0);
  $("#homeStats").innerHTML = [
    [fmt(ps.length), "projetos observados", ""],
    [fmt(sum("commits")), "commits lidos", "solar"],
    [fmt(sum("authors")), "autores", ""],
    [fmt(sum("files")), "arquivos mapeados", "teal"],
    [fmt(state.exports.length), "filmes exportados", ""],
  ].map(([v, l, c]) => '<div class="stat"><b class="' + c + '">' + v + "</b><span>" + l + "</span></div>").join("");
}

async function selectProject(id, goOverview) {
  state.projectId = String(id || "");
  localStorage.setItem("gtm.projectId", state.projectId);
  state.project = null; state.stats = null; state.milestones = []; state.commits = [];
  replay.reset();
  renderProjectSelect(); renderRecentProjects();
  if (state.projectId) await loadProjectDetail().catch((e) => toast(e.message, true));
  if (goOverview) navigate("overview");
}
$("#projectSelect").addEventListener("change", (ev) => selectProject(ev.target.value, false));
$("#refreshProjectsBtn").addEventListener("click", () => { loadProjects(); loadExports(); });

async function loadProjectDetail() {
  if (!state.projectId) return null;
  const data = await apiGet("/api/projects/" + encodeURIComponent(state.projectId));
  state.project = data.project || null;
  state.stats = data.stats || null;
  state.milestones = data.milestones || state.milestones;
  return data;
}
function requireProject(el) {
  if (state.projectId) return true;
  if (el) el.innerHTML = '<p class="empty">Nenhum projeto selecionado. <button class="btn btn-text" data-nav="connect" type="button">Conectar um repositório →</button></p>';
  return false;
}

/* ================= exportações (galeria + lista) ================= */
async function loadExports() {
  try {
    const data = await apiGet("/api/exports");
    state.exports = data.exports || [];
  } catch (e) { state.exports = []; }
  renderHomeStats();
  const row = (x) => {
    const proj = state.projects.find((p) => String(p.id) === String(x.project_id));
    return '<div class="export-row"><div><a href="' + esc(x.url) + '" download>' +
      esc((proj && proj.name) || ("Projeto " + x.project_id)) + " · " + esc(String(x.format || "").toUpperCase()) + "</a>" +
      '<div class="meta">' + esc(x.ratio || "") + " · " + esc(x.resolution || "") + "p · " + fmtBytes(x.size) +
      " · " + fmtDateTime(x.created_at) + '</div></div><a href="' + esc(x.url) + '" download aria-label="Baixar exportação">↓ baixar</a></div>';
  };
  $("#exportsGallery").innerHTML = state.exports.length
    ? state.exports.slice(0, 6).map(row).join("")
    : '<p class="empty">Nenhum filme revelado ainda. O primeiro espera no estúdio de exportação.</p>';
  const list = $("#exportsList");
  if (list) list.innerHTML = state.exports.length
    ? state.exports.map(row).join("")
    : '<p class="empty">Nenhuma exportação ainda.</p>';
}
$("#refreshExportsBtn").addEventListener("click", loadExports);

/* ================= prévia sintética da Home ================= */
const preview = (() => {
  const canvas = $("#previewCanvas"), ctx = canvas.getContext("2d");
  const dirs = ["src/core", "src/ui", "src/api", "docs", "tests", "assets", "src/util", "config"];
  const nodes = [], particles = [];
  let t = 0, born = 0, running = false, raf = null;
  const centers = dirs.map((d, i) => {
    const a = (i / dirs.length) * Math.PI * 2 + hashStr(d) * 0.7;
    return { d, x: 640 + Math.cos(a) * (300 + hashStr(d + "r") * 170), y: 280 + Math.sin(a) * (150 + hashStr(d + "s") * 70) };
  });
  for (let i = 0; i < 150; i++) {
    const c = centers[i % centers.length];
    const a = hashStr("n" + i) * Math.PI * 2, r = 14 + hashStr("r" + i) * 78;
    nodes.push({ x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r * 0.72, c, at: i * 9, pulse: 0, teal: i % 5 === 0 });
  }
  function frame() {
    if (!running) return;
    t++;
    ctx.fillStyle = "#0c0a08"; ctx.fillRect(0, 0, 1280, 560);
    ctx.strokeStyle = "rgba(242,234,217,.05)";
    for (let x = 0; x < 1280; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 560); ctx.stroke(); }
    for (let y = 0; y < 560; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(1280, y); ctx.stroke(); }
    const cycle = (t % 1600);
    born = Math.min(nodes.length, Math.floor(cycle / 9));
    if (cycle % 9 === 0 && born > 0 && born <= nodes.length) {
      const n = nodes[born - 1]; n.pulse = 1;
      for (let k = 0; k < 7; k++) particles.push({ x: n.x, y: n.y, vx: (hashStr("p" + t + k) - .5) * 2.4, vy: (hashStr("q" + t + k) - .5) * 2.4, life: 1 });
      const cap = $("#previewCaption");
      if (cap) cap.textContent = "commit sintético " + born + "/" + nodes.length + " · " + dirs[born % dirs.length];
    }
    centers.forEach((c) => {
      ctx.fillStyle = "rgba(255,176,102,.85)"; ctx.font = "11px ui-monospace,monospace";
      ctx.fillText(c.d, c.x - 22, c.y - 88);
    });
    for (let i = 0; i < born; i++) {
      const n = nodes[i];
      ctx.strokeStyle = "rgba(154,143,122,.28)";
      ctx.beginPath(); ctx.moveTo(n.c.x, n.c.y); ctx.lineTo(n.x, n.y); ctx.stroke();
      if (n.pulse > 0) {
        ctx.strokeStyle = "rgba(255,122,26," + (n.pulse * .8) + ")";
        ctx.beginPath(); ctx.arc(n.x, n.y, 5 + (1 - n.pulse) * 26, 0, 7); ctx.stroke();
        n.pulse = Math.max(0, n.pulse - .03);
      }
      ctx.fillStyle = n.teal ? "#2fbfa5" : "#f2ead9";
      ctx.beginPath(); ctx.arc(n.x, n.y, 2.6, 0, 7); ctx.fill();
    }
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]; p.x += p.vx; p.y += p.vy; p.life -= .025;
      if (p.life <= 0) { particles.splice(i, 1); continue; }
      ctx.fillStyle = "rgba(255,122,26," + p.life + ")";
      ctx.fillRect(p.x, p.y, 2, 2);
    }
    ctx.fillStyle = "rgba(242,234,217,.75)"; ctx.font = "italic 17px Georgia,serif";
    ctx.fillText("dados sintéticos — a forma de um histórico", 28, 528);
    raf = requestAnimationFrame(frame);
  }
  return {
    start() { if (!running) { running = true; frame(); } },
    stop() { running = false; if (raf) cancelAnimationFrame(raf); },
  };
})();

/* ================= conectar / importar ================= */
function showJob(title) {
  const panel = $("#jobPanel");
  panel.hidden = false;
  $("#jobTitle").textContent = title;
  $("#jobError").hidden = true;
  panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
  return (job) => {
    const pct = clamp(Number(job.progress) || 0, 0, 100);
    $("#jobBar").style.width = pct + "%";
    $("#jobPercent").textContent = Math.round(pct) + "%";
    $("#jobProgress").setAttribute("aria-valuenow", Math.round(pct));
    $("#jobMessage").textContent = job.message || (job.status === "done" ? "Concluído." : "Trabalhando…");
  };
}
async function runImport(startFn, title) {
  const tick = showJob(title);
  tick({ progress: 2, message: "Enviando ao servidor local…" });
  try {
    const { job_id } = await startFn();
    if (!job_id) throw new Error("O servidor não devolveu um job_id.");
    const job = await pollJob(job_id, tick);
    toast("Projeto importado. Boa observação!");
    await loadProjects();
    if (job.project_id != null) await selectProject(job.project_id, true);
    else navigate("overview");
  } catch (e) {
    $("#jobError").hidden = false;
    $("#jobError").textContent = "Falhou: " + e.message;
    $("#jobMessage").textContent = "A importação não foi concluída.";
    toast(e.message, true);
  }
}
const numOrUndef = (v) => { const n = Number(v); return v !== "" && !isNaN(n) ? n : undefined; };

$("#importForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const body = {
    url: $("#importUrl").value.trim(),
    branch: $("#importBranch").value.trim() || undefined,
    since: $("#importSince").value || undefined,
    until: $("#importUntil").value || undefined,
    limit: numOrUndef($("#importLimit").value),
    token: $("#importToken").value || undefined,
  };
  runImport(() => apiPost("/api/projects/import", body), "Escavando o histórico…");
});
$("#quickConnectForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const url = $("#quickUrl").value.trim();
  if (!url) { navigate("connect"); $("#importUrl").focus(); return; }
  $("#importUrl").value = url;
  navigate("connect");
  $("#importForm").requestSubmit();
});
function startDemo() {
  navigate("connect");
  runImport(() => apiPost("/api/projects/demo", {}), "Preparando a demonstração…");
}
$("#demoBtn").addEventListener("click", startDemo);
$("#demoBtn2").addEventListener("click", startDemo);

$("#bundleForm").addEventListener("submit", (ev) => {
  ev.preventDefault();
  const file = $("#bundleFile").files[0];
  if (!file) { toast("Escolha um arquivo .bundle primeiro.", true); return; }
  const reader = new FileReader();
  reader.onerror = () => toast("Não foi possível ler o arquivo.", true);
  reader.onload = () => {
    const dataUrl = String(reader.result || "");
    const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
    const body = {
      name: $("#bundleName").value.trim() || file.name.replace(/\.bundle$/i, ""),
      data_base64: base64,
      branch: $("#bundleBranch").value.trim() || undefined,
      limit: numOrUndef($("#bundleLimit").value),
    };
    runImport(() => apiPost("/api/projects/bundle", body), "Lendo o bundle…");
  };
  reader.readAsDataURL(file);
});

/* ================= visão geral ================= */
function langBars(languages) {
  const entries = Object.entries(languages || {}).sort((a, b) => b[1] - a[1]);
  if (!entries.length) return '<p class="empty">Sem dados de linguagens.</p>';
  const max = entries[0][1] || 1;
  return '<div class="lang-bars">' + entries.slice(0, 14).map(([ext, n]) =>
    '<div class="lang-row"><span>.' + esc(ext) + '</span><span class="bar"><i style="width:' +
    Math.max(2, (n / max) * 100) + '%"></i></span><span class="n">' + fmt(n) + "</span></div>").join("") + "</div>";
}
function drawMonthly(canvas, monthly, label) {
  const ctx = canvas.getContext("2d"), W = canvas.width, H = canvas.height;
  ctx.fillStyle = "#0c0a08"; ctx.fillRect(0, 0, W, H);
  const data = monthly || [];
  if (!data.length) {
    ctx.fillStyle = "#9a8f7a"; ctx.font = "italic 18px Georgia,serif";
    ctx.fillText("Sem série mensal para desenhar.", 30, H / 2); return;
  }
  const max = Math.max.apply(null, data.map((m) => m.commits || 0).concat([1]));
  const padL = 46, padB = 34, padT = 26, bw = (W - padL - 16) / data.length;
  ctx.strokeStyle = "rgba(242,234,217,.16)"; ctx.fillStyle = "#9a8f7a";
  ctx.font = "11px ui-monospace,monospace";
  [0, .5, 1].forEach((f) => {
    const y = padT + (H - padT - padB) * (1 - f);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(W - 10, y); ctx.stroke();
    ctx.fillText(String(Math.round(max * f)), 8, y + 4);
  });
  data.forEach((m, i) => {
    const h = ((m.commits || 0) / max) * (H - padT - padB);
    ctx.fillStyle = i % 2 ? "#2fbfa5" : "#ff7a1a";
    ctx.fillRect(padL + i * bw + 1, H - padB - h, Math.max(1, bw - 2), h);
    if (data.length <= 24 || i % Math.ceil(data.length / 12) === 0) {
      ctx.fillStyle = "#9a8f7a";
      ctx.save(); ctx.translate(padL + i * bw + 4, H - padB + 8); ctx.rotate(.5);
      ctx.fillText(String(m.month || ""), 0, 8); ctx.restore();
    }
  });
  ctx.fillStyle = "rgba(242,234,217,.8)"; ctx.font = "italic 15px Georgia,serif";
  ctx.fillText(label || "commits por mês", padL, 18);
}
pageLoaders.overview = async () => {
  const body = $("#overviewBody");
  if (!requireProject(body)) { $("#overviewSub").textContent = "Selecione um projeto para ler o seu terreno."; return; }
  body.innerHTML = '<p class="empty">Lendo o terreno…</p>';
  try {
    if (!state.stats) await loadProjectDetail();
    const p = currentProject() || {}, s = state.stats || {};
    $("#overviewSub").innerHTML = "<strong>" + esc(p.name || "") + "</strong>" +
      (p.url ? " · " + esc(p.url) : "") + (p.branch ? " · branch " + esc(p.branch) : "");
    const stat = (v, l, c) => '<div class="stat"><b class="' + (c || "") + '">' + v + "</b><span>" + l + "</span></div>";
    body.innerHTML =
      '<div class="stat-strip">' +
      stat(fmt(s.commits != null ? s.commits : p.commits), "commits", "solar") +
      stat(fmt(s.authors != null ? s.authors : p.authors), "autores") +
      stat(fmt(s.files != null ? s.files : p.files), "arquivos", "teal") +
      stat(fmt(s.merges), "merges") +
      stat(fmt(s.period_days) + " d", "de história") +
      stat('<span class="add">+' + fmt(s.additions != null ? s.additions : p.additions) + '</span>', "linhas adicionadas") +
      stat('<span class="del">−' + fmt(s.deletions != null ? s.deletions : p.deletions) + '</span>', "linhas removidas") +
      "</div>" +
      '<p class="lede">De <strong>' + fmtDate(p.first_date) + "</strong> a <strong>" + fmtDate(p.last_date) +
      "</strong> — " + fmt(s.period_days) + " dias de trabalho registrado.</p>" +
      '<div class="columns"><section><div class="section-head"><h2>Linguagens</h2></div>' + langBars(s.languages) + "</section>" +
      '<section><div class="section-head"><h2>Marcos em destaque</h2><button class="btn btn-text" data-nav="milestones" type="button">Todos →</button></div>' +
      ((state.milestones || []).slice(0, 5).map((m) =>
        '<div class="export-row"><div><strong>' + esc(m.message || "(sem mensagem)") + '</strong>' +
        '<div class="meta">' + esc(m.level || "") + " · " + fmtDate(m.date) + " · " + esc(m.author || "") + "</div></div>" +
        '<span class="ms-score">' + fmt(m.score) + "</span></div>").join("") ||
        '<p class="empty">Nenhum marco detectado ainda.</p>') + "</section></div>" +
      '<figure class="chart-frame"><canvas id="overviewChart" width="1200" height="320" aria-label="Commits por mês"></canvas>' +
      '<figcaption><span class="fig-no">FIG. 03</span> O ritmo do projeto, mês a mês.</figcaption></figure>' +
      '<div class="quick-actions"><button class="btn btn-solar" data-nav="replay" type="button">▶ Assistir ao replay</button>' +
      '<button class="btn btn-ghost" data-nav="architecture" type="button">Ver arquitetura</button>' +
      '<button class="btn btn-ghost" data-nav="export" type="button">Exportar filme</button></div>';
    drawMonthly($("#overviewChart"), s.monthly, "commits por mês — " + (p.name || ""));
  } catch (e) {
    body.innerHTML = '<p class="empty">Erro ao carregar: ' + esc(e.message) + "</p>";
  }
};

/* ================= trilha sonora procedural ================= */
const sound = (() => {
  const SCALES = {
    documentary: { base: 196.00, notes: [0, 2, 4, 7, 9, 12, 14, 16], type: "sine",     decay: 1.6, pad: [0, 7, 12] },
    futuristic:  { base: 220.00, notes: [0, 3, 5, 7, 10, 12, 15, 17], type: "triangle", decay: 1.1, pad: [0, 10, 12] },
    dramatic:    { base: 130.81, notes: [0, 1, 5, 7, 8, 12, 13, 17], type: "sawtooth", decay: 2.2, pad: [0, 7, 8] },
    minimal:     { base: 261.63, notes: [0, 4, 7, 12], type: "sine", decay: 2.6, pad: [0, 12] },
    epic:        { base: 146.83, notes: [0, 2, 3, 7, 9, 12, 14, 15], type: "triangle", decay: 2.4, pad: [0, 7, 12, 15] },
  };
  let ctx = null, master = null, padNodes = [], muted = false, volume = 0.55, step = 0;
  function ensure() {
    if (ctx) { if (ctx.state === "suspended") ctx.resume(); return true; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : volume * 0.5;
    const comp = ctx.createDynamicsCompressor();
    master.connect(comp); comp.connect(ctx.destination);
    return true;
  }
  function stopPad() { padNodes.forEach((n) => { try { n.stop(); } catch (e) {} }); padNodes = []; }
  function startPad(atmo) {
    if (!ctx) return;
    stopPad();
    const s = SCALES[atmo] || SCALES.documentary;
    s.pad.forEach((semi) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
      o.type = "sine"; o.frequency.value = s.base / 2 * Math.pow(2, semi / 12);
      f.type = "lowpass"; f.frequency.value = 420;
      g.gain.value = 0.035;
      o.connect(f); f.connect(g); g.connect(master); o.start();
      padNodes.push(o);
    });
  }
  return {
    start(atmo) { if (ensure()) startPad(atmo); },
    stop() { stopPad(); },
    setVolume(v) { volume = v; if (master) master.gain.value = muted ? 0 : volume * 0.5; },
    setMuted(m) { muted = m; if (master) master.gain.value = muted ? 0 : volume * 0.5; },
    /* nota sincronizada a um commit; intensity 0..1 (tamanho/marco) */
    note(atmo, intensity, isMilestone) {
      if (!ctx || muted) return;
      const s = SCALES[atmo] || SCALES.documentary;
      step++;
      const idx = Math.abs(step * 3 + Math.round(intensity * 5)) % s.notes.length;
      const semi = s.notes[idx] - (isMilestone ? 12 : 0);
      const freq = s.base * Math.pow(2, semi / 12);
      const t = ctx.currentTime;
      const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
      o.type = s.type; o.frequency.setValueAtTime(freq, t);
      f.type = "lowpass"; f.frequency.value = 900 + intensity * 2200;
      const peak = 0.05 + intensity * 0.16 + (isMilestone ? 0.08 : 0);
      const dur = s.decay * (0.7 + intensity * 0.8);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(peak, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(f); f.connect(g); g.connect(master);
      o.start(t); o.stop(t + dur + 0.05);
      if (isMilestone) { /* quinta grave de sino */
        const o2 = ctx.createOscillator(), g2 = ctx.createGain();
        o2.type = "sine"; o2.frequency.value = freq * 1.5;
        g2.gain.setValueAtTime(peak * 0.7, t);
        g2.gain.exponentialRampToValueAtTime(0.0001, t + dur * 1.4);
        o2.connect(g2); g2.connect(master); o2.start(t); o2.stop(t + dur * 1.4 + 0.05);
      }
    },
  };
})();

/* ================= replay cinematográfico ================= */
const replay = (() => {
  const canvas = $("#replayCanvas"), ctx = canvas.getContext("2d");
  const W = 1280, H = 720;
  let commits = [], milestoneIdx = new Set();
  let index = -1;                 /* commit aplicado (cumulativo) */
  let files = new Map();          /* path -> nó vivo */
  let ghosts = [];                /* nós em fade de remoção */
  let particles = [];
  let playing = false, timer = null, raf = null, lastFrame = 0;
  let view = { x: 0, y: 0, k: 1 };
  let loadedFor = null;

  const dirCenterCache = new Map();
  function dirCenter(dir) {
    if (!dirCenterCache.has(dir)) {
      const a = hashStr("dir:" + dir) * Math.PI * 2;
      const r = 90 + hashStr("dirr:" + dir) * 330;
      dirCenterCache.set(dir, { x: W / 2 + Math.cos(a) * r * 1.45, y: H / 2 + Math.sin(a) * r * 0.78 });
    }
    return dirCenterCache.get(dir);
  }
  function nodePos(path) {
    const c = dirCenter(dirOf(path));
    const a = hashStr("node:" + path) * Math.PI * 2;
    const r = 16 + hashStr("noder:" + path) * 92;
    return { x: c.x + Math.cos(a) * r, y: c.y + Math.sin(a) * r * 0.74, cx: c.x, cy: c.y };
  }
  function makeNode(path, size) {
    const p = nodePos(path);
    return { path, dir: dirOf(path), ext: extOf(path), x: p.x, y: p.y, cx: p.cx, cy: p.cy,
             size: size || 1, born: performance.now(), flash: 1, kind: "birth" };
  }
  function spawnParticles(x, y, n, color) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, v = 0.4 + Math.random() * 2.2;
      particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 0.4, life: 1, color });
    }
    if (particles.length > 900) particles.splice(0, particles.length - 900);
  }

  /* aplica um commit ao estado cumulativo; animate=false p/ scrub silencioso */
  function applyCommit(c, animate) {
    (c.files || []).forEach((f) => {
      const st = String(f.status || "M").toUpperCase();
      if (st === "D") {
        const old = files.get(f.path);
        if (old && animate) { old.kind = "death"; old.flash = 1; ghosts.push(old); }
        files.delete(f.path);
      } else if (st === "R" && f.old_path) {
        const old = files.get(f.old_path);
        files.delete(f.old_path);
        const node = makeNode(f.path, (old ? old.size : 1) + (f.additions || 0));
        node.kind = "mod"; files.set(f.path, node);
        if (animate) spawnParticles(node.x, node.y, 5, "#ffb066");
      } else if (!files.has(f.path)) {
        const node = makeNode(f.path, 1 + (f.additions || 0));
        files.set(f.path, node);
        if (animate) spawnParticles(node.x, node.y, clamp(4 + (f.additions || 0) / 8, 4, 26), "#ff7a1a");
      } else {
        const node = files.get(f.path);
        node.size = Math.max(1, node.size + (f.additions || 0) - (f.deletions || 0));
        node.flash = 1; node.kind = "mod";
        if (animate) spawnParticles(node.x, node.y, clamp(2 + ((f.additions || 0) + (f.deletions || 0)) / 14, 2, 16), "#2fbfa5");
      }
    });
  }
  function rebuildTo(target, animateLast) {
    if (target < index) { files = new Map(); ghosts = []; index = -1; }
    while (index < target) {
      index++;
      applyCommit(commits[index], animateLast && index === target);
    }
    if (target < 0) { files = new Map(); index = -1; }
  }
  function intensityOf(c) {
    const churn = (c.additions || 0) + (c.deletions || 0) + (c.files || []).length * 12;
    return clamp(Math.log10(churn + 1) / 3.4, 0.06, 1);
  }

  function render(now) {
    if (state.page !== "replay") { raf = requestAnimationFrame(render); return; }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = "#0b0908"; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = "rgba(242,234,217,.045)"; ctx.lineWidth = 1;
    for (let x = 0; x < W; x += 64) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke(); }
    for (let y = 0; y < H; y += 64) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    /* anéis de observatório */
    ctx.strokeStyle = "rgba(255,122,26,.10)";
    [150, 260, 380].forEach((r) => { ctx.beginPath(); ctx.ellipse(W / 2, H / 2, r * 1.45, r * 0.82, 0, 0, 7); ctx.stroke(); });
    ctx.translate(view.x, view.y); ctx.scale(view.k, view.k);
    const dt = Math.min(50, now - (lastFrame || now)); lastFrame = now;

    const dirsSeen = new Map();
    files.forEach((n) => dirsSeen.set(n.dir, (dirsSeen.get(n.dir) || 0) + 1));
    /* conexões diretório -> arquivo */
    files.forEach((n) => {
      ctx.strokeStyle = n.flash > 0.05
        ? (n.kind === "birth" ? "rgba(255,122,26," + (0.25 + n.flash * 0.6) + ")" : "rgba(47,191,165," + (0.2 + n.flash * 0.55) + ")")
        : "rgba(154,143,122,.20)";
      ctx.lineWidth = n.flash > 0.05 ? 1.4 : 0.7;
      ctx.beginPath(); ctx.moveTo(n.cx, n.cy); ctx.lineTo(n.x, n.y); ctx.stroke();
    });
    /* centros de diretório + rótulos */
    dirsSeen.forEach((count, dir) => {
      const c = dirCenter(dir);
      ctx.fillStyle = "#ffb066";
      ctx.beginPath(); ctx.arc(c.x, c.y, 3.2, 0, 7); ctx.fill();
      ctx.strokeStyle = "rgba(255,176,102,.35)";
      ctx.beginPath(); ctx.arc(c.x, c.y, 9 + Math.min(26, count), 0, 7); ctx.stroke();
      ctx.fillStyle = "rgba(255,176,102,.88)";
      ctx.font = "11px ui-monospace,monospace";
      ctx.fillText(dir + " (" + count + ")", c.x + 14, c.y - 10);
    });
    /* fantasmas (remoção em fade) */
    ghosts = ghosts.filter((g) => g.flash > 0);
    ghosts.forEach((g) => {
      g.flash = Math.max(0, g.flash - dt / 900);
      ctx.fillStyle = "rgba(229,83,61," + g.flash * 0.9 + ")";
      ctx.beginPath(); ctx.arc(g.x, g.y, 3 + (1 - g.flash) * 5, 0, 7); ctx.fill();
      ctx.strokeStyle = "rgba(229,83,61," + g.flash * 0.5 + ")";
      ctx.beginPath(); ctx.arc(g.x, g.y, 6 + (1 - g.flash) * 30, 0, 7); ctx.stroke();
    });
    /* nós vivos */
    files.forEach((n) => {
      const age = clamp((now - n.born) / 600, 0, 1);
      const ease = 1 - Math.pow(1 - age, 3);
      const r = (2 + Math.min(7, Math.sqrt(n.size) / 3.2)) * (0.3 + 0.7 * ease) * (1 + n.flash * 0.9);
      if (n.flash > 0.03) {
        ctx.strokeStyle = n.kind === "birth"
          ? "rgba(255,122,26," + n.flash * 0.85 + ")" : "rgba(47,191,165," + n.flash * 0.8 + ")";
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(n.x, n.y, r + (1 - n.flash) * 30, 0, 7); ctx.stroke();
        n.flash = Math.max(0, n.flash - dt / 1100);
      }
      ctx.fillStyle = n.flash > 0.4 ? (n.kind === "birth" ? "#ff7a1a" : "#2fbfa5") : "#f2ead9";
      ctx.beginPath(); ctx.arc(n.x, n.y, Math.max(1.4, r), 0, 7); ctx.fill();
    });
    /* partículas */
    particles = particles.filter((p) => p.life > 0);
    particles.forEach((p) => {
      p.x += p.vx; p.y += p.vy; p.vy += 0.012; p.life -= dt / 950;
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color; ctx.fillRect(p.x, p.y, 2.2, 2.2);
    });
    ctx.globalAlpha = 1;
    if (!commits.length) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#9a8f7a"; ctx.font = "italic 22px Georgia,serif"; ctx.textAlign = "center";
      ctx.fillText("O céu está vazio — conecte um repositório para começar a projeção.", W / 2, H / 2);
      ctx.textAlign = "left";
    }
    raf = requestAnimationFrame(render);
  }
  function ensureLoop() { if (!raf) raf = requestAnimationFrame(render); }

  function updateHud() {
    const c = commits[index];
    const p = currentProject() || {};
    $("#hudProject").textContent = p.name || "—";
    $("#hudDate").textContent = c ? fmtDate(c.date) : "antes do primeiro commit";
    $("#hudCounter").textContent = (index + 1) + " / " + commits.length;
    $("#hudFiles").textContent = fmt(files.size) + " arquivos vivos";
    $("#timeline").value = Math.max(0, index);
    if (!c) {
      $("#commitMessage").textContent = commits.length ? "Antes do primeiro commit, o vazio." : "—";
      $("#commitMeta").textContent = "—"; $("#commitDiff").textContent = "—";
      $("#commitFiles").innerHTML = ""; return;
    }
    $("#commitKicker").textContent = milestoneIdx.has(index) ? "◆ Marco detectado" : "Commit atual";
    $("#commitMessage").textContent = c.message || "(sem mensagem)";
    $("#commitMeta").textContent = (c.short || (c.hash || "").slice(0, 7)) + " · " + (c.author || "?") +
      (c.email ? " <" + c.email + ">" : "") + " · " + fmtDateTime(c.date) + (c.is_merge ? " · merge" : "");
    $("#commitDiff").innerHTML = '<span class="add">+' + fmt(c.additions) + '</span> <span class="del">−' +
      fmt(c.deletions) + "</span> · " + fmt((c.files || []).length) + " arquivos tocados";
    $("#commitFiles").innerHTML = (c.files || []).slice(0, 60).map((f) => {
      const st = String(f.status || "M").toUpperCase().slice(0, 1);
      return '<li><span class="st st-' + esc(st) + '">' + esc(st) + "</span><span>" +
        esc(f.old_path ? f.old_path + " → " + f.path : f.path) +
        ' <span class="add">+' + fmt(f.additions) + '</span> <span class="del">−' + fmt(f.deletions) + "</span></span></li>";
    }).join("");
    const jump = $("#commitJump");
    if (jump.value !== String(index)) jump.value = String(index);
  }

  function goTo(target, animate, withSound) {
    if (!commits.length) return;
    target = clamp(target, 0, commits.length - 1);
    rebuildTo(target, animate);
    updateHud();
    if (withSound && commits[target]) {
      sound.note($("#atmosphereSelect").value, intensityOf(commits[target]), milestoneIdx.has(target));
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (!playing) return;
    const speed = Number($("#speedSelect").value) || 1;
    timer = setTimeout(() => {
      if (index >= commits.length - 1) { pause(); return; }
      goTo(index + 1, true, true);
      schedule();
    }, 950 / speed);
  }
  function play() {
    if (!commits.length) { toast("Nenhum commit para projetar. Conecte um projeto primeiro.", true); return; }
    if (index >= commits.length - 1) goTo(0, false, false);
    playing = true;
    $("#btnPlay").textContent = "❚❚";
    sound.start($("#atmosphereSelect").value);
    schedule();
  }
  function pause() {
    playing = false; clearTimeout(timer);
    $("#btnPlay").textContent = "▶";
    sound.stop();
  }

  async function load() {
    ensureLoop();
    const empty = $("#replayEmpty"), stage = $("#replayStage");
    if (!state.projectId) { empty.hidden = false; stage.hidden = true; commits = []; updateHud(); return; }
    empty.hidden = true; stage.hidden = false;
    if (loadedFor === state.projectId && commits.length) { updateHud(); return; }
    $("#commitMessage").textContent = "Carregando commits…";
    try {
      const [cdata, mdata] = await Promise.all([
        apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/commits"),
        apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/milestones").catch(() => ({ milestones: state.milestones })),
      ]);
      commits = cdata.commits || [];
      state.commits = commits;
      state.milestones = mdata.milestones || [];
      milestoneIdx = new Set(state.milestones.map((m) => m.index));
      loadedFor = state.projectId;
      files = new Map(); ghosts = []; particles = []; index = -1;
      const tl = $("#timeline");
      tl.max = Math.max(0, commits.length - 1); tl.value = 0;
      $("#tlStart").textContent = commits.length ? fmtDate(commits[0].date) : "—";
      $("#tlEnd").textContent = commits.length ? fmtDate(commits[commits.length - 1].date) : "—";
      renderMilestoneTrack(); renderJumpOptions("");
      if (commits.length) goTo(0, true, false); else updateHud();
    } catch (e) {
      $("#commitMessage").textContent = "Erro ao carregar commits: " + e.message;
      toast(e.message, true);
    }
  }
  function renderMilestoneTrack() {
    const track = $("#milestoneTrack");
    if (commits.length < 2) { track.innerHTML = ""; return; }
    track.innerHTML = state.milestones.map((m) =>
      '<i data-ms="' + m.index + '" class="' + (m.level === "Major" || m.level === "Architectural" ? "major" : "") +
      '" style="left:' + (m.index / (commits.length - 1)) * 100 + '%" title="' +
      esc(m.level + " · " + (m.message || "")) + '"></i>').join("");
    $$("i", track).forEach((el) => el.addEventListener("click", () => { pause(); goTo(Number(el.dataset.ms), true, true); }));
  }
  function renderJumpOptions(filter) {
    const q = String(filter || "").toLowerCase();
    const opts = [];
    commits.forEach((c, i) => {
      const label = i + " · " + String(c.date || "").slice(0, 10) + " · " + (c.short || "") + " · " +
        (c.author || "") + " · " + String(c.message || "").slice(0, 64);
      if (!q || label.toLowerCase().includes(q)) opts.push('<option value="' + i + '">' + esc(label) + "</option>");
    });
    $("#commitJump").innerHTML = opts.slice(0, 800).join("") ||
      '<option value="">Nenhum commit corresponde à busca</option>';
    $("#commitJump").value = String(Math.max(0, index));
  }

  /* controles */
  $("#btnPlay").addEventListener("click", () => (playing ? pause() : play()));
  $("#btnNext").addEventListener("click", () => { pause(); goTo(index + 1, true, true); });
  $("#btnPrev").addEventListener("click", () => { pause(); goTo(index - 1, true, false); });
  $("#btnRestart").addEventListener("click", () => { pause(); goTo(0, true, false); });
  $("#speedSelect").addEventListener("change", schedule);
  $("#timeline").addEventListener("input", (ev) => { pause(); goTo(Number(ev.target.value), true, false); });
  $("#commitJump").addEventListener("change", (ev) => { pause(); goTo(Number(ev.target.value), true, true); });
  $("#commitSearch").addEventListener("input", (ev) => renderJumpOptions(ev.target.value));
  $("#atmosphereSelect").addEventListener("change", (ev) => { if (playing) sound.start(ev.target.value); });
  $("#volumeRange").addEventListener("input", (ev) => sound.setVolume(Number(ev.target.value) / 100));
  $("#muteBtn").addEventListener("click", (ev) => {
    const m = ev.currentTarget.getAttribute("aria-pressed") !== "true";
    ev.currentTarget.setAttribute("aria-pressed", String(m));
    ev.currentTarget.textContent = m ? "Reativar som" : "Silenciar";
    sound.setMuted(m);
  });
  const zoomBy = (f, cx, cy) => {
    const k2 = clamp(view.k * f, 0.35, 4);
    const px = cx == null ? W / 2 : cx, py = cy == null ? H / 2 : cy;
    view.x = px - (px - view.x) * (k2 / view.k);
    view.y = py - (py - view.y) * (k2 / view.k);
    view.k = k2;
  };
  $("#btnZoomIn").addEventListener("click", () => zoomBy(1.25));
  $("#btnZoomOut").addEventListener("click", () => zoomBy(0.8));
  $("#btnZoomReset").addEventListener("click", () => { view = { x: 0, y: 0, k: 1 }; });
  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const r = canvas.getBoundingClientRect();
    zoomBy(ev.deltaY < 0 ? 1.12 : 0.89,
      (ev.clientX - r.left) * (W / r.width), (ev.clientY - r.top) * (H / r.height));
  }, { passive: false });
  let drag = null;
  canvas.addEventListener("pointerdown", (ev) => {
    drag = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y };
    canvas.setPointerCapture(ev.pointerId);
  });
  canvas.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const r = canvas.getBoundingClientRect();
    view.x = drag.vx + (ev.clientX - drag.x) * (W / r.width);
    view.y = drag.vy + (ev.clientY - drag.y) * (H / r.height);
  });
  ["pointerup", "pointercancel"].forEach((t) => canvas.addEventListener(t, () => { drag = null; }));
  document.addEventListener("keydown", (ev) => {
    if (state.page !== "replay") return;
    if (/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
    if (ev.code === "Space") { ev.preventDefault(); playing ? pause() : play(); }
    if (ev.key === "ArrowRight") { pause(); goTo(index + 1, true, true); }
    if (ev.key === "ArrowLeft") { pause(); goTo(index - 1, true, false); }
  });

  return {
    load, play, pause, goTo,
    get index() { return index; },
    get commits() { return commits; },
    get playing() { return playing; },
    canvas,
    reset() { pause(); commits = []; loadedFor = null; files = new Map(); ghosts = []; particles = []; index = -1; milestoneIdx = new Set(); },
  };
})();
pageLoaders.replay = () => replay.load();

/* ================= arquitetura ================= */
function renderTree(node, depth) {
  if (!node) return "";
  const kids = node.children || [];
  const label = kids.length
    ? '<span class="dir">' + esc(node.name) + "/</span>"
    : '<span class="file">' + esc(node.name) + "</span>";
  if (!kids.length) return "<li>" + label + "</li>";
  return "<li>" + (depth ? label : '<span class="dir">' + esc(node.name || "raiz") + "/</span>") +
    "<ul>" + kids.map((k) => renderTree(k, depth + 1)).join("") + "</ul></li>";
}
async function loadArchitecture() {
  const body = $("#archBody"), status = $("#archStatus");
  if (!requireProject(body)) return;
  const idx = Math.max(0, Number($("#archIndex").value) || 0);
  status.textContent = "Lendo a planta no commit " + idx + "…";
  try {
    const [d, st] = await Promise.all([
      apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/architecture?index=" + idx),
      apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/state?index=" + idx).catch(() => null),
    ]);
    status.textContent = "Arquitetura no índice " + (d.index != null ? d.index : idx) + ".";
    const deps = d.dependencies || [], imports = d.imports || [], modules = d.modules || [];
    const stateFiles = (st && st.files) || [];
    const stateDirs = (st && st.dirs) || [];
    body.innerHTML =
      (st ? '<div class="stat-strip"><div class="stat"><b class="solar">' + fmt(stateFiles.length) + '</b><span>arquivos vivos</span></div>' +
        '<div class="stat"><b>' + fmt(stateDirs.length) + '</b><span>diretórios</span></div>' +
        '<div class="stat"><b class="teal">' + fmtBytes(stateFiles.reduce((a, f) => a + (Number(f.size) || 0), 0)) + '</b><span>tamanho total</span></div>' +
        '<div class="stat"><b>' + esc((st.commit && (st.commit.short || String(st.commit.hash || "").slice(0, 7))) || "—") + '</b><span>commit do estado</span></div></div>' : "") +
      '<div class="columns"><section class="panel"><h2>Árvore de diretórios</h2><div class="tree"><ul>' +
      renderTree(d.tree, 0) + "</ul></div></section>" +
      '<section class="panel"><h2>Linguagens neste instante</h2>' + langBars(d.languages) +
      "<h2>Módulos</h2>" + (modules.length
        ? '<div class="table-wrap"><table><thead><tr><th>Módulo</th><th class="num">Arquivos</th><th class="num">Linhas</th></tr></thead><tbody>' +
          modules.map((m) => "<tr><td>" + esc(m.name) + '</td><td class="num">' + fmt(m.files) + '</td><td class="num">' + fmt(m.lines) + "</td></tr>").join("") +
          "</tbody></table></div>"
        : '<p class="empty">Sem módulos detectados.</p>') + "</section></div>" +
      '<div class="columns"><section class="panel"><h2>Dependências (' + deps.length + ')</h2>' +
      (deps.length ? '<div class="chips">' + deps.map((x) =>
        '<span class="chip"><b>' + esc(x.name) + "</b>" + (x.source ? " · " + esc(x.source) : "") + "</span>").join("") + "</div>"
        : '<p class="empty">Nenhuma dependência declarada encontrada.</p>') + "</section>" +
      '<section class="panel"><h2>Imports internos (' + imports.length + ')</h2>' +
      (imports.length ? '<div class="import-list">' + imports.slice(0, 200).map((x) =>
        "<div>" + esc(x.from) + ' <span class="arrow">→</span> ' + esc(x.to) + "</div>").join("") + "</div>"
        : '<p class="empty">Nenhum import interno detectado.</p>') + "</section></div>";
  } catch (e) {
    status.textContent = "";
    body.innerHTML = '<p class="empty">Erro: ' + esc(e.message) + "</p>";
  }
}
$("#archLoadBtn").addEventListener("click", loadArchitecture);
$("#archUseReplayBtn").addEventListener("click", async () => {
  await replay.load();
  $("#archIndex").value = Math.max(0, replay.index);
  loadArchitecture();
});
pageLoaders.architecture = () => {
  if (!state.projectId) { requireProject($("#archBody")); return; }
  if (replay.commits.length) {
    $("#archIndex").value = Math.max(0, replay.index);
    $("#compareB").value = Math.max(0, replay.commits.length - 1);
  }
  loadArchitecture();
};

$("#compareBtn").addEventListener("click", async () => {
  const body = $("#compareBody");
  if (!requireProject(body)) return;
  const a = Math.max(0, Number($("#compareA").value) || 0);
  const b = Math.max(0, Number($("#compareB").value) || 0);
  body.innerHTML = '<p class="empty">Comparando os instantes ' + a + " e " + b + "…</p>";
  try {
    const d = await apiGet("/api/projects/" + encodeURIComponent(state.projectId) +
      "/compare?a=" + a + "&b=" + b);
    const side = (s, label) => "<strong>" + label + "</strong> · índice " + esc(s && s.index) + " · " +
      fmtDate(s && s.date) + " · " + fmt(s && s.files) + " arquivos";
    const list = (title, items, render) =>
      "<div><h3>" + title + " (" + (items || []).length + ")</h3><ul>" +
      ((items || []).slice(0, 120).map(render).join("") || "<li>—</li>") + "</ul></div>";
    const delta = (obj, title) => {
      const rows = Object.entries(obj || {}).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]));
      return "<h3>" + title + '</h3><div class="chips">' + (rows.length ? rows.map(([k, v]) =>
        '<span class="chip">' + esc(k) + ' <b class="' + (v >= 0 ? "add" : "del") + '">' +
        (v >= 0 ? "+" : "−") + fmt(Math.abs(v)) + "</b></span>").join("") : '<span class="chip">sem mudança</span>') + "</div>";
    };
    body.innerHTML =
      '<p class="lede">' + side(d.a, "Antes") + "<br>" + side(d.b, "Depois") + "</p>" +
      '<div class="compare-cols">' +
      list("Arquivos que nasceram", d.added, (p) => '<li><span class="st st-A">A</span> ' + esc(p) + "</li>") +
      list("Arquivos que partiram", d.removed, (p) => '<li><span class="st st-D">D</span> ' + esc(p) + "</li>") +
      list("Arquivos que cresceram", d.grown, (g) => "<li>" + esc(g.path) + " · " + fmt(g.from) + " → " + fmt(g.to) + "</li>") +
      "</div>" + delta(d.languages_delta, "Variação por linguagem") + delta(d.authors_delta, "Variação por autor");
  } catch (e) {
    body.innerHTML = '<p class="empty">Erro: ' + esc(e.message) + "</p>";
  }
});

/* ================= desenvolvedores ================= */
async function loadDevelopers() {
  const body = $("#devBody");
  if (!requireProject(body)) return;
  body.innerHTML = '<p class="empty">Contando as mãos…</p>';
  try {
    const merges = $("#devMerges").checked ? 1 : 0;
    const d = await apiGet("/api/projects/" + encodeURIComponent(state.projectId) +
      "/developers?include_merges=" + merges);
    const devs = (d.developers || []).slice().sort((a, b) => (b.commits || 0) - (a.commits || 0));
    const monthlyMap = new Map();
    devs.forEach((dev) => (dev.monthly || []).forEach((m) =>
      monthlyMap.set(m.month, (monthlyMap.get(m.month) || 0) + (m.commits || 0))));
    const monthly = Array.from(monthlyMap.entries()).sort().map(([month, commits]) => ({ month, commits }));
    drawMonthly($("#devChart"), monthly, "commits por mês — todos os autores");
    if (!devs.length) { body.innerHTML = '<p class="empty">Nenhum desenvolvedor encontrado.</p>'; return; }
    body.innerHTML =
      '<p class="hint-block">' + fmt(devs.length) + " desenvolvedores · " + fmt(d.merges) +
      " merges no histórico" + (merges ? " (incluídos nas estatísticas)" : " (excluídos das estatísticas)") + ".</p>" +
      '<div class="table-wrap"><table><thead><tr><th>Desenvolvedor</th><th class="num">Commits</th><th class="num">%</th>' +
      '<th class="num">Adições</th><th class="num">Remoções</th><th class="num">Arquivos</th><th>Primeiro</th><th>Último</th></tr></thead><tbody>' +
      devs.map((dev) => "<tr><td><strong>" + esc(dev.name || "?") + "</strong>" +
        (dev.email ? '<div class="meta" style="font-family:var(--mono);font-size:.74rem;color:var(--muted)">' + esc(dev.email) + "</div>" : "") +
        '</td><td class="num">' + fmt(dev.commits) + '</td><td class="num">' +
        (dev.percent != null ? Number(dev.percent).toFixed(1).replace(".", ",") + "%" : "—") +
        '</td><td class="num add">+' + fmt(dev.additions) + '</td><td class="num del">−' + fmt(dev.deletions) +
        '</td><td class="num">' + fmt(dev.files) + "</td><td>" + fmtDate(dev.first) + "</td><td>" + fmtDate(dev.last) +
        "</td></tr>").join("") + "</tbody></table></div>";
  } catch (e) {
    body.innerHTML = '<p class="empty">Erro: ' + esc(e.message) + "</p>";
  }
}
$("#devFilterForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const out = $("#devFilterResult");
  if (!state.projectId) { toast("Selecione um projeto primeiro.", true); return; }
  const q = new URLSearchParams();
  if ($("#devAuthor").value.trim()) q.set("author", $("#devAuthor").value.trim());
  if ($("#devSince").value) q.set("since", $("#devSince").value);
  if ($("#devUntil").value) q.set("until", $("#devUntil").value);
  if ($("#devType").value) q.set("type", $("#devType").value);
  out.textContent = "Filtrando commits…";
  try {
    const d = await apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/commits?" + q.toString());
    const cs = d.commits || [];
    const add = cs.reduce((a, c) => a + (c.additions || 0), 0);
    const del = cs.reduce((a, c) => a + (c.deletions || 0), 0);
    out.innerHTML = "<strong>" + fmt(cs.length) + " commits</strong> correspondem ao filtro · " +
      '<span class="add">+' + fmt(add) + '</span> <span class="del">−' + fmt(del) + "</span>" +
      (cs.length ? " · de " + fmtDate(cs[0].date) + " a " + fmtDate(cs[cs.length - 1].date) : "") + ".";
  } catch (e) { out.textContent = "Erro no filtro: " + e.message; }
  loadDevelopers();
});
$("#devMerges").addEventListener("change", loadDevelopers);
pageLoaders.developers = loadDevelopers;

/* ================= marcos ================= */
const LEVEL_ORDER = { Minor: 1, Structural: 2, Major: 3, Architectural: 4 };
async function loadMilestones() {
  const body = $("#milestonesBody");
  if (!requireProject(body)) return;
  body.innerHTML = '<p class="empty">Procurando pontos de virada…</p>';
  try {
    const d = await apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/milestones");
    state.milestones = d.milestones || [];
    renderMilestones();
  } catch (e) {
    body.innerHTML = '<p class="empty">Erro: ' + esc(e.message) + "</p>";
  }
}
function renderMilestones() {
  const body = $("#milestonesBody");
  const min = LEVEL_ORDER[$("#msLevel").value] || 0;
  const list = state.milestones.filter((m) => (LEVEL_ORDER[m.level] || 0) >= min);
  if (!list.length) {
    body.innerHTML = '<p class="empty">Nenhum marco neste nível. A história também se faz de dias comuns.</p>';
    return;
  }
  body.innerHTML = list.map((m) =>
    '<button type="button" class="milestone" data-ms-index="' + esc(m.index) + '">' +
    '<span class="ms-level ms-level-' + esc(m.level || "Minor") + '">' + esc(m.level || "Minor") + "</span>" +
    "<span><h3>" + esc(m.message || "(sem mensagem)") + "</h3>" +
    (m.explanation ? "<p>" + esc(m.explanation) + "</p>" : "") +
    '<span class="meta">#' + esc(m.index) + " · " + esc(String(m.hash || "").slice(0, 7)) + " · " +
    fmtDate(m.date) + " · " + esc(m.author || "") + " · " + fmt(m.files_changed) + " arquivos · " +
    '<span class="add">+' + fmt(m.additions) + '</span> <span class="del">−' + fmt(m.deletions) + "</span></span></span>" +
    '<span class="ms-score">' + fmt(m.score) + "<small>IMPACTO</small></span></button>"
  ).join("");
  $$("[data-ms-index]", body).forEach((el) => el.addEventListener("click", async () => {
    navigate("replay");
    await replay.load();
    replay.pause();
    replay.goTo(Number(el.dataset.msIndex), true, true);
  }));
}
$("#msLevel").addEventListener("change", renderMilestones);
pageLoaders.milestones = loadMilestones;

/* ================= estúdio de exportação ================= */
$("#exportForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!state.projectId) { toast("Selecione um projeto antes de exportar.", true); return; }
  const body = {
    format: $("#exportFormat").value,
    ratio: $("#exportRatio").value,
    resolution: Number($("#exportResolution").value),
    duration: Number($("#exportDuration").value) || undefined,
    speed: Number($("#exportSpeed").value) || 1,
    show_stats: $("#exportStats").checked,
    intro: $("#exportIntro").checked,
    credits: $("#exportCredits").checked,
    title: $("#exportTitleInput").value.trim() || undefined,
  };
  const wrap = $("#exportJob"), bar = $("#exportBar"), msg = $("#exportJobMessage");
  wrap.hidden = false; bar.style.width = "2%"; msg.textContent = "Enviando à sala de revelação…";
  try {
    const { job_id } = await apiPost("/api/projects/" + encodeURIComponent(state.projectId) + "/export", body);
    const job = await pollJob(job_id, (j) => {
      const pct = clamp(Number(j.progress) || 0, 0, 100);
      bar.style.width = pct + "%";
      $("#exportProgress").setAttribute("aria-valuenow", Math.round(pct));
      msg.textContent = (j.message || "Renderizando…") + " (" + Math.round(pct) + "%)";
    });
    msg.textContent = "Filme revelado" + (job.export_id != null ? " · exportação nº " + job.export_id : "") + ".";
    toast("Exportação concluída.");
    await loadExports();
  } catch (e) {
    msg.textContent = "Falhou: " + e.message;
    toast(e.message, true);
  }
});

/* gravação WebM no navegador */
const browserExport = (() => {
  const CANDIDATES = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
  function supported() {
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) return [];
    return CANDIDATES.filter((m) => { try { return MediaRecorder.isTypeSupported(m); } catch (e) { return false; } });
  }
  function report() {
    const el = $("#browserSupport"), ok = supported();
    if (!window.MediaRecorder) {
      el.innerHTML = '<span class="no">✗ MediaRecorder indisponível</span> neste navegador — use a renderização no servidor.';
    } else if (!HTMLCanvasElement.prototype.captureStream) {
      el.innerHTML = '<span class="no">✗ canvas.captureStream indisponível</span> neste navegador — use a renderização no servidor.';
    } else if (!ok.length) {
      el.innerHTML = '<span class="no">✗ Nenhum mimeType de vídeo suportado</span> (' + CANDIDATES.join(", ") + ").";
    } else {
      el.innerHTML = '<span class="ok">✓ Suportado.</span> mimeTypes reais: ' + ok.map(esc).join(" · ") +
        "<br>Será usado: <strong>" + esc(ok[0]) + "</strong>";
    }
    $("#browserRecordBtn").disabled = !ok.length;
    return ok;
  }
  async function record() {
    const ok = report();
    if (!ok.length) return;
    if (!state.projectId) { toast("Selecione um projeto e abra o replay antes de gravar.", true); return; }
    const status = $("#browserRecordStatus"), btn = $("#browserRecordBtn");
    navigate("replay");
    await replay.load();
    if (!replay.commits.length) { toast("Sem commits para gravar.", true); return; }
    const seconds = clamp(Number($("#browserDuration").value) || 20, 3, 300);
    const stream = replay.canvas.captureStream(30);
    const rec = new MediaRecorder(stream, { mimeType: ok[0], videoBitsPerSecond: 6000000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
    const done = new Promise((resolve) => { rec.onstop = resolve; });
    btn.disabled = true;
    status.textContent = "● Gravando por " + seconds + "s a partir do primeiro commit…";
    replay.pause(); replay.goTo(0, false, false);
    rec.start(250);
    replay.play();
    await new Promise((r) => setTimeout(r, seconds * 1000));
    replay.pause();
    rec.stop();
    await done;
    btn.disabled = false;
    const blob = new Blob(chunks, { type: ok[0].split(";")[0] });
    const ext = ok[0].includes("mp4") ? "mp4" : "webm";
    const url = URL.createObjectURL(blob);
    const name = ((currentProject() || {}).name || "gittimemachine").replace(/[^\w-]+/g, "-") + "-replay." + ext;
    $("#browserDownload").innerHTML =
      '<p><a class="btn btn-solar" href="' + url + '" download="' + esc(name) + '">↓ Baixar ' + esc(name) +
      "</a></p><p class=\"hint-block\">" + fmtBytes(blob.size) + " · " + esc(ok[0]) + "</p>" +
      '<video controls style="width:100%;border:1px solid var(--line)" src="' + url + '"></video>';
    status.textContent = "Gravação concluída.";
    toast("Vídeo do navegador pronto para baixar.");
  }
  $("#browserRecordBtn").addEventListener("click", () =>
    record().catch((e) => { $("#browserRecordStatus").textContent = "Falhou: " + e.message; toast(e.message, true); }));
  return { report };
})();
pageLoaders.export = () => { browserExport.report(); loadExports(); };

/* ================= gerador de README ================= */
let readmeMarkdown = "";
$("#readmeForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const preview = $("#readmePreview"), status = $("#readmeStatus");
  if (!state.projectId) { toast("Selecione um projeto primeiro.", true); return; }
  const q = new URLSearchParams();
  if ($("#readmeTitleInput").value.trim()) q.set("title", $("#readmeTitleInput").value.trim());
  q.set("show_stats", $("#readmeStats").checked ? "1" : "0");
  q.set("show_milestones", $("#readmeMilestones").checked ? "1" : "0");
  preview.textContent = "Escrevendo a crônica…"; status.textContent = "";
  try {
    const d = await apiGet("/api/projects/" + encodeURIComponent(state.projectId) + "/readme?" + q.toString());
    readmeMarkdown = d.markdown || "";
    preview.textContent = readmeMarkdown || "(o servidor devolveu um markdown vazio)";
    $("#readmeCopyBtn").disabled = !readmeMarkdown;
    $("#readmeDownloadBtn").disabled = !readmeMarkdown;
    status.textContent = fmt(readmeMarkdown.length) + " caracteres · " +
      fmt(readmeMarkdown.split("\n").length) + " linhas";
  } catch (e) {
    preview.textContent = "Erro: " + e.message;
    toast(e.message, true);
  }
});
$("#readmeCopyBtn").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(readmeMarkdown);
    toast("Markdown copiado.");
  } catch (e) {
    const ta = document.createElement("textarea");
    ta.value = readmeMarkdown; document.body.appendChild(ta);
    ta.select(); document.execCommand("copy"); ta.remove();
    toast("Markdown copiado.");
  }
});
$("#readmeDownloadBtn").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([readmeMarkdown], { type: "text/markdown;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url; a.download = "README.md"; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});

/* ================= configurações ================= */
async function loadSettings() {
  const specs = $("#instrumentSpecs"), status = $("#settingsStatus");
  try {
    const [s] = await Promise.all([apiGet("/api/settings"), loadHealth()]);
    $("#settingsMaxCommits").value = s.max_commits != null ? s.max_commits : "";
    $("#tokenState").textContent = s.has_token ? "(um token já está salvo; digite para substituir)" : "(nenhum token salvo)";
    const h = state.health || {};
    specs.innerHTML =
      "<dt>Versão</dt><dd>" + esc(h.version || "—") + "</dd>" +
      "<dt>ffmpeg</dt><dd>" + (h.ffmpeg || s.ffmpeg ? "disponível ✓ (exportação MP4/GIF no servidor)" : "não encontrado — exportação no servidor pode falhar") + "</dd>" +
      "<dt>Diretório de dados</dt><dd>" + esc(s.data_dir || "—") + "</dd>" +
      "<dt>Máx. commits</dt><dd>" + (s.max_commits != null ? fmt(s.max_commits) : "sem limite") + "</dd>" +
      "<dt>Token padrão</dt><dd>" + (s.has_token ? "salvo (oculto)" : "nenhum") + "</dd>" +
      "<dt>Projetos</dt><dd>" + fmt(state.projects.length) + "</dd>";
  } catch (e) {
    specs.innerHTML = "<dt>Estado</dt><dd>erro: " + esc(e.message) + "</dd>";
    status.textContent = "";
  }
}
$("#settingsForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const body = {};
  if ($("#settingsToken").value) body.token = $("#settingsToken").value;
  const max = numOrUndef($("#settingsMaxCommits").value);
  if (max !== undefined) body.max_commits = max;
  try {
    await apiPost("/api/settings", body);
    $("#settingsToken").value = "";
    $("#settingsStatus").textContent = "Configurações salvas.";
    toast("Configurações salvas.");
    loadSettings();
  } catch (e) { $("#settingsStatus").textContent = "Erro: " + e.message; toast(e.message, true); }
});
$("#removeTokenBtn").addEventListener("click", async () => {
  try {
    await api("/api/settings/token", { method: "DELETE" });
    $("#settingsToken").value = "";
    $("#settingsStatus").textContent = "Token removido.";
    toast("Token removido.");
    loadSettings();
  } catch (e) { $("#settingsStatus").textContent = "Erro: " + e.message; toast(e.message, true); }
});
pageLoaders.settings = loadSettings;
pageLoaders.home = () => { preview.start(); };
pageLoaders.connect = () => {};

/* ================= inicialização ================= */
(async function init() {
  preview.start();
  await Promise.allSettled([loadHealth(), loadProjects(), loadExports()]);
  if (state.projectId) loadProjectDetail().catch(() => {});
  browserExport.report();
})();
