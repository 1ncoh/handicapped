import type { EffectiveDifferential, RoundWithCourse } from "@/lib/types";

// WHS rounds to the nearest tenth, with .5 rounded upwards. The toFixed step
// removes floating-point noise so that e.g. 12.249999999 is treated as 12.25.
export function roundOneDecimal(value: number) {
  return Math.round(Number((value * 10).toFixed(6))) / 10;
}

export function computeDifferential(input: {
  slope: number;
  adjustedGrossScore: number;
  courseRating: number;
  pcc?: number;
}) {
  const pcc = input.pcc ?? 0;
  return (113 / input.slope) * (input.adjustedGrossScore - input.courseRating - pcc);
}

// When 9 holes are played on an 18-hole course, halve the full course rating/par
// so the differential formula uses values that match the holes actually played.
// (If the course is already stored as a 9-hole course its rating/par are already correct.)
function ratingForPlayedHoles(round: RoundWithCourse) {
  if (round.holes === 9 && round.course.holes === 18) {
    return round.course.course_rating / 2;
  }
  return round.course.course_rating;
}

function parForPlayedHoles(round: RoundWithCourse) {
  if (round.holes === 9 && round.course.holes === 18) {
    return round.course.par / 2;
  }
  return round.course.par;
}

export function computeRoundDifferential(round: RoundWithCourse) {
  return computeDifferential({
    slope: round.course.slope_rating,
    adjustedGrossScore: round.score,
    courseRating: ratingForPlayedHoles(round),
    // A 9-hole score gets half of the day's playing conditions adjustment.
    pcc: round.holes === 9 ? round.pcc / 2 : round.pcc,
  });
}

// The expected 9-hole differential for a player with this Handicap Index. The USGA
// doesn't publish the formula; this one reproduces its worked examples.
function expectedNineDifferential(handicapIndex: number) {
  return handicapIndex * 0.52 + 1.197;
}

// Converts a round into an 18-hole differential.
//
// A 9-hole round is combined with the expected differential for the other nine,
// so it counts on its own without waiting to be paired with a second one. Before
// a player has an index there is nothing to base that expectation on, so we
// approximate by assuming the unplayed nine matched the played one.
function toDifferential(round: RoundWithCourse, handicapAtTime: number | null) {
  const actual = computeRoundDifferential(round);
  if (round.holes !== 9) return roundOneDecimal(actual);

  const otherNine = handicapAtTime == null ? actual : expectedNineDifferential(handicapAtTime);
  return roundOneDecimal(actual + otherNine);
}

// Processes rounds oldest-first, computing each round's effective differential
// using the handicap index that existed at that point in time. The running index
// is needed because 9-hole effective differentials depend on the current handicap
// (see toDifferential), so later rounds must see the index built from earlier ones.
function evaluateRoundsChronological(rounds: RoundWithCourse[]) {
  const ordered = [...rounds].sort((a, b) => {
    const byDate = a.played_at.localeCompare(b.played_at);
    if (byDate !== 0) return byDate;
    return a.created_at.localeCompare(b.created_at);
  });

  const effective: EffectiveDifferential[] = [];
  const evaluated: Array<{ round: RoundWithCourse; handicapAtTime: number | null }> = [];

  for (const round of ordered) {
    const handicapAtTime = computeHandicapIndexFromEffective(effective).index;
    const effectiveValue = toDifferential(round, handicapAtTime);
    evaluated.push({ round, handicapAtTime });
    effective.push({
      date: round.played_at,
      value: effectiveValue,
      source: round.holes === 9 ? "9-converted" : "18",
      roundIds: [round.id],
    });
  }

  return { effective, evaluated };
}

export function buildEffectiveDifferentials(rounds: RoundWithCourse[]): EffectiveDifferential[] {
  return evaluateRoundsChronological(rounds).effective;
}

// How many of the lowest differentials count, and the adjustment applied, for a
// scoring record of this size (Rules of Handicapping 5.2).
function countingRule(differentials: number) {
  if (differentials <= 3) return { best: 1, adjustment: -2 };
  if (differentials === 4) return { best: 1, adjustment: -1 };
  if (differentials === 5) return { best: 1, adjustment: 0 };
  if (differentials === 6) return { best: 2, adjustment: -1 };
  if (differentials <= 8) return { best: 2, adjustment: 0 };
  if (differentials <= 11) return { best: 3, adjustment: 0 };
  if (differentials <= 14) return { best: 4, adjustment: 0 };
  if (differentials <= 16) return { best: 5, adjustment: 0 };
  if (differentials <= 18) return { best: 6, adjustment: 0 };
  if (differentials === 19) return { best: 7, adjustment: 0 };
  return { best: 8, adjustment: 0 };
}

function countingDifferentials(effective: EffectiveDifferential[]) {
  const last20 = effective.slice(-20);
  const { best, adjustment } = countingRule(last20.length);
  const counting = [...last20].sort((a, b) => a.value - b.value).slice(0, best);
  return { counting, adjustment };
}

