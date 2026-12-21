import type { PanelSnapshot, RunTrace, ScenarioName } from "./types";

const APPROACH_S = 0.55;
const EXIT_S = 0.55;

const COLORS = {
  bg: "#101418",
  ink: "#eef0f2",
  muted: "#8f98a3",
  rule: "#262d36",
  track: "#1f262e",
  write: "#d8dee6",
  blocked: "#e54335",
  blockedStripeBg: "#2e110e",
  pass: "#1f9d73",
  read: "#5b93c2",
};

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function queueDensityColor(queuePos: number, queueTotal: number): string {
  // Tail of the queue is paler red; the front against the barrier is saturated red.
  const t = queueTotal <= 1 ? 1 : 1 - queuePos / (queueTotal - 1);
  const r = Math.round(238 + (229 - 238) * t);
  const g = Math.round(166 + (67 - 166) * t);
  const b = Math.round(158 + (53 - 158) * t);
  return `rgb(${r},${g},${b})`;
}

function dotRadius(seed: number, base: number): number {
  return base + ((seed % 3) - 1) * 0.35;
}

function drawHazardBarrier(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - w / 2, y, w, h);
  ctx.clip();

  ctx.fillStyle = COLORS.blockedStripeBg;
  ctx.fillRect(x - w / 2, y, w, h);

  ctx.strokeStyle = COLORS.blocked;
  ctx.lineWidth = 3;
  for (let sy = y - h; sy < y + h + w; sy += 9) {
    ctx.beginPath();
    ctx.moveTo(x - w / 2 - 2, sy);
    ctx.lineTo(x + w / 2 + 2, sy + w + 4);
    ctx.stroke();
  }
  ctx.restore();

  ctx.strokeStyle = COLORS.blocked;
  ctx.lineWidth = 1;
  ctx.strokeRect(x - w / 2, y, w, h);
}

function drawOpenGate(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  h: number,
  gap: number,
  color: string
): void {
  const mid = y + h / 2;
  const topEnd = Math.max(y, mid - gap / 2);
  const botStart = Math.min(y + h, mid + gap / 2);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x, topEnd);
  ctx.moveTo(x, botStart);
  ctx.lineTo(x, y + h);
  ctx.stroke();
}

