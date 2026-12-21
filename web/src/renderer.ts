import type { PanelSnapshot, RunTrace, ScenarioName } from "./types";

const APPROACH_S = 0.55;
const EXIT_S = 0.55;

const COLORS = {
  bg: "#ffffff",
  ink: "#171717",
  muted: "#57554e",
  rule: "#d6d3c9",
  track: "#e6e3da",
  blocked: "#b42318",
  pass: "#0f6d52",
  read: "#4b5c6b",
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function getLockState(
  run: RunTrace,
  scenario: ScenarioName,
  t: number
): {
  lockLabel: string;
  lockState: "idle" | "blocked" | "concurrent";
  waitingSessions: number;
  buildActive: boolean;
} {
  let latest = run.locks[0];
  for (let i = 0; i < run.locks.length; i++) {
    if (run.locks[i][0] <= t) latest = run.locks[i];
    else break;
  }
  const waitingSessions = latest ? latest[1] : 0;
  const buildActive = t >= 0 && t < run.durationS;

  if (buildActive) {
    const suffix = waitingSessions > 0 ? ` (${waitingSessions} waiting)` : "";
    if (run.mode === "normal") {
      const base = scenario === "not-null" ? "AccessExclusiveLock" : "ShareLock";
      return {
        lockLabel: `${base}${suffix}`,
        lockState: "blocked",
        waitingSessions,
        buildActive,
      };
    }
    const base =
      scenario === "not-null"
        ? "ShareUpdateExclusiveLock (validate step)"
        : "ShareUpdateExclusiveLock";
    return {
      lockLabel: `${base}${suffix}`,
      lockState: "concurrent",
      waitingSessions,
      buildActive,
    };
  }

  if (t >= run.durationS) {
    return {
      lockLabel: "Complete (released)",
      lockState: "idle",
      waitingSessions: 0,
      buildActive: false,
    };
  }

  return {
    lockLabel: "No migration lock",
    lockState: "idle",
    waitingSessions: 0,
    buildActive: false,
  };
}

export function renderPanel(
  canvas: HTMLCanvasElement,
  run: RunTrace,
  scenario: ScenarioName,
  t: number
): PanelSnapshot {
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  if (canvas.width !== width * dpr || canvas.height !== height * dpr) {
    canvas.width = width * dpr;
    canvas.height = height * dpr;
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      inflightWrites: 0,
      completedWrites: 0,
      inflightReads: 0,
      completedReads: 0,
      waitingSessions: 0,
      progress: 0,
      lockLabel: "No canvas",
      lockState: "idle",
      buildActive: false,
    };
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.bg;
  ctx.fillRect(0, 0, width, height);

  const freezeReads = scenario === "not-null" && run.mode === "normal";

  const padX = 16;
  const topBarY = 14;
  const topBarH = 6;
  const laneTop = 44;
  const readLaneH = freezeReads ? 58 : 38;
  const writeLaneBottom = height - readLaneH - 18;
  const writeLaneH = Math.max(90, writeLaneBottom - laneTop);
  const readLaneTop = writeLaneBottom + 10;
  const gateX = Math.round(width * 0.62);
  const spawnX = padX;
  const exitX = width - padX;

  const progress = t < 0 ? 0 : clamp(t / run.durationS, 0, 1);
  const lock = getLockState(run, scenario, t);

  ctx.fillStyle = COLORS.track;
  ctx.fillRect(padX, topBarY, width - padX * 2, topBarH);
  ctx.fillStyle =
    lock.lockState === "blocked"
      ? COLORS.blocked
      : lock.lockState === "concurrent"
      ? COLORS.pass
      : COLORS.ink;
  ctx.fillRect(padX, topBarY, (width - padX * 2) * progress, topBarH);

  ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  ctx.fillStyle = COLORS.muted;
  ctx.textBaseline = "top";
  const elapsed = t < 0 ? 0 : Math.min(t, run.durationS);
  const stepLabel = scenario === "not-null" ? "run" : "build";
  ctx.fillText(
    `${stepLabel} ${elapsed.toFixed(2)}s / ${run.durationS.toFixed(2)}s`,
    padX,
    topBarY + topBarH + 6
  );

  ctx.textAlign = "right";
  const gateHeader =
    lock.lockState === "blocked"
      ? freezeReads
        ? "READ + WRITE GATE BLOCKED"
        : "WRITE GATE BLOCKED"
      : lock.lockState === "concurrent"
      ? "WRITE GATE OPEN"
      : freezeReads
      ? "READ + WRITE GATE"
      : "WRITE GATE";
  ctx.fillStyle =
    lock.lockState === "blocked"
      ? COLORS.blocked
      : lock.lockState === "concurrent"
      ? COLORS.pass
      : COLORS.muted;
  ctx.fillText(gateHeader, width - padX, topBarY + topBarH + 6);
  ctx.textAlign = "left";

  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, readLaneTop - 5);
  ctx.lineTo(width - padX, readLaneTop - 5);
  ctx.stroke();

  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  ctx.fillStyle = COLORS.muted;
  ctx.fillText("WRITES", padX, laneTop);
  ctx.fillText("READS (PK SELECT)", padX, readLaneTop + 2);

  // Write lane gate.
  ctx.strokeStyle =
    lock.lockState === "blocked"
      ? COLORS.blocked
      : lock.lockState === "concurrent"
      ? COLORS.pass
      : COLORS.rule;
  ctx.lineWidth = lock.lockState === "blocked" ? 3 : 2;
  ctx.beginPath();
  ctx.moveTo(gateX, laneTop);
  ctx.lineTo(gateX, writeLaneBottom);
  ctx.stroke();

  // Read lane gate: blocked only during direct SET NOT NULL.
  ctx.strokeStyle =
    freezeReads && lock.lockState === "blocked" ? COLORS.blocked : COLORS.rule;
  ctx.lineWidth = freezeReads && lock.lockState === "blocked" ? 3 : 1;
  ctx.beginPath();
  ctx.moveTo(gateX, readLaneTop);
  ctx.lineTo(gateX, readLaneTop + readLaneH - 4);
  ctx.stroke();

  let inflightWrites = 0;
  let completedWrites = 0;
  let inflightReads = 0;
  let completedReads = 0;
  let queueIndex = 0;
  let readQueueIndex = 0;
  let readSlot = 0;

  const dotSize = width < 480 ? 3.5 : 4;
  const colPitch = width < 480 ? 6 : 7;
  const rowPitch = width < 480 ? 6 : 7;
  const usableQueueH = Math.max(40, writeLaneH - 22);
  const rowsPerCol = Math.max(6, Math.floor(usableQueueH / rowPitch));
  const readUsableH = Math.max(24, readLaneH - 20);
  const readRowsPerCol = Math.max(4, Math.floor(readUsableH / rowPitch));
  const queueAnchorX = gateX - 8;
  const queueBaseY = writeLaneBottom - 6;
  const readQueueBaseY = readLaneTop + readLaneH - 8;

  const writeMidY = laneTop + writeLaneH * 0.54;
  const readMidY = readLaneTop + readLaneH * 0.62;

  for (let i = 0; i < run.requests.length; i++) {
    const [kind, s, e] = run.requests[i];

    if (kind === 0) {
      if (s >= 0 && e <= t) completedWrites++;
      if (s <= t && t < e) inflightWrites++;

      if (t < s - APPROACH_S || t > e + EXIT_S) continue;

      if (t < s) {
        // During the freeze, arrivals join the queue when scheduled;
        // drawing them approaching would fly them through the queue.
        if (run.mode === "normal" && t >= 0) continue;
        const frac = (t - (s - APPROACH_S)) / APPROACH_S;
        const x = spawnX + frac * (gateX - 18 - spawnX);
        const yOffset = ((i % 7) - 3) * 6;
        ctx.fillStyle = COLORS.ink;
        ctx.fillRect(x, writeMidY + yOffset, dotSize, dotSize);
      } else if (t < e) {
        const waitDur = e - s;
        if (run.mode === "normal" && waitDur > 0.08) {
          const col = Math.floor(queueIndex / rowsPerCol);
          const row = queueIndex % rowsPerCol;
          const x = queueAnchorX - col * colPitch - dotSize;
          const y = queueBaseY - row * rowPitch - dotSize;
          queueIndex++;
          if (x >= spawnX - 4) {
            ctx.fillStyle = COLORS.blocked;
            ctx.fillRect(x, y, dotSize, dotSize);
          }
        } else {
          const frac = waitDur > 0 ? (t - s) / waitDur : 0.5;
          const x = gateX - 10 + frac * 22;
          const yOffset = ((i % 5) - 2) * 7;
          ctx.fillStyle = COLORS.pass;
          ctx.fillRect(x, writeMidY + yOffset, dotSize, dotSize);
        }
      } else {
        // Baseline completions must not drift past the gate during the freeze.
        if (e < 0 && t >= 0) continue;
        const frac = (t - e) / EXIT_S;
        const x = gateX + 10 + frac * (exitX - (gateX + 10));
        const yOffset = ((i % 9) - 4) * 5;
        ctx.fillStyle = COLORS.pass;
        ctx.fillRect(x, writeMidY + yOffset, dotSize, dotSize);
      }
    } else {
      if (s >= 0 && e <= t) completedReads++;
      if (s <= t && t < e) inflightReads++;

      if (t < s - APPROACH_S || t > e + EXIT_S) continue;

      if (freezeReads) {
        if (t < s) {
          if (t >= 0) continue;
          const frac = (t - (s - APPROACH_S)) / APPROACH_S;
          const x = spawnX + frac * (gateX - 18 - spawnX);
          const yOffset = ((i % 3) - 1) * 5;
          ctx.fillStyle = COLORS.read;
          ctx.fillRect(x, readMidY + yOffset, dotSize, dotSize);
        } else if (t < e) {
          const waitDur = e - s;
          if (waitDur > 0.08) {
            const col = Math.floor(readQueueIndex / readRowsPerCol);
            const row = readQueueIndex % readRowsPerCol;
            const x = queueAnchorX - col * colPitch - dotSize;
            const y = readQueueBaseY - row * rowPitch - dotSize;
            readQueueIndex++;
            if (x >= spawnX - 4) {
              ctx.fillStyle = COLORS.blocked;
              ctx.fillRect(x, y, dotSize, dotSize);
            }
          } else {
            const frac = waitDur > 0 ? (t - s) / waitDur : 0.5;
            const x = gateX - 10 + frac * 22;
            const yOffset = ((i % 3) - 1) * 5;
            ctx.fillStyle = COLORS.read;
            ctx.fillRect(x, readMidY + yOffset, dotSize, dotSize);
          }
        } else {
          if (e < 0 && t >= 0) continue;
          const frac = (t - e) / EXIT_S;
          const x = gateX + 10 + frac * (exitX - (gateX + 10));
          const yOffset = ((i % 3) - 1) * 5;
          ctx.fillStyle = COLORS.read;
          ctx.fillRect(x, readMidY + yOffset, dotSize, dotSize);
        }
      } else {
        let x = spawnX;
        if (t < s) {
          const frac = (t - (s - APPROACH_S)) / APPROACH_S;
          x = spawnX + frac * (gateX - spawnX);
        } else if (t < e) {
          x = gateX;
        } else {
          const frac = (t - e) / EXIT_S;
          x = gateX + frac * (exitX - gateX);
        }
        const yOffset = ((readSlot % 3) - 1) * 5;
        readSlot++;
        ctx.fillStyle = COLORS.read;
        ctx.fillRect(x, readMidY + yOffset, 3, 3);
      }
    }
  }

  return {
    inflightWrites,
    completedWrites,
    inflightReads,
    completedReads,
    waitingSessions: lock.waitingSessions,
    progress,
    lockLabel: lock.lockLabel,
    lockState: lock.lockState,
    buildActive: lock.buildActive,
  };
}
