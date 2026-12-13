import type { PlaceholderRef } from '@slides/shared';

/**
 * Was der Seitenbereich vom Präsentationsprogramm braucht, um TakePart-Folien als
 * Platzhalter einzufügen und einzustellen – PowerPoint (Office.js, `powerpointHost.ts`)
 * und Google Slides (Apps Script über postMessage, `google/googleHost.ts`).
 */

/** Inhalt eines Platzhalters (`placeholderText` aus shared plus Kennzeichnung) */
export interface PlaceholderContent {
  ref: PlaceholderRef;
  kind: string;
  title: string;
  hint: string;
  /** Kennung als kleiner Text (`placeholderCode`) – steht im PDF */
  code: string;
  /** Link in den Editor (Google: zugleich Kennzeichnung) */
  link: string;
}

/** Ausgewählte Folie im Programm */
export interface SelectedSlide {
  /** Kennung der Folie im Programm (zum Aktualisieren des Platzhalters) */
  hostId: string;
  /** Platzhalter einer TakePart-Folie – sonst `null` (gewöhnliche Folie) */
  ref: PlaceholderRef | null;
}

export interface DeckHost {
  /** „PowerPoint“ bzw. „Google Slides“ – für Texte */
  name: string;
  /** `null`, wenn Einfügen geht – sonst der Grund (z. B. zu alte PowerPoint-Fassung) */
  insertSupport(): Promise<string | null>;
  /**
   * Platzhalter hinter der ausgewählten Folie einfügen (ohne Auswahl am Ende), in dieser
   * Reihenfolge; danach ist der erste ausgewählt. Liefert, ob sie an der richtigen Stelle stehen
   * (`false`: am Ende – die Fassung kann keine Folien verschieben).
   */
  insertPlaceholders(items: PlaceholderContent[]): Promise<{ placed: boolean }>;
  /** Ausgewählte Folie (die erste bei Mehrfachauswahl), `null` ohne Auswahl */
  selectedSlide(): Promise<SelectedSlide | null>;
  /** Meldet Auswahlwechsel (PowerPoint: Ereignis, Google: Abfrage im Takt). Liefert die Abmeldung. */
  onSelectionChanged(handler: () => void): () => void;
  /** Text eines Platzhalters an die geänderte Folie anpassen (Fehler sind egal – reine Ansicht) */
  updatePlaceholder(hostId: string, item: PlaceholderContent): Promise<void>;
}
