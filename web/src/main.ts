import "./styles.css";
import { renderPanel } from "./renderer";
import type { PanelSnapshot, ScenarioName, TraceBundle } from "./types";

const SCENARIO_COPY: Record<
  ScenarioName,
  {
    normalTitle: string;
    concurrentTitle: string;
    freezeFrameS: number;
    tracePath: string;
  }
> = {
  index: {
    normalTitle: "CREATE INDEX",
    concurrentTitle: "CREATE INDEX CONCURRENTLY",
    freezeFrameS: 3.2,
    tracePath: "./trace-index.json",
  },
  "not-null": {
    normalTitle: "SET NOT NULL (direct)",
    concurrentTitle: "CHECK + VALIDATE (safe sequence)",
    freezeFrameS: 0.35,
    tracePath: "./trace-not-null.json",
  },
};

interface PanelEls {
  panel: HTMLElement;
  title: HTMLElement;
  canvas: HTMLCanvasElement;
  lockWrap: HTMLElement;
  lockSwatch: HTMLElement;
  lockText: HTMLElement;
  inflightWrites: HTMLElement;
  completedWrites: HTMLElement;
  inflightReads: HTMLElement;
  completedReads: HTMLElement;
  progress: HTMLElement;
}

function getEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing element #${id}`);
  return el as T;
}

function getPanelEls(prefix: "normal" | "concurrent"): PanelEls {
  return {
    panel: getEl(`panel-${prefix}`),
    title: getEl(`title-${prefix}`),
    canvas: getEl<HTMLCanvasElement>(`canvas-${prefix}`),
    lockWrap: getEl(`lock-${prefix}`),
    lockSwatch: getEl(`swatch-${prefix}`),
    lockText: getEl(`lock-text-${prefix}`),
    inflightWrites: getEl(`inflight-writes-${prefix}`),
    completedWrites: getEl(`completed-writes-${prefix}`),
    inflightReads: getEl(`inflight-reads-${prefix}`),
    completedReads: getEl(`completed-reads-${prefix}`),
    progress: getEl(`progress-${prefix}`),
  };
}

