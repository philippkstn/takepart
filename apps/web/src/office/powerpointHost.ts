import { parsePlaceholderValue, PLACEHOLDER_TAG, placeholderValue } from '@slides/shared';
import type { DeckHost, PlaceholderContent, SelectedSlide } from './deckHost.ts';
import { onDocumentActivity } from './office.ts';

/**
 * Platzhalter in PowerPoint (Office.js): eine leere Folie mit gestricheltem Rahmen, Art und
 * Überschrift der TakePart-Folie und einem Hinweis; gekennzeichnet über das Folien-Tag
 * `TAKEPART_SLIDE` (überlebt Speichern, Kopieren, Verschieben, steht in der PPTX).
 *
 * Gebraucht: PowerPointApi 1.5 (Folien anlegen, Tags, Formen, Auswahl), 1.8 zum Verschieben an
 * die Stelle hinter der Auswahl. Eigene schmale Typen statt @types/office-js.
 */

/* eslint-disable @typescript-eslint/no-explicit-any -- Office.js ohne Typpaket */
type Ctx = any;

const ppt = () => (window as unknown as { PowerPoint?: { run<T>(batch: (context: Ctx) => Promise<T>): Promise<T> } }).PowerPoint;
const supports = (version: string) => !!(window as any).Office?.context?.requirements?.isSetSupported?.('PowerPointApi', version);

/** Namen der Formen – zum Wiederfinden beim Aktualisieren */
const KIND_SHAPE = 'TakePart Art';
const TITLE_SHAPE = 'TakePart Titel';
/** TakePart-Orange mit genug Kontrast (wie `.takepart-scope`) */
const ORANGE = '#CC4521';

/** Folienmaße in Punkt: 16:9 wie die TakePart-Bühne, sonst aus der Präsentation (ab PowerPointApi 1.10) */
async function slideSize(context: Ctx): Promise<{ w: number; h: number }> {
  if (supports('1.10')) {
    try {
      const setup = context.presentation.pageSetup;
      setup.load('slideWidth,slideHeight');
      await context.sync();
      if (setup.slideWidth > 0 && setup.slideHeight > 0) return { w: setup.slideWidth, h: setup.slideHeight };
    } catch {
      /* ältere Fassung */
    }
  }
  return { w: 960, h: 540 };
}

/** Leeres Layout des ersten Masters (sonst das erste) – Platzhalter des Layouts stören nur */
async function blankLayout(context: Ctx): Promise<{ masterId: string; layoutId: string } | null> {
  const masters = context.presentation.slideMasters;
  masters.load('items/id');
  await context.sync();
  const master = masters.items[0];
  if (!master) return null;
  master.layouts.load('items/id,items/name');
  await context.sync();
  const layouts: { id: string; name: string }[] = master.layouts.items;
  const blank = layouts.find((l) => /^(blank|leer)$/i.test(l.name.trim())) ?? layouts.find((l) => /blank|leer/i.test(l.name));
  const layout = blank ?? layouts[0];
  return layout ? { masterId: master.id, layoutId: layout.id } : null;
}

/** Fehlertext aus Office.js (Code und, falls vorhanden, die Stelle) */
function officeError(err: unknown): string {
  const e = err as { code?: string; message?: string; debugInfo?: { errorLocation?: string } };
  return [e?.code ?? e?.message ?? String(err), e?.debugInfo?.errorLocation].filter(Boolean).join(' bei ');
}

/**
 * Ein Schritt mit eigenem `sync`: PowerPoint bricht sonst den ganzen Stapel mit einer
 * „GeneralException“ ab, und man weiß nicht, woran es lag. Gestaltung ist Kür – scheitert sie
 * (je nach Fassung fehlt z. B. Strichart oder Ausrichtung), bleibt die Folie trotzdem.
 */
async function step(context: Ctx, apply: () => void): Promise<boolean> {
  try {
    apply();
    await context.sync();
    return true;
  } catch {
    return false;
  }
}

async function drawPlaceholder(context: Ctx, slide: Ctx, item: PlaceholderContent, size: { w: number; h: number }) {
  const pad = size.w * 0.06;
  const inner = pad * 2;
  const width = size.w - 2 * inner;

  let frame: Ctx = null;
  if (
    await step(context, () => {
      frame = slide.shapes.addGeometricShape('RoundRectangle', { left: pad, top: pad, width: size.w - 2 * pad, height: size.h - 2 * pad });
    })
  ) {
    await step(context, () => {
      frame.name = 'TakePart Rahmen';
    });
    await step(context, () => frame.fill.clear());
    await step(context, () => {
      frame.lineFormat.color = ORANGE;
      frame.lineFormat.weight = 2;
    });
    await step(context, () => {
      frame.lineFormat.dashStyle = 'Dash';
    });
  }

  /** Textfeld: Text und Lage sind Pflicht, Name und Schrift Kür */
  const text = async (
    value: string,
    box: { left: number; top: number; width: number; height: number },
    name: string,
    style: (shape: Ctx) => void,
  ) => {
    let shape: Ctx = null;
    if (!(await step(context, () => (shape = slide.shapes.addTextBox(value, box))))) return;
    await step(context, () => {
      shape.name = name;
    });
    await step(context, () => style(shape));
  };

  await text(item.kind, { left: inner, top: size.h * 0.22, width, height: 32 }, KIND_SHAPE, (s) => {
    s.textFrame.textRange.font.size = 18;
    s.textFrame.textRange.font.bold = true;
    s.textFrame.textRange.font.color = ORANGE;
  });
  await text(item.title, { left: inner, top: size.h * 0.22 + 44, width, height: size.h * 0.3 }, TITLE_SHAPE, (s) => {
    s.textFrame.textRange.font.size = item.title.length > 90 ? 24 : 32;
    s.textFrame.textRange.font.bold = true;
  });
  await text(item.hint, { left: inner, top: size.h - pad - 70, width, height: 44 }, 'TakePart Hinweis', (s) => {
    s.textFrame.textRange.font.size = 12;
    s.textFrame.textRange.font.color = '#6B6B6B';
  });
  // Kennung als Text: steht im PDF (PDF-Import, „Folienbilder aktualisieren“ ohne PPTX)
  await text(item.code, { left: size.w - inner - 190, top: size.h - pad - 28, width: 190, height: 20 }, 'TakePart Kennung', (s) => {
    s.textFrame.textRange.font.size = 9;
    s.textFrame.textRange.font.color = '#8A8A8A';
  });
}

