import {
  BOARD_MODE_LABELS,
  cardKey,
  finalLevels,
  groupKey,
  hasVoteScale,
  headlineSize,
  levelLabel,
  levelOrigin,
  levelsText,
  ratingSourceNote,
  parseBoardKey,
  teamShort,
  type BoardOp,
  type BoardResults,
  type BoardView,
  type DisplayView,
  type PostView,
  type PublicSlide,
} from '@slides/shared';
import { EyeOff, Plus } from 'lucide-react';
import { LayoutGroup, motion } from 'motion/react';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { axisPosition, cardSections, cardsByGroup, itemsByCell, labelOf, shortName } from '../../lib/board.ts';
import { startDrag, useDropZone } from '../../lib/dnd.ts';
import { ScrollingResults } from '../../lib/autoScroll.tsx';
import { moveTransition } from '../../lib/liveMotion.tsx';
import { counted } from '../../lib/plural.ts';
import { BarList } from '../Results.tsx';
import { BreakoutWall, doneSummary } from './Breakout.tsx';
import { TagChips, TieMark, tiedSet, topTieText } from './BoardMarks.tsx';
import { ChooseStage } from './Choose.tsx';
import { StageText } from '../stageEdit.tsx';
import './board.css';

type BoardSlide = Extract<PublicSlide, { type: 'board' }>;
type Config = BoardSlide['config'];

/**
 * Kartenwand auf der Bühne. Mit `onBoard` (nur Vorschau im Steuerpult) lassen sich
 * Karten und Gruppen per Drag & Drop einordnen; die Ablage ist dann immer zu sehen.
 */
export function BoardStage({ view, slide, onBoard }: { view: DisplayView; slide: BoardSlide; onBoard?: (op: BoardOp) => void }) {
  const config = slide.config;
  const board = view.board ?? emptyBoard(config);
  const ctx: Ctx = {
    view,
    config,
    board,
    onBoard,
    focus: view.spotlight?.id ?? null,
    tied: tiedSet(board, view.results as BoardResults | null),
    fresh: useFreshCards(
      slide.id,
      view.posts.map((p) => p.id),
    ),
    move: MOVING_MODES.has(config.mode),
  };
  const tie =
    config.top > 0 && config.mode !== 'collect' && config.mode !== 'cluster' && config.mode !== 'table'
      ? topTieText(board, config.top, config.targets)
      : null;
  // Bewerten: dezent benennen, woher die Werte kommen (nur wenn nicht alle von den Handys)
  const sourceNote = config.mode === 'rate' ? ratingSourceNote(config) : null;
  return (
    <>
      <div className="row-between stage-head-row">
        <div className="stage-head">
          <span className="stage-kicker">
            {BOARD_MODE_LABELS[config.mode]} · {config.board}
          </span>
          <StageText
            as="h1"
            className={`stage-title board-title ${headlineSize(config.prompt)}`}
            field="prompt"
            value={config.prompt}
            placeholder="Aufforderung eingeben"
          />
          {/* Sobald die Wand Inhalte zeigt, braucht sie den Platz – die Aufgabe wird kompakt */}
          <StageText
            as="p"
            className={`stage-task ${config.mode === 'collect' && !view.resultsVisible ? '' : 'is-compact'}`}
            field="task"
            value={config.task}
            multiline
            placeholder="Aufgabe (optional)"
          />
          {tie && <span className="board-tie-note">{tie}</span>}
          {sourceNote && <span className="board-tie-note">{sourceNote}</span>}
        </div>
        <Count ctx={ctx} />
      </div>
      <LayoutGroup id={`board-${slide.id}`}>
        <div className="board-body">
          {/* Auf dem Beamer wachsen Felder, Gruppen und Tabelle mit ihrem Inhalt und scrollen
            bei Überlänge – nie abschneiden. Im Steuerpult (Drag & Drop) bleibt das Layout fest. */}
          {!onBoard && growsOnStage(config) ? (
            <ScrollingResults key={slide.id} className="stage-scroll board-scroll">
              <Body ctx={ctx} />
            </ScrollingResults>
          ) : (
            <Body ctx={ctx} />
          )}
        </div>
      </LayoutGroup>
    </>
  );
}

/** Ansichten ohne eigenen Scrollbereich, die auf der Bühne mit dem Inhalt wachsen */
function growsOnStage(config: Config): boolean {
  if (config.mode === 'cluster') return config.layout !== 'mindmap';
  return config.mode === 'place' || config.mode === 'table';
}

interface Ctx {
  view: DisplayView;
  config: Config;
  board: BoardView;
  onBoard?: (op: BoardOp) => void;
  focus: number | null;
  /** Einträge im Gleichstand nach Punkten */
  tied: Set<string>;
  /** Gerade hinzugekommene Karten – werden eingeblendet */
  fresh: ReadonlySet<number>;
  /** Karten/Gruppen gleiten beim Umordnen an ihren neuen Platz (nur wo umgeordnet wird) */
  move: boolean;
}

