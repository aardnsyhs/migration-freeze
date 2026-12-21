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
    const suffix = waitingSessions > 0 ? ` · ${waitingSessions} waiting` : "";
    if (run.mode === "normal") {
      const base = scenario === "not-null" ? "AccessExclusiveLock" : "ShareLock";
      return {
        lockLabel: `Door locked (${base})${suffix}`,
        shortLockName: base,
        lockState: "blocked",
        waitingSessions,
        buildActive,
      };
    }
    const base =
      scenario === "not-null"
        ? "ShareUpdateExclusiveLock, validate step"
        : "ShareUpdateExclusiveLock";
    return {
      lockLabel: `Door open (${base})${suffix}`,
      shortLockName: "ShareUpdateExclusiveLock",
      lockState: "concurrent",
      waitingSessions,
      buildActive,
    };
  }

  if (t >= run.durationS) {
    return {
      lockLabel: "Door open (lock released)",
      shortLockName: "Released",
      lockState: "idle",
      waitingSessions: 0,
      buildActive: false,
    };
  }

  return {
    lockLabel: "Door open (before change)",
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
  const compact = width < 440;
  const topBarY = 12;
  const topBarH = 4;
  const laneTop = 64;
  const readLaneH = freezeReads ? 64 : 44;
  const writeLaneBottom = height - readLaneH - 18;
  const writeLaneH = Math.max(108, writeLaneBottom - laneTop);
  const readLaneTop = writeLaneBottom + 10;
  const gateX = Math.round(width * 0.62);
  const spawnX = padX;
  const exitX = width - padX;

  const progress = t < 0 ? 0 : clamp(t / run.durationS, 0, 1);
  const lock = getLockState(run, scenario, t);

  // Subtle before-gate vs after-gate zone tints so the barrier divides two states.
  ctx.fillStyle =
    lock.lockState === "blocked"
      ? "rgba(229, 67, 53, 0.04)"
      : "rgba(255, 255, 255, 0.015)";
  ctx.fillRect(spawnX, laneTop, gateX - spawnX, readLaneTop + readLaneH - 4 - laneTop);
  ctx.fillStyle = "rgba(31, 157, 115, 0.045)";
  ctx.fillRect(gateX, laneTop, exitX - gateX, readLaneTop + readLaneH - 4 - laneTop);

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
    topBarY + topBarH + 7
  );

  // Completed zone label on the exit side of the gate.
  ctx.textAlign = "right";
  ctx.fillStyle = COLORS.pass;
  ctx.fillText("orders done ▸", exitX, laneTop + 2);
  ctx.textAlign = "left";

  // Direct gate label anchored above the barrier line: plain state first, lock name secondary.
  const gatePlain =
    lock.lockState === "blocked"
      ? "door locked"
      : lock.lockState === "concurrent"
      ? "door open"
      : lock.shortLockName === "Released"
      ? "change done"
      : "door open";
  const gateLabelText =
    lock.lockState === "idle" || compact
      ? gatePlain
      : `${gatePlain} (${lock.shortLockName})`;
  const gateLabelW = ctx.measureText(gateLabelText).width;
  const gateLabelX = clamp(gateX - gateLabelW / 2, padX, exitX - gateLabelW);
  ctx.fillStyle =
    lock.lockState === "blocked"
      ? COLORS.blocked
      : lock.lockState === "concurrent"
      ? COLORS.pass
      : COLORS.muted;
  ctx.fillText(gateLabelText, gateLabelX, laneTop - 21);
  ctx.strokeStyle = ctx.fillStyle;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(gateX, laneTop - 6);
  ctx.lineTo(gateX, laneTop);
  ctx.stroke();

  // Subtle horizontal divider separating write and read lanes.
  ctx.strokeStyle = COLORS.rule;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX, readLaneTop - 5);
  ctx.lineTo(width - padX, readLaneTop - 5);
  ctx.stroke();

  // Write lane entry label + left-to-right flow chevrons.
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(
    compact ? "new orders, 1 dot" : "new orders, one dot each",
    padX,
    laneTop + 2
  );
  const arrowY = laneTop + writeLaneH * 0.55;
  ctx.strokeStyle = "rgba(143, 152, 163, 0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(padX + 2, arrowY);
  ctx.lineTo(gateX - 18, arrowY);
  ctx.stroke();
  for (let cx = padX + 24; cx < gateX - 24; cx += 48) {
    ctx.beginPath();
    ctx.moveTo(cx - 4, arrowY - 3.5);
    ctx.lineTo(cx, arrowY);
    ctx.lineTo(cx - 4, arrowY + 3.5);
    ctx.stroke();
  }
  // Short exit-zone directional cue after the barrier.
  ctx.strokeStyle = "rgba(31, 157, 115, 0.32)";
  ctx.beginPath();
  ctx.moveTo(gateX + 14, arrowY);
  ctx.lineTo(exitX - 4, arrowY);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(exitX - 9, arrowY - 3.5);
  ctx.lineTo(exitX - 4, arrowY);
  ctx.lineTo(exitX - 9, arrowY + 3.5);
  ctx.stroke();

  // Read lane identity (left) and dynamic state (right of gate).
  ctx.fillStyle = COLORS.muted;
  ctx.fillText(compact ? "viewing orders" : "people viewing orders", padX, readLaneTop + 2);
  ctx.textAlign = "right";
  const readsBlockedNow = freezeReads && lock.lockState === "blocked";
  ctx.fillStyle = readsBlockedNow ? COLORS.blocked : COLORS.read;
  ctx.fillText(
    readsBlockedNow ? "viewing is stuck too" : "viewing still works",
    exitX,
    readLaneTop + 2
  );
  ctx.textAlign = "left";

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
  // Reserve headroom above the queue so the callout box never overlaps the top dot row.
  const usableQueueH = Math.max(40, writeLaneH - (compact ? 48 : 42));
  const rowsPerCol = Math.max(6, Math.floor(usableQueueH / rowPitch));
  const readUsableH = Math.max(24, readLaneH - 22);
  const readRowsPerCol = Math.max(4, Math.floor(readUsableH / rowPitch));
  const queueAnchorX = gateX - 11;
  const queueBaseY = writeLaneBottom - 6;
  const readQueueBaseY = readLaneTop + readLaneH - 8;

  const writeMidY = laneTop + writeLaneH * 0.55;
  const readMidY = readLaneTop + readLaneH * 0.62;

  // Pick one deterministic representative write to follow: the earliest write
  // arriving at or after t=0 (requests are not sorted by arrival, so scan all).
  let followIdx = -1;
  let followS = Infinity;
  for (let i = 0; i < run.requests.length; i++) {
    const [kind, s] = run.requests[i];
    if (kind === 0 && s >= 0 && s < followS) {
      followS = s;
      followIdx = i;
    }
  }
  let followPos: { x: number; y: number; s: number; e: number; waiting: boolean } | null = null;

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
            if (i === followIdx) followPos = { x, y, s, e, waiting: true };
          }
        } else {
          const frac = waitDur > 0 ? (t - s) / waitDur : 0.5;
          const x = gateX - 10 + frac * 22;
          const yOffset = ((i % 5) - 2) * 7;
          drawDot(x, writeMidY + yOffset, rad, COLORS.pass);
          if (i === followIdx) followPos = { x, y: writeMidY + yOffset, s, e, waiting: false };
        }
      } else {
        const frac = clamp((t - e) / EXIT_S, 0, 1);
        const x = gateX + 12 + frac * (exitX - (gateX + 12));
        const yOffset = ((i % 9) - 4) * 5;
        drawDot(x, writeMidY + yOffset, rad, COLORS.pass, 1 - frac * 0.85);
        if (i === followIdx) followPos = { x, y: writeMidY + yOffset, s, e, waiting: false };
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

  // Queue callout with leader line pointing to the blocked write queue without covering dots.
  if (run.mode === "normal" && lock.lockState === "blocked" && queuedWriteTotal >= 5) {
    const colCount = Math.ceil(queuedWriteTotal / rowsPerCol);
    const queueLeftX = Math.max(spawnX, queueAnchorX - (colCount - 1) * colPitch - baseRadius * 2);
    const filledRows = Math.min(queuedWriteTotal, rowsPerCol);
    const queueTopY = queueBaseY - (filledRows - 1) * rowPitch - baseRadius * 2;
    const primaryText = compact
      ? `${inflightWrites} orders stuck`
      : `${inflightWrites} orders stuck waiting`;
    const secondaryText = compact ? "" : ` (${lock.shortLockName})`;
    ctx.font = '11px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
    const primaryW = ctx.measureText(primaryText).width;
    const secondaryW = secondaryText ? ctx.measureText(secondaryText).width : 0;
    const textW = primaryW + secondaryW;

    const aboveY = Math.min(laneTop + 20, queueTopY - 22);
    const placeLeft = aboveY < laneTop + 16 && queueLeftX - textW - 14 >= padX;
    const anchorX = placeLeft
      ? queueLeftX - 8
      : clamp((queueLeftX + queueAnchorX) / 2, padX + textW / 2, gateX - 14 - textW / 2);
    const textX = placeLeft
      ? clamp(queueLeftX - textW - 14, padX, gateX - textW - 18)
      : anchorX - textW / 2;
    const textY = placeLeft
      ? clamp(queueTopY + 4, laneTop + 20, writeLaneBottom - 16)
      : Math.max(laneTop + 18, aboveY);
    const targetX = placeLeft ? queueLeftX - 2 : clamp(anchorX, queueLeftX + 2, queueAnchorX - 2);
    const targetY = placeLeft ? textY + 6 : queueTopY - 4;

    ctx.strokeStyle = "rgba(229, 67, 53, 0.72)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (placeLeft) {
      ctx.moveTo(textX + textW + 4, textY + 6);
      ctx.lineTo(targetX, targetY);
    } else if (targetY > textY + 14) {
      ctx.moveTo(targetX, textY + 14);
      ctx.lineTo(targetX, targetY);
    }
    ctx.stroke();

    ctx.fillStyle = COLORS.blocked;
    ctx.beginPath();
    ctx.arc(targetX, targetY, 2, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "rgba(16, 20, 24, 0.92)";
    ctx.fillRect(textX - 3, textY - 2, textW + 6, 15);
    ctx.fillStyle = COLORS.blocked;
    ctx.fillText(primaryText, textX, textY);
    if (secondaryText) {
      ctx.fillStyle = COLORS.muted;
      ctx.fillText(secondaryText, textX + primaryW, textY);
    }
  }

  // Followed order: outlined ring dot (distinct by shape) + live duration badge in lower-left.
  if (followIdx >= 0) {
    const [, fs, fe] = run.requests[followIdx];
    if (t >= fs) {
      const waitingNow = t < fe;
      const totalDur = fe - fs;
      const elapsedDur = t - fs;
      const fmtDur = (d: number): string =>
        d < 0.05 ? `${Math.max(1, Math.round(d * 1000))} ms` : `${d.toFixed(2)}s`;

      const badgeText = waitingNow
        ? compact
          ? `order: ${elapsedDur.toFixed(2)}s wait`
          : `this order: waiting ${elapsedDur.toFixed(2)}s`
        : compact
        ? `order: ${fmtDur(totalDur)}`
        : `this order: done in ${fmtDur(totalDur)}`;

      const badgeColor = waitingNow && run.mode === "normal" ? COLORS.ink : COLORS.pass;

      if (followPos) {
        ctx.save();
        ctx.strokeStyle = COLORS.ink;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(followPos.x, followPos.y, baseRadius + 3.2, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }

      ctx.font = '11px "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
      const bw = ctx.measureText(badgeText).width;
      const bx = padX;
      const by = writeLaneBottom - 20;

      if (followPos) {
        ctx.save();
        ctx.strokeStyle = "rgba(238, 240, 242, 0.5)";
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(bx + bw + 5, by + 6);
        ctx.lineTo(followPos.x, followPos.y);
        ctx.stroke();
        ctx.restore();
      }

      ctx.fillStyle = "rgba(16, 20, 24, 0.92)";
      ctx.fillRect(bx - 3, by - 2, bw + 10, 16);
      ctx.strokeStyle = waitingNow && run.mode === "normal" ? "rgba(238,240,242,0.45)" : COLORS.pass;
      ctx.lineWidth = 1;
      ctx.strokeRect(bx - 3, by - 2, bw + 10, 16);
      ctx.fillStyle = badgeColor;
      ctx.fillText(badgeText, bx + 2, by);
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
