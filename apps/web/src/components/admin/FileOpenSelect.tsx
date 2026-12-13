import { canOpenInBrowser, opensInBrowser } from '@slides/shared';

/**
 * PDF im Browser öffnen (neuer Tab) oder herunterladen – Editor (Dateiliste) und Steuerpult.
 * Andere Dateitypen werden immer heruntergeladen, dann erscheint nichts.
 */
export function FileOpenSelect({
  file,
  onChange,
  disabled,
}: {
  file: { name: string; open?: boolean };
  onChange: (open: boolean) => void;
  disabled?: boolean;
}) {
  if (!canOpenInBrowser(file.name)) return null;
  return (
    <select
      className="select select-small file-open-select"
      aria-label={`${file.name}: im Browser öffnen oder herunterladen`}
      value={opensInBrowser(file) ? 'open' : 'download'}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value === 'open')}
    >
      <option value="open">Im Browser öffnen</option>
      <option value="download">Herunterladen</option>
    </select>
  );
}