/** Wände, auf denen Karten und Gruppen umgeordnet werden – beim Sammeln würde jede neue Karte alle anderen mitbewegen */
const MOVING_MODES: ReadonlySet<Config['mode']> = new Set(['cluster', 'place', 'table']);

/** Wie lange eine neue Karte als neu gilt (länger als die Einblendung, kürzer als ein Umsortieren danach) */
const FRESH_MS = 1500;

/**
 * Karten, die erst nach dem Betreten der Folie dazukommen. Was beim Betreten schon
 * da ist, erscheint ohne Animation; eine Karte, die beim Clustern nur den Platz
 * wechselt, wird nicht noch einmal eingeblendet.
 */
function useFreshCards(scope: number, ids: number[]): ReadonlySet<number> {
  const known = useRef<{ scope: number; ids: Set<number>; at: Map<number, number> } | null>(null);
  const now = Date.now();
  if (known.current?.scope !== scope) known.current = { scope, ids: new Set(ids), at: new Map() };
  const k = known.current;
  for (const id of ids) {
    if (k.ids.has(id)) continue;
    k.ids.add(id);
    k.at.set(id, now);
  }
  for (const [id, t] of k.at) if (now - t > FRESH_MS) k.at.delete(id);
  return new Set(k.at.keys());
}

export function emptyBoard(config: Config): BoardView {
  return {
    name: config.board,
    mode: config.mode,
    groups: [],
    targets: [],
    places: {},
    rows: [],
    totals: {},
    rights: config.rights,
    tags: [],
    tagCounts: {},
    tied: [],
    chosen: {},
    rated: {},
    ratedFixed: {},
  };
}

function Count({ ctx }: { ctx: Ctx }) {
  const { view, config } = ctx;
  const n = view.answers;
  let text: string;
  if (config.mode === 'collect') text = `${n} ${n === 1 ? 'Person' : 'Personen'}`;
  else if (config.mode === 'rate' && !hasVoteScale(config)) {
    // Ohne Stimmen: wie viele Einträge schon vollständig eingeordnet sind
    const done = ctx.board.targets.filter((k) => finalLevels(config, ctx.board, null, k).every((v) => v !== null)).length;
    text = `${done} von ${ctx.board.targets.length} eingeordnet`;
  } else if (config.mode === 'dots' || config.mode === 'rate' || config.mode === 'choose')
    text = `${n} ${n === 1 ? 'Antwort' : 'Antworten'}`;
  else if (config.mode === 'table') text = `${ctx.board.rows.length} ${ctx.board.rows.length === 1 ? 'Thema' : 'Themen'}`;
  else text = `${n} ${n === 1 ? 'Karte' : 'Karten'}`;
  return (
    <span className="row" style={{ gap: '0.5em', flexWrap: 'nowrap' }}>
      {ctx.board.breakout && (
        <span className="stage-pill">
          <span className="tabular">{doneSummary(ctx.board.breakout)}</span>
        </span>
      )}
      <span className="stage-pill">
        <span className="tabular">{text}</span>
      </span>
    </span>
  );
}

function Body({ ctx }: { ctx: Ctx }) {
  switch (ctx.config.mode) {
    case 'collect':
      return <Collect ctx={ctx} />;
    case 'cluster':
      return ctx.config.layout === 'mindmap' ? <Mindmap ctx={ctx} /> : <ClusterWall ctx={ctx} />;
    case 'place':
      return <Place ctx={ctx} />;
    case 'dots':
      return <Dots ctx={ctx} />;
    case 'rate':
      return <Rate ctx={ctx} />;
    case 'choose':
      return (
        <ChooseStage
          slideId={ctx.view.slide?.id}
          config={ctx.config}
          board={ctx.board}
          posts={ctx.view.posts}
          results={ctx.view.results as BoardResults | null}
          tied={ctx.tied}
        />
      );
    case 'table':
      return <Table ctx={ctx} />;
  }
}

/* ───────────── Bausteine ───────────── */

/** Dichte nach Kartenzahl, damit auch volle Wände auf die Bühne passen */
const density = (n: number) => (n > 60 ? 'is-denser' : n > 28 ? 'is-dense' : '');

/** Karte oder Gruppe ziehbar machen (Maus, Stift und Touch) */
function dragProps(key: string, label: string, enabled: boolean) {
  if (!enabled) return {};
  return { 'data-draggable': true, onPointerDown: (e: React.PointerEvent) => startDrag(e, key, label) };
}

function Zone({
  onDrop,
  className,
  children,
  label,
}: {
  onDrop?: (key: string) => void;
  className: string;
  children: ReactNode;
  label?: string;
}) {
  const drop = useDropZone(onDrop);
  return (
    <div className={`${className} ${onDrop ? 'is-drop' : ''}`} aria-label={onDrop ? label : undefined} {...drop}>
      {children}
    </div>
  );
}

