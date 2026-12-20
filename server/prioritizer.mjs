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
export const TIME_AVAIL_OPTIONS = ['30m', '2h', '2h+'];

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
export function scoreTask(task, { energy = 'medium', availableTime = '2h+' } = {}) {
  const { effort, time, fun } = task.meta;
  const imp = getImpactScore(task.meta); // 2..5
  const effortNum = EFFORT_LEVEL[effort] ?? 3; // 1..5
  const effortEase = 6 - effortNum; // 5 (XS) .. 1 (XL)
  const taskMinutes = parseTimeMinutes(time);

  // Energy-aware weighting
  let wImp = 0.40;
  let wFun = 0.25;
  let wEffort = 0.20;
  let effortFit = { 1: 4.0, 2: 4.5, 3: 4.0, 4: 2.5, 5: 1.5 }[effortNum] ?? 3.5;

  if (energy === 'low') {
    // Low energy: heavily favor XS/S quick wins; demote L/XL heavy lifts
    wImp = 0.20;
    wFun = 0.25;
    wEffort = 0.55;
    effortFit = { 1: 5.5, 2: 4.2, 3: 2.5, 4: 1.2, 5: 0.5 }[effortNum] ?? 2.5;
  } else if (energy === 'high') {
    // High energy: prioritize L/XL deep tasks you wouldn't otherwise have energy to tackle
    wImp = 0.35;
    wFun = 0.15;
    wEffort = 0.50;
    effortFit = { 1: 1.2, 2: 2.0, 3: 3.5, 4: 5.0, 5: 5.5 }[effortNum] ?? 3.5;
  }

  // Time-available fit (1..5)
  let timeFit = 4;
  let fitsTime = true;
  if (availableTime === '30m' || availableTime === '2h') {
    const availMinutes = parseTimeMinutes(availableTime);
    if (taskMinutes <= availMinutes) {
      const ratio = taskMinutes / availMinutes;
      timeFit = ratio >= 0.4 ? 5 : 4.3;
    } else {
      fitsTime = false;
      const overRatio = taskMinutes / availMinutes;
      timeFit = overRatio <= 1.5 ? 2 : 1;
    }
  } else {
    // 2h+ block: deep work welcome; slight sweet spot for 2h+ tasks without penalizing quick wins
    timeFit = taskMinutes >= 120 ? 4.5 : 3.8;
  }

  const wTime = availableTime === '30m' || availableTime === '2h' ? 0.30 : 0.12;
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
export function prioritizeTasks(tasks, { energy = 'medium', availableTime = '2h+' } = {}) {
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
      if (Boolean(a.inProgress) !== Boolean(b.inProgress)) return a.inProgress ? -1 : 1;
      if (a.fitsTime !== b.fitsTime) return a.fitsTime ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      if (b.breakdown.imp !== a.breakdown.imp) return b.breakdown.imp - a.breakdown.imp;
      return a.breakdown.taskMinutes - b.breakdown.taskMinutes;
    });

  // Always keep every in-progress ([-]) task visible, plus top recommendations up to at least 5.
  const inProgressCount = ranked.filter((t) => t.inProgress).length;
  const visibleCount = Math.max(5, inProgressCount);

  return {
    top5: ranked.slice(0, visibleCount),
    allOpen: ranked,
    doneTasks: done,
    doneCount: done.length,
    energy,
    availableTime,
  };
}
