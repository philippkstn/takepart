import { useQueryClient } from '@tanstack/react-query';
import { track } from './working.ts';
import { useCallback, useEffect, useRef } from 'react';
import { useToast } from '../components/ui.tsx';
import { api, ApiError, errorMessage } from './api.ts';
import { useConfirm } from '../components/ConfirmDialog.tsx';

/**
 * Rückgängig für strukturelle Änderungen im Editor (Löschen, Verschieben,
 * Einfügen/Duplizieren). Der Stapel liegt nur im Speicher dieses Tabs und
 * kennt nur eigene Aktionen.
 *
 * Löschen sichert vorher serverseitig eine Version (`POST …/slides/delete` liefert
 * ihre ID) und nimmt die Folien sofort aus der Liste (optimistisch, bei Fehlern
 * kommen sie zurück); Rückgängig stellt die Folie daraus mit alter ID an alter Stelle
 * wieder her – samt Notizen, Ablaufplan, Google-Kennung und Bildern
 * (`version_assets`). Ergebnisse kommen nicht zurück, deshalb fragt das Löschen
 * bei Folien mit Ergebnissen echter Durchführungen weiterhin nach.
 */

type Entry =
  | { key: number; kind: 'delete'; slideIds: number[]; versionId: number }
  | { key: number; kind: 'order'; before: number[]; after: number[] }
  | { key: number; kind: 'insert'; ids: number[] };

type NewEntry = Entry extends infer E ? (E extends Entry ? Omit<E, 'key'> : never) : never;

const MAX_ENTRIES = 20;
const CHANGED = 'Die Folienliste wurde inzwischen geändert – das lässt sich nicht mehr rückgängig machen';

const sameIds = (a: number[], b: number[]) => a.length === b.length && a.every((id, i) => id === b[i]);

/** Tastendruck in einem Textfeld oder bei offenem Dialog: Browser bzw. Dialog hat Vorrang (keine Editor-Kürzel) */
export const editorOwnsKeys = (target: EventTarget | null) => {
  const el = target instanceof HTMLElement ? target : null;
  if (el && (el.isContentEditable || el.closest('input, textarea, select'))) return true;
  return !!document.querySelector('[aria-modal="true"], .dialog-backdrop');
};