/** So klein werden die Karten höchstens, wenn die Liste ohnehin scrollt */
const SCROLL_SCALE = 0.75;

/**
 * Kartenliste, die sich selbst verkleinert, bis alle Karten in ihr Feld passen
 * (bis höchstens auf die Hälfte) – so bleibt auch ein volles Feld lesbar.
 * Mit `scroll` (Steuerpult) scrollt sie, wenn auch das nicht reicht: Jede Karte bleibt erreichbar.
 */
function FitList({ children, scroll = false }: { children: ReactNode; scroll?: boolean }) {
  const ref = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      const top = el.scrollTop;
      let scale = 1;
      el.removeAttribute('data-scroll');
      el.style.fontSize = '1em';
      while (el.scrollHeight > el.clientHeight + 1 && scale > 0.5) {
        scale -= 0.05;
        el.style.fontSize = `${scale}em`;
      }
      if (scroll && el.scrollHeight > el.clientHeight + 1) {
        el.setAttribute('data-scroll', '');
        el.style.fontSize = `${SCROLL_SCALE}em`;
        el.scrollTop = top;
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  });
  return (
    <motion.ul ref={ref} layoutScroll className="cluster-cards">
      {children}
    </motion.ul>
  );
}

function Card({ post, ctx, tag = true }: { post: PostView; ctx: Ctx; tag?: boolean }) {
  // Auf späteren Folien der Wand gelten die Kennzeichnungen der Sammel-Folie
  const label = tag && post.column !== null ? (ctx.config.tags[post.column] ?? ctx.board.tags[post.column]) : undefined;
  // Herkunft aus der Gruppenarbeit (gruppenweises Sammeln), z. B. „G2“ – nicht beim Sammeln selbst (dort sind es Spalten)
  const team = ctx.config.mode !== 'collect' && post.team !== null && post.team !== undefined ? teamShort(post.team) : undefined;
  return (
    <motion.li
      {...moveProps(ctx, cardKey(post.id))}
      className={`board-card ${ctx.focus === post.id ? 'is-focus' : ''} ${ctx.fresh.has(post.id) ? 'is-fresh' : ''}`}
      {...dragProps(cardKey(post.id), post.text, !!ctx.onBoard)}
    >
      <span className="board-card-text">{post.text}</span>
      {post.authorName && <span className="board-card-author">{post.authorName}</span>}
      {(label || team) && (
        <span className="row" style={{ gap: '0.3em' }}>
          {label && <span className="board-tag">{label}</span>}
          {team && (
            <span className="board-tag" title={`aus Gruppe ${post.team! + 1}`}>
              {team}
            </span>
          )}
        </span>
      )}
    </motion.li>
  );
}

/**
 * Gleiten beim Umordnen: gleiche `layoutId` je Karte/Gruppe, damit sie auch in ein anderes Feld
 * (anderes Elternelement) gleitet statt zu springen. Ohne `move` keine Layout-Animation.
 */
function moveProps(ctx: Ctx, key: string) {
  return ctx.move ? { layout: 'position' as const, layoutId: key, transition: moveTransition() } : {};
}

/** Eintrag (Karte oder Gruppe) als kompakte Marke */
function Item({ itemKey, ctx, extra }: { itemKey: string; ctx: Ctx; extra?: ReactNode }) {
  const parsed = parseBoardKey(itemKey);
  const group = parsed?.kind === 'group' ? ctx.board.groups.find((g) => g.id === parsed.id) : undefined;
  return (
    <motion.li
      {...moveProps(ctx, itemKey)}
      className={`board-card ${group ? 'is-group' : ''} ${parsed?.kind === 'card' && ctx.focus === parsed.id ? 'is-focus' : ''}`}
      {...dragProps(itemKey, labelOf(itemKey, ctx.view.posts, ctx.board), !!ctx.onBoard)}
    >
      <span className="board-card-text">{labelOf(itemKey, ctx.view.posts, ctx.board)}</span>
      {group && <span className="board-tag tabular">{counted(group.cards, 'Karte', 'Karten')}</span>}
      <TagChips board={ctx.board} itemKey={itemKey} />
      {ctx.tied.has(itemKey) && <TieMark />}
      {extra}
    </motion.li>
  );
}

/** So viele Karten misst die Ablage auf der Bühne höchstens – mehr passen nie in eine Zeile */
const TRAY_PROBE = 40;

/**
 * Ablage als einzeilige Leiste unter Feldern und Mindmap. Auf der Bühne stehen nur ganze Karten,
 * der Rest als „+ n weitere“; im Steuerpult lassen sich alle erreichen (die Leiste scrollt).
 */
