/**
 * Code in die Zwischenablage – noch im Klick aufrufen, auch wenn der Code erst kommt:
 * Safari erlaubt das Schreiben nur in der Nutzeraktion, ein `ClipboardItem` mit Promise
 * hält sie offen. Ohne Unterstützung danach mit `writeText` (klappt in Chrome meist noch).
 */
export function copyWhenReady(code: Promise<string | null>): Promise<boolean> {
  const text = code.then((c) => {
    if (!c) throw new Error('kein Code');
    return c;
  });
  const write =
    typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write
      ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((c) => new Blob([c], { type: 'text/plain' })) })])
      : text.then((c) => navigator.clipboard.writeText(c));
  return write.then(
    () => true,
    () => false,
  );
}
