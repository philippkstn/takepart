import {
  nameUse,
  type NameUse,
  isPostType,
  isResponseType,
  activeAnnouncement,
  activeCallback,
  boardRights,
  cardKey,
  assetThumbUrl,
  buildSteps,
  joinFaces,
  myPodium,
  podiumView,
  assetUrl,
  sentenceStart,
  sentenceState,
  slideHeadline,
  slidePlannedMinutes,
  type DisplayView,
  type HostView,
  type ParticipantView,
  type PostView,
  type PublicSlide,
  type Slide,
  type QuizAnswer,
  type QuizView,
  type RunInfo,
  type SentenceView,
  type BoardView,
  type ParkingView,
  type InboxView,
  type AnytimeSlide,
  stepSlide,
  releasedDownloads,
  taskAudienceAt,
  downloadStats,
  usesGroups,
  rejoinWanted,
  capPostsForPhones,
  MAX_POSTS_TO_PHONES,
  parseBoardKey,
  type CappedPosts,
} from '@slides/shared';
import { buildBoardView } from './board.ts';
import { breakoutPosts, breakoutView, myTeamView } from './breakout.ts';
import { participantTaskTeam, participantTeam, taskGroupsView, teamsView } from './teams.ts';
import { participantTaskView, taskHelpView, taskOpenView, taskProgressView, withTaskChecks } from './tasks.ts';
import { displayTurns, participantTurn, turnsHostView } from './turns.ts';
import { displayPause, participantPause, pauseStats } from './pause.ts';
import { displayPicked, hostSignals, participantModeration, pickerView, presenceView, type PresenceConnections } from './moderation.ts';
import { anonymousSnapshot } from './anonymous.ts';
import {
  computeResults,
  effectiveQuiz,
  phoneCapKeep,
  publicPosts,
  publicSlide,
  sentenceText,
  stripPost,
  type Snapshot,
  type SnapshotPost,
} from './snapshot.ts';

/** Aufgedeckter Animationsschritt der aktuellen Folie (begrenzt auf die vorhandenen Schritte) */
const buildStepOf = (snap: Snapshot) => {
  const slide = snap.current;
  if (!slide) return 0;
  return Math.min(snap.run.state.build?.[slide.id] ?? 0, buildSteps(slide));
};

/** Quiz-Finale auf dem Beamer: nur aufgedeckte Stufen tragen Namen */
const podiumOf = (snap: Snapshot) =>
  snap.current?.type === 'podium' ? podiumView(snap.leaderboard, buildStepOf(snap), snap.current.config.reveal) : null;

const handoutUrl = (snap: Snapshot) => (snap.run.handoutToken ? `/h/${snap.run.handoutToken}` : null);

/** Ist „Folien auf Handys zeigen“ aus, bekommt das Publikum die Bildkennung gar nicht erst. */
function participantSlide(snap: Snapshot, slide: Slide, participantId: number): PublicSlide {
  if (slide.type === 'image' && !snap.run.shareSlides) {
    return { ...slide, config: { ...slide.config, asset: '', title: '' } };
  }
  return publicSlide(slide, snap.run.state, slide.type === 'tasks' ? audienceOf(snap, slide, participantId) : undefined);
}

/** Wer schaut auf eine Aufgaben-Folie (Unterlagen nur für die eigene Gruppe bzw. ab der erreichten Unteraufgabe) */
const audienceOf = (snap: Snapshot, slide: Slide, participantId: number | null) =>
  taskAudienceAt(
    snap.slides,
    snap.slides.findIndex((s) => s.id === slide.id),
    snap.run.state,
    participantId,
    snap.now,
  );

/** Bild der nächsten Folie vorab laden, damit der Wechsel auf dem Beamer nicht flackert. */
function preloadFor(snap: Snapshot): string[] {
  const next = nextSlideOf(snap);
  return next?.type === 'image' ? [assetUrl(next.config.asset)] : [];
}

