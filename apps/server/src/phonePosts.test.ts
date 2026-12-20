import { DEFAULT_REJOIN_HINT, MAX_POSTS_TO_PHONES, cardKey, initialRunState, parseConfig, type Slide } from '@slides/shared';
import { describe, expect, it } from 'vitest';
import type { BoardData } from './board.ts';
import type { Snapshot, SnapshotPost } from './snapshot.ts';
import { displayView, hostView, participantShared, participantView } from './views.ts';

/**
 * Handys bekommen je Liste höchstens `MAX_POSTS_TO_PHONES` Beiträge, Beamer und Steuerpult alle.
 * Eigene Beiträge sind immer dabei (sie lassen sich bearbeiten und löschen).
 */
const N = MAX_POSTS_TO_PHONES + 5;
const ME = 7;

const post = (id: number, participantId: number | null, extra: Partial<SnapshotPost> = {}): SnapshotPost => ({
  id,
  participantId,
  authorName: null,
  text: `Beitrag ${id}`,
  column: 0,
  status: 'visible',
  votes: 0,
  createdAt: id,
  ...extra,
});

/** N fremde Beiträge in zeitlicher Reihenfolge; Beitrag 1 ist von ME */
const many = (extra: (id: number) => Partial<SnapshotPost> = () => ({})) =>
  Array.from({ length: N }, (_, i) => post(i + 1, i === 0 ? ME : 1000 + i, extra(i + 1)));

function snap(slide: Slide, posts: SnapshotPost[], board: BoardData | null = null, votes = new Map<number, Set<number>>()): Snapshot {
  return {
    run: {
      id: 1,
      presentationId: 1,
      title: 'Test',
      code: 'ABC123',
      displayToken: 'x',
      ended: false,
      state: initialRunState(slide.id),
      brand: null,
      startedAt: 0,
      handoutToken: null,
      shareSlides: true,
      rejoinHint: DEFAULT_REJOIN_HINT,
      anonymous: false,
      targetMinutes: null,
      rehearsal: false,
      fakeParticipants: 0,
    },
    slides: [slide],
    notes: '',
    schedule: new Map(),
    current: slide,
    index: 0,
    responses: [],
    posts,
    board,
    parking: [],
    recall: null,
    votes,
    names: new Map(),
    fakeIds: new Set(),
    downloadRows: [],
    participantTotal: N,
    teamTags: new Map(),
    leaderboard: [],
    counts: new Map(),
    now: 1,
  };
}

const pinboard: Slide = { id: 1, type: 'pinboard', position: 0, config: parseConfig('pinboard', { title: 'Pinnwand' }) };
const qa: Slide = { id: 1, type: 'qa', position: 0, config: parseConfig('qa', { title: 'Fragen' }) };

describe('Beiträge für Handys', () => {
  it('Beamer und Steuerpult bekommen weiter alle', () => {
    const s = snap(pinboard, many());
    expect(displayView(s, 1).posts).toHaveLength(N);
    expect(hostView(s, 1).posts).toHaveLength(N);
  });

  it('Pinnwand: die neuesten plus die eigenen, mit Anzahl der ausgelassenen', () => {
    const view = participantView(snap(pinboard, many()), ME);
    expect(view.posts).toHaveLength(MAX_POSTS_TO_PHONES + 1);
    expect(view.posts[0]).toMatchObject({ id: 1, mine: true });
    expect(view.posts.at(-1)!.id).toBe(N);
    expect(view.postsOmitted).toBe(N - MAX_POSTS_TO_PHONES - 1);
    const other = participantView(snap(pinboard, many()), 99);
    expect(other.posts.map((p) => p.id)).not.toContain(1);
    expect(other.postsOmitted).toBe(N - MAX_POSTS_TO_PHONES);
  });

  it('ohne Überlänge kein Hinweis', () => {
    const view = participantView(snap(pinboard, many().slice(0, 10)), ME);
    expect(view.posts).toHaveLength(10);
    expect(view.postsOmitted).toBeUndefined();
  });

  it('Q&A: die meistgewählten bleiben, beantwortete zuerst weg, eigene offene immer dabei', () => {
    // Stimmen = id: die neuesten haben die meisten, die ältesten sind beantwortet
    const posts = many((id) => ({ votes: id, status: id <= 3 ? 'answered' : 'visible' }));
    posts.push(post(N + 1, ME, { status: 'pending' }));
    const votes = new Map([[ME, new Set([N, 1])]]);
    const view = participantView(snap(qa, posts, null, votes), ME);
    const ids = view.posts.map((p) => p.id);
    expect(ids.slice(0, 3)).toEqual([N, N - 1, N - 2]);
    // eigener (beantworteter, ältester) Beitrag, dann die eigene offene Frage am Ende
    expect(ids.slice(-2)).toEqual([1, N + 1]);
    expect(view.posts.find((p) => p.id === N)!.voted).toBe(true);
    expect(view.posts.find((p) => p.id === 1)!.voted).toBe(true);
    expect(view.postsOmitted).toBe(N - MAX_POSTS_TO_PHONES - 1);
  });

  const dots: Slide = {
    id: 1,
    type: 'board',
    position: 0,
    config: parseConfig('board', { board: 'Wand', mode: 'dots', targets: 'cards' }),
  };
  /** Wand mit N Karten (Karte 1 von ME), je eine Gruppe von ME und von 99 */
  function dotsSnap(responses: Snapshot['responses'] = []) {
    const posts = many();
    const board: BoardData = {
      cards: posts.map((p) => ({ ...p, slideId: 1, group: null, team: null })),
      groups: [
        { id: 1, name: 'Meine', position: 0, participantId: ME },
        { id: 2, name: 'Andere', position: 1, participantId: 99 },
      ],
      places: [],
      totals: Object.fromEntries(posts.map((p) => [cardKey(p.id), 1])),
      tags: [],
      tableRows: [],
    };
    return { ...snap(dots, posts, board), responses };
  }

  it('Kartenwand (Punkte): nur Einträge zu mitgeschickten Karten', () => {
    const s = dotsSnap();
    expect(displayView(s, 1).board!.targets).toHaveLength(N);
    const view = participantView(s, ME);
    const sent = new Set(view.posts.map((p) => cardKey(p.id)));
    expect(view.posts).toHaveLength(MAX_POSTS_TO_PHONES + 1);
    expect(view.board!.targets.every((k) => sent.has(k))).toBe(true);
    expect(Object.keys(view.board!.totals).every((k) => sent.has(k))).toBe(true);
    expect(view.board!.targets).toContain(cardKey(1));
  });

  it('Kartenwand: schon bepunktete ältere Karten bleiben beschriftet', () => {
    const view = participantView(dotsSnap([{ participantId: 99, payload: { dots: { [cardKey(2)]: 1 } } }]), 99);
    expect(view.posts[0]!.id).toBe(2);
    expect(view.board!.targets).toContain(cardKey(2));
    expect(view.postsOmitted).toBe(N - MAX_POSTS_TO_PHONES - 1);
  });

  it('gemeinsam vorbereitet: Persönliches landet nie bei anderen', () => {
    const s = dotsSnap();
    const shared = participantShared(s);
    const mine = participantView(s, ME, shared);
    const other = participantView(s, 99, shared);
    expect(mine.board!.ownGroups).toEqual([1]);
    expect(other.board!.ownGroups).toEqual([2]);
    expect(other.posts.map((p) => p.id)).not.toContain(1);
    expect(other.board!.targets).not.toContain(cardKey(1));
    expect(participantView(s, ME, shared)).toEqual(participantView(s, ME));
  });
});
