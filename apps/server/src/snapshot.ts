import { hasDownloads, MAX_POSTS_TO_PHONES, parseRejoinHint, type PhoneCapKeep, type RejoinHint } from '@slides/shared';
import {
  boardResults,
  buildSentence,
  choiceResults,
  feedbackResults,
  isAnytimeSlide,
  qaSlideIds,
  isPostType,
  type AnytimeSlide,
  leaderboard,
  quizResults,
  quizState,
  rankingResults,
  scaleResults,
  sentenceResults,
  sentenceState,
  wordcloudResults,
  type LeaderboardEntry,
  type PostStatus,
  type PostView,
  type PublicSlide,
  type QuizAnswer,
  type QuizState,
  type ResponsePayloads,
  type RunState,
  type BrandView,
  type Slide,
  type SlideResults,
  type SlideType,
  type SlideSchedule,
  publicDownloadConfig,
  publicTasksConfig,
  type TaskAudience,
  type DownloadRow,
} from '@slides/shared';
import { boardSlides, collectSlideIds, loadBoard, loadCards, type BoardData } from './board.ts';
import { BRAND_COLUMNS, brandView, type BrandRow } from './brands.ts';
import { json, one, query, type Conn } from './db.ts';
import { loadTeamTags } from './teams.ts';
import { loadSchedule } from './schedule.ts';
import { loadSections } from './sections.ts';
import { loadSkipped } from './skipped.ts';
import { unknownEntryIds } from './unknown.ts';

/**
 * Alles, was für die Ansichten einer Durchführung gebraucht wird – einmal pro
 * Broadcast geladen und dann für jede verbundene Person zusammengesetzt.
 */
export interface Snapshot {
  run: {
    id: number;
    presentationId: number;
    title: string;
    code: string | null;
    displayToken: string;
    ended: boolean;
    state: RunState;
    brand: BrandView | null;
    startedAt: number;
    handoutToken: string | null;
    shareSlides: boolean;
    /** QR-Code bei Verbindungsabbrüchen: Einstellung der Präsentation */
    rejoinHint: RejoinHint;
    /** Anonymer Beamer: Einstellung der Präsentation (je Durchführung `RunState.anonymous`) */
    anonymous: boolean;
    targetMinutes: number | null;
    /** Probelauf (nicht im Archiv) */
    rehearsal: boolean;
    /** Simulierte Testteilnehmende eines Probelaufs */
    fakeParticipants: number;
  };
  slides: Slide[];
  /** Sprechernotizen der aktuellen Folie – nur für die Host-Ansicht */
  notes: string;
  /** Ablaufplan je Folie (Soll-Dauer, Phasen) – nur für die Host-Ansicht */
  schedule: Map<number, SlideSchedule>;
  /** Abschnitte der Folienliste (nur für die Folienübersicht im Steuerpult) */
  sections?: Map<number, string>;
  /** Ausgeblendete Folien (beim Blättern übersprungen) */
  skipped?: Set<number>;
  current: Slide | null;
  index: number;
  /** Antworten auf die aktuelle Folie (beim Satz-Spiel: aktuelle Runde) */
  responses: { participantId: number; payload: unknown; /** letzte Änderung (ms) */ at?: number }[];
  posts: SnapshotPost[];
  /** Kartenwand der aktuellen Folie */
  board: BoardData | null;
  /**
   * Jederzeit offene Folien (Parkplatz, Q&A mit „jederzeit“) mit allen Beiträgen.
   * `here`: Die Folie bzw. eine Sammel-Folie derselben Wand wird gerade gezeigt.
   */
  parking: { slide: AnytimeSlide; here: boolean; posts: SnapshotPost[] }[];
  /**
   * Feedback mit Rückblick: Karten der genannten Wand (nicht ausgeblendet), nur
   * geladen, wenn die aktuelle Folie es braucht. Jede Person sieht nur ihre eigenen.
   */
  recall: { participantId: number | null; text: string }[] | null;
  /** participantId → hochgevotete Post-IDs der aktuellen Folie */
  votes: Map<number, Set<number>>;
  names: Map<number, string>;
  /** Simulierte Testteilnehmende (nur Probelauf) – nicht in der Anwesenheitsliste */
  fakeIds: Set<number>;
  /** Wer welche Unterlagen geöffnet hat (nur fürs Steuerpult; nur geladen, wenn es Datei-Folien gibt) */
  downloadRows: DownloadRow[];
  /** Alle Teilnehmenden der Durchführung, auch ohne Namen */
  participantTotal: number;
  /** Einträge ohne Namen und ohne Spuren (`unknownEntryIds`) – nur fürs Steuerpult („Unbekannte entfernen“) */
  unknownIds?: number[];
  /** Gruppen bilden: Kennzeichnung je Person (auch von früheren Gruppen-Folien übernommen) */
  teamTags: Map<number, number | null>;
  leaderboard: LeaderboardEntry[];
  counts: Map<number, number>;
  now: number;
}

