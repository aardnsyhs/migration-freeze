import type { PanelSnapshot, RunTrace } from "./types";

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

function getLockState(run: RunTrace, t: number): {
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
    if (run.mode === "normal") {
      return {
        lockLabel:
          waitingSessions > 0
            ? `ShareLock (${waitingSessions} waiting)`
            : "ShareLock",
        lockState: "blocked",
        waitingSessions,
        buildActive,
      };
    }
    return {
      lockLabel: "ShareUpdateExclusiveLock",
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
    lockLabel: "No build lock",
    lockState: "idle",
    waitingSessions: 0,
    buildActive: false,
  };
}

export function renderPanel(
  canvas: HTMLCanvasElement,
  run: RunTrace,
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

  const padX = 16;
  const topBarY = 14;
  const topBarH = 6;
  const laneTop = 44;
  const readLaneH = 38;
  const writeLaneBottom = height - readLaneH - 18;
  const writeLaneH = Math.max(90, writeLaneBottom - laneTop);
  const readLaneTop = writeLaneBottom + 10;
  const gateX = Math.round(width * 0.62);
  const spawnX = padX;
  const exitX = width - padX;

  const progress = t < 0 ? 0 : clamp(t / run.durationS, 0, 1);
  const lock = getLockState(run, t);

  // Migration progress bar at top of canvas.
  ctx.fillStyle = COLORS.track;
  ctx.fillRect(padX, topBarY, width - padX * 2, topBarH);
  ctx.fillStyle = lock.lockState === "blocked" ? COLORS.blocked : lock.lockState === "concurrent" ? COLORS.pass : COLORS.ink;
  ctx.fillRect(padX, topBarY, (width - padX * 2) * progress, topBarH);

  ctx.font = '11px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = COLORS.muted;
  ctx.textBaseline = "top";
  const elapsed = t < 0 ? 0 : Math.min(t, run.durationS);
  const buildText = `build ${elapsed.toFixed(2)}s / ${run.durationS.toFixed(2)}s`;
  ctx.fillText(buildText, padX, topBarY + topBarH + 6);

  ctx.textAlign = "right";
  const gateHeader =
    lock.lockState === "blocked"
      ? "WRITE GATE BLOCKED"
      : lock.lockState === "concurrent"
      ? "WRITE GATE OPEN"
      : "WRITE GATE";
  ctx.fillStyle =
    lock.lockState === "blocked"
      ? COLORS.blocked
      : lock.lockState === "concurrent"
      ? COLORS.pass
      : COLORS.muted;
  ctx.fillText(gateHeader, width - padX, topBarY + topBarH + 6);
  ctx.textAlign = "left";

  // Lane divider between writes and reads.
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, readLaneTop - 5);
  ctx.lineTo(width - padX, readLaneTop - 5);
  ctx.stroke();

  // Subtle lane labels.
  ctx.font = '10px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
  ctx.fillStyle = COLORS.muted;
  ctx.fillText("WRITES", padX, laneTop);
  ctx.fillText("READS (PK SELECT)", padX, readLaneTop + 2);

  // Gate line.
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

  // Reads stay unblocked across the gate; mark read gate subtly.
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gateX, readLaneTop);
  ctx.lineTo(gateX, readLaneTop + readLaneH - 4);
  ctx.stroke();

  let inflightWrites = 0;
  let completedWrites = 0;
  let queueIndex = 0;
  let readSlot = 0;

  const dotSize = width < 480 ? 3.5 : 4;
  const colPitch = width < 480 ? 6 : 7;
  const rowPitch = width < 480 ? 6 : 7;
  const usableQueueH = Math.max(40, writeLaneH - 22);
  const rowsPerCol = Math.max(6, Math.floor(usableQueueH / rowPitch));
  const queueAnchorX = gateX - 8;
  const queueBaseY = writeLaneBottom - 6;

  // Centerline for unblocked writes.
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
        // Approaching the gate.
        const frac = (t - (s - APPROACH_S)) / APPROACH_S;
        const x = spawnX + frac * (gateX - 18 - spawnX);
        const yOffset = ((i % 7) - 3) * 6;
        ctx.fillStyle = COLORS.ink;
        ctx.fillRect(x, writeMidY + yOffset, dotSize, dotSize);
      } else if (t < e) {
        const waitDur = e - s;
        if (run.mode === "normal" && waitDur > 0.08) {
          // Stacked behind the ShareLock gate in arrival order.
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
        // Completed and draining out past the gate.
        const frac = (t - e) / EXIT_S;
        const x = gateX + 10 + frac * (exitX - (gateX + 10));
        const yOffset = ((i % 9) - 4) * 5;
        ctx.fillStyle = COLORS.pass;
        ctx.fillRect(x, writeMidY + yOffset, dotSize, dotSize);
      }
    } else {
      if (t < s - APPROACH_S || t > e + EXIT_S) continue;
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
      const yOffset = (readSlot % 3 - 1) * 5;
      readSlot++;
      ctx.fillStyle = COLORS.read;
      ctx.fillRect(x, readMidY + yOffset, 3, 3);
    }
  }

  return {
    inflightWrites,
    completedWrites,
    waitingSessions: lock.waitingSessions,
    progress,
    lockLabel: lock.lockLabel,
    lockState: lock.lockState,
    buildActive: lock.buildActive,
  };
}
