import "@fontsource/plus-jakarta-sans/400.css";
import "@fontsource/plus-jakarta-sans/500.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./styles.css";
import { renderPanel } from "./renderer";
import type { PanelSnapshot, ScenarioName, TraceBundle } from "./types";

const SCENARIO_COPY: Record<
  ScenarioName,
  {
    headline: string;
    sub: string;
    normalTitle: string;
    concurrentTitle: string;
    freezeFrameS: number;
    tracePath: string;
  }
> = {
  index: {
    headline: "New orders stop. Viewing doesn't.",
    sub: "A busy online shop updates its database while shoppers keep checking out. Each dot is one shopper action moving left to right toward the store's order list.",
    normalTitle: "CREATE INDEX",
    concurrentTitle: "CREATE INDEX CONCURRENTLY",
    freezeFrameS: 3.2,
    tracePath: "./trace-index.json",
  },
  "not-null": {
    headline: "Even viewing orders stops.",
    sub: "A stricter database change locks the whole order list. On the left, shoppers cannot place or even view orders until the change finishes.",
    normalTitle: "SET NOT NULL (direct)",
    concurrentTitle: "CHECK + VALIDATE (safe sequence)",
    freezeFrameS: 0.35,
    tracePath: "./trace-not-null.json",
  },
};

const GUIDE_STORAGE_KEY = "mf_guide_done";

function guideBeats(scenario: ScenarioName): string[] {
  if (scenario === "not-null") {
    return [
      "One dot is one shopper action moving left to right toward the store's order list.",
      "The vertical door in each panel is the database change running while the shop stays open.",
      "On the left (the usual way), the door slams shut: both new orders and people viewing orders get stuck.",
      "On the right (the careful way), checking first keeps the door open so both keep moving.",
    ];
  }
  return [
    "One dot is one shopper order moving left to right toward the store's order list.",
    "The vertical door in each panel is the database change running while the shop stays open.",
    "On the left (the usual way), the door locks and new orders pile up in red while viewing still works.",
    "On the right (the careful way), the door stays open so new orders keep finishing right away.",
  ];
}

const DEV_INFO: Record<
  ScenarioName,
  {
    normalLabel: string;
    concurrentLabel: string;
    normalSql: string;
    concurrentSql: string;
    locks: string;
    caveats: string[];
  }
> = {
  index: {
    normalLabel: "CREATE INDEX (usual way)",
    concurrentLabel: "CREATE INDEX CONCURRENTLY (careful way)",
    normalSql: `CREATE INDEX idx_orders_customer_status_created\n  ON orders (customer_id, status, created_at DESC);`,
    concurrentSql: `CREATE INDEX CONCURRENTLY idx_orders_customer_status_created\n  ON orders (customer_id, status, created_at DESC);`,
    locks:
      "Usual way holds ShareLock (blocks writes via RowExclusiveLock, allows reads via AccessShareLock). Careful way holds ShareUpdateExclusiveLock (allows both reads and writes).",
    caveats: [
      "CREATE INDEX CONCURRENTLY cannot run inside a transaction block (BEGIN ... COMMIT).",
      "It waits for older transactions that could modify the table to finish.",
      "If a CONCURRENTLY build fails, it can leave behind an INVALID index you must drop or rebuild.",
      "It takes longer than a plain build (4.47 s vs 3.60 s median at 3M rows).",
    ],
  },
  "not-null": {
    normalLabel: "Direct SET NOT NULL (usual way)",
    concurrentLabel: "CHECK NOT VALID + VALIDATE (careful way)",
    normalSql: `ALTER TABLE orders\n  ALTER COLUMN coupon_code SET NOT NULL;`,
    concurrentSql: `ALTER TABLE orders ADD CONSTRAINT orders_coupon_code_nn\n  CHECK (coupon_code IS NOT NULL) NOT VALID;\nALTER TABLE orders VALIDATE CONSTRAINT orders_coupon_code_nn;\nALTER TABLE orders ALTER COLUMN coupon_code SET NOT NULL;\nALTER TABLE orders DROP CONSTRAINT orders_coupon_code_nn;`,
    locks:
      "Direct SET NOT NULL holds AccessExclusiveLock during the scan (blocks both reads and writes). VALIDATE CONSTRAINT holds ShareUpdateExclusiveLock (allows reads and writes).",
    caveats: [
      "Because the NOT VALID check constraint is validated first, PostgreSQL already knows no NULLs exist, so the final SET NOT NULL skips the full table scan and finishes quickly.",
      "New rows written between ADD CONSTRAINT and VALIDATE are checked immediately by the NOT VALID constraint.",
      "In the Docker 3M-row benchmark, baseline write p95 was elevated in both modes (792 ms normal, 825 ms safe) while baseline reads stayed normal (6.7 ms vs 6.4 ms).",
    ],
  },
};

