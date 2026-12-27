import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { importTakepartFile, TAKEPART_ACCEPT } from '../../lib/takepartFile.ts';
import {
  BLANK_TEMPLATE_ID,
  NEW_PRESENTATION_TITLE,
  ROLE_LABELS,
  TRASH_DAYS,
  can,
  daysUntilPurge,
  matchesSearch,
  type PresentationRole,
} from '@slides/shared';
import {
  Archive,
  ArchiveRestore,
  CloudCheck,
  CloudDownload,
  Copy,
  Download,
  Eye,
  FlaskConical,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Upload,
  UserMinus,
  Users,
} from 'lucide-react';
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { ActionMenu, menuBelowRight } from '../../components/admin/ActionMenu.tsx';
import { RunShareDialog } from '../../components/admin/RunShareDialog.tsx';
import { WelcomeGuide } from '../../components/admin/WelcomeGuide.tsx';
import { downloadFile } from '../../components/admin/DownloadButton.tsx';
import { BusyIcon, formatCode, Spinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage, isUndeliverable } from '../../lib/api.ts';
import { isBoolean, usePref } from '../../lib/prefs.ts';
import { FAIL_OFFLINE, getPack, startLocal, syncNotes, syncPacks, useSavedState } from '../../lib/offlineStore.ts';
import { useOfflineWhen, useRequireHost } from './AdminLayout.tsx';
import { OfflineHome } from './OfflinePages.tsx';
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
  /** Im eigenen Archiv (je Konto) */
  archived: boolean;
  brandName: string | null;
}

interface TrashItem {
  id: number;
  title: string;
  deletedAt: string;
  slides: number;
  runs: number;
}

type ListView = 'current' | 'archive' | 'trash';