/** Folie, die „Weiter“ als Nächstes zeigt (ausgeblendete übersprungen); null am Ende */
function nextSlideOf(snap: Snapshot): Slide | null {
  const ids = snap.slides.map((s) => s.id);
  const current = snap.index >= 0 ? (snap.current?.id ?? null) : null;
  const id = stepSlide(ids, current, 1, snap.skipped ?? new Set());
  return id === null || id === current ? null : (snap.slides.find((s) => s.id === id) ?? null);
}

/**
 * Handys laden das nächste Folienbild ebenfalls vorab – aber nur, wenn das Publikum
 * die Folien sehen darf, und nicht während einer Quizfrage: Die Folie danach löst
 * oft auf und stünde sonst schon vor der Antwort im Netzwerk-Tab.
 */
function participantPreload(snap: Snapshot): string[] {
  if (!snap.run.shareSlides || snap.current?.type === 'quiz') return [];
  return preloadFor(snap);
}

function runInfo(snap: Snapshot): RunInfo {
  return { id: snap.run.id, title: snap.run.title, code: snap.run.code, ended: snap.run.ended, brand: snap.run.brand };
}

function quizView(snap: Snapshot): QuizView | null {
  const slide = snap.current;
  if (!slide || slide.type !== 'quiz') return null;
  const q = effectiveQuiz(snap.run.state, slide.id, snap.now);
  return { phase: q.phase, closesAt: q.closesAt, revealed: q.revealed };
}

function sentenceView(snap: Snapshot, withWords: boolean): SentenceView | null {
  const slide = snap.current;
  if (!slide || slide.type !== 'sentence') return null;
  const s = sentenceState(snap.run.state, slide.id);
  const view: SentenceView = {
    text: sentenceText(slide, snap.run.state),
    start: sentenceStart(slide.config.start),
    appended: s.words,
    round: s.round,
    revealed: s.revealed,
    done: s.done,
  };
  if (withWords) {
    const results = computeResults(
      slide,
      snap.responses.map((r) => r.payload),
    );
    if (results?.type === 'sentence') view.words = results.words;
  }
  return view;
}

function boardViewOf(snap: Snapshot): BoardView | null {
  const slide = snap.current;
  if (slide?.type !== 'board' || !snap.board) return null;
  const view = buildBoardView(slide, snap.board, boardRights(snap.run.state, slide));
  const breakout = breakoutView(snap);
  if (breakout) view.breakout = breakout;
  return view;
}

/** Beiträge je Person (alle Status) */
function byParticipant(posts: readonly SnapshotPost[]): Map<number, SnapshotPost[]> {
  const map = new Map<number, SnapshotPost[]>();
  for (const p of posts) {
    if (p.participantId === null) continue;
    const list = map.get(p.participantId);
    if (list) list.push(p);
    else map.set(p.participantId, [p]);
  }
  return map;
}

const NONE: SnapshotPost[] = [];
type Capped = (participantId: number) => CappedPosts<SnapshotPost>;

/**
 * Teil der Handy-Ansicht, der für alle gleich ist – einmal je Sendung gebaut (`live.ts`), dann
 * je Person nur noch ergänzt. Sonst filterte und sortierte jedes Handy alle Beiträge selbst.
 */
export interface ParticipantShared {
  /** Q&A, Brainstorming, Pinnwand: sichtbare Beiträge, begrenzt auf `MAX_POSTS_TO_PHONES` */
  posts: Capped | null;
  /** Beiträge der aktuellen Folie je Person */
  own: Map<number, SnapshotPost[]>;
  /** Kartenwand für alle (ohne Angaben je Person, nie verändern) */
  board: BoardView | null;
  /** Kartenwand: Karten für alle (begrenzt); null = nur eigene bzw. gruppenweise */
  boardPosts: Capped | null;
  /** Einträge (`targets`, `rows` …) nur zu den gemeinsam mitgeschickten Karten */
  boardRestricted: BoardView | null;
  /** Kartenwand: Stelle jeder Karte in der ungekürzten Liste (zu `boardPosts`) */
  boardIndex: Map<number, { post: SnapshotPost; index: number }>;
  boardCount: number;
  ownGroups: Map<number, number[]>;
  parking: { entry: Snapshot['parking'][number]; own: Map<number, SnapshotPost[]> }[];
  recall: Map<number, string[]> | null;
  nameUses: NameUse[];
}

