import type { Snapshot, SnapshotPost } from './snapshot.ts';

/**
 * Anonymer Beamer (`presentations.anonymous`, je Durchführung `RunState.anonymous`):
 * Die Beamer-Ansicht entsteht aus diesem Snapshot – jede Person heißt „Person n“
 * (Beitrittsreihenfolge, stabil), Beiträge haben keinen Autor, die Rangliste trägt
 * Platzhalter. Alles, was Namen aus `names` liest (Reihum, Zufall, Gruppen, Aufgaben,
 * Quiz-Finale), zeigt damit automatisch Platzhalter. Steuerpult und Handys bekommen
 * weiter den echten Snapshot; die Zahl der Teilnehmenden blendet die Bühne aus
 * (`DisplayView.anonymous`).
 */
export function anonymousSnapshot(snap: Snapshot): Snapshot {
  const order = [...snap.names.keys()].sort((a, b) => a - b);
  const names = new Map(order.map((id, i) => [id, `Person ${i + 1}`]));
  const strip = (posts: SnapshotPost[]) => posts.map((p) => ({ ...p, authorName: null }));
  return {
    ...snap,
    names,
    posts: strip(snap.posts),
    parking: snap.parking.map((p) => ({ ...p, posts: strip(p.posts) })),
    leaderboard: snap.leaderboard.map((e) => ({ ...e, name: names.get(e.participantId) ?? 'Person' })),
    // Keine Teilnehmerzahl – auch nicht im Rückblick des Pausenbildschirms
    participantTotal: 0,
  };
}