function storyCaption(scenario: ScenarioName, trace: TraceBundle, t: number): string {
  const normalEnd = trace.normal.durationS;
  const concurrentEnd = trace.concurrent.durationS;

  if (t < 0) {
    return "Before maintenance starts: shoppers are placing orders and viewing them normally on both sides.";
  }

  if (scenario === "not-null") {
    if (t < normalEnd) {
      return "Maintenance starts. On the left, the door slams shut: new orders and people viewing orders are both stuck waiting. On the right, both keep moving.";
    }
    if (t < concurrentEnd) {
      return "The left change just finished and the stuck shoppers rush through; the careful side is still finishing with no freeze.";
    }
    return `Both changes are done. Why the safe sequence finished first here (${trace.medians.concurrent.durationS.toFixed(2)}s vs ${trace.medians.normal.durationS.toFixed(2)}s median): it validated with a lighter lock and skipped a second full scan; exact times vary by hardware and cache.`;
  }

  if (t < normalEnd) {
    return "Maintenance starts. On the left, new orders stop going through and pile up behind the locked door while viewing still works. On the right, new orders keep going through.";
  }
  if (t < concurrentEnd) {
    return "The left side finished and the backlog of stuck orders drains out; the careful side takes a little longer to finish, without stopping checkout.";
  }
  return `Both changes are done. Why the careful way took longer (${trace.medians.concurrent.durationS.toFixed(2)}s vs ${trace.medians.normal.durationS.toFixed(2)}s median): it builds alongside live traffic, then swaps in, avoiding a checkout freeze.`;
}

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
  els.inflightWrites.classList.toggle(
    "is-concurrent",
    snap.lockState === "concurrent"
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

function setVerdictStats(items: Array<[string, string]>): void {
  const list = getEl("verdict-stats");
  list.replaceChildren(
    ...items.map(([label, value]) => {
      const wrap = document.createElement("div");
      wrap.className = "verdict-item";
      const dd = document.createElement("dd");
      dd.textContent = value;
      const dt = document.createElement("dt");
      dt.textContent = label;
      wrap.append(dd, dt);
      return wrap;
    })
  );
}

function setSummaryTable(items: Array<[string, string]>): void {
  const head = getEl("summary-head");
  const row = getEl("summary-row");
  head.replaceChildren(
    ...items.map(([label]) => {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = label;
      return th;
    })
  );
  row.replaceChildren(
    ...items.map(([, value]) => {
      const td = document.createElement("td");
      td.textContent = value;
      return td;
    })
  );
}

function positionMarker(
  el: HTMLElement,
  value: number,
  min: number,
  max: number,
  label: string
): void {
  const pct = ((value - min) / (max - min)) * 100;
  el.style.left = `${Math.max(0, Math.min(100, pct))}%`;
  const span = el.querySelector("span");
  if (span) span.textContent = label;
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
  const min = trace.meta.windowStartS;
  const max = trace.meta.windowEndS;

  getEl("hero-headline").textContent = copy.headline;
  getEl("hero-sub").textContent = copy.sub;

  getEl("source-note").textContent =
    scenario === "not-null"
      ? `PostgreSQL ${trace.meta.postgresVersion.split(" ")[0]}, Docker measurement on a laptop`
      : `PostgreSQL ${trace.meta.postgresVersion}, local VM measurement`;

  normalEls.title.textContent = copy.normalTitle;
  concurrentEls.title.textContent = copy.concurrentTitle;
  normalEls.panel.setAttribute("aria-label", `${copy.normalTitle} replay`);
  concurrentEls.panel.setAttribute("aria-label", `${copy.concurrentTitle} replay`);
  normalEls.canvas.setAttribute(
    "aria-label",
    scenario === "not-null"
      ? "One dot per shopper action moves left to right toward the order list. On the usual side, the door is locked so both new orders and people viewing orders are stuck waiting."
      : "One dot per shopper action moves left to right toward the order list. On the usual side, the door is locked so new orders pile up in red while people viewing orders keep going."
  );
  concurrentEls.canvas.setAttribute(
    "aria-label",
    scenario === "not-null"
      ? "One dot per shopper action moves left to right through an open door using the careful multi-step change, so both new orders and people viewing orders finish without waiting."
      : "One dot per shopper action moves left to right through an open door using the careful change, so new orders finish green and people viewing orders keep going."
  );

  scrub.min = String(min);
  scrub.max = String(max);
  getEl("tick-start").textContent = `${min}s`;
  getEl("tick-end").textContent = `+${max}s`;
  positionMarker(getEl("marker-zero"), 0, min, max, "0s");
  positionMarker(
    getEl("marker-normal"),
    trace.normal.durationS,
    min,
    max,
    formatTickDuration(trace.normal.durationS)
  );
  positionMarker(
    getEl("marker-concurrent"),
    trace.concurrent.durationS,
    min,
    max,
    formatTickDuration(trace.concurrent.durationS)
  );
  // When the two end markers nearly coincide (not-null: 0.29s vs 0.40s),
  // fan their labels apart so they stay readable.
  const markersClose =
    Math.abs(trace.normal.durationS - trace.concurrent.durationS) / (max - min) < 0.08;
  getEl("marker-concurrent").classList.toggle("label-left", markersClose);
  getEl("marker-normal").classList.toggle("label-right", markersClose);

  if (scenario === "not-null") {
    setVerdictStats([
      [
        "Slowest typical view wait (read p95)",
        `${formatMs(normal.readP95Ms)} vs ${formatMs(concurrent.readP95Ms)}`,
      ],
      [
        "Page views finished during change",
        `${formatMedianCount(normal.readsCompleted)}/${formatMedianCount(normal.readsScheduled)} vs ${formatMedianCount(concurrent.readsCompleted)}/${formatMedianCount(concurrent.readsScheduled)}`,
      ],
      [
        "Total change time",
        `${normal.durationS.toFixed(2)}s vs ${concurrent.durationS.toFixed(2)}s`,
      ],
    ]);
    setSummaryTable([
      ["Dataset", `${rowsM}M orders`],
      ["Traffic", `${trace.meta.writeRate} writes/s, ${trace.meta.readRate} reads/s`],
      ["Read p95", `${formatMs(normal.readP95Ms)} vs ${formatMs(concurrent.readP95Ms)}`],
      [
        "Reads completed",
        `${formatMedianCount(normal.readsCompleted)}/${formatMedianCount(normal.readsScheduled)} vs ${formatMedianCount(concurrent.readsCompleted)}/${formatMedianCount(concurrent.readsScheduled)}`,
      ],
      ["Write p95", `${formatMs(normal.writeP95Ms)} vs ${formatMs(concurrent.writeP95Ms)}`],
      ["Duration", `${normal.durationS.toFixed(2)} s vs ${concurrent.durationS.toFixed(2)} s`],
    ]);
    getEl("footnote").textContent =
      "Replay uses measured runs 1 and 2 from results/validation-not-null-3m.json. " +
      "Summary figures are medians across two runs per mode. " +
      `Caveat: baseline write p95 was elevated in both modes (${formatMs(normal.baselineWriteP95Ms)} normal, ${formatMs(concurrent.baselineWriteP95Ms)} safe) while baseline reads stayed normal (${formatMs(normal.baselineReadP95Ms)} vs ${formatMs(concurrent.baselineReadP95Ms)}).`;
  } else {
    setVerdictStats([
      [
        "Most orders stuck at once (peak in flight)",
        `${normal.peakInflightWrites} vs ${concurrent.peakInflightWrites}`,
      ],
      [
        "Slowest typical checkout wait (write p95)",
        `${formatMs(normal.writeP95Ms)} vs ${formatMs(concurrent.writeP95Ms)}`,
      ],
      [
        "Total change time",
        `${normal.durationS.toFixed(2)}s vs ${concurrent.durationS.toFixed(2)}s`,
      ],
    ]);
    setSummaryTable([
      ["Dataset", `${rowsM}M orders`],
      ["Traffic", `${trace.meta.writeRate} writes/s, ${trace.meta.readRate} reads/s`],
      ["Peak in flight", `${normal.peakInflightWrites} vs ${concurrent.peakInflightWrites}`],
      ["Write p95", `${formatMs(normal.writeP95Ms)} vs ${formatMs(concurrent.writeP95Ms)}`],
      ["Duration", `${normal.durationS.toFixed(2)} s vs ${concurrent.durationS.toFixed(2)} s`],
    ]);
    getEl("footnote").textContent =
      "Replay uses measured runs 1 and 2 from results/validation-3m.json. " +
      "Summary figures are medians across two runs per mode from REPORT.md. " +
      "Waiting sessions are capped by the 50-connection write pool; in-flight counts include the application queue.";
  }
}

async function init(): Promise<void> {
  const normalEls = getPanelEls("normal");
  const concurrentEls = getPanelEls("concurrent");
  const scenarioSwitch = getEl("scenario-switch");
  const btnPlay = getEl<HTMLButtonElement>("btn-play");
  const iconPlay = btnPlay.querySelector<SVGElement>(".icon-play");
  const iconPause = btnPlay.querySelector<SVGElement>(".icon-pause");
  const btnRestart = getEl<HTMLButtonElement>("btn-restart");
  const scrub = getEl<HTMLInputElement>("scrub");
  const timeReadout = getEl<HTMLOutputElement>("time-readout");
  const speedButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".dock-speed")
  );
  const scenarioButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>(".btn-scenario")
  );
  const statusBanner = getEl("status-banner");
  const appEl = getEl("app");
  const guideControls = getEl("guide-controls");
  const guideStep = getEl("guide-step");
  const guideBack = getEl<HTMLButtonElement>("guide-back");
  const guideNext = getEl<HTMLButtonElement>("guide-next");
  const guideSkip = getEl<HTMLButtonElement>("guide-skip");
  const guideReplay = getEl<HTMLButtonElement>("guide-replay");

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cache = new Map<ScenarioName, TraceBundle>();

  let scenario: ScenarioName = readInitialScenario();
  let trace: TraceBundle | null = null;
  let currentTime = 0;
  let playing = false;
  let speed = 1;
  let lastFrameMs = performance.now();
  let guideActive = false;
  let guideBeat = 0;

  const isGuideDone = (): boolean => {
    // ?guide=off skips the guided read, for screenshots and shared links.
    if (new URLSearchParams(window.location.search).get("guide") === "off") {
      return true;
    }
    try {
      return window.sessionStorage.getItem(GUIDE_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  };

  const markGuideDone = (): void => {
    try {
      window.sessionStorage.setItem(GUIDE_STORAGE_KEY, "1");
    } catch {
      // sessionStorage may be blocked in strict privacy contexts.
    }
  };

  const populateDevDrawer = (s: ScenarioName): void => {
    const info = DEV_INFO[s];
    getEl("dev-normal-label").textContent = info.normalLabel;
    getEl("dev-concurrent-label").textContent = info.concurrentLabel;
    getEl("dev-sql-normal").textContent = info.normalSql;
    getEl("dev-sql-concurrent").textContent = info.concurrentSql;
    getEl("dev-locks").textContent = info.locks;
    const ul = getEl("dev-caveats");
    ul.replaceChildren(
      ...info.caveats.map((text) => {
        const li = document.createElement("li");
        li.textContent = text;
        return li;
      })
    );
  };

  const syncGuideUI = (): void => {
    const beats = guideBeats(scenario);
    if (guideActive) {
      appEl.dataset.guideBeat = String(guideBeat);
      guideControls.hidden = false;
      guideReplay.hidden = true;
      guideStep.textContent = `${guideBeat + 1}/${beats.length}`;
      guideBack.disabled = guideBeat === 0;
      guideNext.textContent = guideBeat === beats.length - 1 ? "Done" : "Next";
      getEl("story-caption").textContent = beats[guideBeat];
    } else {
      delete appEl.dataset.guideBeat;
      guideControls.hidden = true;
      guideReplay.hidden = false;
    }
  };

  const finishGuide = (): void => {
    guideActive = false;
    markGuideDone();
    syncGuideUI();
    if (trace) {
      currentTime = reducedMotion
        ? SCENARIO_COPY[scenario].freezeFrameS
        : trace.meta.windowStartS;
      playing = !reducedMotion;
      lastFrameMs = performance.now();
      draw();
    }
  };

  const startGuide = (): void => {
    if (!trace) return;
    guideActive = true;
    guideBeat = 0;
    playing = false;
    currentTime = SCENARIO_COPY[scenario].freezeFrameS;
    draw();
    syncGuideUI();
  };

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

  const syncScenarioButtons = (): void => {
    scenarioSwitch.dataset.active = scenario;
    for (const btn of scenarioButtons) {
      const active = btn.dataset.scenario === scenario;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
  };

  const syncControls = (): void => {
    btnPlay.setAttribute("aria-label", playing ? "Pause replay" : "Play replay");
    if (iconPlay) iconPlay.toggleAttribute("hidden", playing);
    if (iconPause) iconPause.toggleAttribute("hidden", !playing);
    scrub.value = currentTime.toFixed(2);
    timeReadout.textContent = formatTime(currentTime);
  };

  const draw = (): void => {
    if (!trace) return;
    if (!guideActive) {
      getEl("story-caption").textContent = storyCaption(scenario, trace, currentTime);
    }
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
      populateDevDrawer(next);
      if (!isGuideDone()) {
        startGuide();
      } else {
        guideActive = false;
        currentTime = reducedMotion
          ? SCENARIO_COPY[next].freezeFrameS
          : bundle.meta.windowStartS;
        playing = !reducedMotion;
        lastFrameMs = performance.now();
        draw();
        syncGuideUI();
      }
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

  guideBack.addEventListener("click", () => {
    if (!guideActive || guideBeat === 0) return;
    guideBeat -= 1;
    syncGuideUI();
  });

  guideNext.addEventListener("click", () => {
    if (!guideActive) return;
    const beats = guideBeats(scenario);
    if (guideBeat >= beats.length - 1) {
      finishGuide();
    } else {
      guideBeat += 1;
      syncGuideUI();
    }
  });

  guideSkip.addEventListener("click", finishGuide);
  guideReplay.addEventListener("click", startGuide);

  document.addEventListener("keydown", (ev) => {
    if (guideActive && ev.key === "Escape") {
      finishGuide();
    }
  });

  for (const btn of Array.from(document.querySelectorAll<HTMLButtonElement>(".copy-btn"))) {
    btn.addEventListener("click", async () => {
      const targetId = btn.dataset.copyTarget;
      const codeEl = targetId ? document.getElementById(targetId) : null;
      if (!codeEl) return;
      const text = codeEl.textContent || "";
      try {
        await navigator.clipboard.writeText(text);
        btn.textContent = "Copied";
      } catch {
        btn.textContent = "Copy failed";
      }
      window.setTimeout(() => {
        btn.textContent = "Copy";
      }, 1500);
    });
  }

  window.addEventListener("resize", draw);

  await loadScenario(scenario, false);
  requestAnimationFrame(tick);
}

init();
