"""Exportacao real de retrospectivas: quadros renderizados com PIL a
partir dos commits e codificados com ffmpeg (MP4/WebM/GIF)."""
import hashlib
import math
import os
import shutil
import subprocess
import tempfile

from PIL import Image, ImageDraw, ImageFont

BG = (18, 17, 16)
PANEL = (32, 30, 28)
INK = (243, 238, 230)
MUTED = (168, 160, 148)
ORANGE = (232, 100, 28)
TEAL = (64, 168, 150)

SIZES = {"16:9": {720: (1280, 720), 1080: (1920, 1080)},
         "9:16": {720: (720, 1280), 1080: (1080, 1920)},
         "1:1": {720: (720, 720), 1080: (1080, 1080)}}


def ffmpeg_available():
    return shutil.which("ffmpeg") is not None


def _font(size, mono=False):
    names = (["DejaVuSansMono.ttf"] if mono else
             ["DejaVuSerif-Bold.ttf", "DejaVuSans-Bold.ttf"])
    for base in ("/usr/share/fonts/truetype/dejavu/", ""):
        for name in names:
            try:
                return ImageFont.truetype(base + name, size)
            except OSError:
                continue
    return ImageFont.load_default()


def _pos(path, w, h, margin):
    digest = hashlib.md5(path.encode()).digest()
    x = margin + (digest[0] / 255.0) * (w - 2 * margin)
    y = margin + (digest[1] / 255.0) * (h - 2 * margin)
    return x, y