export function computeHandicapIndexFromEffective(effective: EffectiveDifferential[]) {
  // An index needs 54 holes, in any mix of 9 and 18 hole rounds.
  const holes = effective.reduce((sum, d) => sum + (d.source === "18" ? 18 : 9), 0);
  if (holes < 54) {
    return {
      index: null,
      provisional: false,
      message: "Not enough rounds yet",
      effectiveCount: effective.length,
    };
  }

  const { counting, adjustment } = countingDifferentials(effective);
  const avg = counting.reduce((sum, d) => sum + d.value, 0) / counting.length;

  return {
    index: roundOneDecimal(avg + adjustment),
    provisional: effective.length < 8,
    message: effective.length < 8 ? "Not enough rounds yet" : null,
    effectiveCount: effective.length,
  };
}

export function getUsedRoundIdsForCurrentIndex(rounds: RoundWithCourse[]) {
  const effective = buildEffectiveDifferentials(rounds);
  if (computeHandicapIndexFromEffective(effective).index == null) return new Set<string>();

  return new Set(countingDifferentials(effective).counting.flatMap((d) => d.roundIds));
}

export function computeCurrentHandicap(rounds: RoundWithCourse[]) {
  const effective = buildEffectiveDifferentials(rounds);
  return {
    ...computeHandicapIndexFromEffective(effective),
    effective,
  };
}

export function computeIndexSeries(rounds: RoundWithCourse[]) {
  const effective = buildEffectiveDifferentials(rounds);
  const series: Array<{
    date: string;
    index: number | null;
    provisional: boolean;
    effectiveCount: number;
  }> = [];

  for (let i = 0; i < effective.length; i += 1) {
    const upTo = effective.slice(0, i + 1);
    const current = computeHandicapIndexFromEffective(upTo);
    series.push({
      date: effective[i].date,
      index: current.index,
      provisional: current.provisional,
      effectiveCount: current.effectiveCount,
    });
  }

  return series;
}

function sampleStdDev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (values.length - 1);
  return Math.sqrt(variance);
}

export function computeConsistencyStats(rounds: RoundWithCourse[]) {
  const effective = buildEffectiveDifferentials(rounds);
  const last20 = [...effective].slice(-20);
  const values = last20.map((d) => d.value);

  const diffStdDev = values.length >= 2 ? roundOneDecimal(sampleStdDev(values)) : null;

  const { index: currentIndex } = computeHandicapIndexFromEffective(effective);
  const underHandicapRate =
    currentIndex != null && last20.length > 0
      ? (last20.filter((d) => d.value < currentIndex).length / last20.length) * 100
      : null;

  return { diffStdDev, underHandicapRate };
}

export function computeRecentStats(rounds: RoundWithCourse[]) {
  const evaluated = evaluateRoundsChronological(rounds).evaluated;
  const adjustedScoreByRoundId = new Map<string, number>();
  for (const item of evaluated) {
    let adjustedScore = item.round.score;
    if (item.round.holes === 9) {
      adjustedScore +=
        item.handicapAtTime == null
          ? item.round.score
          : parForPlayedHoles(item.round) + expectedNineDifferential(item.handicapAtTime);
    }
    adjustedScoreByRoundId.set(item.round.id, adjustedScore);
  }

  const recent = [...rounds]
    .sort((a, b) => b.played_at.localeCompare(a.played_at))
    .slice(0, 10);

  const avgScore = recent.length
    ? recent.reduce((sum, r) => sum + (adjustedScoreByRoundId.get(r.id) ?? r.score), 0) / recent.length
    : null;

  const withPutts = recent.filter((r) => r.putts != null);
  const avgPutts = withPutts.length
    ? withPutts.reduce((sum, r) => sum + (r.putts ?? 0) / r.holes, 0) / withPutts.length
    : null;

  const withGir = recent.filter((r) => r.gir != null);
  const girPct = withGir.length
    ? (withGir.reduce((sum, r) => sum + (r.gir ?? 0), 0) /
        withGir.reduce((sum, r) => sum + r.holes, 0)) *
      100
    : null;

  const withFir = recent.filter((r) => r.fir != null);
  const firPct = withFir.length
    ? (withFir.reduce((sum, r) => sum + (r.fir ?? 0), 0) /
        withFir.reduce((sum, r) => sum + r.holes, 0)) *
      100
    : null;

  const withThreePutts = recent.filter((r) => r.three_putts != null);
  const threePuttRate = withThreePutts.length
    ? (withThreePutts.reduce((sum, r) => sum + (r.three_putts ?? 0), 0) /
        withThreePutts.reduce((sum, r) => sum + r.holes, 0)) *
      100
    : null;

  return {
    avgScore,
    avgPutts,
    girPct,
    firPct,
    threePuttRate,
  };
}
