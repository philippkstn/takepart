/**
 * Handys bekommen je Liste höchstens so viele Beiträge (Beamer und Steuerpult alle) – sonst
 * wüchse jede Sendung mit Beiträgen × verbundenen Handys. Eigene Beiträge kommen immer dazu.
 */
export const MAX_POSTS_TO_PHONES = 300;

/** `newest`: Liste in zeitlicher Reihenfolge, die letzten bleiben; `top`: nach Rang, die ersten bleiben */
export type PhoneCapKeep = 'newest' | 'top';

export interface CappedPosts<T> {
  posts: readonly T[];
  /** Nicht mitgeschickte Beiträge (nur fremde) */
  omitted: number;
}

/**
 * Einmal je Sendung vorbereiten, dann je Person: die gemeinsamen Beiträge plus ihre eigenen
 * außerhalb der Grenze, an ihrer Stelle in der Liste. Die Liste wird nicht verändert.
 */
export function capPostsForPhones<T extends { participantId: number | null }>(
  list: readonly T[],
  keep: PhoneCapKeep,
  max = MAX_POSTS_TO_PHONES,
): (participantId: number) => CappedPosts<T> {
  if (list.length <= max) {
    const all = { posts: list, omitted: 0 };
    return () => all;
  }
  const start = keep === 'newest' ? list.length - max : 0;
  const kept = list.slice(start, start + max);
  const outside = new Map<number, T[]>();
  list.forEach((p, i) => {
    if (p.participantId === null || (i >= start && i < start + max)) return;
    const own = outside.get(p.participantId);
    if (own) own.push(p);
    else outside.set(p.participantId, [p]);
  });
  const omitted = list.length - max;
  const shared = { posts: kept, omitted };
  return (participantId) => {
    const own = outside.get(participantId);
    if (!own) return shared;
    // Der behaltene Bereich ist zusammenhängend: eigene liegen ganz davor bzw. dahinter
    return { posts: keep === 'newest' ? [...own, ...kept] : [...kept, ...own], omitted: omitted - own.length };
  };
}