function Tray<T>({
  ctx,
  items,
  render,
  onDrop,
  hint,
  children,
}: {
  ctx: Ctx;
  items: T[];
  render: (item: T, ctx: Ctx) => ReactNode;
  onDrop?: (key: string) => void;
  hint?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Zone className="board-tray" onDrop={onDrop} label="Ablage">
      <span className="board-tray-label">
        Ablage <span className="tabular">{items.length}</span>
        {hint}
      </span>
      {ctx.onBoard ? (
        <TrayScroll>{items.map((item) => render(item, ctx))}</TrayScroll>
      ) : (
        <TrayFit ctx={ctx} items={items} render={render} />
      )}
      {children}
    </Zone>
  );
}

/** Steuerpult: alle Karten, waagerecht scrollbar – auch mit einem Mausrad, das nur senkrecht dreht */
function TrayScroll({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      const before = el.scrollLeft;
      // Firefox meldet Zeilen statt Pixel
      el.scrollLeft += e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      // Am Ende der Leiste scrollt wieder die Seite
      if (el.scrollLeft !== before) e.preventDefault();
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);
  return (
    <motion.ul ref={ref} layoutScroll className="board-tray-items is-scroll">
      {children}
    </motion.ul>
  );
}

/**
 * Bühne: so viele ganze Karten, wie in die Zeile passen. Gemessen wird an einer unsichtbaren
 * Probe-Zeile – die übrigen Karten stehen gar nicht erst im Bild und gleiten beim Einordnen
 * nicht von einem Platz los, den niemand gesehen hat.
 */
function TrayFit<T>({ ctx, items, render }: { ctx: Ctx; items: T[]; render: (item: T, ctx: Ctx) => ReactNode }) {
  const list = useRef<HTMLUListElement>(null);
  const probe = useRef<HTMLUListElement>(null);
  const [fits, setFits] = useState(TRAY_PROBE);
  const total = items.length;
  useLayoutEffect(() => {
    const el = list.current;
    const row = probe.current;
    if (!el || !row) return;
    const fit = () => {
      const width = el.getBoundingClientRect().width;
      const start = row.getBoundingClientRect().left;
      const ends = [...row.children].map((c) => c.getBoundingClientRect().right - start);
      // Letztes Element der Probe ist „+ n weitere“, davor der Abstand der Zeile
      const last = ends.pop() ?? 0;
      const more = last - (ends.at(-1) ?? 0);
      const all = ends.length === total && (ends.at(-1) ?? 0) <= width + 0.5;
      setFits(all ? total : ends.filter((end) => end + more <= width + 0.5).length);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    observer.observe(row);
    return () => observer.disconnect();
  });
  const shown = Math.min(fits, total);
  const still: Ctx = { ...ctx, move: false };
  return (
    <>
      <ul ref={list} className="board-tray-items">
        {items.slice(0, shown).map((item) => render(item, ctx))}
        {shown < total && <li className="board-more tabular">+ {total - shown} weitere</li>}
      </ul>
      <ul ref={probe} className="board-tray-items is-probe" aria-hidden>
        {items.slice(0, TRAY_PROBE).map((item) => render(item, still))}
        <li className="board-more tabular">+ {total} weitere</li>
      </ul>
    </>
  );
}

function Waiting({ children }: { children: ReactNode }) {
  return (
    <div className="stage-waiting">
      <EyeOff />
      <span>{children}</span>
    </div>
  );
}

/* ───────────── Sammeln ───────────── */

function Collect({ ctx }: { ctx: Ctx }) {
  const { view } = ctx;
  const breakout = ctx.board.breakout;
  if (!view.resultsVisible)
    return (
      <Waiting>
        {breakout
          ? 'Die Gruppen sammeln, die Karten erscheinen später an der Wand'
          : 'Karten werden geschrieben, sie erscheinen später an der Wand'}
      </Waiting>
    );
  // Neueste zuerst: bei vollen Wänden bleiben die frischen Karten sichtbar
  const posts = view.posts.filter((p) => p.status === 'visible').sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);
  // Gruppenweise gesammelt: Spalten je Arbeitsgruppe
  if (breakout)
    return (
      <ScrollingResults key={view.slide?.id} className="stage-scroll board-scroll">
        <BreakoutWall
          breakout={breakout}
          posts={posts}
          renderCards={(list) => (
            <FitList scroll={!!ctx.onBoard}>
              {list.map((p) => (
                <Card key={p.id} post={p} ctx={ctx} />
              ))}
            </FitList>
          )}
        />
      </ScrollingResults>
    );
  if (posts.length === 0) return <Waiting>Noch keine Karten</Waiting>;
  // Passt die Wand trotz Verdichtung nicht auf die Bühne, scrollt sie langsam durch
  return (
    <ScrollingResults key={view.slide?.id} className="stage-scroll">
      <ul className={`board-cards ${density(posts.length)}`}>
        {posts.map((p) => (
          <Card key={p.id} post={p} ctx={ctx} />
        ))}
      </ul>
    </ScrollingResults>
  );
}

