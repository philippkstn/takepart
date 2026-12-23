import './tooltips.css';

/**
 * Tooltips für die ganze Oberfläche – eine Ebene für alles, statt je Knopf eine Komponente.
 *
 * Text ist das normale `title` (mit Zeilenumbruch: erste Zeile = Überschrift); reine Symbol-Knöpfe ohne
 * `title` zeigen ihr `aria-label`. Erscheint bei Maus und Tastaturfokus, bleibt stehen, solange der Zeiger
 * darauf ruht, Escape schließt ihn (andere Escape-Funktionen laufen weiter). Beim Antippen erscheint er nur
 * bei Elementen mit `data-tip="tap"`, die sonst nichts tun. Nicht auf dem Beamer.
 */
const SHOW_MS = 400;
/** Kurz nach einem Tooltip erscheint der nächste sofort (an einer Leiste entlangfahren) */
const WARM_MS = 400;
/** Zeit, um vom Element auf den Tooltip zu fahren */
const LEAVE_MS = 120;
const GAP = 6;
const EDGE = 8;

export function installTooltips() {
  const tip = document.createElement('div');
  tip.id = 'app-tooltip';
  tip.className = 'app-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);

  let anchor: Element | null = null;
  let undo: (() => void) | null = null;
  let pending: Element | null = null;
  let timer = 0;
  let closedAt = -Infinity;

  const cancel = () => {
    clearTimeout(timer);
    pending = null;
  };

  const place = () => {
    if (!anchor) return;
    const a = anchor.getBoundingClientRect();
    if (!anchor.isConnected || (a.width === 0 && a.height === 0)) return hide();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const left = Math.max(EDGE, Math.min(a.left + a.width / 2 - w / 2, innerWidth - w - EDGE));
    const below = a.bottom + GAP;
    const top = below + h <= innerHeight - EDGE ? below : Math.max(EDGE, a.top - GAP - h);
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };
  // Meldet auch, wenn das Element verschwindet (Menü zu, Folie gewechselt)
  const size = new ResizeObserver(() => place());
  const changes = new MutationObserver(() => {
    const title = anchor?.getAttribute('title');
    if (title === null) hide();
    else if (title) show(anchor!); // React hat einen neuen Text gesetzt
  });

  function hide() {
    cancel();
    if (!anchor) return;
    changes.disconnect();
    size.disconnect();
    undo?.();
    undo = null;
    anchor = null;
    tip.hidden = true;
    closedAt = performance.now();
  }

  function show(el: Element) {
    hide();
    const text = tipText(el);
    if (!text || !el.isConnected) return;
    anchor = el;
    undo = claim(el, text);
    const [first = '', ...rest] = text.split('\n');
    if (rest.length > 0) {
      const head = document.createElement('strong');
      head.textContent = first;
      tip.replaceChildren(head, rest.join('\n'));
    } else tip.replaceChildren(first);
    tip.hidden = false;
    place();
    size.observe(el);
    if (el.hasAttribute('title')) changes.observe(el, { attributes: true, attributeFilter: ['title'] });
  }

  /** Leeres `title` statt entfernen: kein zweiter Browser-Tooltip, und eine Änderung durch React bleibt erkennbar */
  function claim(el: Element, text: string): () => void {
    const title = el.getAttribute('title');
    const named = el.getAttribute('aria-label');
    const undoes: (() => void)[] = [];
    if (title !== null) {
      el.setAttribute('title', '');
      undoes.push(() => el.getAttribute('title') === '' && el.setAttribute('title', title));
    }
    const temporary = (name: string, value: string) => {
      el.setAttribute(name, value);
      undoes.push(() => el.getAttribute(name) === value && el.removeAttribute(name));
    };
    // Trug nur das `title` den Namen, bleibt er für Screenreader erhalten; sonst ist der Text die Beschreibung
    if (named === null && !visibleText(el)) temporary('aria-label', text);
    else if (named !== text && !el.hasAttribute('aria-describedby')) temporary('aria-describedby', tip.id);
    return () => undoes.forEach((f) => f());
  }

  const arm = (el: Element) => {
    if (el === anchor) return cancel(); // zurück auf dem Element: offen lassen
    if (el === pending) return;
    cancel();
    pending = el;
    const warm = anchor !== null || performance.now() - closedAt < WARM_MS;
    timer = window.setTimeout(() => show(el), warm ? 60 : SHOW_MS);
  };
  const leave = () => {
    cancel();
    if (anchor) timer = window.setTimeout(hide, LEAVE_MS);
  };

  const on = <K extends keyof DocumentEventMap>(type: K, f: (e: DocumentEventMap[K]) => void) =>
    document.addEventListener(type, f, { capture: true, passive: true });
  on('pointerover', (e) => {
    if (e.pointerType === 'touch' || e.buttons !== 0) return;
    if (tip.contains(e.target as Node)) return cancel();
    const el = tipTarget(e.target);
    if (el) arm(el);
    else leave();
  });
  on('pointerout', (e) => {
    if (!e.relatedTarget) leave(); // Fenster verlassen
  });
  // Gedrückt wird, um etwas zu tun – der Hinweis ist dann im Weg
  on('pointerdown', (e) => {
    if (!tip.contains(e.target as Node)) hide();
  });
  on('click', (e) => {
    const el = tipTarget(e.target);
    if (el?.getAttribute('data-tip') === 'tap') show(el);
  });
  on('focusin', (e) => {
    const el = tipTarget(e.target);
    if (el === e.target && el?.matches(':focus-visible')) show(el);
  });
  on('focusout', (e) => {
    if (e.target === anchor) hide();
  });
  on('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });
  on('scroll', () => hide());
  window.addEventListener('blur', hide);
}

const visibleText = (el: Element) => el.textContent?.trim() ?? '';

function tipText(el: Element): string {
  const title = el.getAttribute('title')?.trim();
  if (title) return title;
  return el.matches('button, a') && !visibleText(el) ? (el.getAttribute('aria-label')?.trim() ?? '') : '';
}

/** Nächstes Element mit Hinweis. Bereits gezeigte tragen ein leeres `title` und zählen weiter. */
function tipTarget(target: EventTarget | null): Element | null {
  if (!(target instanceof Element) || location.pathname.startsWith('/d/')) return null;
  for (let el: Element | null = target; el; el = el.parentElement) {
    if (el.tagName === 'IFRAME') return null;
    if (el.getAttribute('title') === '' || tipText(el)) return el;
  }
  return null;
}
