/** Dauer des Umschaltens zwischen normaler und dichter Ansicht */
const SWITCH_MS = 600;
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

/** Was beim Umschalten an seinen neuen Platz gleitet (verschachtelt: nur das äußerste Element) */
const MOVING =
  '.stage-post, .board-card, .cluster-group, .feedback-comments > li, .bar-row, .quiz-options > li, .teams-group, .teams-names > li';

/**
 * Umschalten in den dichten Modus bzw. auf den kompakten Kopf (und zurück) sichtbar machen: `apply` ändert das Layout
 * sofort, die Karten gleiten von ihrer alten Stelle an die neue, und die Überschrift
 * schrumpft bzw. wächst, während die alte Fassung samt Aufgabe überblendet. Nur
 * `transform`/`opacity` – das Layout steht ab dem ersten Bild, Messungen und das
 * automatische Scrollen sehen nie einen Zwischenstand.
 */
export function animateDenseSwitch(el: HTMLElement, apply: () => void) {
  const slide = el.closest<HTMLElement>('.stage-slide');
  const still =
    !slide ||
    document.hidden ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
    // Die Folie blendet selbst noch ein: gleich im Endzustand zeigen
    Number(getComputedStyle(slide).opacity) < 0.99;
  if (still) return apply();

  const cards = [...el.querySelectorAll<HTMLElement>(MOVING)].filter((c) => !c.parentElement?.closest(MOVING));
  const before = cards.map((c) => c.getBoundingClientRect());
  const head = slide.querySelector<HTMLElement>('.stage-head');
  const title = head?.querySelector<HTMLElement>('.stage-title') ?? null;
  const oldSize = title ? parseFloat(getComputedStyle(title).fontSize) : 0;
  const ghost = head && ghostOf(head, slide);

  apply();

  // Ziele ohne laufende Bewegungen messen (`is-measuring` nimmt alle Transformationen weg)
  el.classList.add('is-measuring');
  const view = el.getBoundingClientRect();
  const after = cards.map((c) => c.getBoundingClientRect());
  el.classList.remove('is-measuring');
  const seen = (r: DOMRect) => r.bottom > view.top && r.top < view.bottom;
  cards.forEach((card, i) => {
    const from = before[i]!;
    const to = after[i]!;
    if (!from.width || !to.width || (!seen(from) && !seen(to))) return;
    // Balken werden zu Säulen: andere Form – Skalieren verzerrte sie, sie wachsen selbst
    if (card.matches('.bar-row') && Math.abs(from.width - to.width) > 2) return;
    card.animate(
      [
        {
          transformOrigin: '0 0',
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width})`,
        },
        { transformOrigin: '0 0', transform: 'none' },
      ],
      { duration: SWITCH_MS, easing: EASE },
    );
  });

  if (!title || !ghost) return;
  const ratio = oldSize / parseFloat(getComputedStyle(title).fontSize);
  if (Math.abs(ratio - 1) < 0.01) return;
  // Der Umbruch der Überschrift ändert sich – deshalb überblenden statt nur skalieren
  title.animate(
    [
      { transformOrigin: '0 0', transform: `scale(${ratio})`, opacity: 0 },
      { opacity: 1, offset: 0.5 },
      { transformOrigin: '0 0', transform: 'none', opacity: 1 },
    ],
    { duration: SWITCH_MS, easing: EASE },
  );
  // Zurück in die normale Ansicht: die Aufgabe erscheint wieder
  head!.querySelector('.stage-task')?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: SWITCH_MS, easing: 'ease-in' });
  slide.parentElement!.append(ghost.root);
  const options = { duration: SWITCH_MS, easing: EASE, fill: 'forwards' } as const;
  ghost.title?.animate(
    [
      { transformOrigin: '0 0', transform: 'none' },
      { transformOrigin: '0 0', transform: `scale(${1 / ratio})` },
    ],
    options,
  );
  const fade = ghost.root.animate([{ opacity: 1 }, { opacity: 0, offset: 0.5 }, { opacity: 0 }], options);
  const remove = () => ghost.root.remove();
  fade.finished.then(remove, remove);
}

/** Kopie der Überschrift im bisherigen Aussehen; sie liegt außerhalb der Folie, damit deren neuer Modus sie nicht trifft */
function ghostOf(head: HTMLElement, slide: HTMLElement) {
  const root = head.cloneNode(true) as HTMLElement;
  [...head.children].forEach((child, i) => {
    const copy = root.children[i] as HTMLElement;
    const style = getComputedStyle(child);
    copy.style.fontSize = style.fontSize;
    if (style.display === 'none') copy.style.display = 'none';
    // Unverändertes (Art der Folie, Hinweise) steht schon in der Folie selbst
    if (!child.matches('.stage-title, .stage-task')) copy.style.visibility = 'hidden';
  });
  const at = head.getBoundingClientRect();
  const base = slide.parentElement!.getBoundingClientRect();
  root.classList.add('stage-head-ghost');
  root.setAttribute('aria-hidden', 'true');
  Object.assign(root.style, { left: `${at.left - base.left}px`, top: `${at.top - base.top}px`, width: `${at.width}px` });
  return { root, title: root.querySelector<HTMLElement>('.stage-title') };
}