function getLockState(
  run: RunTrace,
  scenario: ScenarioName,
  t: number
): {
  lockLabel: string;
  shortLockName: string;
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
        shortLockName: base,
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
      shortLockName:
        scenario === "not-null"
          ? "ShareUpdateExclusiveLock"
          : "ShareUpdateExclusiveLock",
      lockState: "concurrent",
      waitingSessions,
      buildActive,
    };
  }

  if (t >= run.durationS) {
    return {
      lockLabel: "Released",
      shortLockName: "Released",
      lockState: "idle",
      waitingSessions: 0,
      buildActive: false,
    };
  }

  return {
    lockLabel: "No migration lock",
    shortLockName: "Open",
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
  const topBarH = 4;
  const laneTop = 48;
  const readLaneH = freezeReads ? 62 : 42;
  const writeLaneBottom = height - readLaneH - 18;
  const writeLaneH = Math.max(96, writeLaneBottom - laneTop);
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
      : COLORS.muted;
  ctx.fillRect(padX, topBarY, (width - padX * 2) * progress, topBarH);

  ctx.font = '11px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = COLORS.muted;
  ctx.textBaseline = "top";
  const elapsed = t < 0 ? 0 : Math.min(t, run.durationS);
  const stepLabel = scenario === "not-null" ? "run" : "build";
  ctx.fillText(
    `${stepLabel} ${elapsed.toFixed(2)}s / ${run.durationS.toFixed(2)}s`,
    padX,
    topBarY + topBarH + 8
  );

  ctx.textAlign = "right";
  const gateHeader =
    lock.lockState === "blocked"
      ? freezeReads
        ? `READ + WRITE GATE BLOCKED · ${lock.shortLockName}`
        : `WRITE GATE BLOCKED · ${lock.shortLockName}`
      : lock.lockState === "concurrent"
      ? `GATE OPEN · ${lock.shortLockName}`
      : lock.shortLockName;
  ctx.fillStyle =
    lock.lockState === "blocked"
      ? COLORS.blocked
      : lock.lockState === "concurrent"
      ? COLORS.pass
      : COLORS.muted;
  ctx.fillText(gateHeader, width - padX, topBarY + topBarH + 8);
  ctx.textAlign = "left";

  // Subtle horizontal divider separating write and read lanes.
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, readLaneTop - 5);
  ctx.lineTo(width - padX, readLaneTop - 5);
  ctx.stroke();

  ctx.font = '11px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = COLORS.muted;
  ctx.fillText("Writes", padX, laneTop);
  ctx.fillText("Reads (PK select)", padX, readLaneTop + 2);

  // Physical barrier for writes.
  if (lock.lockState === "blocked") {
    drawHazardBarrier(ctx, gateX, laneTop, 10, writeLaneBottom - laneTop);
  } else if (lock.lockState === "concurrent") {
    drawOpenGate(ctx, gateX, laneTop, writeLaneBottom - laneTop, Math.min(46, writeLaneH * 0.44), COLORS.pass);
  } else {
    drawOpenGate(ctx, gateX, laneTop, writeLaneBottom - laneTop, Math.min(46, writeLaneH * 0.44), COLORS.rule);
  }

  // Physical barrier for reads (hazard only during direct SET NOT NULL).
  if (freezeReads && lock.lockState === "blocked") {
    drawHazardBarrier(ctx, gateX, readLaneTop, 10, readLaneH - 4);
  } else {
    drawOpenGate(ctx, gateX, readLaneTop, readLaneH - 4, Math.min(24, readLaneH * 0.56), COLORS.rule);
  }

  let inflightWrites = 0;
  let completedWrites = 0;
  let inflightReads = 0;
  let completedReads = 0;

  const baseRadius = width < 480 ? 2.1 : 2.5;
  const colPitch = width < 480 ? 6.5 : 7.5;
  const rowPitch = width < 480 ? 6.5 : 7.5;
  const usableQueueH = Math.max(40, writeLaneH - 24);
  const rowsPerCol = Math.max(6, Math.floor(usableQueueH / rowPitch));
  const readUsableH = Math.max(24, readLaneH - 22);
  const readRowsPerCol = Math.max(4, Math.floor(readUsableH / rowPitch));
  const queueAnchorX = gateX - 11;
  const queueBaseY = writeLaneBottom - 6;
  const readQueueBaseY = readLaneTop + readLaneH - 8;

  const writeMidY = laneTop + writeLaneH * 0.55;
  const readMidY = readLaneTop + readLaneH * 0.62;

  // Count queued write/read totals first so density color ramps from tail to gate.
  let queuedWriteTotal = 0;
  let queuedReadTotal = 0;
  for (let i = 0; i < run.requests.length; i++) {
    const [kind, s, e] = run.requests[i];
    if (s <= t && t < e && e - s > 0.08) {
      if (kind === 0 && run.mode === "normal") queuedWriteTotal++;
      if (kind === 1 && freezeReads) queuedReadTotal++;
    }
  }

  let queueIndex = 0;
  let readQueueIndex = 0;
  let readSlot = 0;

  const drawDot = (x: number, y: number, r: number, color: string, alpha = 1): void => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  };

  for (let i = 0; i < run.requests.length; i++) {
    const [kind, s, e] = run.requests[i];

    if (kind === 0) {
      if (s >= 0 && e <= t) completedWrites++;
      if (s <= t && t < e) inflightWrites++;

      if (t < s - APPROACH_S || t > e + EXIT_S) continue;
      // Keep baseline completions out of the paused reduced-motion freeze frame.
      if (e <= t && s < 0 && t >= 0) continue;

      const rad = dotRadius(i, baseRadius);

      if (t < s) {
        if (run.mode === "normal" && t >= 0) continue;
        const frac = (t - (s - APPROACH_S)) / APPROACH_S;
        const x = spawnX + frac * (gateX - 18 - spawnX);
        const yOffset = ((i % 7) - 3) * 6;
        drawDot(x, writeMidY + yOffset, rad, COLORS.write);
      } else if (t < e) {
        const waitDur = e - s;
        if (run.mode === "normal" && waitDur > 0.08) {
          const col = Math.floor(queueIndex / rowsPerCol);
          const row = queueIndex % rowsPerCol;
          const x = queueAnchorX - col * colPitch - rad;
          const y = queueBaseY - row * rowPitch - rad;
          const color = queueDensityColor(queueIndex, queuedWriteTotal);
          queueIndex++;
          if (x >= spawnX - 4) {
            drawDot(x, y, rad, color);
          }
        } else {
          const frac = waitDur > 0 ? (t - s) / waitDur : 0.5;
          const x = gateX - 10 + frac * 22;
          const yOffset = ((i % 5) - 2) * 7;
          drawDot(x, writeMidY + yOffset, rad, COLORS.pass);
        }
      } else {
        const frac = clamp((t - e) / EXIT_S, 0, 1);
        const x = gateX + 12 + frac * (exitX - (gateX + 12));
        const yOffset = ((i % 9) - 4) * 5;
        drawDot(x, writeMidY + yOffset, rad, COLORS.pass, 1 - frac * 0.85);
      }
    } else {
      if (s >= 0 && e <= t) completedReads++;
      if (s <= t && t < e) inflightReads++;

      if (t < s - APPROACH_S || t > e + EXIT_S) continue;
      if (e <= t && s < 0 && t >= 0) continue;

      const rad = dotRadius(i, baseRadius - 0.35);

      if (freezeReads) {
        if (t < s) {
          if (t >= 0) continue;
          const frac = (t - (s - APPROACH_S)) / APPROACH_S;
          const x = spawnX + frac * (gateX - 18 - spawnX);
          const yOffset = ((i % 3) - 1) * 5;
          drawDot(x, readMidY + yOffset, rad, COLORS.read);
        } else if (t < e) {
          const waitDur = e - s;
          if (waitDur > 0.08) {
            const col = Math.floor(readQueueIndex / readRowsPerCol);
            const row = readQueueIndex % readRowsPerCol;
            const x = queueAnchorX - col * colPitch - rad;
            const y = readQueueBaseY - row * rowPitch - rad;
            const color = queueDensityColor(readQueueIndex, queuedReadTotal);
            readQueueIndex++;
            if (x >= spawnX - 4) {
              drawDot(x, y, rad, color);
            }
          } else {
            const frac = waitDur > 0 ? (t - s) / waitDur : 0.5;
            const x = gateX - 10 + frac * 22;
            const yOffset = ((i % 3) - 1) * 5;
            drawDot(x, readMidY + yOffset, rad, COLORS.read);
          }
        } else {
          const frac = clamp((t - e) / EXIT_S, 0, 1);
          const x = gateX + 12 + frac * (exitX - (gateX + 12));
          const yOffset = ((i % 3) - 1) * 5;
          drawDot(x, readMidY + yOffset, rad, COLORS.read, 1 - frac * 0.85);
        }
      } else {
        let x = spawnX;
        let alpha = 1;
        if (t < s) {
          const frac = (t - (s - APPROACH_S)) / APPROACH_S;
          x = spawnX + frac * (gateX - spawnX);
        } else if (t < e) {
          x = gateX;
        } else {
          const frac = clamp((t - e) / EXIT_S, 0, 1);
          x = gateX + frac * (exitX - gateX);
          alpha = 1 - frac * 0.85;
        }
        const yOffset = ((readSlot % 3) - 1) * 5;
        readSlot++;
        drawDot(x, readMidY + yOffset, rad, COLORS.read, alpha);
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
