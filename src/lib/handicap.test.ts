import { describe, expect, it } from "vitest";

import {
  buildEffectiveDifferentials,
  computeHandicapIndexFromEffective,
  computeIndexSeries,
  computeRecentStats,
  getUsedRoundIdsForCurrentIndex,
  roundOneDecimal,
} from "@/lib/handicap";
import type { RoundWithCourse } from "@/lib/types";

function makeRound(partial: Partial<RoundWithCourse>): RoundWithCourse {
  return {
    id: partial.id ?? crypto.randomUUID(),
    player_id: "randall",
    played_at: partial.played_at ?? "2026-01-01",
    course_id: "course-1",
    holes: partial.holes ?? 18,
    score: partial.score ?? 90,
    putts: null,
    balls_lost: null,
    gir: null,
    fir: null,
    three_putts: null,
    pcc: partial.pcc ?? 0,
    notes: null,
    created_at: partial.created_at ?? `${partial.played_at ?? "2026-01-01"}T00:00:00.000Z`,
    updated_at: partial.updated_at ?? `${partial.played_at ?? "2026-01-01"}T00:00:00.000Z`,
    course: {
      id: "course-1",
      name: "Test Course",
      tee: "Blue",
      holes: 18,
      course_rating: partial.course?.course_rating ?? 72,
      slope_rating: partial.course?.slope_rating ?? 120,
      par: 72,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    },
  };
}

describe("handicap", () => {
  const differentials = (values: number[]) =>
    values.map((value, i) => ({
      date: "2026-01-01",
      value,
      source: "18" as const,
      roundIds: [String(i)],
    }));

  it("rounds to the nearest tenth, with .5 upwards", () => {
    expect(roundOneDecimal(12.34)).toBe(12.3);
    expect(roundOneDecimal(12.35)).toBe(12.4);
    expect(roundOneDecimal(-1.45)).toBe(-1.4);
  });

  it.each([
    [3, 8], // lowest 1, -2
    [4, 9], // lowest 1, -1
    [5, 10], // lowest 1
    [6, 9.5], // lowest 2, -1
    [8, 10.5], // lowest 2
    [9, 11], // lowest 3
    [12, 11.5], // lowest 4
    [15, 12], // lowest 5
    [17, 12.5], // lowest 6
    [19, 13], // lowest 7
    [20, 13.5], // lowest 8
  ])("applies the table for %i differentials", (count, expected) => {
    const values = Array.from({ length: count }, (_, i) => 10 + i);
    expect(computeHandicapIndexFromEffective(differentials(values)).index).toBe(expected);
  });

  it("gives no index before 54 holes", () => {
    const rounds = [
      makeRound({ id: "a", played_at: "2026-01-01" }),
      makeRound({ id: "b", played_at: "2026-01-02" }),
    ];
    expect(computeIndexSeries(rounds).map((p) => p.index)).toEqual([null, null]);
    expect(getUsedRoundIdsForCurrentIndex(rounds).size).toBe(0);
  });

  it("matches the USGA 9-hole example (14.0 index, 7.2 nine, 15.7 total)", () => {
    // Three 18-hole differentials of 16.0 give an index of 14.0.
    const course = (course_rating: number) =>
      ({ course_rating, slope_rating: 113, par: 72 }) as RoundWithCourse["course"];
    const rounds = [
      ...[1, 2, 3].map((d) =>
        makeRound({ score: 88, played_at: `2026-01-0${d}`, course: course(72) }),
      ),
      makeRound({ holes: 9, score: 41, played_at: "2026-01-04", course: course(67.6) }),
    ];
    expect(buildEffectiveDifferentials(rounds)[3].value).toBe(15.7);
  });

  it("keeps each 9-hole round as its own converted effective differential", () => {
    const rounds = [
      makeRound({ id: "a", holes: 9, score: 43, played_at: "2026-01-01" }),
      makeRound({ id: "b", holes: 9, score: 45, played_at: "2026-01-02" }),
      makeRound({ id: "c", holes: 9, score: 44, played_at: "2026-01-03" }),
    ];

    const effective = buildEffectiveDifferentials(rounds);
    expect(effective).toHaveLength(3);
    expect(effective[0].source).toBe("9-converted");
    expect(effective[0].roundIds).toEqual(["a"]);
  });

  it("converts 9-hole differential to expected 18-hole equivalent", () => {
    const rounds = [
      makeRound({
        id: "a",
        holes: 9,
        score: 45,
        played_at: "2026-01-01",
        course: { course_rating: 72, slope_rating: 120, par: 72 } as RoundWithCourse["course"],
      }),
      makeRound({
        id: "b",
        holes: 9,
        score: 47,
        played_at: "2026-01-02",
        course: { course_rating: 72, slope_rating: 120, par: 72 } as RoundWithCourse["course"],
      }),
    ];

    const effective = buildEffectiveDifferentials(rounds);
    expect(effective).toHaveLength(2);
    expect(effective[0].value).toBe(17);
    expect(effective[1].value).toBe(20.7);
  });

  it("uses best 8 of last 20 effective differentials", () => {
    const effective = Array.from({ length: 25 }, (_, i) => ({
      date: `2026-01-${String(i + 1).padStart(2, "0")}`,
      value: i + 1,
      source: "18" as const,
      roundIds: [String(i)],
    }));

    const result = computeHandicapIndexFromEffective(effective);
    expect(result.index).toBe(9.5);
  });

  it("builds index series over time", () => {
    const rounds = [
      makeRound({ score: 92, played_at: "2026-01-01" }),
      makeRound({ score: 90, played_at: "2026-01-04" }),
      makeRound({ score: 88, played_at: "2026-01-07" }),
      makeRound({ score: 87, played_at: "2026-01-10" }),
    ];

    const series = computeIndexSeries(rounds);
    expect(series).toHaveLength(4);
    expect(series[1].index).toBeNull();
    expect(series[2].index).not.toBeNull();
    expect(series[3].effectiveCount).toBe(4);
  });

  it("adjusts 9-hole scores in avg score using expected differential and par", () => {
    const rounds = [
      makeRound({ id: "r1", holes: 18, score: 90, played_at: "2026-01-01" }),
      makeRound({
        id: "r2",
        holes: 9,
        score: 45,
        played_at: "2026-01-02",
        course: { course_rating: 72, slope_rating: 120, par: 72 } as RoundWithCourse["course"],
      }),
    ];

    const stats = computeRecentStats(rounds);
    expect(stats.avgScore).toBeCloseTo(90, 3);
  });
});