/** Beitrag mit Person (null: von der Moderation ergänzte Karte) */
export type SnapshotPost = PostView & { participantId: number | null };

interface RunRow extends BrandRow {
  id: number;
  presentation_id: number;
  title: string;
  code: string | null;
  display_token: string;
  handout_token: string | null;
  state: string;
  started_at: Date;
  ended_at: Date | null;
  share_slides: number;
  rejoin_hint: string | null;
  anonymous: number;
  target_minutes: number | null;
  rehearsal: number;
}

interface SlideRow {
  id: number;
  type: SlideType;
  position: number;
  config: string;
}

export function toSlide(row: SlideRow): Slide {
  return { id: row.id, type: row.type, position: row.position, config: json(row.config) } as Slide;
}

export async function loadSlides(db: Conn, presentationId: number): Promise<Slide[]> {
  const rows = await query<SlideRow>(db, 'SELECT id, type, position, config FROM slides WHERE presentation_id = ? ORDER BY position, id', [
    presentationId,
  ]);
  return rows.map(toSlide);
}

/** Quizphase unter Berücksichtigung des Zeitlimits: nach Ablauf ist die Frage geschlossen. */
export function effectiveQuiz(state: RunState, slideId: number, now: number): QuizState {
  const q = quizState(state, slideId);
  if (q.phase === 'open' && q.closesAt !== null && now >= q.closesAt) return { ...q, phase: 'closed' };
  return q;
}

