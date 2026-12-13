import { parsePlaceholderValue, placeholderValue } from '@slides/shared';
import type { DeckHost, PlaceholderContent, SelectedSlide } from '../deckHost.ts';
import { callGoogle } from './bridge.ts';

/**
 * Platzhalter in Google Slides über das Apps Script der Seitenleiste (`lib/googleScript.ts`).
 * Google meldet Auswahlwechsel nicht an Seitenleisten – deshalb im Takt abfragen, nur solange
 * der Tab sichtbar ist.
 */

const POLL_MS = 2500;

const item = (content: PlaceholderContent) => ({
  value: placeholderValue(content.ref),
  kind: content.kind,
  title: content.title,
  hint: content.hint,
  link: content.link,
  code: content.code,
});

export const googleHost: DeckHost = {
  name: 'Google Slides',

  async insertSupport() {
    return null;
  },

  async insertPlaceholders(items) {
    await callGoogle<string[]>('takepartInsert', [items.map(item)]);
    return { placed: true };
  },

  async selectedSlide(): Promise<SelectedSlide | null> {
    const res = await callGoogle<{ hostId: string; value: string | null } | null>('takepartSelected', [], 15_000);
    return res ? { hostId: res.hostId, ref: parsePlaceholderValue(res.value) } : null;
  },

  onSelectionChanged(handler) {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') handler();
    }, POLL_MS);
    return () => window.clearInterval(timer);
  },

  async updatePlaceholder(hostId, content) {
    await callGoogle('takepartUpdate', [hostId, item(content)]);
  },
};
