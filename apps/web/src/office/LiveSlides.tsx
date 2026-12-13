import {
  BUILTIN_BLOCKS,
  defaultConfig,
  EMPTY_SCHEDULE,
  PLACEHOLDER_HINT,
  placeholderCode,
  placeholderLink,
  placeholderText,
  SLIDE_TYPE_LABELS,
  taskSchedule,
  type BatchSlide,
  type PlaceholderRef,
  type Slide,
  type SlideConfigs,
  type SlideSchedule,
} from '@slides/shared';
import { MousePointerClick } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BuiltinBlockList } from '../components/admin/BlockPicker.tsx';
import { scheduleSummary } from '../components/admin/MoreOptions.tsx';
import { ScheduleFields } from '../components/admin/ScheduleFields.tsx';
import { SlideForm } from '../components/admin/SlideForm.tsx';
import { TypePicker } from '../components/admin/TypePicker.tsx';
import { SlideIcon } from '../components/slideIcons.tsx';
import { Spinner } from '../components/ui.tsx';
import { api, errorMessage } from '../lib/api.ts';
import { useSyncedField } from '../lib/syncedField.ts';
import type { DeckHost, PlaceholderContent, SelectedSlide } from './deckHost.ts';

/**
 * TakePart-Folien direkt im Präsentationsprogramm: einfügen (Ziele, Folientypen, Bausteine
 * wie im Editor) und einstellen (dasselbe Formular wie im Editor). Jede Folie bekommt einen
 * Platzhalter in der Präsentation (`placeholder.ts`); der Abgleich übernimmt dann dessen
 * Stelle, Sichtbarkeit und Löschen. Für PowerPoint und Google Slides gleich (`DeckHost`).
 */

export interface DeckData {
  title: string;
  slides: Slide[];
  schedule: Record<number, SlideSchedule>;
  liveRun?: unknown;
  source?: { kind: 'google' | 'file'; url: string | null } | null;
}

export const loadDeck = (presentationId: number) => api<DeckData>(`/api/presentations/${presentationId}`);

export function placeholderContent(presentationId: number, slide: Pick<Slide, 'id' | 'type' | 'config'>): PlaceholderContent {
  const ref: PlaceholderRef = { presentationId, slideId: slide.id };
  return {
    ref,
    ...placeholderText(slide),
    hint: PLACEHOLDER_HINT,
    code: placeholderCode(ref),
    link: placeholderLink(location.origin, ref),
  };
}

/** Wand, mit der neue Kartenwand-Schritte weiterarbeiten (wie im Editor) */
function lastBoard(slides: Slide[]): string {
  const found = [...slides].reverse().find((s) => s.type === 'board');
  return found?.type === 'board' ? found.config.board : 'Karten';
}

/**
 * Folien in TakePart anlegen und ihre Platzhalter einfügen. Die Folien stehen zunächst am
 * Ende; verknüpft und an die Stelle des Platzhalters gerückt werden sie beim nächsten Abgleich.
 * Klappt das Einfügen der Platzhalter nicht, bleiben sie als gewöhnliche Folien in TakePart.
 */
export async function insertLiveSlides(
  presentationId: number,
  host: DeckHost,
  batch: BatchSlide[],
): Promise<{ count: number; placed: boolean }> {
  const { ids } = await api<{ ids: number[] }>(`/api/presentations/${presentationId}/slides/batch`, {
    body: { afterId: null, slides: batch },
  });
  const deck = await loadDeck(presentationId);
  const created = ids.flatMap((id) => deck.slides.filter((s) => s.id === id));
  try {
    const { placed } = await host.insertPlaceholders(created.map((s) => placeholderContent(presentationId, s)));
    return { count: created.length, placed };
  } catch (err) {
    throw new Error(
      `Die ${created.length === 1 ? 'Folie ist' : `${created.length} Folien sind`} in TakePart angelegt, ` +
        `aber ${host.name} hat den Platzhalter nicht eingefügt (${errorMessage(err)}). Sie stehen in TakePart am Ende.`,
    );
  }
}