export function participantShared(snap: Snapshot): ParticipantShared {
  const slide = snap.current;
  const board = boardViewOf(snap);
  let posts: Capped | null = null;
  let boardPosts: Capped | null = null;
  let boardRestricted: BoardView | null = null;
  let boardList: SnapshotPost[] = [];
  const boardIndex = new Map<number, { post: SnapshotPost; index: number }>();
  if (slide && (slide.type === 'qa' || slide.type === 'brainstorm' || slide.type === 'pinboard')) {
    posts = capPostsForPhones(publicPosts(snap), phoneCapKeep(slide));
  }
  if (slide?.type === 'board' && board) {
    const visible = snap.posts.filter((p) => p.status === 'visible');
    const inKeys = (keys: readonly string[]) => {
      const set = new Set(keys);
      return visible.filter((p) => set.has(cardKey(p.id)));
    };
    switch (slide.config.mode) {
      case 'cluster':
        if (board.rights === 'all') boardPosts = capPostsForPhones((boardList = visible), 'newest');
        break;
      case 'place':
        if (board.rights === 'all') boardPosts = capPostsForPhones((boardList = inKeys(board.targets)), 'newest');
        break;
      case 'dots':
      case 'rate':
      case 'choose':
        boardPosts = capPostsForPhones((boardList = inKeys(board.targets)), 'newest');
        break;
      case 'table':
        boardPosts = capPostsForPhones((boardList = inKeys(board.rows.map((r) => r.key))), 'newest');
        break;
    }
    // Niemandem gehört -1: das ist die gemeinsame Liste
    const common = boardPosts?.(-1);
    if (common && common.omitted > 0) {
      boardList.forEach((post, index) => boardIndex.set(post.id, { post, index }));
    }
    if (common && common.omitted > 0) boardRestricted = restrictBoard(board, common.posts);
  }
  const ownGroups = new Map<number, number[]>();
  for (const g of snap.board?.groups ?? []) {
    if (g.participantId === null) continue;
    const list = ownGroups.get(g.participantId);
    if (list) list.push(g.id);
    else ownGroups.set(g.participantId, [g.id]);
  }
  let recall: Map<number, string[]> | null = null;
  if (snap.recall) {
    recall = new Map();
    for (const c of snap.recall) {
      if (c.participantId === null) continue;
      const list = recall.get(c.participantId);
      if (list) list.push(c.text);
      else recall.set(c.participantId, [c.text]);
    }
  }
  return {
    posts,
    own: byParticipant(snap.posts),
    board,
    boardPosts,
    boardRestricted,
    boardIndex,
    boardCount: boardList.length,
    ownGroups,
    parking: snap.parking.filter((p) => !p.here).map((entry) => ({ entry, own: byParticipant(entry.posts) })),
    recall,
    nameUses: [...new Set(snap.slides.map(nameUse).filter((u): u is NameUse => u !== null))],
  };
}

/**
 * Kartenwand auf einem Handy, das nicht alle Karten bekommt: Einträge zu nicht mitgeschickten
 * Karten weglassen (sie hätten dort keine Beschriftung). Gruppen bleiben alle.
 */