def render_frames(commits, title, width, height, duration=12, fps=12,
                  show_stats=True, intro=True, credits=True,
                  progress=None):
    """Gera quadros PIL; cada quadro corresponde a um ponto real da
    linha do tempo (estado cumulativo dos arquivos)."""
    total = max(24, int(duration * fps))
    intro_frames = int(fps * 1.5) if intro else 0
    credit_frames = int(fps * 1.5) if credits else 0
    body = max(1, total - intro_frames - credit_frames)
    margin = int(min(width, height) * 0.09)
    files = {}
    frames = []
    authors = sorted({c["author"] for c in commits})
    for frame_idx in range(total):
        img = Image.new("RGB", (width, height), BG)
        draw = ImageDraw.Draw(img)
        scale = width / 1280.0
        if frame_idx < intro_frames:
            draw.text((margin, height // 2 - int(90 * scale)),
                      "GitTimeMachine", fill=ORANGE,
                      font=_font(max(20, int(54 * scale))))
            draw.text((margin, height // 2), title, fill=INK,
                      font=_font(max(16, int(40 * scale))))
            if commits:
                draw.text((margin, height // 2 + int(70 * scale)),
                          "%s  ->  %s" % (commits[0]["date"][:10],
                                           commits[-1]["date"][:10]),
                          fill=MUTED, font=_font(max(12, int(24 * scale)), mono=True))
            frames.append(img)
            continue
        if frame_idx >= total - credit_frames and credits:
            draw.text((margin, margin), "Creditos", fill=ORANGE,
                      font=_font(max(18, int(42 * scale))))
            y = margin + int(80 * scale)
            for author in authors:
                draw.text((margin, y), author, fill=INK,
                          font=_font(max(14, int(30 * scale))))
                y += int(48 * scale)
            draw.text((margin, height - margin - int(40 * scale)),
                      "Gerado pelo GitTimeMachine a partir do historico real.",
                      fill=MUTED, font=_font(max(11, int(20 * scale)), mono=True))
            frames.append(img)
            continue
        pos = (frame_idx - intro_frames) / max(1, body - 1)
        upto = min(len(commits) - 1, int(pos * len(commits)))
        files = {}
        for commit in commits[:upto + 1]:
            for f in commit["files"]:
                if f["status"] == "D":
                    files.pop(f["path"], None)
                elif f["status"] == "R" and f["old_path"]:
                    files.pop(f["old_path"], None)
                    files[f["path"]] = commit
                else:
                    files[f["path"]] = commit
        current = commits[upto]
        changed = {f["path"] for f in current["files"]}
        dirs = {}
        for path in files:
            d = os.path.dirname(path) or "."
            dirs.setdefault(d, []).append(path)
        for d, paths in dirs.items():
            pts = [_pos(p, width, height, margin) for p in paths]
            cx = sum(p[0] for p in pts) / len(pts)
            cy = sum(p[1] for p in pts) / len(pts)
            for (x, y) in pts:
                draw.line([cx, cy, x, y], fill=(58, 54, 50), width=1)
            draw.text((cx + 6, cy - 8), d, fill=MUTED,
                      font=_font(max(10, int(16 * scale)), mono=True))
        for path in files:
            x, y = _pos(path, width, height, margin)
            r = max(3, int(7 * scale))
            color = ORANGE if path in changed else TEAL
            if path in changed:
                draw.ellipse([x - r * 2.4, y - r * 2.4, x + r * 2.4, y + r * 2.4],
                             outline=ORANGE, width=2)
            draw.ellipse([x - r, y - r, x + r, y + r], fill=color)
        # barra temporal
        bar_y = height - int(46 * scale)
        draw.line([margin, bar_y, width - margin, bar_y], fill=PANEL, width=4)
        draw.line([margin, bar_y, margin + pos * (width - 2 * margin), bar_y],
                  fill=ORANGE, width=4)
        draw.text((margin, int(28 * scale)), title, fill=INK,
                  font=_font(max(14, int(30 * scale))))
        info = "%s  %s  %s" % (current["date"][:10], current["short"],
                                current["message"][:64])
        draw.text((margin, int(72 * scale)), info, fill=MUTED,
                  font=_font(max(11, int(20 * scale)), mono=True))
        if show_stats:
            stats = "commit %d/%d   arquivos %d   +%d -%d" % (
                upto + 1, len(commits), len(files),
                current["additions"], current["deletions"])
            draw.text((margin, bar_y - int(42 * scale)), stats, fill=INK,
                      font=_font(max(11, int(20 * scale)), mono=True))
        frames.append(img)
        if progress and frame_idx % 12 == 0:
            progress(int(70 * frame_idx / total))
    return frames


def export_video(commits, out_path, fmt="mp4", ratio="16:9", resolution=720,
                 duration=12, title="Repositorio", show_stats=True,
                 intro=True, credits=True, progress=None):
    if not ffmpeg_available():
        raise RuntimeError("ffmpeg nao encontrado neste ambiente; "
                           "use a exportacao WebM do navegador.")
    width, height = SIZES[ratio][int(resolution)]
    fps = 12
    frames = render_frames(commits, title, width, height, duration, fps,
                           show_stats, intro, credits, progress)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="gtm-frames-") as tmp:
        for i, frame in enumerate(frames):
            frame.save(os.path.join(tmp, "f%05d.png" % i))
        if progress:
            progress(80)
        cmd = ["ffmpeg", "-y", "-framerate", str(fps),
               "-i", os.path.join(tmp, "f%05d.png")]
        if fmt == "mp4":
            cmd += ["-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-movflags", "+faststart"]
        elif fmt == "webm":
            cmd += ["-c:v", "libvpx-vp9", "-b:v", "1M", "-pix_fmt", "yuv420p"]
        elif fmt == "gif":
            palette = os.path.join(tmp, "palette.png")
            subprocess.run(cmd + ["-vf", "palettegen", palette],
                           check=True, capture_output=True, timeout=600)
            cmd = ["ffmpeg", "-y", "-framerate", str(fps),
                   "-i", os.path.join(tmp, "f%05d.png"), "-i", palette,
                   "-lavfi", "paletteuse"]
        else:
            raise ValueError("formato nao suportado: %s" % fmt)
        cmd.append(out_path)
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=900)
        if proc.returncode != 0:
            raise RuntimeError("ffmpeg falhou: " + proc.stderr.strip()[-400:])
    if progress:
        progress(100)
    return out_path
