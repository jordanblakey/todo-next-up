const EFFORT_SCORE = {
  XS: 5,
  S: 4,
  M: 3,
  L: 2,
  XL: 1,
};

const IMPACT_SCORE = {
  P0: 5,
  P1: 4,
  P2: 3,
  P3: 2,
};

function getImpactScore(meta) {
  if (meta.impact && IMPACT_SCORE[meta.impact] !== undefined) {
    return IMPACT_SCORE[meta.impact];
  }
  return Number(meta.imp) || 3;
}

export const PRESETS = {
  balanced: { imp: 0.40, fun: 0.25, effort: 0.20, time: 0.15 },
  quick_wins: { imp: 0.25, fun: 0.15, effort: 0.35, time: 0.25 },
  high_impact: { imp: 0.60, fun: 0.15, effort: 0.15, time: 0.10 },
  max_fun: { imp: 0.20, fun: 0.55, effort: 0.15, time: 0.10 },
};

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
    case 'd': return val * 480; // 8h workday
    case 'w': return val * 2400;
    default: return 120;
  }
}

/**
 * Map implementation time in minutes to a 1..5 speed/ease score.
 */
export function timeToEaseScore(minutes) {
  if (minutes <= 30) return 5;
  if (minutes <= 120) return 4;
  if (minutes <= 240) return 3;
  if (minutes <= 480) return 2;
  return 1;
}

/**
 * Compute normalized 0..100 priority score for a task.
 */
export function scoreTask(task, weights = PRESETS.balanced) {
  const { effort, time, fun } = task.meta;
  const imp = getImpactScore(task.meta);
  const effortEase = EFFORT_SCORE[effort] ?? 3;
  const timeMinutes = parseTimeMinutes(time);
  const timeEase = timeToEaseScore(timeMinutes);

  const wSum = (weights.imp + weights.fun + weights.effort + weights.time) || 1;
  const raw =
    (imp * weights.imp +
      fun * weights.fun +
      effortEase * weights.effort +
      timeEase * weights.time) /
    wSum;

  // Map 1..5 scale to 0..100
  const score = Math.round(((raw - 1) / 4) * 100);
  return {
    score: Math.max(0, Math.min(100, score)),
    breakdown: {
      imp,
      fun,
      effortEase,
      timeEase,
      timeMinutes,
    },
  };
}

/**
 * Return open tasks sorted by descending priority score, plus top 5 slice.
 */
export function prioritizeTasks(tasks, preset = 'balanced', customWeights = null) {
  const weights = customWeights || PRESETS[preset] || PRESETS.balanced;
  const open = tasks.filter((t) => !t.done);
  const done = tasks.filter((t) => t.done);

  const ranked = open
    .map((task) => {
      const { score, breakdown } = scoreTask(task, weights);
      return {
        ...task,
        score,
        breakdown,
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.breakdown.imp !== a.breakdown.imp) return b.breakdown.imp - a.breakdown.imp;
      return a.breakdown.timeMinutes - b.breakdown.timeMinutes;
    });

  return {
    top5: ranked.slice(0, 5),
    allOpen: ranked,
    doneCount: done.length,
    preset,
    weights,
  };
}