/* ───────────── Clustern ───────────── */

function useUnsorted(ctx: Ctx) {
  const groups = cardsByGroup(ctx.view.posts);
  const unsorted = groups.get(null) ?? [];
  // Ablage: auf dem Beamer nur auf Wunsch, im Steuerpult immer (zum Einordnen)
  const showUnsorted = ctx.config.showUnsorted || !!ctx.onBoard;
  return { groups, unsorted, showUnsorted };
}

function ClusterWall({ ctx }: { ctx: Ctx }) {
  const { board, onBoard } = ctx;
  const { groups, unsorted, showUnsorted } = useUnsorted(ctx);
  // Dichte nach der vollsten Gruppe – dort wird es zuerst eng
  const total = Math.max(0, ...[...groups.values()].map((list) => list.length)) * 3;
  const assign = (groupId: number | null) => (key: string) => {
    const parsed = parseBoardKey(key);
    if (parsed?.kind === 'card') onBoard?.({ op: 'assign', postId: parsed.id, groupId });
  };
  if (board.groups.length === 0 && !showUnsorted) return <Waiting>Gleich entstehen hier die ersten Gruppen</Waiting>;
  return (
    <div className={`cluster-wall ${density(total)}`}>
      {showUnsorted && (unsorted.length > 0 || onBoard) && (
        <Zone className="cluster-group is-unsorted" onDrop={onBoard && assign(null)} label="Ablage">
          <h2 className="cluster-name">
            Ablage <span className="faint tabular">{unsorted.length}</span>
            {onBoard && !ctx.config.showUnsorted && <span className="board-hint">nur im Steuerpult</span>}
          </h2>
          <FitList scroll={!!ctx.onBoard}>
            {unsorted.map((p) => (
              <Card key={p.id} post={p} ctx={ctx} />
            ))}
          </FitList>
        </Zone>
      )}
      {board.groups.map((g) => (
        <Zone key={g.id} className="cluster-group" onDrop={onBoard && assign(g.id)} label={g.name}>
          <h2 className="cluster-name">
            {g.name} <span className="faint tabular">{g.cards}</span> <TagChips board={board} itemKey={groupKey(g.id)} />
          </h2>
          <FitList scroll={!!ctx.onBoard}>
            {(groups.get(g.id) ?? []).map((p) => (
              <Card key={p.id} post={p} ctx={ctx} />
            ))}
          </FitList>
        </Zone>
      ))}
      {onBoard && (
        <Zone
          className="cluster-group is-new"
          label="Neue Gruppe"
          onDrop={(key) => {
            const parsed = parseBoardKey(key);
            if (parsed?.kind === 'card') {
              const text = ctx.view.posts.find((p) => p.id === parsed.id)?.text ?? 'Neue Gruppe';
              onBoard({ op: 'group-add', name: shortName(text), postIds: [parsed.id] });
            }
          }}
        >
          <span className="board-new">
            <Plus /> Karte hierher ziehen: neue Gruppe
          </span>
        </Zone>
      )}
    </div>
  );
}

function Mindmap({ ctx }: { ctx: Ctx }) {
  const { board, onBoard, config } = ctx;
  const { groups, unsorted, showUnsorted } = useUnsorted(ctx);
  const n = board.groups.length;
  const positions = board.groups.map((_, i) => {
    // Viele Gruppen: um einen halben Schritt gedreht, damit rechts und links keine zwei Knoten übereinander liegen
    const angle = -Math.PI / 2 + ((i + (n > 5 ? 0.5 : 0)) * 2 * Math.PI) / Math.max(1, n);
    // Ab sechs Gruppen weiter außen und kleiner, damit sich nichts überlappt
    return n > 5
      ? { x: 50 + 41 * Math.cos(angle), y: 50 + 40 * Math.sin(angle) }
      : { x: 50 + 37 * Math.cos(angle), y: 50 + 38 * Math.sin(angle) };
  });
  const assign = (groupId: number | null) => (key: string) => {
    const parsed = parseBoardKey(key);
    if (parsed?.kind === 'card') onBoard?.({ op: 'assign', postId: parsed.id, groupId });
  };
  const maxCards = n > 5 ? 1 : 4;
  return (
    <div className="mindmap-wrap">
      <div className={`mindmap ${n > 5 ? 'is-many' : ''}`}>
        <svg className="mindmap-lines" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden>
          {positions.map((p, i) => (
            <line key={i} x1="50" y1="50" x2={p.x} y2={p.y} />
          ))}
        </svg>
        <div className="mindmap-center">{config.prompt || config.board}</div>
        {board.groups.map((g, i) => {
          const cards = groups.get(g.id) ?? [];
          return (
            <div key={g.id} className="mindmap-node" style={{ left: `${positions[i]!.x}%`, top: `${positions[i]!.y}%` }}>
              <Zone className="cluster-group" onDrop={onBoard && assign(g.id)} label={g.name}>
                <h2 className="cluster-name">
                  {g.name} <span className="faint tabular">{g.cards}</span> <TagChips board={board} itemKey={groupKey(g.id)} />
                </h2>
                <FitList scroll={!!ctx.onBoard}>
                  {cards.slice(0, maxCards).map((p) => (
                    <Card key={p.id} post={p} ctx={ctx} tag={false} />
                  ))}
                  {cards.length > maxCards && <li className="board-more tabular">+ {cards.length - maxCards} weitere</li>}
                </FitList>
              </Zone>
            </div>
          );
        })}
      </div>
      {showUnsorted && (unsorted.length > 0 || onBoard) && (
        <Tray
          ctx={ctx}
          items={unsorted}
          render={(p, c) => <Card key={p.id} post={p} ctx={c} tag={false} />}
          onDrop={onBoard && assign(null)}
        >
          {onBoard && (
            <Zone
              className="board-tray-new"
              label="Neue Gruppe"
              onDrop={(key) => {
                const parsed = parseBoardKey(key);
                if (parsed?.kind === 'card') {
                  const text = ctx.view.posts.find((p) => p.id === parsed.id)?.text ?? 'Neue Gruppe';
                  onBoard({ op: 'group-add', name: shortName(text), postIds: [parsed.id] });
                }
              }}
            >
              <Plus /> Neue Gruppe
            </Zone>
          )}
        </Tray>
      )}
    </div>
  );
}