/** Auswahl: Ziele und Folientypen oder Bausteine */
export function InsertPanel({
  slides,
  disabled,
  unsupported,
  onInsert,
}: {
  slides: Slide[];
  disabled: boolean;
  /** Grund, warum das Programm nichts einfügen kann */
  unsupported: string | null;
  onInsert: (batch: BatchSlide[]) => void;
}) {
  const [tab, setTab] = useState<'types' | 'blocks'>('types');
  if (unsupported) return <div className="taskpane-note small">{unsupported}</div>;
  return (
    <div className="stack taskpane-insert">
      <p className="small muted">Fügt die Folie hinter der ausgewählten ein. Im Vortrag zeigt TakePart sie live mit den Antworten.</p>
      <div className="segmented" role="group" aria-label="Was einfügen">
        <button type="button" aria-pressed={tab === 'types'} onClick={() => setTab('types')}>
          Folientypen
        </button>
        <button type="button" aria-pressed={tab === 'blocks'} onClick={() => setTab('blocks')}>
          Bausteine
        </button>
      </div>
      {tab === 'types' ? (
        <TypePicker
          slides={slides}
          disabled={disabled}
          board={lastBoard(slides)}
          onInsert={onInsert}
          // Der Picker bietet nur anlegbare Typen an (nie `image`)
          onPick={(type, config) => onInsert([{ type: type as BatchSlide['type'], config: config ?? defaultConfig(type), notes: '' }])}
        />
      ) : (
        <div className="stack-s">
          <BuiltinBlockList blocks={BUILTIN_BLOCKS} slides={slides} disabled={disabled} onInsert={onInsert} />
        </div>
      )}
    </div>
  );
}

/** Ausgewählte Folie im Programm – bei jedem Auswahlwechsel neu gelesen */
export function useSelectedSlide(host: DeckHost, enabled: boolean): SelectedSlide | null | undefined {
  const [selected, setSelected] = useState<SelectedSlide | null | undefined>(undefined);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let running = false;
    let again = false;
    const read = async () => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const next = await host.selectedSlide();
        if (alive) setSelected((prev) => (prev?.hostId === next?.hostId && sameRef(prev?.ref, next?.ref) ? prev : next));
      } catch (err) {
        console.warn('Auswahl lesen fehlgeschlagen', err);
      } finally {
        running = false;
        if (again && alive) {
          again = false;
          void read();
        }
      }
    };
    void read();
    const off = host.onSelectionChanged(() => void read());
    return () => {
      alive = false;
      off();
    };
  }, [host, enabled]);
  return selected;
}

const sameRef = (a: PlaceholderRef | null | undefined, b: PlaceholderRef | null | undefined) =>
  a?.presentationId === b?.presentationId && a?.slideId === b?.slideId;

/** Einstellungen der TakePart-Folie hinter dem ausgewählten Platzhalter */
export function PlaceholderPanel({
  presentationId,
  host,
  selected,
  deck,
  reload,
}: {
  presentationId: number;
  host: DeckHost;
  selected: SelectedSlide | null | undefined;
  deck: DeckData | null;
  reload: () => Promise<void>;
}) {
  if (selected === undefined || !deck) {
    return (
      <div className="row muted small">
        <Spinner /> Lese die Auswahl …
      </div>
    );
  }
  const hint = (text: string) => (
    <div className="taskpane-empty small muted">
      <MousePointerClick aria-hidden />
      <span>{text}</span>
    </div>
  );
  if (!selected?.ref) return hint(`Wähle in ${host.name} eine TakePart-Folie aus, um sie hier einzustellen.`);
  if (selected.ref.presentationId !== presentationId) {
    return hint('Dieser Platzhalter gehört zu einer anderen TakePart-Präsentation. Er wird beim Schicken übergangen.');
  }
  const slide = deck.slides.find((s) => s.id === selected.ref!.slideId);
  if (!slide) {
    return hint('Diese Folie gibt es in TakePart nicht mehr. Lösche den Platzhalter oder füge die Folie neu ein.');
  }
  return (
    <SlideSettings
      key={slide.id}
      presentationId={presentationId}
      host={host}
      hostId={selected.hostId}
      slide={slide}
      deck={deck}
      reload={reload}
    />
  );
}