export function restrictBoard(board: BoardView, sent: readonly { id: number }[]): BoardView {
  const ids = new Set(sent.map((p) => p.id));
  const keep = (key: string) => {
    const parsed = parseBoardKey(key);
    return parsed?.kind !== 'card' || ids.has(parsed.id);
  };
  const pick = <V>(record: Record<string, V>) => Object.fromEntries(Object.entries(record).filter(([k]) => keep(k)));
  return {
    ...board,
    targets: board.targets.filter(keep),
    places: pick(board.places),
    rows: board.rows.filter((r) => keep(r.key)),
    totals: pick(board.totals),
    tied: board.tied.filter(keep),
    chosen: pick(board.chosen),
    rated: pick(board.rated),
    ratedFixed: pick(board.ratedFixed),
  };
}

/** Karten in der eigenen Antwort (Punkte, Bewertungen, Einordnung) */
function answeredCards(snap: Snapshot, participantId: number): number[] {
  const payload = snap.responses.find((r) => r.participantId === participantId)?.payload as
    { dots?: Record<string, unknown>; ratings?: Record<string, unknown>; picks?: Record<string, unknown> } | undefined;
  if (!payload) return [];
  const keys = new Set([...Object.keys(payload.dots ?? {}), ...Object.keys(payload.ratings ?? {}), ...Object.keys(payload.picks ?? {})]);
  return [...keys].flatMap((k) => {
    const parsed = parseBoardKey(k);
    return parsed?.kind === 'card' ? [parsed.id] : [];
  });
}

/** Karten, die eine Person auf ihrem Gerät braucht – nicht die ganze Wand. */
function participantBoardPosts(
  snap: Snapshot,
  shared: ParticipantShared,
  participantId: number,
): { posts: PostView[]; omitted: number; board: BoardView } {
  const slide = snap.current as Slide & { type: 'board' };
  const board = shared.board!;
  const own = (p: { participantId: number | null }) => p.participantId === participantId;
  const mine = shared.own.get(participantId) ?? NONE;
  let posts: readonly SnapshotPost[];
  let omitted = 0;
  let view = board;
  if (shared.boardPosts) {
    const capped = shared.boardPosts(participantId);
    posts = capped.posts;
    omitted = capped.omitted;
    if (omitted > 0) {
      // Schon bepunktete, bewertete oder eingeordnete Karten bleiben beschriftet, auch außerhalb der Grenze
      const window = shared.boardCount - MAX_POSTS_TO_PHONES;
      const answered = answeredCards(snap, participantId)
        .map((id) => shared.boardIndex.get(id))
        .filter((e) => !!e && e.index < window && e.post.participantId !== participantId) as { post: SnapshotPost; index: number }[];
      if (answered.length > 0) {
        const head = capped.posts.slice(0, capped.posts.length - MAX_POSTS_TO_PHONES).map((post) => shared.boardIndex.get(post.id)!);
        const older = [...head, ...answered].sort((a, b) => a.index - b.index).map((e) => e.post);
        posts = [...older, ...capped.posts.slice(capped.posts.length - MAX_POSTS_TO_PHONES)];
        omitted -= answered.length;
      }
      view = posts === shared.boardPosts(-1).posts ? shared.boardRestricted! : restrictBoard(board, posts);
    }
  } else if (slide.config.mode === 'collect') {
    // Gruppenweise: eigene Karten und die der eigenen Arbeitsgruppe (nur lesend)
    const team = breakoutPosts(snap, participantId);
    if (team) {
      const capped = capPostsForPhones(team, 'newest')(participantId);
      posts = capped.posts;
      omitted = capped.omitted;
    } else posts = mine;
  } else {
    // Wolke/Felder mit „eigene Karten“: nur die eigenen
    posts = mine.filter((p) => p.status === 'visible');
    if (slide.config.mode === 'place') {
      const keys = new Set(board.targets);
      posts = posts.filter((p) => keys.has(cardKey(p.id)));
    }
  }
  return { posts: posts.map((p) => ({ ...stripPost(p), mine: own(p) })), omitted, board: view };
}

/** Höchstzahl Fragen je Person auf einer Q&A-Folie (wie `MAX_POSTS_PER_SLIDE` in `participants.ts`) */
const MAX_QUESTIONS = 20;

