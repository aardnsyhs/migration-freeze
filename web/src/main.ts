import "./styles.css";
import { renderPanel } from "./renderer";
import type { PanelSnapshot, TraceBundle } from "./types";

const WINDOW_START = -2;
const WINDOW_END = 7;

interface PanelEls {
  canvas: HTMLCanvasElement;
  lockWrap: HTMLElement;
  lockSwatch: HTMLElement;
  lockText: HTMLElement;
  inflight: HTMLElement;
  completed: HTMLElement;
  progress: HTMLElement;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function getPanelEls(prefix: "normal" | "concurrent"): PanelEls {
  return {
    canvas: getEl<HTMLCanvasElement>(`canvas-${prefix}`),
    lockWrap: getEl(`lock-${prefix}`),
    lockSwatch: getEl(`swatch-${prefix}`),
    lockText: getEl(`lock-text-${prefix}`),
    inflight: getEl(`inflight-${prefix}`),
    completed: getEl(`completed-${prefix}`),
    progress: getEl(`progress-${prefix}`),
  };
}

function updatePanelUI(els: PanelEls, snap: PanelSnapshot): void {
  els.inflight.textContent = String(snap.inflightWrites);
  els.inflight.classList.toggle("is-blocked", snap.lockState === "blocked" && snap.inflightWrites > 10);
  els.completed.textContent = String(snap.completedWrites);
  els.progress.textContent = `${Math.round(snap.progress * 100)}%`;

  els.lockText.textContent = snap.lockLabel;
  els.lockWrap.classList.toggle("is-blocked", snap.lockState === "blocked");
  els.lockWrap.classList.toggle("is-concurrent", snap.lockState === "concurrent");
  els.lockSwatch.classList.toggle("is-blocked", snap.lockState === "blocked");
  els.lockSwatch.classList.toggle("is-concurrent", snap.lockState === "concurrent");
}

function formatTime(t: number): string {
  const sign = t > 0 ? "+" : "";
  return `${sign}${t.toFixed(2)} s`;
}

function formatMs(ms: number): string {
  return `${Math.round(ms).toLocaleString("en-US")} ms`;
}

function applyMetadata(trace: TraceBundle): void {
  const rowsM = (trace.meta.rows / 1_000_000).toFixed(0);
  getEl("subtitle").textContent = `${rowsM}M orders, ${trace.meta.writeRate} writes/sec`;
  getEl("source-note").textContent =
    `PostgreSQL ${trace.meta.postgresVersion}, local VM measurement.`;

  getEl("tick-normal-end").textContent = `+${trace.normal.durationS.toFixed(1)}s`;
  getEl("tick-concurrent-end").textContent = `+${trace.concurrent.durationS.toFixed(1)}s`;

  getEl("stat-peak").textContent =
    `peak ${trace.medians.normal.peakInflightWrites} vs ${trace.medians.concurrent.peakInflightWrites} in flight`;
  getEl("stat-p95").textContent =
    `write p95 ${formatMs(trace.medians.normal.writeP95Ms)} vs ${formatMs(trace.medians.concurrent.writeP95Ms)}`;
  getEl("stat-build").textContent =
    `build ${trace.medians.normal.durationS.toFixed(2)} s vs ${trace.medians.concurrent.durationS.toFixed(2)} s`;
}

async function init(): Promise<void> {
  const normalEls = getPanelEls("normal");
  const concurrentEls = getPanelEls("concurrent");
  const btnPlay = getEl<HTMLButtonElement>("btn-play");
  const btnRestart = getEl<HTMLButtonElement>("btn-restart");
  const scrub = getEl<HTMLInputElement>("scrub");
  const timeReadout = getEl<HTMLOutputElement>("time-readout");
  const speedButtons = Array.from(document.querySelectorAll<HTMLButtonElement>(".btn-speed"));

  let trace: TraceBundle;
  try {
    const res = await fetch("./trace.json");
    if (!res.ok) throw new Error(`HTTP ${res.status} loading trace.json`);
    trace = (await res.json()) as TraceBundle;
  } catch (err) {
    const stage = document.querySelector(".stage");
    if (stage) {
      stage.innerHTML = `<div class="error-state">Failed to load trace data: ${String(err)}</div>`;
    }
    return;
  }

  applyMetadata(trace);

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // When reduced motion is requested, open paused on a freeze frame where the queue contrast is immediately visible.
  let currentTime = reducedMotion ? 3.2 : WINDOW_START;
  let playing = !reducedMotion;
  let speed = 1;
  let lastFrameMs = performance.now();

  const syncControls = (): void => {
    btnPlay.textContent = playing ? "Pause" : "Play";
    btnPlay.setAttribute("aria-label", playing ? "Pause replay" : "Play replay");
    scrub.value = currentTime.toFixed(2);
    timeReadout.textContent = formatTime(currentTime);
  };

  const draw = (): void => {
    const normalSnap = renderPanel(normalEls.canvas, trace.normal, currentTime);
    const concurrentSnap = renderPanel(concurrentEls.canvas, trace.concurrent, currentTime);
    updatePanelUI(normalEls, normalSnap);
    updatePanelUI(concurrentEls, concurrentSnap);
    syncControls();
  };

  const tick = (nowMs: number): void => {
    const dt = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
    lastFrameMs = nowMs;

    if (playing) {
      currentTime += dt * speed;
      if (currentTime >= WINDOW_END) {
        currentTime = WINDOW_END;
        playing = false;
      }
      draw();
    }
    requestAnimationFrame(tick);
  };

  btnPlay.addEventListener("click", () => {
    if (!playing && currentTime >= WINDOW_END) {
      currentTime = WINDOW_START;
    }
    playing = !playing;
    lastFrameMs = performance.now();
    draw();
  });

  btnRestart.addEventListener("click", () => {
    currentTime = WINDOW_START;
    playing = !reducedMotion;
    lastFrameMs = performance.now();
    draw();
  });

  scrub.addEventListener("input", () => {
    playing = false;
    currentTime = Number(scrub.value);
    draw();
  });

  for (const btn of speedButtons) {
    btn.addEventListener("click", () => {
      speed = Number(btn.dataset.speed) || 1;
      for (const item of speedButtons) {
        const active = item === btn;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-pressed", String(active));
      }
    });
  }

  window.addEventListener("resize", draw);

  draw();
  requestAnimationFrame(tick);
}

init();