function updatePanelUI(
  els: PanelEls,
  snap: PanelSnapshot,
  freezeReads: boolean
): void {
  els.inflightWrites.textContent = String(snap.inflightWrites);
  els.inflightWrites.classList.toggle(
    "is-blocked",
    snap.lockState === "blocked" && snap.inflightWrites > 10
  );
  els.completedWrites.textContent = String(snap.completedWrites);

  els.inflightReads.textContent = String(snap.inflightReads);
  els.inflightReads.classList.toggle(
    "is-blocked",
    freezeReads && snap.lockState === "blocked" && snap.inflightReads > 3
  );
  els.completedReads.textContent = String(snap.completedReads);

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

function formatMedianCount(n: number): string {
  // A median of two integer counts can land on .5; show the run range.
  return Number.isInteger(n) ? String(n) : `${Math.floor(n)}-${Math.ceil(n)}`;
}

function formatMs(ms: number): string {
  const digits = ms < 10 ? 1 : 0;
  return `${ms.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })} ms`;
}

function formatTickDuration(s: number): string {
  return `+${s.toFixed(s < 1 ? 2 : 1)}s`;
}

function readInitialScenario(): ScenarioName {
  const param = new URLSearchParams(window.location.search).get("scenario");
  return param === "not-null" ? "not-null" : "index";
}

function setSummaryItems(items: Array<[string, string]>): void {
  const list = getEl("summary-list");
  list.replaceChildren(
    ...items.map(([label, value]) => {
      const wrap = document.createElement("div");
      wrap.className = "summary-item";
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value;
      wrap.append(dt, dd);
      return wrap;
    })
  );
}

function applyMetadata(
  scenario: ScenarioName,
  trace: TraceBundle,
  normalEls: PanelEls,
  concurrentEls: PanelEls,
  scrub: HTMLInputElement
): void {
  const copy = SCENARIO_COPY[scenario];
  const rowsM = (trace.meta.rows / 1_000_000).toFixed(0);
  const { normal, concurrent } = trace.medians;

  getEl("subtitle").textContent =
    scenario === "not-null"
      ? `${rowsM}M orders, ${trace.meta.writeRate} writes/sec, ${trace.meta.readRate} reads/sec`
      : `${rowsM}M orders, ${trace.meta.writeRate} writes/sec`;

  getEl("source-note").textContent =
    scenario === "not-null"
      ? `PostgreSQL ${trace.meta.postgresVersion.split(" ")[0]}, Docker measurement on a laptop.`
      : `PostgreSQL ${trace.meta.postgresVersion}, local VM measurement.`;

  normalEls.title.textContent = copy.normalTitle;
  concurrentEls.title.textContent = copy.concurrentTitle;
  normalEls.panel.setAttribute("aria-label", `${copy.normalTitle} replay`);
  concurrentEls.panel.setAttribute("aria-label", `${copy.concurrentTitle} replay`);
  normalEls.canvas.setAttribute(
    "aria-label",
    `Write and read request flow during ${copy.normalTitle}`
  );
  concurrentEls.canvas.setAttribute(
    "aria-label",
    `Write and read request flow during ${copy.concurrentTitle}`
  );

  scrub.min = String(trace.meta.windowStartS);
  scrub.max = String(trace.meta.windowEndS);
  getEl("tick-start").textContent = `${trace.meta.windowStartS}s`;
  getEl("tick-zero").textContent = scenario === "not-null" ? "0s start" : "0s build start";
  getEl("tick-normal-end").textContent = formatTickDuration(trace.normal.durationS);
  getEl("tick-concurrent-end").textContent = formatTickDuration(trace.concurrent.durationS);
  getEl("tick-end").textContent = `+${trace.meta.windowEndS}s`;

  if (scenario === "not-null") {
    setSummaryItems([
      ["Dataset", `${rowsM}M orders`],
      ["Traffic", `${trace.meta.writeRate} writes/sec, ${trace.meta.readRate} reads/sec`],
      [
        "Read latency",
        `read p95 ${formatMs(normal.readP95Ms)} vs ${formatMs(concurrent.readP95Ms)}`,
      ],
      [
        "Reads completed",
        `${formatMedianCount(normal.readsCompleted)}/${formatMedianCount(normal.readsScheduled)} vs ${formatMedianCount(concurrent.readsCompleted)}/${formatMedianCount(concurrent.readsScheduled)}`,
      ],
      [
        "Write latency",
        `write p95 ${formatMs(normal.writeP95Ms)} vs ${formatMs(concurrent.writeP95Ms)}`,
      ],
      [
        "Duration",
        `run ${normal.durationS.toFixed(2)} s vs ${concurrent.durationS.toFixed(2)} s`,
      ],
    ]);
    getEl("footnote").textContent =
      "Replay uses measured runs 1 and 2 from results/validation-not-null-3m.json. " +
      "Summary figures above are medians across two runs per mode. " +
      `Caveat: baseline write p95 was elevated in both modes (${formatMs(normal.baselineWriteP95Ms)} normal, ${formatMs(concurrent.baselineWriteP95Ms)} safe) while baseline reads stayed normal (${formatMs(normal.baselineReadP95Ms)} vs ${formatMs(concurrent.baselineReadP95Ms)}).`;
  } else {
    setSummaryItems([
      ["Dataset", `${rowsM}M orders`],
      ["Write rate", `${trace.meta.writeRate} writes/sec`],
      [
        "Queue peak",
        `peak ${normal.peakInflightWrites} vs ${concurrent.peakInflightWrites} in flight`,
      ],
      [
        "Latency",
        `write p95 ${formatMs(normal.writeP95Ms)} vs ${formatMs(concurrent.writeP95Ms)}`,
      ],
      [
        "Duration",
        `build ${normal.durationS.toFixed(2)} s vs ${concurrent.durationS.toFixed(2)} s`,
      ],
    ]);
    getEl("footnote").textContent =
      "Replay uses measured runs 1 and 2 from results/validation-3m.json. " +
      "Summary figures above are medians across two runs per mode from REPORT.md. " +
      "Waiting sessions are capped by the 50-connection write pool; in-flight counts include the application queue.";
  }
}

async function init(): Promise<void> {
  const normalEls = getPanelEls("normal");
  const concurrentEls = getPanelEls("concurrent");
  const btnPlay = getEl<HTMLButtonElement>("btn-play");
  const btnRestart = getEl<HTMLButtonElement>("btn-restart");
  const scrub = getEl<HTMLInputElement>("scrub");
  const timeReadout = getEl<HTMLOutputElement>("time-readout");
  const speedButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".btn-speed")
  );
  const scenarioButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".btn-scenario")
  );

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cache = new Map<ScenarioName, TraceBundle>();

  let scenario: ScenarioName = readInitialScenario();
  let trace: TraceBundle | null = null;
  let currentTime = 0;
  let playing = false;
  let speed = 1;
  let lastFrameMs = performance.now();

  const syncScenarioButtons = (): void => {
    for (const btn of scenarioButtons) {
      const active = btn.dataset.scenario === scenario;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };

  const syncControls = (): void => {
    btnPlay.textContent = playing ? "Pause" : "Play";
    btnPlay.setAttribute("aria-label", playing ? "Pause replay" : "Play replay");
    scrub.value = currentTime.toFixed(2);
    timeReadout.textContent = formatTime(currentTime);
  };

  const draw = (): void => {
    if (!trace) return;
    const normalSnap = renderPanel(normalEls.canvas, trace.normal, scenario, currentTime);
    const concurrentSnap = renderPanel(
      concurrentEls.canvas,
      trace.concurrent,
      scenario,
      currentTime
    );
    updatePanelUI(normalEls, normalSnap, scenario === "not-null");
    updatePanelUI(concurrentEls, concurrentSnap, false);
    syncControls();
  };

  const statusBanner = getEl("status-banner");

  const setStatus = (message: string | null, isError = false): void => {
    if (!message) {
      statusBanner.hidden = true;
      statusBanner.textContent = "";
      statusBanner.classList.remove("is-error");
      statusBanner.setAttribute("role", "status");
      return;
    }
    statusBanner.hidden = false;
    statusBanner.textContent = message;
    statusBanner.classList.toggle("is-error", isError);
    statusBanner.setAttribute("role", isError ? "alert" : "status");
  };

  const loadScenario = async (next: ScenarioName, updateUrl: boolean): Promise<void> => {
    scenario = next;
    syncScenarioButtons();
    if (updateUrl) {
      const url = new URL(window.location.href);
      url.searchParams.set("scenario", next);
      window.history.replaceState({}, "", url);
    }

    try {
      let bundle = cache.get(next);
      if (!bundle) {
        setStatus(`Loading ${SCENARIO_COPY[next].normalTitle} trace...`);
        const res = await fetch(SCENARIO_COPY[next].tracePath);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading ${SCENARIO_COPY[next].tracePath}`);
        }
        bundle = (await res.json()) as TraceBundle;
        cache.set(next, bundle);
      }
      if (scenario !== next) return;
      setStatus(null);
      trace = bundle;
      applyMetadata(next, bundle, normalEls, concurrentEls, scrub);
      currentTime = reducedMotion
        ? SCENARIO_COPY[next].freezeFrameS
        : bundle.meta.windowStartS;
      playing = !reducedMotion;
      lastFrameMs = performance.now();
      draw();
    } catch (err) {
      if (scenario !== next) return;
      trace = null;
      playing = false;
      setStatus(
        `Failed to load trace data for ${SCENARIO_COPY[next].normalTitle}: ${String(err)}. Pick another scenario to retry.`,
        true
      );
      syncControls();
    }
  };

  const tick = (nowMs: number): void => {
    const dt = Math.min(0.1, (nowMs - lastFrameMs) / 1000);
    lastFrameMs = nowMs;

    if (playing && trace) {
      currentTime += dt * speed;
      if (currentTime >= trace.meta.windowEndS) {
        currentTime = trace.meta.windowEndS;
        playing = false;
      }
      draw();
    }
    requestAnimationFrame(tick);
  };

  btnPlay.addEventListener("click", () => {
    if (!trace) return;
    if (!playing && currentTime >= trace.meta.windowEndS) {
      currentTime = trace.meta.windowStartS;
    }
    playing = !playing;
    lastFrameMs = performance.now();
    draw();
  });

  btnRestart.addEventListener("click", () => {
    if (!trace) return;
    currentTime = trace.meta.windowStartS;
    playing = !reducedMotion;
    lastFrameMs = performance.now();
    draw();
  });

  scrub.addEventListener("input", () => {
    if (!trace) return;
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

  for (const btn of scenarioButtons) {
    btn.addEventListener("click", () => {
      const next = btn.dataset.scenario === "not-null" ? "not-null" : "index";
      if (next !== scenario) {
        void loadScenario(next, true);
      }
    });
  }

  window.addEventListener("resize", draw);

  await loadScenario(scenario, false);
  requestAnimationFrame(tick);
}

init();