const anytimeTitle = (slide: AnytimeSlide) =>
  slide.type === 'board' ? slide.config.prompt || slide.config.board : slide.config.title || 'Fragen';

function parkingViews(shared: ParticipantShared, participantId: number): ParkingView[] {
  // Wird die Folie gerade gezeigt, schreibt man direkt dort (`participantShared` lässt sie weg)
  return shared.parking.map(({ entry: { slide }, own }) => {
    const mine = own.get(participantId) ?? NONE;
    const board = slide.type === 'board';
    return {
      slideId: slide.id,
      kind: slide.type,
      title: anytimeTitle(slide),
      tags: board ? slide.config.tags : [],
      remaining: Math.max(0, (board ? slide.config.maxCards : MAX_QUESTIONS) - mine.length),
      moderated: !board && slide.config.moderated,
      mine: mine.map((p) => ({ ...stripPost(p), mine: true })),
    };
  });
}

/**
 * Groß gezeigter Beitrag: von der aktuellen Folie oder aus dem Eingang – dort lassen sich Fragen
 * und Parkplatz-Karten von jeder Folie aus einblenden. Nur freigegebene Beiträge.
 */
function spotlightOf(snap: Snapshot, current: readonly PostView[]): { spotlight: PostView | null; spotlightQuestion: boolean } {
  const id = snap.run.state.spotlight;
  if (id === null) return { spotlight: null, spotlightQuestion: false };
  const here = current.find((p) => p.id === id);
  if (here) return { spotlight: here, spotlightQuestion: snap.current?.type === 'qa' };
  for (const { slide, posts } of snap.parking) {
    const post = posts.find((p) => p.id === id && p.status === 'visible');
    if (post) return { spotlight: stripPost(post), spotlightQuestion: slide.type === 'qa' };
  }
  return { spotlight: null, spotlightQuestion: false };
}

/** Eingang im Steuerpult – alle Beiträge, auch nicht freigegebene, mit Namen */
function inboxViews(snap: Snapshot): InboxView[] {
  return snap.parking.map(({ slide, here, posts }) => ({
    slideId: slide.id,
    kind: slide.type,
    title: anytimeTitle(slide),
    here,
    tags: slide.type === 'board' ? slide.config.tags : [],
    posts: posts.map(stripPost),
  }));
}

function answerCount(snap: Snapshot): number {
  if (!snap.current) return 0;
  if (snap.current.type === 'board') {
    const mode = snap.current.config.mode;
    if (mode === 'dots' || mode === 'rate' || mode === 'choose') return snap.responses.length;
    if (mode === 'collect') return new Set(snap.posts.map((p) => p.participantId)).size;
    return snap.posts.filter((p) => p.status === 'visible').length;
  }
  if (snap.posts.length > 0 || snap.current.type === 'qa') return new Set(snap.posts.map((p) => p.participantId)).size;
  return snap.responses.length;
}

const isLocked = (snap: Snapshot) => !!snap.current && snap.run.state.locked.includes(snap.current.id);