export function useEditorUndo({
  presentationId,
  enabled,
  select,
}: {
  presentationId: number;
  /** Bearbeitungsrecht – ohne bleibt ⌘Z beim Browser */
  enabled: boolean;
  /** Folie nach dem Rückgängigmachen auswählen */
  select: (slideId: number) => void;
}) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const toast = useToast();
  const stack = useRef<Entry[]>([]);
  const nextKey = useRef(1);
  const running = useRef(false);

  // Andere Präsentation, neuer Stapel
  useEffect(() => {
    stack.current = [];
  }, [presentationId]);

  const queryKey = ['presentation', presentationId];
  const currentIds = useCallback(
    () => queryClient.getQueryData<{ slides: { id: number }[] }>(['presentation', presentationId])?.slides.map((s) => s.id) ?? null,
    [queryClient, presentationId],
  );
  const refresh = () => queryClient.invalidateQueries({ queryKey });

  const push = (entry: NewEntry) => {
    const key = nextKey.current++;
    stack.current = [...stack.current, { ...entry, key } as Entry].slice(-MAX_ENTRIES);
    return key;
  };

  /**
   * Folien sofort aus der Liste im Cache nehmen; liefert eine Funktion, die den
   * vorigen Stand zurücklegt (Fehler oder Abbruch bei der Rückfrage).
   */
  const hide = async (ids: number[]) => {
    await queryClient.cancelQueries({ queryKey });
    const before = queryClient.getQueryData<{ slides: { id: number }[] }>(queryKey);
    if (before) queryClient.setQueryData(queryKey, { ...before, slides: before.slides.filter((s) => !ids.includes(s.id)) });
    return () => {
      if (before) queryClient.setQueryData(queryKey, before);
    };
  };

  /**
   * Folien in einem Aufruf löschen (eine Version, eine Transaktion); bei Ergebnissen
   * echter Durchführungen vorher fragen. Die Folien verschwinden sofort (`onHidden`),
   * bei Abbruch oder Fehler kommen sie zurück (`onShown`). `null` = abgebrochen.
   */
  const deleteSlides = async (
    ids: number[],
    { onHidden, onShown }: { onHidden?: () => void; onShown?: () => void } = {},
  ): Promise<{ versionId: number | null } | null> => {
    const send = async (dropResults: boolean) => {
      const restore = await hide(ids);
      onHidden?.();
      try {
        return await track(
          api<{ versionId: number | null }>(`/api/presentations/${presentationId}/slides/delete`, {
            body: { ids, ...(dropResults ? { dropResults: true } : {}) },
          }),
        );
      } catch (err) {
        restore();
        onShown?.();
        throw err;
      }
    };
    try {
      return await send(false);
    } catch (err) {
      if (!(err instanceof ApiError) || err.status !== 409) throw err;
      const live = !!(err.data as { live?: boolean } | null)?.live;
      const lost = live
        ? 'Antworten der laufenden Durchführung gehen dabei verloren'
        : 'Ergebnisse früherer Durchführungen gehen dabei verloren';
      const ok = await confirm({
        title: ids.length === 1 ? 'Folie mit Ergebnissen löschen?' : 'Folien mit Ergebnissen löschen?',
        text: `${lost} – auch „Rückgängig“ bringt sie nicht zurück.`,
        confirmLabel: 'Löschen',
        danger: true,
      });
      if (!ok) return null;
      return send(true);
    }
  };

  /** Rückgängig machen – sichtbar über die Arbeitsleiste (Wiederherstellen dauert je Folie) */
  const undoEntry = (entry: Entry) => track(undoEntryNow(entry));
  const undoEntryNow = async (entry: Entry) => {
    if (entry.kind === 'delete') {
      // In der alten Reihenfolge – jede Folie kommt an ihre Stelle aus der Version
      for (const slideId of entry.slideIds)
        await api(`/api/presentations/${presentationId}/versions/${entry.versionId}/slides/${slideId}/restore`, { body: {} });
      await refresh();
      select(entry.slideIds[0]!);
      toast(entry.slideIds.length === 1 ? 'Folie wiederhergestellt' : `${entry.slideIds.length} Folien wiederhergestellt`);
    } else if (entry.kind === 'order') {
      const now = currentIds();
      if (!now || !sameIds(now, entry.after)) {
        await refresh();
        return toast(CHANGED, 'error');
      }
      await api(`/api/presentations/${presentationId}/order`, { method: 'PUT', body: { ids: entry.before } });
      await refresh();
      toast('Verschieben rückgängig gemacht');
    } else {
      const now = currentIds() ?? [];
      const first = now.indexOf(entry.ids[0]!);
      const neighbour = now
        .slice(0, Math.max(first, 0))
        .reverse()
        .find((id) => !entry.ids.includes(id));
      const present = entry.ids.filter((id) => now.includes(id));
      const done = present.length > 0 ? await deleteSlides(present) : { versionId: null };
      void refresh();
      // Abgebrochen: Schritt bleibt auf dem Stapel
      if (done === null) return void (stack.current = [...stack.current, entry]);
      const removed = present.length;
      if (neighbour !== undefined) select(neighbour);
      toast(removed === 1 ? 'Einfügen rückgängig gemacht' : `${removed} Folien wieder entfernt`);
    }
  };

  /** Letzten Schritt (oder einen bestimmten, z. B. aus dem Hinweis) rückgängig machen */
  const undo = async (key?: number) => {
    if (running.current) return;
    const entry = key === undefined ? stack.current.at(-1) : stack.current.find((e) => e.key === key);
    if (!entry) return;
    // Gelingt es nicht, gelingt es auch später nicht – der Schritt fällt so oder so weg
    stack.current = stack.current.filter((e) => e !== entry);
    running.current = true;
    try {
      await undoEntry(entry);
    } catch (err) {
      await refresh();
      // 409 beim Wiederherstellen: Folie passt nicht mehr zum Format – Meldung des Servers
      if (err instanceof ApiError && err.status === 409) toast(entry.kind === 'delete' ? err.message : CHANGED, 'error');
      else if (err instanceof ApiError && err.status === 404) toast('Die Folie lässt sich nicht mehr wiederherstellen', 'error');
      else toast(errorMessage(err), 'error');
    } finally {
      running.current = false;
    }
  };
  const undoRef = useRef(undo);
  useEffect(() => {
    undoRef.current = undo;
  });

  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'z' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (editorOwnsKeys(e.target) || stack.current.length === 0) return;
      e.preventDefault();
      void undoRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);

  /**
   * Folien löschen (in Listenreihenfolge) mit „Rückgängig“ im Hinweis; `false`, wenn nichts
   * gelöscht wurde. Sie verschwinden sofort aus der Liste – `onHidden`/`onShown` passen die
   * Auswahl an (bei Rückfrage oder Fehler kommen sie zurück).
   */
  const removeMany = async (slideIds: number[], events: { onHidden?: () => void; onShown?: () => void } = {}): Promise<boolean> => {
    const order = currentIds() ?? [];
    const ids = [...slideIds].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    let done: { versionId: number | null } | null = null;
    try {
      done = await deleteSlides(ids, events);
    } catch (err) {
      toast(errorMessage(err), 'error');
    }
    if (!done) return false;
    void refresh();
    const text = ids.length === 1 ? 'Folie gelöscht' : `${ids.length} Folien gelöscht`;
    if (done.versionId === null) toast(text);
    else {
      const key = push({ kind: 'delete', slideIds: ids, versionId: done.versionId });
      toast(text, 'info', { label: 'Rückgängig', run: () => void undoRef.current(key) });
    }
    return true;
  };

  return {
    /** Folie löschen mit „Rückgängig“ im Hinweis; `false`, wenn abgebrochen oder fehlgeschlagen */
    remove: (slideId: number, events?: { onHidden?: () => void; onShown?: () => void }) => removeMany([slideId], events),
    removeMany,
    /** Erfolgreiches Verschieben merken */
    recordOrder: (before: number[] | null, after: number[]) => {
      if (before && !sameIds(before, after)) push({ kind: 'order', before, after });
    },
    /** Neu angelegte Folien merken (Einfügen, Bausteine, Duplizieren) */
    recordInsert: (ids: number[]) => {
      if (ids.length > 0) push({ kind: 'insert', ids });
    },
    /** Aktuelle Reihenfolge aus dem Cache (vor einem optimistischen Verschieben) */
    currentIds,
  };
}
