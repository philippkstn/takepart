import type { LeaderboardEntry } from './results.ts';

/**
 * Quiz-Finale (Folientyp `podium`): Siegerehrung aus der Rangliste aller Quizfragen.
 * Die ersten drei Ränge (Gleichstand = eine Stufe mit mehreren Namen) stehen auf dem
 * Treppchen und werden per „Weiter“ von unten aufgedeckt (`RunState.build`, Schritt 1 =
 * unterste Stufe). Verdeckte Stufen tragen weder Namen noch Punkte – sie verlassen den
 * Server nicht vor dem Aufdecken, auch nicht auf das eigene Gerät.
 */

export interface PodiumPlace {
  rank: number;
  names: string[];
  points: number;
}

export interface PodiumView {
  /** Stufen von Platz 1 abwärts (höchstens drei); `null` = noch verdeckt */
  places: (PodiumPlace | null)[];
  /** Die nächsten Plätze unter dem Treppchen (stehen sofort da) */
  rest: { rank: number; name: string; points: number }[];
  /** Weitere Personen, die nicht mehr in die Liste passen */
  more: number;
  /** Alle mit Punkten */
  total: number;
}

export const PODIUM_REST = 7;

/** Gruppen gleichen Rangs in Reihenfolge der Rangliste */
function rankGroups(board: readonly LeaderboardEntry[]): LeaderboardEntry[][] {
  const groups: LeaderboardEntry[][] = [];
  for (const e of board) {
    const last = groups.at(-1);
    if (last && last[0]!.rank === e.rank) last.push(e);
    else groups.push([e]);
  }
  return groups;
}

/** Wie viele Stufen (von unten gezählt) nach `step` Klicks aufgedeckt sind */
const revealedCount = (places: number, step: number, reveal: boolean) => (reveal ? Math.min(places, Math.max(0, step)) : places);

export function podiumView(board: readonly LeaderboardEntry[], step: number, reveal: boolean): PodiumView {
  const groups = rankGroups(board);
  const top = groups.slice(0, 3);
  const shown = revealedCount(top.length, step, reveal);
  const places = top.map((g, i): PodiumPlace | null =>
    i >= top.length - shown ? { rank: g[0]!.rank, names: g.map((e) => e.name), points: g[0]!.points } : null,
  );
  const below = groups.slice(3).flat();
  return {
    places,
    rest: below.slice(0, PODIUM_REST).map((e) => ({ rank: e.rank, name: e.name, points: e.points })),
    more: Math.max(0, below.length - PODIUM_REST),
    total: board.length,
  };
}

export type MyPodium = { rank: number; of: number; points: number } | { pending: true; of: number };

/** Eigener Platz auf dem Gerät – auf dem Treppchen erst, wenn der Beamer die Stufe zeigt */
export function myPodium(board: readonly LeaderboardEntry[], participantId: number, step: number, reveal: boolean): MyPodium | null {
  const me = board.find((e) => e.participantId === participantId);
  if (!me) return null;
  const top = rankGroups(board).slice(0, 3);
  const index = top.findIndex((g) => g.some((e) => e.participantId === participantId));
  if (index >= 0 && index < top.length - revealedCount(top.length, step, reveal)) return { pending: true, of: board.length };
  return { rank: me.rank, of: board.length, points: me.points };
}