/* ───────────── Zuordnen ───────────── */

function Place({ ctx }: { ctx: Ctx }) {
  const { config, board, onBoard } = ctx;
  const { cells, unplaced } = itemsByCell(board);
  const withTitles = config.lanes.some((l) => l.title);
  const place = (lane: number | null, cell: number | null) => (key: string) => onBoard?.({ op: 'place', key, lane, cell });
  const showUnplaced = (config.showUnsorted || !!onBoard) && (unplaced.length > 0 || !!onBoard);
  return (
    <div className={`place ${density(board.targets.length)}`}>
      <div className={`place-grid ${config.yLabel ? 'has-y' : ''} ${withTitles ? 'has-titles' : ''}`}>
        {config.yLabel && <span className="place-axis-y">{config.yLabel}</span>}
        <div className="place-lanes">
          {config.lanes.map((lane, l) => (
            <div
              key={l}
              className="place-lane"
              style={{ gridTemplateColumns: `${withTitles ? 'minmax(0, 6.5em) ' : ''}repeat(${lane.cells.length}, minmax(0, 1fr))` }}
            >
              {withTitles && <span className="place-lane-title">{lane.title}</span>}
              {lane.cells.map((cell, c) => {
                const items = cells.get(`${l}:${c}`) ?? [];
                return (
                  <Zone key={c} className="place-cell" onDrop={onBoard && place(l, c)} label={cell}>
                    <span className="place-cell-title">
                      {cell} {items.length > 0 && <span className="faint tabular">{items.length}</span>}
                    </span>
                    <FitList scroll={!!ctx.onBoard}>
                      {items.map((key) => (
                        <Item key={key} itemKey={key} ctx={ctx} />
                      ))}
                    </FitList>
                  </Zone>
                );
              })}
            </div>
          ))}
        </div>
        {config.xLabel && <span className="place-axis-x">{config.xLabel}</span>}
      </div>
      {showUnplaced && (
        <Tray
          ctx={ctx}
          items={unplaced}
          render={(key, c) => <Item key={key} itemKey={key} ctx={c} />}
          onDrop={onBoard && place(null, null)}
          hint={onBoard && !config.showUnsorted && <span className="board-hint">nur im Steuerpult</span>}
        />
      )}
    </div>
  );
}

/* ───────────── Punkte ───────────── */