export async function loadSnapshot(db: Conn, runId: number): Promise<Snapshot | null> {
  const run = await one<RunRow>(
    db,
    `SELECT r.id, r.presentation_id, p.title, r.code, r.display_token, r.handout_token, r.state, r.started_at, r.ended_at, r.rehearsal,
            p.share_slides, p.rejoin_hint, p.anonymous, p.target_minutes, ${BRAND_COLUMNS}
       FROM runs r JOIN presentations p ON p.id = r.presentation_id LEFT JOIN brands b ON b.id = p.brand_id
      WHERE r.id = ?`,
    [runId],
  );
  if (!run) return null;
  const state = json<RunState>(run.state);
  const slides = await loadSlides(db, run.presentation_id);
  const index = slides.findIndex((s) => s.id === state.slideId);
  const current = index >= 0 ? slides[index]! : null;
  const now = Date.now();

  let responses: Snapshot['responses'] = [];
  let posts: Snapshot['posts'] = [];
  let board: BoardData | null = null;
  const votes = new Map<number, Set<number>>();

  if (current?.type === 'board') {
    board = await loadBoard(db, runId, slides, current);
    posts = board.cards.map(cardToPost);
    if (current.config.mode === 'dots' || current.config.mode === 'rate' || current.config.mode === 'choose') {
      const rows = await query<{ participant_id: number; payload: string }>(
        db,
        'SELECT participant_id, payload FROM responses WHERE run_id = ? AND slide_id = ? AND round = 1 ORDER BY id',
        [runId, current.id],
      );
      responses = rows.map((r) => ({ participantId: r.participant_id, payload: json(r.payload) }));
    }
  } else if (current && isPostType(current.type)) {
    // Fragen gelten für die ganze Durchführung – jede Q&A-Folie zeigt alle
    const postSlideIds = current.type === 'qa' ? qaSlideIds(slides) : [current.id];
    const rows = await query<{
      id: number;
      participant_id: number;
      author_name: string | null;
      text: string;
      column_index: number | null;
      status: PostStatus;
      votes: number;
      created_at: Date;
    }>(
      db,
      `SELECT id, participant_id, author_name, text, column_index, status, votes, created_at
         FROM posts WHERE run_id = ? AND slide_id IN (?) ORDER BY created_at, id`,
      [runId, postSlideIds],
    );
    posts = rows.map((r) => ({
      id: r.id,
      participantId: r.participant_id,
      authorName: r.author_name,
      text: r.text,
      column: r.column_index,
      status: r.status,
      votes: r.votes,
      createdAt: r.created_at.getTime(),
    }));
    if (current.type === 'qa' || current.type === 'brainstorm') {
      // Stimmen braucht nur das Handy (eigene Stimme je Beitrag) – also nur für die Beiträge,
      // die es bekommt: die gemeinsamen nach `MAX_POSTS_TO_PHONES` und die eigenen
      const shown = publicPostsOf(current, posts);
      const kept =
        shown.length > MAX_POSTS_TO_PHONES
          ? (phoneCapKeep(current) === 'top' ? shown.slice(0, MAX_POSTS_TO_PHONES) : shown.slice(-MAX_POSTS_TO_PHONES)).map((p) => p.id)
          : null;
      const voteRows = await query<{ post_id: number; participant_id: number }>(
        db,
        `SELECT v.post_id, v.participant_id FROM post_votes v JOIN posts p ON p.id = v.post_id
          WHERE p.run_id = ? AND p.slide_id IN (?)${kept ? ' AND (v.post_id IN (?) OR v.participant_id = p.participant_id)' : ''}`,
        kept ? [runId, postSlideIds, kept] : [runId, postSlideIds],
      );
      for (const v of voteRows) {
        let set = votes.get(v.participant_id);
        if (!set) votes.set(v.participant_id, (set = new Set()));
        set.add(v.post_id);
      }
    }
  } else if (current && current.type !== 'content' && current.type !== 'image') {
    const round = current.type === 'sentence' ? sentenceState(state, current.id).round : 1;
    const rows = await query<{ participant_id: number; payload: string; updated_at: Date }>(
      db,
      'SELECT participant_id, payload, updated_at FROM responses WHERE run_id = ? AND slide_id = ? AND round = ? ORDER BY id',
      [runId, current.id, round],
    );
    responses = rows.map((r) => ({ participantId: r.participant_id, payload: json(r.payload), at: r.updated_at.getTime() }));
  }

  const nameRows = await query<{ id: number; name: string }>(
    db,
    'SELECT id, name FROM participants WHERE run_id = ? AND name IS NOT NULL',
    [runId],
  );
  const names = new Map(nameRows.map((r) => [r.id, r.name]));
  // Wer einen Namen angegeben hat, steht auch an seinen Beiträgen (Beamer, Steuerpult) –
  // nachträglich, damit ein später abgefragter Name auch an früheren Karten erscheint.
  posts = withAuthorNames(posts, names);
  const total = await one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM participants WHERE run_id = ?', [runId]);
  const fakeIds = run.rehearsal
    ? new Set((await query<{ id: number }>(db, 'SELECT id FROM participants WHERE run_id = ? AND fake = 1', [runId])).map((r) => r.id))
    : new Set<number>();
  const fakes = fakeIds.size;
  const downloadRows = slides.some(hasDownloads)
    ? (
        await query<{ participant_id: number; slide_id: number; item: string }>(
          db,
          'SELECT participant_id, slide_id, item FROM downloads WHERE run_id = ?',
          [runId],
        )
      ).map((r) => ({ participantId: r.participant_id, slideId: r.slide_id, item: r.item }))
    : [];

  let ranking: LeaderboardEntry[] = [];
  if (slides.some((s) => s.type === 'quiz')) {
    const quizRows = await query<{ participant_id: number; payload: string }>(
      db,
      `SELECT r.participant_id, r.payload FROM responses r JOIN slides s ON s.id = r.slide_id
        WHERE r.run_id = ? AND s.type = 'quiz'`,
      [runId],
    );
    ranking = leaderboard(
      quizRows.map((r) => {
        const a = json<QuizAnswer>(r.payload);
        return { participantId: r.participant_id, name: names.get(r.participant_id) ?? null, points: a.points, correct: a.correct };
      }),
    );
  }

  const countRows = await query<{ slide_id: number; n: number }>(
    db,
    `SELECT slide_id, COUNT(DISTINCT participant_id) AS n FROM responses WHERE run_id = ? GROUP BY slide_id
     UNION ALL
     SELECT slide_id, COUNT(*) AS n FROM posts WHERE run_id = ? GROUP BY slide_id`,
    [runId, runId],
  );
  const counts = new Map<number, number>();
  for (const r of countRows) counts.set(r.slide_id, (counts.get(r.slide_id) ?? 0) + Number(r.n));

  // Jederzeit offene Folien (Parkplatz, Q&A mit „jederzeit“) – immer alle; ob sie gerade
  // gezeigt werden, entscheiden die Ansichten (`here`)
  // Fragen nur einmal (die erste Q&A-Folie mit „jederzeit“ nimmt sie an), aber mit allen Fragen der Durchführung
  const anytimeQa = slides.find((s) => s.type === 'qa' && isAnytimeSlide(s));
  const anytimeSlides = slides.filter((s) => isAnytimeSlide(s) && (s.type === 'board' || s === anytimeQa)) as AnytimeSlide[];
  // Beim Parkplatz zählen die Karten aller Sammel-Folien der Wand, nicht nur die über den Knopf angelegten
  const anytimeIds = new Map(
    anytimeSlides.map((s) => [s.id, new Set(s.type === 'board' ? collectSlideIds(slides, s) : qaSlideIds(slides))]),
  );
  const anytimeCards = await loadCards(db, runId, [...new Set([...anytimeIds.values()].flatMap((ids) => [...ids]))]);
  const collectingHere = current?.type === 'board' && current.config.mode === 'collect' ? current.config.board : null;
  const parking = anytimeSlides.map((slide) => {
    const ids = anytimeIds.get(slide.id)!;
    return {
      slide,
      here: slide.type === 'board' ? slide.config.board === collectingHere : current?.type === 'qa',
      posts: withAuthorNames(anytimeCards.filter((c) => ids.has(c.slideId)).map(cardToPost), names),
    };
  });

  let recall: Snapshot['recall'] = null;
  if (current?.type === 'feedback' && current.config.recall) {
    const ids = boardSlides(slides, current.config.recall).map((s) => s.id);
    recall = (await loadCards(db, runId, ids))
      .filter((c) => c.status !== 'hidden' && c.participantId !== null)
      .map((c) => ({ participantId: c.participantId, text: c.text }));
  }

  const notes = current
    ? ((await one<{ notes: string | null }>(db, 'SELECT notes FROM slides WHERE id = ?', [current.id]))?.notes ?? '')
    : '';

  return {
    run: {
      id: run.id,
      presentationId: run.presentation_id,
      title: run.title,
      code: run.code,
      displayToken: run.display_token,
      ended: run.ended_at !== null,
      state,
      brand: brandView(run),
      startedAt: run.started_at.getTime(),
      handoutToken: run.handout_token,
      shareSlides: !!run.share_slides,
      rejoinHint: parseRejoinHint(run.rejoin_hint ? json(run.rejoin_hint) : null),
      anonymous: !!run.anonymous,
      rehearsal: !!run.rehearsal,
      fakeParticipants: fakes,
      targetMinutes: run.target_minutes,
    },
    slides,
    notes,
    schedule: await loadSchedule(db, run.presentation_id),
    sections: await loadSections(db, run.presentation_id),
    skipped: await loadSkipped(db, run.presentation_id),
    current,
    index,
    responses,
    posts,
    board,
    parking,
    recall,
    votes,
    names,
    fakeIds,
    downloadRows,
    participantTotal: Number(total?.n ?? 0),
    // Nur abfragen, wenn es überhaupt Einträge ohne Namen gibt
    unknownIds: Number(total?.n ?? 0) > names.size ? await unknownEntryIds(db, runId) : [],
    teamTags: current?.type === 'teams' ? await loadTeamTags(db, runId, current.id) : new Map(),
    leaderboard: ranking,
    counts,
    now,
  };
}