interface SlideState {
  config: Slide['config'];
}

function SlideSettings({
  presentationId,
  host,
  hostId,
  slide,
  deck,
  reload,
}: {
  presentationId: number;
  host: DeckHost;
  hostId: string;
  slide: Slide;
  deck: DeckData;
  reload: () => Promise<void>;
}) {
  const field = useSyncedField<Slide['config']>({
    key: `config:${slide.id}`,
    server: slide.config,
    send: async (config, baseConfig) =>
      (await api<SlideState>(`/api/slides/${slide.id}`, { method: 'PATCH', body: { config, baseConfig } })).config,
    fromConflict: (data) => (data as { current?: SlideState } | null)?.current?.config,
  });

  // Platzhalter nachziehen, wenn sich Überschrift oder Art ändern (nach dem Speichern, nicht je Tastendruck)
  const shown = useRef(placeholderContent(presentationId, slide));
  const update = useCallback(
    (config: Slide['config']) => {
      const next = placeholderContent(presentationId, { ...slide, config } as Slide);
      if (next.title === shown.current.title && next.kind === shown.current.kind) return;
      shown.current = next;
      void host.updatePlaceholder(hostId, next).catch((err: unknown) => console.warn('Platzhalter nicht aktualisiert', err));
    },
    [host, hostId, presentationId, slide],
  );
  useEffect(() => {
    if (field.status !== 'saved') return;
    const timer = window.setTimeout(() => update(field.value), 800);
    return () => window.clearTimeout(timer);
  }, [field.status, field.value, update]);

  const schedule =
    slide.type === 'tasks'
      ? taskSchedule(field.value as SlideConfigs['tasks'], deck.schedule[slide.id])
      : (deck.schedule[slide.id] ?? EMPTY_SCHEDULE);

  return (
    <div className="stack taskpane-settings">
      <div className="row-between">
        <h2 className="row taskpane-subtitle">
          <SlideIcon type={slide.type} size={18} /> {SLIDE_TYPE_LABELS[slide.type]}
        </h2>
        <span className="small faint" aria-live="polite">
          {field.status === 'pending' ? 'Speichert …' : field.status === 'saved' ? 'Gespeichert' : ''}
        </span>
      </div>
      {field.status === 'conflict' && (
        <div className="taskpane-note small row-between">
          <span>Jemand hat diese Folie gerade auch geändert.</span>
          <span className="row">
            <button className="btn btn-ghost btn-small" onClick={() => field.resolve('theirs')}>
              Deren Stand
            </button>
            <button className="btn btn-small" onClick={() => field.resolve('mine')}>
              Meinen behalten
            </button>
          </span>
        </div>
      )}
      <form className="stack" onSubmit={(e) => e.preventDefault()}>
        <SlideForm
          presentationId={presentationId}
          slide={slide}
          value={field.value}
          onChange={field.set}
          boards={[...new Set(deck.slides.flatMap((s) => (s.type === 'board' ? [s.config.board] : [])))]}
          scheduleSummary={scheduleSummary(schedule)}
          schedule={
            <ScheduleFields
              key={`schedule-${slide.id}`}
              slideId={slide.id}
              initial={schedule}
              fromSteps={slide.type === 'tasks'}
              onSaved={() => void reload()}
            />
          }
        />
      </form>
      {field.error && <div className="error-box">{field.error}</div>}
    </div>
  );
}
