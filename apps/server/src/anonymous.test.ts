import { describe, expect, it } from 'vitest';
import { anonymousSnapshot } from './anonymous.ts';
import type { Snapshot, SnapshotPost } from './snapshot.ts';

const post = (id: number, participantId: number | null, authorName: string | null): SnapshotPost => ({
  id,
  text: `Karte ${id}`,
  authorName,
  column: null,
  status: 'visible',
  votes: 0,
  createdAt: 0,
  participantId,
});

/** Nur die Felder, um die es geht – der Rest des Snapshots bleibt unberührt */
const snap = {
  names: new Map([
    [12, 'Clara'],
    [5, 'Anna'],
    [9, 'Ben'],
  ]),
  posts: [post(1, 5, 'Anna'), post(2, null, null), post(3, 9, 'Ben')],
  parking: [{ slide: { id: 99 }, here: false, posts: [post(4, 12, 'Clara')] }],
  leaderboard: [
    { participantId: 9, name: 'Ben', points: 300, correct: 2, rank: 1 },
    { participantId: 12, name: 'Clara', points: 100, correct: 1, rank: 2 },
  ],
  participantTotal: 3,
} as unknown as Snapshot;

describe('Anonymer Beamer', () => {
  const anon = anonymousSnapshot(snap);
  const json = JSON.stringify({ ...anon, names: [...anon.names] });

  it('kein echter Name bleibt übrig – auch nicht an Beiträgen, im Parkplatz oder in der Rangliste', () => {
    for (const name of ['Anna', 'Ben', 'Clara']) expect(json).not.toContain(name);
  });

  it('Personen heißen „Person n“ in Beitrittsreihenfolge (Teilnehmer-ID), stabil für dieselbe Person', () => {
    expect(anon.names.get(5)).toBe('Person 1');
    expect(anon.names.get(9)).toBe('Person 2');
    expect(anon.names.get(12)).toBe('Person 3');
    expect(anonymousSnapshot(snap).names.get(9)).toBe('Person 2');
  });

  it('Beiträge ohne Autor, Inhalt bleibt', () => {
    expect(anon.posts.map((p) => p.authorName)).toEqual([null, null, null]);
    expect(anon.posts.map((p) => p.text)).toEqual(['Karte 1', 'Karte 2', 'Karte 3']);
    expect(anon.parking[0]!.posts[0]!.authorName).toBeNull();
  });

  it('Rangliste mit Platzhaltern, Punkte und Plätze unverändert', () => {
    expect(anon.leaderboard).toEqual([
      { participantId: 9, name: 'Person 2', points: 300, correct: 2, rank: 1 },
      { participantId: 12, name: 'Person 3', points: 100, correct: 1, rank: 2 },
    ]);
  });

  it('keine Teilnehmerzahl (z. B. „Bisher: 42 Teilnehmende“ auf dem Pausenbildschirm)', () => {
    expect(anon.participantTotal).toBe(0);
  });

  it('das Original bleibt unangetastet (Steuerpult und Handys sehen weiter Namen)', () => {
    expect(snap.names.get(5)).toBe('Anna');
    expect(snap.posts[0]!.authorName).toBe('Anna');
    expect(snap.leaderboard[0]!.name).toBe('Ben');
  });
});