/** Was zur Wahl steht, solange die Ergebnisse verborgen sind */
function TargetList({ ctx }: { ctx: Ctx }) {
  const { board } = ctx;
  if (board.targets.length === 0) return <Waiting>Noch keine Einträge auf dieser Wand</Waiting>;
  const sections = cardSections(board.targets, ctx.view.posts, board);
  if (sections)
    return (
      <div className="dot-sections">
        {sections.map((s) => (
          <section key={s.id ?? 'none'} className="dot-section">
            <h2 className="dot-section-head">{s.name}</h2>
            <ul className={`board-cards ${density(board.targets.length)}`}>
              {s.keys.map((key) => (
                <Item key={key} itemKey={key} ctx={ctx} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    );
  return (
    <ul className={`board-cards ${density(board.targets.length)}`}>
      {board.targets.map((key) => (
        <Item key={key} itemKey={key} ctx={ctx} />
      ))}
    </ul>
  );
}

function Dots({ ctx }: { ctx: Ctx }) {
  const results = ctx.view.results as BoardResults | null;
  if (!results || results.type !== 'board' || results.voters === 0) return <TargetList ctx={ctx} />;
  const items = [...ctx.board.targets].map((key, i) => ({ key, i, n: results.dots[key] ?? 0 })).sort((a, b) => b.n - a.n || a.i - b.i);
  const max = Math.max(1, ...items.map((e) => e.n));
  const bar = (e: (typeof items)[number]) => ({
    key: e.key,
    label: labelOf(e.key, ctx.view.posts, ctx.board),
    value: e.n,
    display: `${e.n} ${e.n === 1 ? 'Punkt' : 'Punkte'}`,
    extra: <BarMarks ctx={ctx} itemKey={e.key} />,
  });
  // Punkte auf einzelne Karten, die schon zu Themen geclustert sind: nach Thema mit Summe
  const sections = cardSections(ctx.board.targets, ctx.view.posts, ctx.board);
  if (sections) {
    const sum = (keys: string[]) => keys.reduce((a, k) => a + (results.dots[k] ?? 0), 0);
    const ordered = [...sections].sort((a, b) => sum(b.keys) - sum(a.keys));
    return (
      <ScrollingResults key={ctx.view.slide?.id} className="stage-results board-results">
        <div className="dot-sections">
          {ordered.map((s) => {
            const total = sum(s.keys);
            return (
              <section key={s.id ?? 'none'} className="dot-section">
                <h2 className="dot-section-head">
                  <span className="grow">{s.name}</span>
                  <span className="tabular faint">
                    {total} {total === 1 ? 'Punkt' : 'Punkte'}
                  </span>
                </h2>
                <BarList max={max} items={items.filter((e) => s.keys.includes(e.key)).map(bar)} />
              </section>
            );
          })}
        </div>
      </ScrollingResults>
    );
  }
  return (
    <ScrollingResults key={ctx.view.slide?.id} className="stage-results board-results">
      <BarList max={max} items={items.map(bar)} />
    </ScrollingResults>
  );
}

/** Marken hinter dem Text eines Balkens: Verteilung der Kennzeichnungen und Gleichstand */
function BarMarks({ ctx, itemKey }: { ctx: Ctx; itemKey: string }) {
  if (!ctx.board.tagCounts[itemKey] && !ctx.tied.has(itemKey)) return null;
  return (
    <span className="bar-marks">
      <TagChips board={ctx.board} itemKey={itemKey} />
      {ctx.tied.has(itemKey) && <TieMark />}
    </span>
  );
}

/* ───────────── Bewerten ───────────── */

/**
 * Endgültige Stufen je Eintrag: Festlegung der Moderation, Kennzeichnungen der
 * Karten oder – solange das Ergebnis sichtbar ist – der Durchschnitt der Stimmen.
 */
function ratingLevels(ctx: Pick<Ctx, 'config' | 'board' | 'view'>): Map<string, (number | null)[]> {
  const results = ctx.view.results?.type === 'board' ? (ctx.view.results as BoardResults) : null;
  return new Map(ctx.board.targets.map((key) => [key, finalLevels(ctx.config, ctx.board, results, key)]));
}

function Rate({ ctx }: { ctx: Ctx }) {
  const { config, board, view } = ctx;
  const levels = ratingLevels(ctx);
  if (![...levels.values()].some((v) => v.some((x) => x !== null))) return <TargetList ctx={ctx} />;
  if (config.scales.length === 2) return <RatingMatrix ctx={ctx} levels={levels} />;
  const scale = config.scales[0]!;
  const results = view.results?.type === 'board' ? (view.results as BoardResults) : null;
  const items = board.targets
    .map((key, i) => ({ key, i, avg: levels.get(key)?.[0] ?? null }))
    .sort((a, b) => (b.avg ?? -1) - (a.avg ?? -1) || a.i - b.i);
  const detail = (key: string) => {
    const origin = levelOrigin(config, board, key, 0);
    if (origin === 'votes') return ` · ${results?.ratings[key]?.n[0] ?? 0}×`;
    return origin === 'fixed' ? ' · festgelegt' : '';
  };
  return (
    <ScrollingResults key={ctx.view.slide?.id} className="stage-results board-results">
      <BarList
        max={scale.levels.length}
        items={items.map((e) => ({
          key: e.key,
          label: labelOf(e.key, view.posts, board),
          value: e.avg === null ? 0 : e.avg + 1,
          display: e.avg === null ? '–' : `${levelLabel(scale.levels, e.avg)}${detail(e.key)}`,
          extra: <BarMarks ctx={ctx} itemKey={e.key} />,
        }))}
      />
    </ScrollingResults>
  );
}

/**
 * Zwei Kriterien: endgültige Stufen je Eintrag als Punkt, erstes Kriterium senkrecht,
 * zweites waagerecht. Einträge, denen auf einem Kriterium noch ein Wert fehlt
 * (z. B. Aufwand noch nicht von der Moderation eingetragen), stehen daneben.
 */
function RatingMatrix({ ctx, levels }: { ctx: Pick<Ctx, 'config' | 'board' | 'view'>; levels: Map<string, (number | null)[]> }) {
  const { config, board, view } = ctx;
  const [yScale, xScale] = config.scales as [(typeof config.scales)[0], (typeof config.scales)[0]];
  const complete = board.targets.filter((key) => levels.get(key)?.every((v) => v !== null));
  const missing = board.targets.filter((key) => !complete.includes(key));
  const points = complete.map((key, i) => {
    const v = levels.get(key)!;
    return {
      key,
      number: i + 1,
      x: axisPosition(xScale.levels.length, v[1]!),
      y: 1 - axisPosition(yScale.levels.length, v[0]!),
      text: levelsText(config, v),
    };
  });
  // Gleiche Positionen leicht auseinanderziehen
  const seen = new Map<string, number>();
  for (const p of points) {
    const id = `${p.x.toFixed(2)}:${p.y.toFixed(2)}`;
    const k = seen.get(id) ?? 0;
    seen.set(id, k + 1);
    p.x += k * 0.035;
  }
  // Innen halten (20–80 %): an den Rändern stehen die Feldnamen; die Mitte bleibt die Feldgrenze
  const pad = (v: number) => 20 + Math.min(1, Math.max(0, v)) * 60;
  // Fehlt allen dasselbe Kriterium, heißt die Liste „Noch ohne Aufwand“
  const lacking = config.scales.filter((_, i) => missing.every((key) => (levels.get(key)?.[i] ?? null) === null));
  const missingTitle = lacking.length === 1 ? `Noch ohne ${lacking[0]!.label}` : 'Noch nicht eingeschätzt';
  return (
    <div className="rating-matrix">
      <div className="rating-plot-wrap">
        <span className="place-axis-y">{yScale.label} ↑</span>
        <div className="rating-plot">
          {config.quadrants.map((q, i) => (
            <span key={i} className={`rating-quadrant q${i}`}>
              {q}
            </span>
          ))}
          {points.map((p) => (
            <span
              key={p.key}
              className="rating-point tabular"
              style={{ left: `${pad(p.x)}%`, top: `${pad(p.y)}%` }}
              title={`${labelOf(p.key, view.posts, board)}: ${p.text}`}
            >
              {p.number}
            </span>
          ))}
        </div>
        <span className="place-axis-x">{xScale.label} →</span>
      </div>
      <div className="rating-side">
        {points.length > 0 && (
          <ol className="rating-legend">
            {points.map((p) => (
              <li key={p.key}>
                <span className="rating-point is-static tabular">{p.number}</span>
                {/* Ohne Größen-Chips: die Werte stehen daneben, der Themenname braucht den Platz */}
                <span className="grow clamp">{labelOf(p.key, view.posts, board)}</span>
                <span className="faint">{p.text}</span>
              </li>
            ))}
          </ol>
        )}
        {missing.length > 0 && (
          <div className="rating-missing">
            <span className="rating-missing-title">{missingTitle}</span>
            <ul className="rating-legend">
              {missing.map((key) => {
                const v = levels.get(key)!;
                const known = config.scales.flatMap((s, i) => (v[i] === null ? [] : [`${s.label} ${levelLabel(s.levels, v[i]!)}`]));
                return (
                  <li key={key}>
                    <span className="grow clamp">{labelOf(key, view.posts, board)}</span>
                    {known.length > 0 && <span className="faint">{known.join(' · ')}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

/* ───────────── Tabelle ───────────── */

function Table({ ctx }: { ctx: Ctx }) {
  const { config, board, view } = ctx;
  if (board.rows.length === 0) return <Waiting>Die Tabelle wird gleich gemeinsam gefüllt</Waiting>;
  return (
    <table className="board-table">
      <thead>
        <tr>
          <th className="tabular">Nr.</th>
          <th>Thema</th>
          {config.columns.map((c, i) => (
            <th key={i}>{c}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {board.rows.map((r, i) => (
          <tr key={r.key}>
            <td className="tabular">{i + 1}</td>
            <td className="board-table-topic">
              <span className="clamp">{labelOf(r.key, view.posts, board)}</span>
              <span className="row" style={{ gap: '0.35em' }}>
                {(board.totals[r.key] ?? 0) > 0 && (
                  <span className="board-tag tabular">
                    {board.totals[r.key]} {board.totals[r.key] === 1 ? 'Punkt' : 'Punkte'}
                  </span>
                )}
                <TagChips board={board} itemKey={r.key} />
                {ctx.tied.has(r.key) && <TieMark />}
              </span>
            </td>
            {config.columns.map((_, j) => (
              <td key={j}>{r.fields[j] || <span className="faint">–</span>}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
