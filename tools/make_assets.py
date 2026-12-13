"""Gera logo.svg, grafico.svg, print.png e demo.gif a partir do
repositorio de demonstracao real (historico deterministico)."""
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "src"))
import demo as demo_mod      # noqa: E402
import exporter              # noqa: E402
import history as hist       # noqa: E402
from PIL import Image, ImageDraw  # noqa: E402

ASSETS = os.path.join(ROOT, "assets")

LOGO = """<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">
<rect width="96" height="96" fill="#121110"/>
<circle cx="48" cy="48" r="34" fill="none" stroke="#f3eee6" stroke-width="3"/>
<circle cx="48" cy="48" r="24" fill="none" stroke="#40a896" stroke-width="2" stroke-dasharray="4 5"/>
<path d="M48 48 L48 26 M48 48 L66 58" stroke="#e8641c" stroke-width="5" stroke-linecap="round"/>
<circle cx="48" cy="48" r="5" fill="#e8641c"/>
<circle cx="48" cy="14" r="4" fill="#f3eee6"/>
<circle cx="82" cy="48" r="3" fill="#40a896"/>
<circle cx="48" cy="82" r="3" fill="#f3eee6"/>
<circle cx="14" cy="48" r="3" fill="#e8641c"/>
</svg>
"""


def grafico(commits, stats):
    monthly = stats["monthly"]
    w, h = 820, 360
    max_c = max((m["commits"] for m in monthly), default=1)
    bars = []
    bw = (w - 120) / max(1, len(monthly))
    for i, m in enumerate(monthly):
        bh = (h - 130) * m["commits"] / max_c
        x = 70 + i * bw
        bars.append(
            '<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="#e8641c"/>'
            '<text x="%.1f" y="%d" fill="#a8a094" font-family="monospace" '
            'font-size="12" text-anchor="middle">%s</text>' % (
                x, h - 70 - bh, max(8, bw - 10), bh, x + bw / 2, h - 45,
                m["month"][5:]))
    milestones = hist.milestones_of(commits)
    dots = []
    for m in milestones:
        x = 70 + (w - 140) * m["index"] / max(1, len(commits) - 1)
        dots.append('<circle cx="%.1f" cy="70" r="5" fill="#40a896">'
                    '<title>%s</title></circle>' % (x, m["message"]))
    return """<svg xmlns="http://www.w3.org/2000/svg" width="820" height="360" viewBox="0 0 820 360">
<rect width="820" height="360" fill="#121110"/>
<text x="70" y="42" fill="#f3eee6" font-family="Georgia, serif" font-size="24">Evolucao do repositorio de demonstracao</text>
<text x="70" y="66" fill="#a8a094" font-family="monospace" font-size="13">%d commits - %d autores - %d arquivos - pontos verde-agua: milestones</text>
%s
<line x1="70" y1="290" x2="750" y2="290" stroke="#3a3632" stroke-width="2"/>
%s
</svg>
""" % (stats["commits"], stats["authors"], stats["files"],
       "\n".join(dots), "\n".join(bars))


def main():
    os.makedirs(ASSETS, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="gtm-assets-") as tmp:
        repo = demo_mod.build_demo_repo(os.path.join(tmp, "demo"))
        commits = hist.parse_history(repo, "main")
    stats = hist.stats_of(commits)
    open(os.path.join(ASSETS, "logo.svg"), "w").write(LOGO)
    open(os.path.join(ASSETS, "grafico.svg"), "w").write(grafico(commits, stats))
    # print.png 820x460: quadro real do renderizador de exportacao
    frames = exporter.render_frames(commits, "demo/pedidos", 820, 460,
                                    duration=8, fps=8)
    frames[len(frames) * 3 // 4].save(os.path.join(ASSETS, "print.png"))
    # demo.gif 820x460 a partir dos mesmos quadros reais
    gif_frames = [f.convert("P", palette=Image.ADAPTIVE, colors=128)
                  for f in frames]
    gif_frames[0].save(os.path.join(ASSETS, "demo.gif"), save_all=True,
                       append_images=gif_frames[1:], duration=125, loop=0)
    print("assets gerados:", sorted(os.listdir(ASSETS)))


if __name__ == "__main__":
    main()
