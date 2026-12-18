const EFFORT_LEVEL = {
  XS: 1,
  S: 2,
  M: 3,
  L: 4,
  XL: 5,
};

const IMPACT_SCORE = {
  P0: 5,
  P1: 4,
  P2: 3,
  P3: 2,
};

export const ENERGY_LEVELS = ['low', 'medium', 'high'];
export const TIME_AVAIL_OPTIONS = ['15m', '30m', '1h', '2h', '4h', 'any'];

function getImpactScore(meta) {
  if (meta.impact && IMPACT_SCORE[meta.impact] !== undefined) {
    return IMPACT_SCORE[meta.impact];
  }
  return Number(meta.imp) || 3;
}

/**
 * Parse time string like "30m", "2h", "1d", "1w" into minutes.
 */
export function parseTimeMinutes(timeStr) {
  const s = String(timeStr || '2h').trim().toLowerCase();
  const m = s.match(/^(\d+(?:\.\d+)?)(m|h|d|w)$/);
  if (!m) return 120;
  const val = parseFloat(m[1]);
  switch (m[2]) {
    case 'm': return val;
    case 'h': return val * 60;
    case 'd': return val * 480;
    case 'w': return val * 2400;
    default: return 120;
  }
}

/**
 * Compute recommendation score (0..100) tailored to the user's current energy and time available.
 */
export function scoreTask(task, { energy = 'medium', availableTime = 'any' } = {}) {
  const { effort, time, fun } = task.meta;
  const imp = getImpactScore(task.meta); // 2..5
  const effortNum = EFFORT_LEVEL[effort] ?? 3; // 1..5
  const effortEase = 6 - effortNum; // 5 (XS) .. 1 (XL)
  const taskMinutes = parseTimeMinutes(time);

  // Energy-aware weighting
  let wImp = 0.40;
  let wFun = 0.25;
  let wEffort = 0.20;
  let effortFit = effortEase;

  if (energy === 'low') {
    // Low energy: prioritize easy wins and high fun, avoid heavy-lift tasks
    wImp = 0.25;
    wFun = 0.35;
    wEffort = 0.40;
    effortFit = effortEase; // XS=5, S=4, M=3, L=2, XL=1
  } else if (energy === 'high') {
    // High energy: lean into high-impact and meatier M/L tasks
    wImp = 0.55;
    wFun = 0.20;
    wEffort = 0.25;
    // Slight preference for substantive tasks (M/L) when energized, still fine with S/XS
    effortFit = effortNum >= 3 ? 4.5 : 3.5;
  }

  // Time-available fit (1..5)
  let timeFit = 4;
  let fitsTime = true;
  if (availableTime && availableTime !== 'any') {
    const availMinutes = parseTimeMinutes(availableTime);
    if (taskMinutes <= availMinutes) {
      // Fits cleanly; tasks closer to using the available window get a slight sweet-spot bonus
      const ratio = taskMinutes / availMinutes;
      timeFit = ratio >= 0.4 ? 5 : 4.3;
    } else {
      fitsTime = false;
      const overRatio = taskMinutes / availMinutes;
      timeFit = overRatio <= 1.5 ? 2 : 1;
    }
  } else {
    // No time cap: mild preference for shorter tasks
    timeFit = taskMinutes <= 60 ? 4.5 : taskMinutes <= 240 ? 3.5 : 2.5;
  }

  const wTime = availableTime && availableTime !== 'any' ? 0.30 : 0.12;
  const totalW = wImp + wFun + wEffort + wTime;

  let raw =
    (imp * wImp + fun * wFun + effortFit * wEffort + timeFit * wTime) / totalW;

  // Strongly demote tasks that exceed the available time window
  if (!fitsTime) {
    raw -= 1.25;
  }

  const score = Math.round(((raw - 1) / 4) * 100);
  return {
    score: Math.max(0, Math.min(100, score)),
    fitsTime,
    breakdown: {
      imp,
      fun,
      effortEase,
      timeFit,
      taskMinutes,
    },
  };
}

/**
 * Return open tasks ranked by recommendation score for the user's energy & available time.
 */
export function prioritizeTasks(tasks, { energy = 'medium', availableTime = 'any' } = {}) {
  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);

  const ranked = open
    .map((task) => {
      const { score, fitsTime, breakdown } = scoreTask(task, { energy, availableTime });
      return {
        ...task,
        score,
        fitsTime,
        breakdown,
      };
    })
    .sort((a, b) => {
      if (a.fitsTime !== b.fitsTime) return a.fitsTime ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      if (b.breakdown.imp !== a.breakdown.imp) return b.breakdown.imp - a.breakdown.imp;
      return a.breakdown.taskMinutes - b.breakdown.taskMinutes;
    });

  return {
    top5: ranked.slice(0, 5),
    allOpen: ranked,
    doneCount: done.length,
    energy,
    availableTime,
  };
}