/** `shared` einmal je Sendung bauen und für alle Handys wiederverwenden */
export function participantView(snap: Snapshot, participantId: number, shared = participantShared(snap)): ParticipantView {
  const { state } = snap.run;
  const slide = snap.current;
  const own = snap.responses.find((r) => r.participantId === participantId);
  const voted = snap.votes.get(participantId) ?? new Set<number>();
  const quiz = quizView(snap);
  const mine = shared.own.get(participantId) ?? NONE;

  let posts: PostView[] = [];
  let postsOmitted = 0;
  if (shared.posts) {
    const capped = shared.posts(participantId);
    postsOmitted = capped.omitted;
    // Eigene, noch nicht freigegebene Fragen sieht die Person selbst (mit Hinweis).
    const ownPending = mine.filter((p) => p.status === 'pending');
    posts = [...capped.posts, ...ownPending].map((p) => ({
      ...stripPost(p),
      mine: p.participantId === participantId,
      voted: voted.has(p.id),
    }));
  } else if (slide?.type === 'open') {
    posts = mine.map((p) => ({ ...stripPost(p), mine: true }));
  }
  let board: BoardView | null = null;
  if (shared.board) {
    const result = participantBoardPosts(snap, shared, participantId);
    posts = result.posts;
    postsOmitted = result.omitted;
    // Kopie: die gemeinsame Wand gilt für alle Handys dieser Sendung
    const { breakout, ...rest } = result.board;
    board = { ...rest, ownGroups: shared.ownGroups.get(participantId) ?? [] };
    if (slide?.type === 'board' && slide.config.mode === 'collect') {
      board.remaining = Math.max(0, slide.config.maxCards - posts.filter((p) => p.mine).length);
    }
    // Gruppenweises Sammeln: nur die eigene Gruppe, nicht den Stand aller Gruppen
    if (breakout) board.myTeam = myTeamView(snap, participantId);
  }

  let quizPoints: number | null = null;
  if (slide?.type === 'quiz' && quiz?.revealed && own) quizPoints = (own.payload as QuizAnswer).points;

  let rank: ParticipantView['rank'] = null;
  if (state.leaderboard) {
    const entry = snap.leaderboard.find((e) => e.participantId === participantId);
    if (entry) rank = { rank: entry.rank, points: entry.points, of: snap.leaderboard.length };
  }

  const podium = slide?.type === 'podium' ? myPodium(snap.leaderboard, participantId, buildStepOf(snap), slide.config.reveal) : null;

  let response: unknown = own?.payload ?? null;
  // Gruppen bilden: Rolle von einer früheren Gruppen-Folie vorausgewählt
  if (slide?.type === 'teams' && !own && snap.teamTags.has(participantId)) response = { tag: snap.teamTags.get(participantId) };
  if (slide?.type === 'quiz' && own) response = { choice: (own.payload as QuizAnswer).choice };
  const name = snap.names.get(participantId) ?? null;

  return {
    kind: 'participant',
    run: runInfo(snap),
    serverTime: snap.now,
    downloads: releasedDownloads(snap.slides, snap.run.state.downloads, (s) => audienceOf(snap, s, participantId)),
    name,
    nameUses: name ? [] : shared.nameUses,
    slide: slide ? participantSlide(snap, slide, participantId) : null,
    slideIndex: snap.index,
    slideCount: snap.slides.length,
    locked: isLocked(snap),
    response,
    quizPoints,
    quiz,
    sentence: sentenceView(snap, false),
    posts,
    ...(postsOmitted > 0 && { postsOmitted }),
    rank,
    podium,
    leaderboard: state.leaderboard,
    handoutUrl: handoutUrl(snap),
    buildStep: buildStepOf(snap),
    preload: participantPreload(snap),
    board,
    parking: parkingViews(shared, participantId),
    countdown: state.countdown ?? null,
    // Aufgaben-Folie ohne Gruppen: die Gruppe erscheint dort nirgends
    team: snap.current?.type === 'tasks' && !usesGroups(snap.current.config) ? null : participantTeam(snap, participantId),
    taskTeam: participantTaskTeam(snap, participantId),
    pause: participantPause(state, participantId),
    ...participantModeration(snap, participantId),
    myTurn: participantTurn(snap, participantId),
    callback: activeCallback(state.callback, snap.now),
    announcement: activeAnnouncement(state.announcement, snap.now),
    recall: shared.recall ? (shared.recall.get(participantId) ?? []) : null,
    task: participantTaskView(snap, participantId),
  };
}

/** Folien, auf denen Teilnehmende mitmachen – nur dort lohnt der Beitritts-Hinweis */
function invitesParticipation(slide: Slide | null): boolean {
  return !!slide && (isResponseType(slide.type) || isPostType(slide.type));
}

/** Verbindungsabbrüche aus `live.ts`: gerade als getrennt Gezählte und alle in dieser Sitzung Gesehenen */
export interface RejoinInput {
  lost: number;
  seen: number;
}