/** Namen der Teilnehmenden an ihre Beiträge hängen (Q&A bringt den Namen schon mit) */
export function withAuthorNames(posts: SnapshotPost[], names: ReadonlyMap<number, string>): SnapshotPost[] {
  return posts.map((p) => (p.authorName || p.participantId === null ? p : { ...p, authorName: names.get(p.participantId) ?? null }));
}

function cardToPost(c: BoardData['cards'][number]): SnapshotPost {
  return {
    id: c.id,
    participantId: c.participantId,
    authorName: null,
    text: c.text,
    column: c.column,
    status: c.status,
    votes: c.votes,
    createdAt: c.createdAt,
    group: c.group,
    team: c.team,
  };
}

/** Ergebnisse einer Folie aus ihren Antworten. Für Post-Folien und Textfolien `null`. */
export function computeResults(slide: Slide, payloads: unknown[]): SlideResults | null {
  switch (slide.type) {
    case 'choice':
      return choiceResults(slide.config, payloads as ResponsePayloads['choice'][]);
    case 'scale':
      return scaleResults(slide.config, payloads as ResponsePayloads['scale'][]);
    case 'wordcloud':
      return wordcloudResults(payloads as ResponsePayloads['wordcloud'][]);
    case 'ranking':
      return rankingResults(slide.config, payloads as ResponsePayloads['ranking'][]);
    case 'quiz':
      return quizResults(slide.config, payloads as QuizAnswer[]);
    case 'feedback':
      return feedbackResults(payloads as ResponsePayloads['feedback'][]);
    case 'sentence':
      return sentenceResults(payloads as ResponsePayloads['sentence'][]);
    case 'board':
      if (slide.config.mode !== 'dots' && slide.config.mode !== 'rate' && slide.config.mode !== 'choose') return null;
      return boardResults(slide.config, payloads as ResponsePayloads['board'][]);
    default:
      return null;
  }
}

