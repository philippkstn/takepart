import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { importTakepartFile, TAKEPART_ACCEPT } from '../../lib/takepartFile.ts';
import { ROLE_LABELS, can, type PresentationRole } from '@slides/shared';
import {
  Copy,
  Download,
  Eye,
  FlaskConical,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Radio,
  Sparkles,
  Trash2,
  Upload,
  UserMinus,
  Users,
} from 'lucide-react';
import { useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ActionMenu, menuBelowRight } from '../../components/admin/ActionMenu.tsx';
import { downloadFile } from '../../components/admin/DownloadButton.tsx';
import { NewPresentationDialog } from '../../components/admin/NewPresentationDialog.tsx';
import { BusyIcon, formatCode, Spinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { useConfirm } from '../../components/ConfirmDialog.tsx';

interface PresentationItem {
  id: number;
  title: string;
  updatedAt: string;
  slides: number;
  runs: number;
  liveRun: { id: number; code: string } | null;
  rehearsalRun: { id: number } | null;
  /** Eigene Rolle – `owner` bei eigenen Präsentationen */
  role: PresentationRole;
  /** Eigentümer bei geteilten Präsentationen */
  ownerName: string | null;
  /** Eigene Präsentationen: mit wie vielen Konten geteilt */
  sharedWith: number;
}

export function useStartRun() {
  const navigate = useNavigate();
  const toast = useToast();
  return useMutation({
    /** Zahl: echte Durchführung; mit `rehearsal`: Probelauf (nicht im Archiv, blockiert keinen echten Start) */
    mutationFn: (arg: number | { presentationId: number; rehearsal: boolean }) => {
      const { presentationId, rehearsal } = typeof arg === 'number' ? { presentationId: arg, rehearsal: false } : arg;
      return api<{ id: number }>(`/api/presentations/${presentationId}/runs`, { body: { rehearsal } });
    },
    onSuccess: ({ id }) => navigate(`/admin/live/${id}`),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
}

export default function PresentationsPage() {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const list = useQuery({ queryKey: ['presentations'], queryFn: () => api<PresentationItem[]>('/api/presentations') });
  const [creating, setCreating] = useState(false);
  const start = useStartRun();
  const fileInput = useRef<HTMLInputElement>(null);
  /** „…“-Menü einer Präsentation */
  const [menu, setMenu] = useState<{ id: number; x: number; y: number; above: number } | null>(null);
  const menuItem = menu ? list.data?.find((p) => p.id === menu.id) : undefined;
  /** Export läuft (Server baut die Datei erst beim Abruf) */
  const [exporting, setExporting] = useState<number | null>(null);
  const exportFile = async (id: number) => {
    setExporting(id);
    try {
      await downloadFile(`/api/presentations/${id}/export`, 'praesentation.takepart');
    } catch (err) {
      toast(`Export fehlgeschlagen: ${errorMessage(err)}`, 'error');
    } finally {
      setExporting(null);
    }
  };

  const loadDemo = useMutation({
    mutationFn: () => api<{ id: number }>('/api/presentations/demo', { body: {} }),
    onSuccess: ({ id }) => navigate(`/admin/p/${id}`),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  const duplicate = useMutation({
    mutationFn: (id: number) => api(`/api/presentations/${id}/duplicate`, { body: {} }),
    // Spinner bleibt, bis die Kopie in der Liste steht
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['presentations'] }),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/presentations/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['presentations'] }),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  /** Geteilte Präsentation abgeben */
  const leave = useMutation({
    mutationFn: (id: number) => api(`/api/presentations/${id}/shares/me`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['presentations'] }),
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const importFile = useMutation({
    mutationFn: importTakepartFile,
    onSuccess: (id) => {
      toast('Präsentation importiert');
      navigate(`/admin/p/${id}`);
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const pickFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) importFile.mutate(file);
  };

  /** Läuft für diese Zeile etwas (Duplizieren, Löschen, Abgeben, Export)? Spinner am „…“-Knopf */
  const rowBusy = (id: number) =>
    exporting === id ||
    (duplicate.isPending && duplicate.variables === id) ||
    (remove.isPending && remove.variables === id) ||
    (leave.isPending && leave.variables === id);

  return (
    <main className="page stack">
      <div className="row-between">
        <h1>Präsentationen</h1>
        <div className="actions">
          <button
            className="btn btn-ghost"
            onClick={() => fileInput.current?.click()}
            disabled={importFile.isPending}
            title="Eine exportierte .takepart-Datei samt Durchführungen übernehmen"
          >
            <BusyIcon busy={importFile.isPending}>
              <Download />
            </BusyIcon>{' '}
            {importFile.isPending ? 'Importiere …' : 'TakePart-Datei importieren'}
          </button>
          <button className="btn btn-primary" onClick={() => setCreating(true)}>
            <Plus /> Neue Präsentation
          </button>
        </div>
        <input ref={fileInput} type="file" accept={TAKEPART_ACCEPT} hidden onChange={pickFile} />
      </div>
      {creating && <NewPresentationDialog onClose={() => setCreating(false)} />}

      {list.isLoading ? (
        <Spinner />
      ) : list.data?.length === 0 ? (
        <div className="empty stack" style={{ justifyItems: 'center' }}>
          <p>Noch keine Präsentation. Leg die erste an – aus einer Vorlage oder leer –, oder schau dir zuerst alle Funktionen an.</p>
          <button className="btn" onClick={() => loadDemo.mutate()} disabled={loadDemo.isPending}>
            <BusyIcon busy={loadDemo.isPending}>
              <Sparkles />
            </BusyIcon>{' '}
            {loadDemo.isPending ? 'Lade Demo …' : 'Demo-Präsentation laden'}
          </button>
        </div>
      ) : (
        <ul className="pres-list">
          {list.data?.map((p) => (
            <li key={p.id} className="card pres-item anim-rise">
              <Link to={`/admin/p/${p.id}`} className="pres-main">
                <span className="pres-title">{p.title}</span>
                {/* Ohne Trennpunkte: beim Umbrechen bliebe sonst einer am Zeilenende stehen */}
                <span className="pres-meta small faint">
                  <span>
                    {p.slides} {p.slides === 1 ? 'Folie' : 'Folien'}
                  </span>
                  <span>
                    {p.runs} {p.runs === 1 ? 'Durchführung' : 'Durchführungen'}
                  </span>
                  <span>geändert {new Date(p.updatedAt).toLocaleDateString('de-DE')}</span>
                  {p.sharedWith > 0 && (
                    <span className="pres-meta-icon">
                      <Users size={14} aria-hidden /> geteilt mit {p.sharedWith}
                    </span>
                  )}
                  {p.ownerName && (
                    <span className="pres-meta-icon">
                      <Users size={14} aria-hidden /> von {p.ownerName}, Rolle: {ROLE_LABELS[p.role]}
                    </span>
                  )}
                </span>
              </Link>
              <div className="row">
                {!can(p.role, 'host') ? null : p.liveRun ? (
                  <Link className="btn" to={`/admin/live/${p.liveRun.id}`}>
                    <span className="dot dot-live dot-ink" />
                    Live · {formatCode(p.liveRun.code)}
                  </Link>
                ) : (
                  <button className="btn" onClick={() => start.mutate(p.id)} disabled={start.isPending || p.slides === 0}>
                    <BusyIcon busy={start.isPending && start.variables === p.id}>
                      <Play />
                    </BusyIcon>{' '}
                    {start.isPending && start.variables === p.id ? 'Starte …' : 'Live starten'}
                  </button>
                )}
                {/* Alles Weitere im „…“-Menü – die Liste bleibt schlank (Probelauf nur im Editor) */}
                <button
                  className="icon-btn"
                  aria-haspopup="menu"
                  aria-expanded={menu?.id === p.id}
                  aria-label={`Weitere Aktionen für „${p.title}“`}
                  title="Weitere Aktionen"
                  disabled={rowBusy(p.id)}
                  onClick={(e) => setMenu({ id: p.id, ...menuBelowRight(e.currentTarget) })}
                >
                  <BusyIcon busy={rowBusy(p.id)}>
                    <MoreHorizontal />
                  </BusyIcon>
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {menu && menuItem && (
        <ActionMenu
          x={menu.x}
          y={menu.y}
          above={menu.above}
          onClose={() => setMenu(null)}
          items={[
            {
              label: can(menuItem.role, 'edit') ? 'Bearbeiten' : 'Ansehen',
              icon: can(menuItem.role, 'edit') ? <Pencil /> : <Eye />,
              run: () => navigate(`/admin/p/${menuItem.id}`),
            },
            ...(can(menuItem.role, 'duplicate')
              ? [{ label: 'Duplizieren', icon: <Copy />, run: () => duplicate.mutate(menuItem.id) }]
              : []),
            ...(can(menuItem.role, 'edit')
              ? [{ label: 'Exportieren (.takepart)', icon: <Upload />, run: () => void exportFile(menuItem.id) }]
              : []),
            menuItem.role === 'owner'
              ? {
                  label: 'Löschen …',
                  icon: <Trash2 />,
                  danger: true,
                  run: async () => {
                    const ok = await confirm({
                      title: `„${menuItem.title}“ löschen?`,
                      text: 'Alle Durchführungen und Ergebnisse werden ebenfalls gelöscht.',
                      confirmLabel: 'Löschen',
                      danger: true,
                    });
                    if (ok) remove.mutate(menuItem.id);
                  },
                }
              : {
                  label: 'Nicht mehr mit mir teilen …',
                  icon: <UserMinus />,
                  run: async () => {
                    if (await confirm({ title: `„${menuItem.title}“ nicht mehr mit dir teilen?`, confirmLabel: 'Nicht mehr teilen' }))
                      leave.mutate(menuItem.id);
                  },
                },
          ]}
        />
      )}
      <p className="small faint row">
        <Radio size={14} /> Eine Präsentation kann beliebig oft live gestartet werden; jede Durchführung wird mit ihren Ergebnissen
        archiviert.
      </p>
    </main>
  );
}

/** Probelauf starten bzw. zum laufenden Probelauf – als Symbol-Knopf neben „Live starten“ */
export function RehearsalButton({
  presentationId,
  running,
  disabled,
  busy = false,
  onStart,
  label = false,
}: {
  presentationId: number;
  running: { id: number } | null;
  disabled: boolean;
  /** Dieser Probelauf wird gerade gestartet (legt Testteilnehmende an – dauert spürbar) */
  busy?: boolean;
  onStart: (arg: { presentationId: number; rehearsal: boolean }) => void;
  label?: boolean;
}) {
  if (running)
    return (
      <Link
        className={label ? 'btn' : 'icon-btn'}
        to={`/admin/live/${running.id}`}
        aria-label="Zum laufenden Probelauf"
        title="Zum laufenden Probelauf"
      >
        <FlaskConical /> {label && 'Probelauf läuft'}
      </Link>
    );
  return (
    <button
      className={label ? 'btn' : 'icon-btn'}
      onClick={() => onStart({ presentationId, rehearsal: true })}
      disabled={disabled}
      aria-label="Probelauf starten"
      title="Probelauf starten – mit Testteilnehmenden, wird nicht archiviert"
    >
      <BusyIcon busy={busy}>
        <FlaskConical />
      </BusyIcon>{' '}
      {label && (busy ? 'Starte Probelauf …' : 'Probelauf')}
    </button>
  );
}