/** QR-Code bei Abbrüchen für diese Durchführung an? Schalter im Steuerpult, sonst Einstellung der Präsentation */
const rejoinEnabled = (snap: Snapshot) => snap.run.state.rejoinHint ?? snap.run.rejoinHint.enabled;

/** Zeigt der Beamer gerade den QR-Code in der Ecke? Nicht doppelt zum großen Beitritt, nicht über Pause oder Schwarzbild */
function rejoinShown(snap: Snapshot, input: RejoinInput): boolean {
  const { state } = snap.run;
  const wanted = rejoinWanted(input.lost, input.seen, { ...snap.run.rejoinHint, enabled: rejoinEnabled(snap) });
  return wanted && invitesParticipation(snap.current) && !state.showJoin && !state.pause && !state.blank;
}

export function displayView(
  source: Snapshot,
  participants: number,
  rejoin: RejoinInput = { lost: 0, seen: 0 },
  /** Verbundene Teilnehmer-IDs (für die Anfangsbuchstaben auf der Beitritts-Folie) */
  connected: ReadonlySet<number> = new Set(),
): DisplayView {
  // Anonymer Beamer: aus dem anonymisierten Snapshot bauen (Platzhalter statt Namen)
  const anonymous = source.run.state.anonymous ?? source.run.anonymous;
  const snap = anonymous ? anonymousSnapshot(source) : source;
  const { state } = snap.run;
  const slide = snap.current;
  const quiz = quizView(snap);
  const sentence = sentenceView(snap, !!slide && slide.type === 'sentence' && sentenceState(state, slide.id).revealed);

  let results = slide
    ? computeResults(
        slide,
        snap.responses.map((r) => r.payload),
      )
    : null;
  // Quiz: Verteilung erst nach Ablauf der Zeit, sonst beeinflusst sie die Antworten.
  if (slide?.type === 'quiz' && quiz?.phase !== 'closed') results = null;
  if (slide?.type === 'sentence') results = null;
  if (!state.resultsVisible) results = null;

  // Kartenwand: Karten sind die Beschriftung der Wand und bleiben sichtbar – außer beim Sammeln.
  const boardLabels = slide?.type === 'board' && slide.config.mode !== 'collect';
  const posts = state.resultsVisible || slide?.type === 'qa' || boardLabels ? publicPosts(snap).map(stripPost) : [];
  const spotlight = spotlightOf(snap, posts);

  return {
    kind: 'display',
    run: runInfo(snap),
    serverTime: snap.now,
    downloadsReleased: state.downloads ?? [],
    // Anonym: die Zahl verlässt den Server gar nicht erst Richtung Beamer
    participants: anonymous ? 0 : participants,
    slide: slide ? publicSlide(slide, state) : null,
    slideIndex: snap.index,
    slideCount: snap.slides.length,
    locked: isLocked(snap),
    resultsVisible: state.resultsVisible,
    answers: answerCount(snap),
    results,
    quiz,
    sentence,
    posts,
    ...spotlight,
    leaderboard: state.leaderboard ? snap.leaderboard.slice(0, 10) : null,
    showJoin: state.showJoin,
    preload: preloadFor(snap),
    buildStep: buildStepOf(snap),
    blank: state.blank ?? null,
    board: boardViewOf(snap),
    countdown: state.countdown ?? null,
    teams: teamsView(snap, false),
    taskGroups: withTaskChecks(snap, taskGroupsView(snap, false)),
    taskProgress: taskProgressView(snap),
    pause: displayPause(snap),
    picked: displayPicked(snap),
    turns: displayTurns(snap),
    callback: activeCallback(state.callback, snap.now),
    rejoin: rejoinShown(snap, rejoin),
    podium: podiumOf(snap),
    // Testteilnehmende im Probelauf haben keine Verbindung, zählen auf der Bühne aber mit
    anonymous,
    joinFaces:
      !anonymous && snap.current?.type === 'join' && snap.current.config.style === 'welcome'
        ? joinFaces([...connected, ...snap.fakeIds], snap.names)
        : null,
  };
}