export const powerpointHost: DeckHost = {
  name: 'PowerPoint',

  async insertSupport() {
    if (!ppt() || !supports('1.5')) {
      return 'Diese PowerPoint-Fassung kann keine Folien einfügen. Bitte PowerPoint aktualisieren (oder PowerPoint im Web nutzen).';
    }
    return null;
  },

  async insertPlaceholders(items) {
    const api = ppt();
    if (!api) throw new Error('PowerPoint ist nicht verfügbar');
    const movable = supports('1.8');
    return api.run(async (context: Ctx) => {
      const size = await slideSize(context);
      const layout = await blankLayout(context);
      const selected = context.presentation.getSelectedSlides();
      selected.load('items/id');
      const slides = context.presentation.slides;
      slides.load('items/id');
      await context.sync();
      const last = selected.items.at(-1)?.id as string | undefined;
      let at = last ? slides.items.findIndex((s: { id: string }) => s.id === last) + 1 : slides.items.length;
      if (at <= 0) at = slides.items.length;
      const atEnd = at === slides.items.length;
      const ids: string[] = [];
      let moved = movable;
      for (const item of items) {
        // Pflicht: Folie anlegen (mit Layout, sonst ohne) und kennzeichnen
        const before = slides.items.length;
        try {
          slides.add(layout ? { slideMasterId: layout.masterId, layoutId: layout.layoutId } : undefined);
          await context.sync();
        } catch {
          try {
            slides.add();
            await context.sync();
          } catch (err) {
            throw new Error(`Folie anlegen: ${officeError(err)}`);
          }
        }
        slides.load('items/id');
        await context.sync();
        if (slides.items.length <= before) throw new Error('Folie anlegen: PowerPoint hat keine neue Folie angelegt');
        // Neue Folien hängt PowerPoint ans Ende
        const slide = slides.items[slides.items.length - 1];
        try {
          slide.tags.add(PLACEHOLDER_TAG, placeholderValue(item.ref));
          await context.sync();
        } catch (err) {
          // Ohne Kennzeichnung wäre es nur eine leere Folie – wieder weg damit
          await step(context, () => slide.delete());
          throw new Error(`Folie kennzeichnen: ${officeError(err)}`);
        }
        await drawPlaceholder(context, slide, item, size);
        if (moved && !(await step(context, () => slide.moveTo(at)))) moved = false;
        if (moved) at++;
        ids.push(slide.id);
      }
      if (ids[0]) {
        try {
          context.presentation.setSelectedSlides([ids[0]]);
          await context.sync();
        } catch {
          /* Auswahl ist Komfort */
        }
      }
      return { placed: moved || atEnd };
    });
  },

  async selectedSlide(): Promise<SelectedSlide | null> {
    const api = ppt();
    if (!api || !supports('1.5')) return null;
    return api.run(async (context: Ctx) => {
      const selected = context.presentation.getSelectedSlides();
      selected.load('items/id');
      await context.sync();
      const slide = selected.items[0];
      if (!slide) return null;
      const tag = slide.tags.getItemOrNullObject(PLACEHOLDER_TAG);
      tag.load('value');
      await context.sync();
      return { hostId: slide.id as string, ref: tag.isNullObject ? null : parsePlaceholderValue(tag.value as string) };
    });
  },

  onSelectionChanged(handler) {
    return onDocumentActivity(handler);
  },

  async updatePlaceholder(hostId, item) {
    const api = ppt();
    if (!api || !supports('1.5')) return;
    await api.run(async (context: Ctx) => {
      const slide = context.presentation.slides.getItemOrNullObject(hostId);
      await context.sync();
      if (slide.isNullObject) return;
      slide.shapes.load('items/name');
      await context.sync();
      for (const shape of slide.shapes.items as { name: string; textFrame: any }[]) {
        if (shape.name === TITLE_SHAPE) shape.textFrame.textRange.text = item.title;
        if (shape.name === KIND_SHAPE) shape.textFrame.textRange.text = item.kind;
      }
      await context.sync();
    });
  },
};