export function useStartRun() {
  const navigate = useNavigate();
  const toast = useToast();
  return useMutation({
    /** Zahl: echte Durchführung; mit `rehearsal`: Probelauf (nicht im Archiv, blockiert keinen echten Start) */
    /** `slideId`: ab dieser Folie starten (im Editor ausgewählt) */
    networkMode: 'always',
    mutationFn: async (arg: number | { presentationId: number; rehearsal: boolean; slideId?: number }) => {
      const { presentationId, rehearsal, slideId } =
        typeof arg === 'number' ? { presentationId: arg, rehearsal: false, slideId: undefined } : arg;
      const key = crypto.randomUUID();
      const saved = (await getPack(presentationId)) !== null;
      try {
        const run = await api<{ id: number }>(`/api/presentations/${presentationId}/runs`, {
          body: { rehearsal, slideId, key },
          timeout: saved ? 5000 : undefined,
        });
        return `/admin/live/${run.id}`;
      } catch (err) {
        // Kein Netz: im Browser starten, mit derselben Kennung (kam der Start doch an, wird er übernommen)
        const path = isUndeliverable(err) ? await startLocal({ presentationId, rehearsal, slideId, key }) : null;
        if (!path) throw err;
        return path;
      }
    },
    onSuccess: (path) => navigate(path),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
}

export default function PresentationsPage() {
  const { offline, account } = useRequireHost();
  return offline || !account ? <OfflineHome /> : <PresentationList accountId={account.id} />;
}

function PresentationList({ accountId }: { accountId: number }) {
  const confirm = useConfirm();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const list = useQuery({ queryKey: ['presentations'], queryFn: () => api<PresentationItem[]>('/api/presentations'), ...FAIL_OFFLINE });
  useOfflineWhen(list.error);
  // Die zuletzt geänderten für den Start ohne Netz im Browser halten
  const items = list.data;
  useEffect(() => {
    if (!items) return;
    syncNotes(new Set(items.flatMap((p) => [p.liveRun?.id, p.rehearsalRun?.id]).filter((id) => id !== undefined)));
    const timer = window.setTimeout(() => void syncPacks(items.filter((p) => can(p.role, 'host'))), 2000);
    return () => window.clearTimeout(timer);
  }, [items]);
  const trash = useQuery({ queryKey: ['presentations', 'trash'], queryFn: () => api<TrashItem[]>('/api/presentations/trash') });
  // Welcome-Guide von selbst nur für neue Konten (nichts Eigenes, auch nicht im Papierkorb), einmal je Browser und Konto
  const [guideSeen, setGuideSeen] = usePref(`guide-seen:${accountId}`, false, isBoolean);
  const isNew = !guideSeen && !!items && !!trash.data && trash.data.length === 0 && !items.some((p) => p.role === 'owner');
  const [view, setView] = useState<ListView>('current');
  const [search, setSearch] = useState('');
  /** „Neue Präsentation“: gleich leer anlegen, die Startansicht im Editor bietet Vorlage, Import, Demo … */
  const create = useMutation({
    mutationFn: () => api<{ id: number }>('/api/presentations', { body: { title: NEW_PRESENTATION_TITLE, templateId: BLANK_TEMPLATE_ID } }),
    onSuccess: ({ id }) => navigate(`/admin/p/${id}`),
    onError: (err) => toast(errorMessage(err), 'error'),
  });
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
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['presentations'] });
  /** Wiederherstellen aus dem Papierkorb (auch „Rückgängig“ nach dem Löschen) */
  const restore = useMutation({
    mutationFn: (id: number) => api(`/api/presentations/${id}/restore`, { body: {} }),
    onSuccess: refresh,
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  /** In den Papierkorb – mit „Rückgängig“ */
  const remove = useMutation({
    mutationFn: (item: PresentationItem) => api(`/api/presentations/${item.id}`, { method: 'DELETE' }),
    onSuccess: async (_, item) => {
      await refresh();
      toast(`„${item.title}“ liegt im Papierkorb`, 'info', { label: 'Rückgängig', run: () => restore.mutate(item.id) });
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  const purge = useMutation({
    mutationFn: (id: number) => api(`/api/presentations/${id}/purge`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  /** Archivieren bzw. zurückholen – nur in der eigenen Liste */
  const archive = useMutation({
    mutationFn: ({ item, archived }: { item: PresentationItem; archived: boolean }) =>
      api(`/api/presentations/${item.id}/archived`, { method: 'PUT', body: { archived } }),
    onSuccess: async (_, { item, archived }) => {
      await refresh();
      if (archived)
        toast(`„${item.title}“ archiviert`, 'info', {
          label: 'Rückgängig',
          run: () => archive.mutate({ item, archived: false }),
        });
    },
    onError: (err) => toast(errorMessage(err), 'error'),
  });
  /** „Fotoprotokoll teilen“: Präsentation, deren Durchführungen zur Wahl stehen */
  const [sharing, setSharing] = useState<number | null>(null);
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
    (remove.isPending && remove.variables?.id === id) ||
    (archive.isPending && archive.variables?.item.id === id) ||
    (leave.isPending && leave.variables === id);

  const all = list.data ?? [];
  const trashed = trash.data ?? [];
  const archivedCount = all.filter((p) => p.archived).length;
  const shown = all.filter((p) => p.archived === (view === 'archive') && matchesSearch(p, search));
  const shownTrash = trashed.filter((p) => matchesSearch(p, search));
  // Archiv und Papierkorb erst anbieten, wenn dort etwas liegt (oder man gerade dort ist)
  const views: { id: ListView; label: string; count: number }[] = [
    { id: 'current', label: 'Aktuell', count: all.length - archivedCount },
    ...(archivedCount > 0 || view === 'archive' ? [{ id: 'archive' as const, label: 'Archiv', count: archivedCount }] : []),
    ...(trashed.length > 0 || view === 'trash' ? [{ id: 'trash' as const, label: 'Papierkorb', count: trashed.length }] : []),
  ];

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
          <button className="btn btn-primary" onClick={() => create.mutate()} disabled={create.isPending}>
            <BusyIcon busy={create.isPending}>
              <Plus />
            </BusyIcon>{' '}
            Neue Präsentation
          </button>
        </div>
        <input ref={fileInput} type="file" accept={TAKEPART_ACCEPT} hidden onChange={pickFile} />
      </div>

      {(all.length > 0 || trashed.length > 0) && (
        <div className="pres-toolbar">
          <label className="pres-search">
            <Search aria-hidden />
            <input
              className="input"
              type="search"
              placeholder="Präsentationen durchsuchen …"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Präsentationen durchsuchen"
            />
          </label>
          {views.length > 1 && (
            <div className="segmented" role="group" aria-label="Ansicht">
              {views.map((v) => (
                <button key={v.id} type="button" aria-pressed={view === v.id} onClick={() => setView(v.id)}>
                  {v.label} <span className="tabular faint">{v.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {list.isLoading ? (
        <Spinner />
      ) : all.length === 0 && view === 'current' ? (
        <div className="empty stack" style={{ justifyItems: 'center' }}>
          <p>Noch keine Präsentation. Leg die erste an (aus einer Vorlage oder leer) oder schau dir zuerst alle Funktionen an.</p>
          <button className="btn" onClick={() => loadDemo.mutate()} disabled={loadDemo.isPending}>
            <BusyIcon busy={loadDemo.isPending}>
              <Sparkles />
            </BusyIcon>{' '}
            {loadDemo.isPending ? 'Lade Demo …' : 'Demo-Präsentation laden'}
          </button>
        </div>
      ) : view === 'trash' ? (
        <>
          <p className="small muted">
            Gelöschte Präsentationen bleiben {TRASH_DAYS} Tage hier, mit allen Durchführungen und Ergebnissen. Danach werden sie endgültig
            gelöscht. Nur du siehst sie; Freigabe-Links und Fotoprotokolle sind so lange nicht erreichbar.
          </p>
          {shownTrash.length === 0 ? (
            <p className="empty">
              {trashed.length === 0 ? 'Der Papierkorb ist leer.' : `Nichts im Papierkorb passt zu „${search.trim()}“.`}
            </p>
          ) : (
            <ul className="pres-list">
              {shownTrash.map((p) => {
                const days = daysUntilPurge(p.deletedAt, Date.now());
                return (
                  <li key={p.id} className="card pres-item is-trashed">
                    <div className="pres-main">
                      <span className="pres-title">{p.title}</span>
                      <span className="pres-meta small faint">
                        <span>
                          {p.slides} {p.slides === 1 ? 'Folie' : 'Folien'}
                        </span>
                        <span>
                          {p.runs} {p.runs === 1 ? 'Durchführung' : 'Durchführungen'}
                        </span>
                        <span>gelöscht {new Date(p.deletedAt).toLocaleDateString('de-DE')}</span>
                        <span>{days <= 1 ? 'wird heute endgültig gelöscht' : `endgültig gelöscht in ${days} Tagen`}</span>
                      </span>
                    </div>
                    <div className="row">
                      <button
                        className="btn"
                        onClick={() => restore.mutate(p.id)}
                        disabled={restore.isPending && restore.variables === p.id}
                      >
                        <BusyIcon busy={restore.isPending && restore.variables === p.id}>
                          <RotateCcw />
                        </BusyIcon>{' '}
                        {restore.isPending && restore.variables === p.id ? 'Stelle wieder her …' : 'Wiederherstellen'}
                      </button>
                      <button
                        className="icon-btn"
                        aria-label={`„${p.title}“ endgültig löschen`}
                        title="Endgültig löschen"
                        disabled={purge.isPending && purge.variables === p.id}
                        onClick={async () => {
                          const ok = await confirm({
                            title: `„${p.title}“ endgültig löschen?`,
                            text: 'Die Präsentation wird mit allen Durchführungen und Ergebnissen sofort gelöscht. Das lässt sich nicht rückgängig machen.',
                            confirmLabel: 'Endgültig löschen',
                            danger: true,
                          });
                          if (ok) purge.mutate(p.id);
                        }}
                      >
                        <BusyIcon busy={purge.isPending && purge.variables === p.id}>
                          <Trash2 />
                        </BusyIcon>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      ) : shown.length === 0 ? (
        <p className="empty">
          {search.trim()
            ? `Keine Präsentation passt zu „${search.trim()}“.`
            : view === 'archive'
              ? 'Nichts archiviert.'
              : 'Alle Präsentationen sind archiviert. Du findest sie oben unter „Archiv“.'}
        </p>
      ) : (
        <ul className="pres-list">
          {shown.map((p) => (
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
                  <SavedMark presentationId={p.id} updatedAt={p.updatedAt} />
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
                  <button
                    className="btn"
                    title={p.slides === 0 ? 'Erst eine Folie hinzufügen' : undefined}
                    onClick={() => start.mutate(p.id)}
                    disabled={start.isPending || p.slides === 0}
                  >
                    <BusyIcon busy={start.isPending && start.variables === p.id}>
                      <Play />
                    </BusyIcon>{' '}
                    {start.isPending && start.variables === p.id ? 'Starte …' : 'Live starten'}
                  </button>
                )}
                {/* Direkt sichtbar, sobald es etwas zu teilen gibt (die laufende zählt nicht) */}
                {can(p.role, 'host') && p.runs - (p.liveRun ? 1 : 0) > 0 && (
                  <button
                    className="icon-btn"
                    aria-label={`Fotoprotokoll von „${p.title}“ teilen`}
                    title="Fotoprotokoll teilen"
                    onClick={() => setSharing(p.id)}
                  >
                    <Share2 />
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
            ...(can(menuItem.role, 'host')
              ? [
                  {
                    // Auch ohne beendete Durchführung wählbar: Der Dialog sagt dann, was fehlt
                    label: 'Fotoprotokoll teilen',
                    icon: <Share2 />,
                    run: () => setSharing(menuItem.id),
                  },
                ]
              : []),
            ...(can(menuItem.role, 'edit')
              ? [{ label: 'Als TakePart-Datei exportieren', icon: <Upload />, run: () => void exportFile(menuItem.id) }]
              : []),
            menuItem.archived
              ? { label: 'Aus dem Archiv holen', icon: <ArchiveRestore />, run: () => archive.mutate({ item: menuItem, archived: false }) }
              : { label: 'Archivieren', icon: <Archive />, run: () => archive.mutate({ item: menuItem, archived: true }) },
            menuItem.role === 'owner'
              ? {
                  label: 'In den Papierkorb',
                  icon: <Trash2 />,
                  danger: true,
                  run: async () => {
                    // Nur nachfragen, wenn gerade etwas läuft – sonst genügt „Rückgängig“
                    const running = menuItem.liveRun
                      ? 'Die laufende Durchführung'
                      : menuItem.rehearsalRun
                        ? 'Der laufende Probelauf'
                        : null;
                    if (
                      running &&
                      !(await confirm({
                        title: `„${menuItem.title}“ in den Papierkorb legen?`,
                        text: `${running} wird beendet. Auch Wiederherstellen startet sie nicht neu.`,
                        confirmLabel: 'Beenden und löschen',
                        danger: true,
                      }))
                    )
                      return;
                    remove.mutate(menuItem);
                  },
                }
              : {
                  label: 'Nicht mehr mit mir teilen',
                  icon: <UserMinus />,
                  run: async () => {
                    if (await confirm({ title: `„${menuItem.title}“ nicht mehr mit dir teilen?`, confirmLabel: 'Nicht mehr teilen' }))
                      leave.mutate(menuItem.id);
                  },
                },
          ]}
        />
      )}
      {sharing !== null && <RunShareDialog presentationId={sharing} onClose={() => setSharing(null)} />}
      {isNew && <WelcomeGuide onClose={() => setGuideSeen(true)} />}
      <p className="small faint row">
        <Radio size={14} /> Eine Präsentation kann beliebig oft live gestartet werden; jede Durchführung bleibt mit ihren Ergebnissen unter
        „Durchführungen“ erhalten.
      </p>
    </main>
  );
}

/** Probelauf starten bzw. zum laufenden Probelauf – als Symbol-Knopf neben „Live starten“ */
export function RehearsalButton({
  presentationId,
  running,
  disabled,
  empty = false,
  busy = false,
  onStart,
  label = false,
}: {
  presentationId: number;
  running: { id: number } | null;
  disabled: boolean;
  /** Noch keine Folien – der Tooltip nennt den Grund */
  empty?: boolean;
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
      title={empty ? 'Erst eine Folie hinzufügen' : 'Probelauf mit Testteilnehmenden starten (wird nicht archiviert)'}
    >
      <BusyIcon busy={busy}>
        <FlaskConical />
      </BusyIcon>{' '}
      {label && (busy ? 'Starte Probelauf …' : 'Probelauf')}
    </button>
  );
}

/** Offline gespeichert oder gerade dabei – sonst nichts */
function SavedMark({ presentationId, updatedAt }: { presentationId: number; updatedAt: string }) {
  const state = useSavedState(presentationId, updatedAt);
  if (!state) return null;
  return state.ready ? (
    <span className="pres-meta-icon" title="Lässt sich in diesem Browser auch ohne Netz öffnen und starten">
      <CloudCheck size={14} aria-hidden /> offline bereit
    </span>
  ) : (
    <span className="pres-meta-icon tabular" title="Bleib so lange online, sonst fehlen ohne Netz Bilder">
      <CloudDownload size={14} aria-hidden /> wird gespeichert {state.done}/{state.total}
    </span>
  );
}