export function hostView(
  snap: Snapshot,
  participants: number,
  online: ReadonlySet<number> = new Set(),
  displays: HostView['displays'] = { connected: 0, hidden: 0 },
  connections: PresenceConnections = { connections: [], left: new Map() },
  rejoin: RejoinInput = { lost: 0, seen: 0 },
): HostView {
  const { state } = snap.run;
  const slide = snap.current;
  // Nur hier mit Teilnehmer-ID (Karten nach Person ordnen) – nie Beamer oder Publikum
  const posts = snap.posts.map((p) => ({ ...stripPost(p), authorId: p.participantId }));
  const visible = publicPosts(snap).map(stripPost);
  return {
    kind: 'host',
    rejoin: rejoinShown(snap, rejoin),
    rejoinHint: { enabled: rejoinEnabled(snap), lost: rejoin.lost },
    run: runInfo(snap),
    serverTime: snap.now,
    participants,
    slide,
    slideIndex: snap.index,
    slideCount: snap.slides.length,
    locked: isLocked(snap),
    resultsVisible: state.resultsVisible,
    answers: answerCount(snap),
    results: slide
      ? computeResults(
          slide,
          snap.responses.map((r) => r.payload),
        )
      : null,
    quiz: quizView(snap),
    sentence: sentenceView(snap, true),
    posts:
      slide?.type === 'qa' || slide?.type === 'brainstorm'
        ? [...posts].sort((a, b) => b.votes - a.votes || a.createdAt - b.createdAt)
        : posts,
    ...spotlightOf(snap, visible),
    leaderboard: snap.leaderboard,
    showJoin: state.showJoin,
    preload: [],
    buildStep: buildStepOf(snap),
    blank: state.blank ?? null,
    board: boardViewOf(snap),
    countdown: state.countdown ?? null,
    taskOpen: taskOpenView(snap),
    taskHelp: taskHelpView(snap),
    teams: teamsView(snap, true),
    taskGroups: withTaskChecks(snap, taskGroupsView(snap)),
    taskProgress: taskProgressView(snap),
    pause: displayPause(snap),
    pauseStats: pauseStats(state, participants),
    callback: activeCallback(state.callback, snap.now),
    state,
    displayToken: snap.run.displayToken,
    presentationId: snap.run.presentationId,
    display: displayView(snap, participants, rejoin, online),
    notes: snap.notes,
    nextSlide: nextSlideOf(snap),
    startedAt: snap.run.startedAt,
    targetMinutes: snap.run.targetMinutes,
    handoutUrl: handoutUrl(snap),
    signals: hostSignals(snap),
    picker: pickerView(snap),
    turnsHost: turnsHostView(snap, online),
    presence: presenceView(snap, connections),
    downloads: downloadStats(snap.slides, state.downloads, snap.downloadRows, snap.names),
    rehearsal: snap.run.rehearsal,
    fakeParticipants: snap.run.fakeParticipants,
    simulating: snap.run.rehearsal && !!snap.run.state.sim?.auto,
    displays,
    inbox: inboxViews(snap),
    slides: snap.slides.map((s) => ({
      id: s.id,
      type: s.type,
      headline: slideHeadline(s),
      responses: snap.counts.get(s.id) ?? 0,
      thumb: s.type === 'image' ? assetThumbUrl(s.config.asset) : null,
      plannedMinutes: slidePlannedMinutes(snap.schedule.get(s.id)),
      phases: snap.schedule.get(s.id)?.phases ?? [],
      autoCountdown: snap.schedule.get(s.id)?.autoCountdown ?? false,
      ...(snap.sections?.has(s.id) && { section: snap.sections.get(s.id) }),
      ...(snap.skipped?.has(s.id) && { skipped: true }),
    })),
  };
}