/**
 * Quizlösung erst nach dem Auflösen mitschicken. `audience`: wer schaut auf eine Aufgaben-Folie
 * (Unterlagen je Gruppe/Unteraufgabe) – ohne Angabe nur die Unterlagen für alle.
 */
export function publicSlide(slide: Slide, state: RunState, audience?: TaskAudience): PublicSlide {
  // Dateikennungen sind Zugriffsrechte – sie gehen nur nach der Freigabe als Link hinaus
  if (slide.type === 'download') return { ...slide, config: publicDownloadConfig(slide.config) };
  if (slide.type === 'tasks') return { ...slide, config: publicTasksConfig(slide.config, audience) };
  if (slide.type !== 'quiz') return slide;
  if (quizState(state, slide.id).revealed) return slide;
  const { correct: _hidden, ...config } = slide.config;
  return { ...slide, config };
}

export function sentenceText(slide: Slide & { type: 'sentence' }, state: RunState): string {
  return buildSentence(slide.config.start, sentenceState(state, slide.id).words);
}

const byVotes = (a: PostView, b: PostView) => b.votes - a.votes || a.createdAt - b.createdAt;

export function stripPost({ participantId: _p, ...post }: SnapshotPost): PostView {
  return post;
}

/** Beiträge, die öffentlich sichtbar sind (Beamer und Publikum). */
export function publicPosts(snap: Snapshot): SnapshotPost[] {
  return snap.current ? publicPostsOf(snap.current, snap.posts) : [];
}

/** Nach Stimmen sortiert (Q&A, Brainstorming mit Abstimmen), sonst in zeitlicher Reihenfolge */
const ranked = (slide: Slide) => slide.type === 'qa' || (slide.type === 'brainstorm' && slide.config.allowVotes);

function publicPostsOf<T extends PostView>(slide: Slide, posts: T[]): T[] {
  const visible = posts.filter((p) => p.status === 'visible' || (slide.type === 'qa' && p.status === 'answered'));
  if (ranked(slide)) {
    return visible.sort((a, b) => Number(a.status === 'answered') - Number(b.status === 'answered') || byVotes(a, b));
  }
  return visible;
}

/** Welche Beiträge die Handys behalten, wenn es zu viele sind: die vordersten nach Rang, sonst die neuesten */
export const phoneCapKeep = (slide: Slide): PhoneCapKeep => (ranked(slide) ? 'top' : 'newest');
