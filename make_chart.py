#!/usr/bin/env python3
import json
from pathlib import Path

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parent
data = json.loads((ROOT / "results" / "validation-3m.json").read_text())
normal = next(r for r in data["runs"] if r["mode"] == "normal")
concurrent = next(r for r in data["runs"] if r["mode"] == "concurrent")

# Use the same face as the web replay when the font files are present.
try:
    import tempfile
    from fontTools.ttLib import TTFont
    import matplotlib.font_manager as fm
    for weight in ("400", "600"):
        src = (ROOT / "web" / "node_modules" / "@fontsource" / "plus-jakarta-sans"
               / "files" / f"plus-jakarta-sans-latin-{weight}-normal.woff2")
        font = TTFont(src)
        font.flavor = None
        tmp = Path(tempfile.gettempdir()) / f"plus-jakarta-sans-{weight}.ttf"
        font.save(tmp)
        fm.fontManager.addfont(str(tmp))
    FONT = "Plus Jakarta Sans"
except Exception:
    FONT = "DejaVu Sans"

plt.rcParams.update({
    "font.family": FONT,
    "axes.edgecolor": "#999999",
    "axes.linewidth": 0.8,
    "xtick.color": "#444444",
    "ytick.color": "#444444",
    "text.color": "#111111",
    "axes.labelcolor": "#111111",
})

fig, (ax1, ax2) = plt.subplots(
    2, 1, figsize=(11, 6.4), sharex=True,
    gridspec_kw={"height_ratios": [1.25, 1], "hspace": 0.14})
fig.patch.set_facecolor("#f4f2ec")
for ax in (ax1, ax2):
    ax.set_facecolor("#f4f2ec")

for run, color, label in [
    (normal, "#e54335", "CREATE INDEX"),
    (concurrent, "#1f9d73", "CREATE INDEX CONCURRENTLY"),
]:
    start = run["migration_start_s"]
    end = run["migration_end_s"]
    writes = [r for r in run["records"] if r["kind"] == "write"]
    xs = np.arange(-2, 7.01, 0.05)
    inflight = [
        sum(1 for r in writes
            if r["scheduled"] - start <= x < r["ended"] - start)
        for x in xs
    ]
    ax1.plot(xs, inflight, color=color, lw=2.2, label=label)
    ax1.axvspan(0, end - start, color=color, alpha=0.07, lw=0)
    lat_x = [r["scheduled"] - start for r in writes]
    lat_y = [(r["ended"] - r["scheduled"]) * 1000 for r in writes]
    ax2.scatter(lat_x, lat_y, s=7, color=color, alpha=0.55, lw=0)

ax1.set_xlim(-2, 7)
ax1.set_ylim(0, 320)
ax1.set_ylabel("Orders stuck\nwaiting")
ax1.grid(axis="y", color="#e3e3e3", lw=0.7)
ax1.set_axisbelow(True)
for spine in ("top", "right"):
    ax1.spines[spine].set_visible(False)
    ax2.spines[spine].set_visible(False)
ax1.legend(frameon=False, loc="upper left", fontsize=10)
ax1.annotate("289 orders stuck", xy=(3.45, 289), xytext=(4.15, 278),
             fontsize=11, color="#e54335", weight="bold",
             arrowprops={"arrowstyle": "-", "color": "#e54335", "lw": 1})
ax1.annotate("most stuck: 3", xy=(2.0, 3), xytext=(2.35, 62),
             fontsize=11, color="#1f9d73", weight="bold",
             arrowprops={"arrowstyle": "-", "color": "#1f9d73", "lw": 1})
ax1.text(0.08, 302, "index build starts, door locks", fontsize=9, color="#555555")

ax2.set_yscale("log")
ax2.set_ylim(0.7, 6000)
ax2.set_yticks([1, 10, 100, 1000, 3000])
ax2.get_yaxis().set_major_formatter(matplotlib.ticker.ScalarFormatter())
ax2.set_ylabel("Wait per order (ms, log)")
ax2.set_xlabel("Seconds since the index build started")
ax2.grid(axis="y", color="#e3e3e3", lw=0.7)
ax2.set_axisbelow(True)

fig.suptitle("New orders stop while the index builds",
             x=0.07, ha="left", fontsize=15, weight="bold")
fig.text(0.07, 0.925,
         "3M orders, 80 new orders a second · PostgreSQL 16.2 · table 642 MB · index 116 MB · one run each",
         fontsize=10, color="#555555")
fig.subplots_adjust(left=0.09, right=0.985, top=0.88, bottom=0.1)
out = ROOT / "results" / "migration-freeze-3m.png"
fig.savefig(out, dpi=180, facecolor="#f4f2ec")
print(out)
