import {
  buildSteps,
  type AddinProgress,
  SLIDE_TYPE_LABELS,
  type BatchSlide,
  EMPTY_SCHEDULE,
  NEW_PRESENTATION_TITLE,
  type PresentationTemplate,
  taskSchedule,
  type SlideConfigs,
  plannedTotal,
  slidePlannedMinutes,
  type RejoinHint,
  type SlideSchedule,
  type BrandView,
  type Slide,
  type SlideType,
  ROLE_LABELS,
  can,
  type PresentationRole,
  type SectionChange,
} from '@slides/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Archive,
  LayoutTemplate,
  Blocks,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Eye,
  EyeOff,
  FileDown,
  FileArchive,
  Heading,
  History,
  Layers,
  Link2,
  Play,
  Plug,
  Plus,
  Presentation as PptIcon,
  Radio,
  Settings,
  Share2,
  RefreshCw,
  Sparkles,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type ReactNode } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { InsertPicker, SaveBlockDialog } from '../../components/admin/BlockPicker.tsx';
import { TypePicker } from '../../components/admin/TypePicker.tsx';
import { RehearsalList } from '../../components/admin/RehearsalList.tsx';
import { ImportDialog, isPdf, isPptx } from '../../components/admin/ImportDialog.tsx';
import { initials, SlideList, type SlideMenuRequest } from '../../components/admin/SlideList.tsx';
import { SelectionPanel } from '../../components/admin/SelectionPanel.tsx';
import { useSlideSelection } from '../../components/admin/useSlideSelection.ts';
import { ReplaceImagesDialog } from '../../components/admin/ReplaceImagesDialog.tsx';
import { PowerPointSourceDialog } from '../../components/admin/PowerPointSource.tsx';
import { AddinWizard } from '../../components/admin/AddinWizard.tsx';
import { SlideForm } from '../../components/admin/SlideForm.tsx';
import { ScheduleFields } from '../../components/admin/ScheduleFields.tsx';
import { SlideIcon } from '../../components/slideIcons.tsx';
import { Stage } from '../../components/Stage.tsx';
import { staticPreview } from '../../components/staticPreview.ts';
import { InlineEditProvider } from '../../components/admin/InlineEdit.tsx';
import { BusyIcon, formatCode, FullScreenSpinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { needsRefit, refitBuilds } from '../../lib/refitBuilds.ts';
import { RehearsalButton, useStartRun } from './PresentationsPage.tsx';
import { useOfflineWhen } from './AdminLayout.tsx';
import { SavedStatus } from './OfflineStatus.tsx';
import { OfflinePresentation } from './OfflinePages.tsx';
import { FAIL_OFFLINE, savePack } from '../../lib/offlineStore.ts';
import { RunShareDialog } from '../../components/admin/RunShareDialog.tsx';
import { ShareDialog } from '../../components/admin/ShareDialog.tsx';
import { VersionsDialog } from '../../components/admin/VersionsDialog.tsx';
import { PresentationSettingsDialog } from '../../components/admin/PresentationSettingsDialog.tsx';
import { scheduleSummary } from '../../components/admin/MoreOptions.tsx';
import { GoogleSourceDialog, SyncProgressBar, syncSummary, useGoogleSync, type SourceInfo } from '../../components/admin/GoogleSource.tsx';
import { ActionMenu as SlideMenu, menuBelow } from '../../components/admin/ActionMenu.tsx';
import { TemplateDialog } from '../../components/admin/TemplateDialog.tsx';
import { importTakepartFile, TAKEPART_ACCEPT } from '../../lib/takepartFile.ts';
import { useEditSession } from '../../lib/editSession.ts';
import { onParkedConflict, useSyncedField } from '../../lib/syncedField.ts';
import { ApiError } from '../../lib/api.ts';
import { useEditorUndo } from '../../lib/useEditorUndo.ts';
import { readSlideClip, useSlideClipboardKeys, writeSlideClip, type SlideClip } from '../../lib/slideClipboard.ts';
import { useDialog } from '../../lib/useDialog.ts';
import { track } from '../../lib/working.ts';
import { authQuery } from '../../lib/passkey.ts';
import { attendees, counted } from '../../lib/plural.ts';
import { useConfirm } from '../../components/ConfirmDialog.tsx';

interface Presentation {
  id: number;
  title: string;
  brandId: number | null;
  brand: BrandView | null;
  shareSlides: boolean;
  targetMinutes: number | null;
  updatedAt: string;
  rejoinHint: RejoinHint;
  anonymous: boolean;
  slides: Slide[];
  /** Sprechernotizen je Folien-ID (nur für dich, nie für Beamer/Publikum) */
  notes: Record<string, string>;
  /** Ablaufplan je Folien-ID (Soll-Dauer, Phasen, Auto-Start) */
  schedule?: Record<string, SlideSchedule>;
  /** Abschnitte der Folienliste: Titel je Folie, an der einer beginnt */
  sections?: Record<string, string>;
  /** Ausgeblendete Folien (beim Blättern übersprungen) */
  skipped?: number[];
  liveRun: { id: number; code: string } | null;
  rehearsalRun: { id: number; code: string } | null;
  /** Änderungszähler je Folien-ID */
  revs: Record<string, number>;
  /** Eigene Rolle (geteilte Präsentationen) */
  role: PresentationRole;
  /** Eigentümer, wenn die Präsentation mit mir geteilt ist */
  ownerName: string | null;
  /** Google-Kennung und Prüfsumme je Bildfolie */
  sources: Record<string, { key: string | null; hash: string | null }>;
  source: SourceInfo | null;
}

interface RunItem {
  id: number;
  code: string | null;
  startedAt: string;
  endedAt: string | null;
  participants: number;
  rehearsal: boolean;
}

export default function EditorPage() {
  const confirm = useConfirm();
  const id = Number(useParams().id);
  const queryClient = useQueryClient();
  const toast = useToast();
  const key = ['presentation', id];
  const pres = useQuery({ queryKey: key, queryFn: () => api<Presentation>(`/api/presentations/${id}`), ...FAIL_OFFLINE });
  const offline = useOfflineWhen(pres.error);
  const role = pres.data?.role ?? 'view';
  const canEdit = can(role, 'edit');
  const canHost = can(role, 'host');
  /** Kopieren in die Zwischenablage (auch „Moderieren“ darf duplizieren, nur nicht hier einfügen) */
  const canCopy = can(role, 'duplicate');
  const isOwner = role === 'owner';
  // Für den Start ohne Netz im Browser halten – kurz nach der letzten Änderung
  const hasSlides = (pres.data?.slides.length ?? 0) > 0;
  useEffect(() => {
    if (!hasSlides || !canHost) return;
    const timer = window.setTimeout(() => savePack(id, true), 2000);
    return () => window.clearTimeout(timer);
  }, [pres.data, hasSlides, canHost, id]);
  const runs = useQuery({
    queryKey: ['runs', id],
    queryFn: () => api<RunItem[]>(`/api/presentations/${id}/runs`),
    enabled: canHost,
  });
  const navigate = useNavigate();
  const session = useEditSession(id, () => {
    toast('Du hast keinen Zugriff mehr auf diese Präsentation', 'error');
    navigate('/admin');
  });
  const me = useQuery(authQuery).data?.account?.username ?? null;
  /** Anzeigename in der Anwesenheit – das eigene Konto in einem anderen Fenster als „du“ */
  const shown = (name: string) => (name === me ? 'du (anderes Fenster)' : name);
  const [sharing, setSharing] = useState(false);
  /** Durchführung, deren Fotoprotokoll geteilt wird */
  const [sharingRun, setSharingRun] = useState<number | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showGoogle, setShowGoogle] = useState(false);
  const [showPowerPoint, setShowPowerPoint] = useState(false);
  const [showAddin, setShowAddin] = useState<'powerpoint' | 'google' | null>(null);
  /** Gerade verbundenes Add-in – zeigt das Schicken der Folien, bis es fertig ist */
  const [addinDevice, setAddinDevice] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // Aus dem Steuerpult zurück (`?folie=`): die zuletzt gezeigte Folie gleich auswählen, dann den Parameter entfernen
  const [params, setParams] = useSearchParams();
  const fromRun = Number(params.get('folie')) || null;
  const [importing, setImporting] = useState(false);
  /** Ins Fenster gezogene Dateien für den PDF-Import */
  const [droppedFiles, setDroppedFiles] = useState<File[] | undefined>(undefined);
  const [fileOver, setFileOver] = useState(false);
  const [replacing, setReplacing] = useState(false);
  /** Hinter welcher Folie der Einfügen-Dialog bzw. der PDF-Import einfügt (Rechtsklick oder +) */
  const [insertAfter, setInsertAfter] = useState<number | null>(null);
  const [inserting, setInserting] = useState(false);
  const [menu, setMenu] = useState<SlideMenuRequest | null>(null);
  const [importMenu, setImportMenu] = useState<{ x: number; y: number; above?: number } | null>(null);
  /** Welche Folien „Als Baustein speichern“ vorschlägt (eine: ab dieser Folie, mehrere: genau die Auswahl) */
  const [savingBlock, setSavingBlock] = useState<number[] | null>(null);
  /** Folie, an der gerade ein Abschnitt benannt wird */
  const [editingSection, setEditingSection] = useState<number | null>(null);
  const [showRehearsals, setShowRehearsals] = useState(false);
  const start = useStartRun();

  const slides = pres.data?.slides ?? [];
  useEffect(() => {
    if (fromRun === null || !pres.data) return;
    if (pres.data.slides.some((s) => s.id === fromRun)) {
      setSelectedId(fromRun);
      // Bei langen Präsentationen die Zeile auch zeigen
      requestAnimationFrame(() => document.querySelector(`li[data-slide-id="${fromRun}"]`)?.scrollIntoView({ block: 'center' }));
    }
    setParams(
      (p) => {
        p.delete('folie');
        return p;
      },
      { replace: true },
    );
  }, [fromRun, pres.data, setParams]);
  const plannedOf = (slideId: number) => slidePlannedMinutes(pres.data?.schedule?.[slideId]);
  const skipped = new Set(pres.data?.skipped ?? []);
  // Ausgeblendete Folien zählen nicht zur geplanten Dauer
  const plannedSum = plannedTotal(slides.map((s) => (skipped.has(s.id) ? null : plannedOf(s.id))));
  const selected = slides.find((s) => s.id === selectedId) ?? slides[0] ?? null;
  /** Mehrfachauswahl (Umschalt/⌘-Klick) – liegt über `selectedId` */
  const selection = useSlideSelection(
    slides.map((s) => s.id),
    selected?.id ?? null,
    setSelectedId,
  );
  const sections = pres.data?.sections ?? {};
  const { focus } = session;
  useEffect(() => focus(selected?.id ?? null), [focus, selected?.id]);
  /** Wer außer mir auf welcher Folie ist */
  const othersOn = (slideId: number) => session.editors.filter((e) => e.slideId === slideId).map((e) => shown(e.name));

  // Konflikt beim Verlassen einer Folie: Bescheid geben, beim Öffnen der Folie wählen
  useEffect(
    () =>
      onParkedConflict((k) => {
        const slideId = Number(k.split(':')[1]);
        const n = (queryClient.getQueryData<Presentation>(['presentation', id])?.slides.findIndex((s) => s.id === slideId) ?? -1) + 1;
        toast(`Folie ${n || ''} wurde zugleich von jemand anderem geändert. Öffne sie, um zu entscheiden.`, 'error');
      }),
    [id, queryClient, toast],
  );

  const googleSync = useGoogleSync(id, pres.data, (result) => toast(syncSummary(result)));
  const live = !!pres.data?.liveRun;
  // Automatischer Abgleich beim Öffnen: verknüpft, neue Fassung, Bearbeitungsrecht, keine Durchführung
  const autoSynced = useRef(false);
  useEffect(() => {
    const src = pres.data?.source;
    if (autoSynced.current || !src || !canEdit || live) return;
    autoSynced.current = true;
    if (src.kind === 'google' && src.autoSync && src.changed && !src.error) void googleSync.run(false);
  }, [pres.data?.source, canEdit, live, googleSync]);

  const refresh = () => queryClient.invalidateQueries({ queryKey: key });
  /** ⌘Z/Strg+Z: Löschen, Verschieben, Einfügen rückgängig (useEditorUndo) */
  const undo = useEditorUndo({ presentationId: id, enabled: canEdit, select: setSelectedId });
  const onError = (err: unknown) => toast(errorMessage(err), 'error');

  const addSlide = useMutation({
    mutationFn: ({ type, config, afterId }: { type: SlideType; config?: unknown; afterId: number | null }) =>
      api<{ id: number }>(`/api/presentations/${id}/slides`, { body: { type, afterId, config } }),
    onSuccess: async ({ id: newId }) => {
      setInserting(false);
      undo.recordInsert([newId]);
      await refresh();
      setSelectedId(newId);
    },
    onError,
  });
  /** Mehrere Folien auf einmal (Übungsbausteine) */
  const addBatch = useMutation({
    mutationFn: ({ slides: batch, afterId }: { slides: BatchSlide[]; afterId: number | null }) =>
      api<{ ids: number[] }>(`/api/presentations/${id}/slides/batch`, { body: { afterId, slides: batch } }),
    onSuccess: async ({ ids }) => {
      setInserting(false);
      undo.recordInsert(ids);
      await refresh();
      if (ids[0] !== undefined) setSelectedId(ids[0]);
      toast(`${ids.length} ${ids.length === 1 ? 'Folie' : 'Folien'} eingefügt`);
    },
    onError,
  });
  const removeRehearsals = useMutation({
    mutationFn: () => api(`/api/presentations/${id}/rehearsals`, { method: 'DELETE' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['runs', id] });
      await refresh();
    },
    onError,
  });
  /**
   * `.takepart`-Datei als neue Präsentation übernehmen (Server legt immer eine neue an) und dorthin
   * wechseln. Diese hier ist noch leer – gehört sie dem Konto und hat keine Durchführungen, verschwindet
   * sie, statt als leere „Neue Präsentation“ liegen zu bleiben.
   */
  const takepartInput = useRef<HTMLInputElement>(null);
  /** Startansicht: Dialog „Vorlage auswählen“ */
  const [choosingTemplate, setChoosingTemplate] = useState(false);
  const importTakepart = useMutation({
    mutationFn: async (file: File) => {
      const newId = await importTakepartFile(file);
      if (isOwner && slides.length === 0 && runs.data?.length === 0) {
        await api(`/api/presentations/${id}`, { method: 'DELETE' }).catch(() => undefined);
      }
      return newId;
    },
    onSuccess: (newId) => {
      void queryClient.invalidateQueries({ queryKey: ['presentations'] });
      toast('TakePart-Datei importiert');
      navigate(`/admin/p/${newId}`);
    },
    onError,
  });
  /** Vorlage in die leere Präsentation – Titel übernimmt sie nur, solange er noch der vorgegebene ist */
  const applyTemplate = useMutation({
    mutationFn: async (template: PresentationTemplate) => {
      await api(`/api/presentations/${id}/slides/batch`, { body: { afterId: null, slides: template.slides } });
      if (pres.data?.title === NEW_PRESENTATION_TITLE) {
        await api(`/api/presentations/${id}`, { method: 'PATCH', body: { title: template.name } });
      }
    },
    onSuccess: async () => {
      setChoosingTemplate(false);
      await refresh();
    },
    onError,
  });
  const loadDemo = useMutation({
    mutationFn: () => api(`/api/presentations/${id}/demo-slides`, { body: {} }),
    onSuccess: refresh,
    onError,
  });
  /** Abdeckungen schon importierter Animationen an die Folienbilder anpassen (ohne Neuimport) */
  const [refitDone, setRefitDone] = useState(0);
  const [refitTotal, setRefitTotal] = useState(0);
  const refit = useMutation({
    mutationFn: async () => {
      const todo = slides.filter(needsRefit);
      setRefitTotal(todo.length);
      setRefitDone(0);
      for (const s of todo) {
        const builds = await refitBuilds(s);
        await api(`/api/slides/${s.id}`, { method: 'PATCH', body: { config: { ...s.config, builds } } });
        setRefitDone((n) => n + 1);
      }
      return todo.length;
    },
    onSuccess: async (n) => {
      await refresh();
      toast(`Animationen auf ${n} ${n === 1 ? 'Folie' : 'Folien'} nachgebessert`);
    },
    onError,
  });
  const duplicateSlide = useMutation({
    mutationFn: (slideId: number) => api<{ id: number }>(`/api/slides/${slideId}/duplicate`, { body: {} }),
    onSuccess: async ({ id: newId }) => {
      undo.recordInsert([newId]);
      await refresh();
      setSelectedId(newId);
    },
    onError,
  });
  /** Mehrfachauswahl: mehrere Folien in einem Schritt löschen bzw. duplizieren */
  const duplicateSlides = useMutation({
    mutationFn: (ids: number[]) => api<{ ids: number[] }>(`/api/presentations/${id}/slides/duplicate`, { body: { ids } }),
    onSuccess: async ({ ids }) => {
      await refresh();
      selection.select(ids);
      toast(`${ids.length} Folien dupliziert`);
    },
    onError,
  });
  /** ⌘/Strg+V: Folien aus der Zwischenablage hinter der Auswahl einfügen – auch aus einer anderen Präsentation */
  const pasteSlides = useMutation({
    mutationFn: ({ clip, afterId }: { clip: SlideClip; afterId: number | null }) =>
      track(api<{ ids: number[] }>(`/api/presentations/${id}/slides/paste`, { body: { from: clip.from, ids: clip.ids, afterId } })),
    onSuccess: async ({ ids }) => {
      undo.recordInsert(ids);
      await refresh();
      if (ids.length === 1) setSelectedId(ids[0]!);
      else selection.select(ids);
      toast(ids.length === 1 ? 'Folie eingefügt' : `${ids.length} Folien eingefügt`);
    },
    onError,
  });
  const copySlides = (ids: number[]) => {
    if (ids.length === 0) return;
    writeSlideClip({ from: id, ids });
    toast(ids.length === 1 ? 'Folie kopiert' : `${ids.length} Folien kopiert`);
  };
  const pasteAfter = (clip: SlideClip, afterId: number | null) => {
    if (!pasteSlides.isPending) pasteSlides.mutate({ clip, afterId });
  };
  useSlideClipboardKeys({
    copy: canCopy
      ? () => {
          if (selection.ids.length === 0) return null;
          copySlides(selection.ids);
          return selection.ids;
        }
      : null,
    paste: canEdit ? (clip) => pasteAfter(clip, selection.ids.at(-1) ?? null) : null,
  });
  /** Folien aus- oder einblenden (eine oder die ganze Auswahl) */
  const setSkipped = useMutation({
    mutationFn: ({ ids, skip }: { ids: number[]; skip: boolean }) =>
      api(`/api/presentations/${id}/skipped`, { method: 'PUT', body: { ids, skipped: skip } }),
    onMutate: ({ ids, skip }) => {
      queryClient.setQueryData<Presentation>(key, (p) => {
        if (!p) return p;
        const next = new Set(p.skipped ?? []);
        for (const sid of ids) {
          if (skip) next.add(sid);
          else next.delete(sid);
        }
        return { ...p, skipped: [...next] };
      });
    },
    onSuccess: (_data, { ids, skip }) => {
      const label = ids.length > 1 ? `${ids.length} Folien` : 'Folie';
      // Verknüpfte Bildfolien: der nächste Abgleich übernimmt wieder den Stand der Quelle
      const linked = pres.data?.source && slides.some((s) => ids.includes(s.id) && s.type === 'image');
      toast(
        `${label} ${skip ? 'ausgeblendet, „Weiter“ überspringt sie' : 'eingeblendet'}${linked ? '. Der nächste Abgleich übernimmt wieder den Stand der Quelle.' : ''}`,
      );
    },
    onSettled: refresh,
    onError,
  });
  const toggleSkipped = (ids: number[]) => setSkipped.mutate({ ids, skip: !ids.every((sid) => skipped.has(sid)) });
  const reorder = useMutation({
    mutationFn: ({ ids, sections: changes }: { ids: number[]; sections: SectionChange[] }) =>
      api(`/api/presentations/${id}/order`, { method: 'PUT', body: { ids, sections: changes } }),
    onMutate: ({ ids, sections: changes }) => {
      const before = undo.currentIds();
      queryClient.setQueryData<Presentation>(key, (p) => {
        if (!p) return p;
        const next = { ...p.sections };
        for (const c of changes) {
          if (c.section) next[c.id] = c.section;
          else delete next[c.id];
        }
        return { ...p, slides: ids.map((sid) => p.slides.find((s) => s.id === sid)!), sections: next };
      });
      return { before };
    },
    onSuccess: (_data, { ids }, ctx) => undo.recordOrder(ctx?.before ?? null, ids),
    onSettled: refresh,
    onError: (err) => {
      // Inzwischen hat jemand Folien hinzugefügt oder gelöscht – neu geladen, bitte noch einmal
      if (err instanceof ApiError && err.status === 409)
        toast('Die Folienliste hat sich gerade geändert, bitte noch einmal verschieben', 'error');
      else onError(err);
    },
  });
  const brands = useQuery({
    queryKey: ['brands'],
    queryFn: () => api<(BrandView & { id: number })[]>('/api/brands'),
    enabled: isOwner,
  });
  const updateSettings = useMutation({
    mutationFn: (body: { shareSlides?: boolean; targetMinutes?: number | null; rejoinHint?: RejoinHint; anonymous?: boolean }) =>
      api(`/api/presentations/${id}`, { method: 'PATCH', body }),
    onSuccess: refresh,
    onError,
  });
  const setBrand = useMutation({
    mutationFn: (brandId: number | null) => api(`/api/presentations/${id}`, { method: 'PATCH', body: { brandId } }),
    onSuccess: refresh,
    onError,
  });
  const rename = useMutation({
    mutationFn: (title: string) => api(`/api/presentations/${id}`, { method: 'PATCH', body: { title } }),
    onError,
  });

  if (pres.isLoading) return <FullScreenSpinner />;
  if (!pres.data && offline) return <OfflinePresentation id={id} />;
  if (!pres.data) return <main className="page">Präsentation nicht gefunden.</main>;

  /** Sofort löschen, „Rückgängig“ im Hinweis; nur bei Ergebnissen echter Durchführungen fragt der Server zurück */
  const askRemove = (slideId: number) => {
    // Danach die Nachbarfolie auswählen statt zurück an den Anfang zu springen
    const i = slides.findIndex((s) => s.id === slideId);
    const neighbour = slideId === selected?.id ? (slides[i + 1] ?? slides[i - 1]) : undefined;
    // Die Folie verschwindet sofort; kommt sie zurück (Rückfrage, Fehler), ist sie wieder ausgewählt
    void undo.remove(slideId, {
      onHidden: () => neighbour && setSelectedId(neighbour.id),
      onShown: () => neighbour && setSelectedId(slideId),
    });
  };
  /** Löschen aus Liste, Menü oder Übersicht: eine oder mehrere Folien, „Rückgängig“ im Hinweis */
  const askRemoveMany = (ids: number[]) => {
    if (ids.length === 1) return askRemove(ids[0]!);
    // Danach die nächste verbleibende Folie auswählen
    const last = Math.max(...ids.map((sid) => slides.findIndex((s) => s.id === sid)));
    const neighbour = slides.slice(last + 1).find((s) => !ids.includes(s.id)) ?? [...slides].reverse().find((s) => !ids.includes(s.id));
    const before = selected?.id;
    void undo.removeMany(ids, {
      onHidden: () => neighbour && setSelectedId(neighbour.id),
      onShown: () => neighbour && before !== undefined && setSelectedId(before),
    });
  };
  const duplicateMany = (ids: number[]) => (ids.length === 1 ? duplicateSlide.mutate(ids[0]!) : duplicateSlides.mutate(ids));

  const openInsert = (afterId: number | null) => {
    setInsertAfter(afterId);
    setInserting(true);
  };
  const openImport = (afterId: number | null, files?: File[]) => {
    setInsertAfter(afterId);
    setDroppedFiles(files);
    setImporting(true);
  };
  const below = menuBelow;
  /** Zwischenablage beim Öffnen des Kontextmenüs (kann aus einem anderen Tab stammen) */
  const menuClip = menu ? readSlideClip() : null;

  /** PDF/PPTX aus dem Dateimanager in den Editor ziehen → Import hinter der ausgewählten Folie */
  const hasFiles = (e: ReactDragEvent) => canEdit && e.dataTransfer.types.includes('Files');
  const fileDrop = {
    onDragOver: (e: ReactDragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setFileOver(true);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileOver(false);
    },
    onDrop: (e: ReactDragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setFileOver(false);
      const files = [...e.dataTransfer.files].filter((f) => isPdf(f) || isPptx(f));
      if (files.length === 0) return toast('Hier lassen sich PDF- und PowerPoint-Dateien ablegen', 'error');
      openImport(selected?.id ?? null, files);
    },
  };

  return (
    <main className="editor">
      <div className="editor-head">
        <Link to="/admin" className="icon-btn" aria-label="Zurück">
          <ArrowLeft />
        </Link>
        <input
          // Neuer Titel von jemand anderem: Feld neu aufbauen
          key={pres.data.title}
          className="title-input"
          defaultValue={pres.data.title}
          maxLength={200}
          aria-label="Titel"
          readOnly={!canEdit}
          onBlur={(e) => {
            const t = e.target.value.trim();
            if (t && t !== pres.data!.title) rename.mutate(t);
          }}
        />
        {canHost && slides.length > 0 && <SavedStatus presentationId={id} updatedAt={pres.data.updatedAt} />}
        {plannedSum > 0 && (
          <span className="small muted tabular" title="Summe der geplanten Minuten aller Folien">
            geplant: {plannedSum}
            {pres.data.targetMinutes !== null && ` von ${pres.data.targetMinutes}`} Min.
          </span>
        )}
        <EditorsBar editors={session.editors.map((e) => shown(e.name))} />
        {/* Bewusst zurückhaltend: Symbole statt Knöpfe */}
        <button className="icon-btn" onClick={() => setShowVersions(true)} aria-label="Versionsverlauf" title="Versionsverlauf">
          <History />
        </button>
        <button
          className="icon-btn"
          onClick={() => setShowSettings(true)}
          aria-label="Einstellungen der Präsentation"
          title="Einstellungen: Branding, Folien bei den Teilnehmenden, Dauer"
        >
          <Settings />
        </button>
        {isOwner && (
          <button title="Mit anderen Konten gemeinsam bearbeiten oder moderieren" className="btn" onClick={() => setSharing(true)}>
            <Users /> Zusammenarbeiten
          </button>
        )}
        {canHost && (
          <RehearsalButton
            presentationId={id}
            running={pres.data.rehearsalRun}
            disabled={slides.length === 0 || start.isPending}
            empty={slides.length === 0}
            busy={start.isPending && typeof start.variables === 'object' && start.variables.rehearsal}
            onStart={(arg) => start.mutate({ ...arg, slideId: selectedId ?? undefined })}
            label
          />
        )}
        {!canHost ? null : pres.data.liveRun ? (
          <Link className="btn btn-primary" to={`/admin/live/${pres.data.liveRun.id}`}>
            <span className="dot dot-live dot-ink" /> Live · {formatCode(pres.data.liveRun.code)}
          </Link>
        ) : (
          <button
            className="btn btn-primary"
            title={
              slides.length === 0
                ? 'Erst eine Folie hinzufügen'
                : selectedId !== null && selected
                  ? `Ab Folie ${slides.indexOf(selected) + 1} starten`
                  : undefined
            }
            onClick={() => start.mutate({ presentationId: id, rehearsal: false, slideId: selectedId ?? undefined })}
            disabled={slides.length === 0 || start.isPending}
          >
            <BusyIcon busy={start.isPending && typeof start.variables === 'object' && !start.variables.rehearsal}>
              <Play />
            </BusyIcon>{' '}
            {start.isPending && typeof start.variables === 'object' && !start.variables.rehearsal ? 'Starte …' : 'Live starten'}
          </button>
        )}
      </div>
      {pres.data.ownerName && (
        <p className="small muted shared-note">
          Geteilt von <strong>{pres.data.ownerName}</strong> · deine Rolle: {ROLE_LABELS[role]}
        </p>
      )}
      <AddinBanner
        device={addinDevice}
        progress={session.addin}
        onEnd={() => {
          setAddinDevice(null);
          session.clearAddin();
        }}
      />
      {googleSync.progress && (
        <div className="card card-pad google-banner">
          <SyncProgressBar progress={googleSync.progress} />
        </div>
      )}
      {!googleSync.progress &&
        pres.data.source?.kind === 'google' &&
        pres.data.source.changed &&
        pres.data.source.syncedHash &&
        canEdit && (
          <div className="card card-pad google-banner row-between">
            <span className="small">Bei Google Slides gibt es eine neue Fassung dieser Präsentation.</span>
            <button
              className="btn btn-small"
              onClick={() => void googleSync.run()}
              disabled={live}
              title={live ? 'Geht erst nach der laufenden Durchführung' : undefined}
            >
              <RefreshCw /> Jetzt abgleichen
            </button>
          </div>
        )}
      {googleSync.error && !showGoogle && (
        <div className="error-box google-banner">
          Abgleich mit Google Slides: {googleSync.error}{' '}
          <button className="btn btn-small btn-ghost" onClick={googleSync.clearError}>
            Schließen
          </button>
        </div>
      )}

      {showSettings && (
        <PresentationSettingsDialog
          settings={pres.data}
          isOwner={isOwner}
          canEdit={canEdit}
          brands={brands.data}
          plannedSum={plannedSum}
          onBrand={(brandId) => setBrand.mutate(brandId)}
          onChange={(body) => updateSettings.mutate(body)}
          onClose={() => setShowSettings(false)}
        />
      )}

      <div className="editor-grid">
        {slides.length > 0 && (
          <SlideList
            presentationId={id}
            slides={slides}
            sections={sections}
            skipped={skipped}
            onToggleSkipped={toggleSkipped}
            plannedOf={plannedOf}
            selectedId={selected?.id ?? null}
            selection={selection}
            onSelect={setSelectedId}
            canEdit={canEdit}
            othersOn={othersOn}
            editingSection={editingSection}
            onEditingSection={setEditingSection}
            onMenu={setMenu}
            onReorder={(ids, changes) => reorder.mutate({ ids, sections: changes })}
            onRemove={askRemoveMany}
            onDuplicate={duplicateMany}
            asideProps={{ className: fileOver ? 'is-file-over' : '', ...fileDrop }}
          >
            {canEdit && (
              <div className="slide-list-actions">
                <button className="btn btn-block" onClick={() => openInsert(selected?.id ?? null)}>
                  <Plus /> Folie hinzufügen
                </button>
                <button
                  title="Folien aus PDF, Google Slides oder PowerPoint übernehmen"
                  className="btn btn-block"
                  aria-haspopup="menu"
                  aria-expanded={!!importMenu}
                  onClick={(e) => setImportMenu(below(e.currentTarget))}
                >
                  <FileDown /> Importieren <ChevronDown size={16} />
                </button>
                {slides.some(needsRefit) && (
                  <button
                    className="btn btn-block"
                    onClick={() => refit.mutate()}
                    disabled={refit.isPending}
                    title="Abdeckungen älterer Importe an die Folienbilder anpassen, damit vor dem Aufdecken nichts durchscheint"
                  >
                    <BusyIcon busy={refit.isPending}>
                      <Layers />
                    </BusyIcon>{' '}
                    {refit.isPending ? `Bessere nach … ${refitDone} von ${refitTotal}` : 'Animationen nachbessern'}
                  </button>
                )}
              </div>
            )}
            {fileOver && <div className="file-over-hint">PDF hier ablegen, um sie zu importieren</div>}
          </SlideList>
        )}

        {selection.multi ? (
          <SelectionPanel
            slides={slides.filter((s) => selection.has(s.id))}
            numberOf={(sid) => slides.findIndex((s) => s.id === sid) + 1}
            plannedOf={plannedOf}
            canEdit={canEdit}
            modKey={modKey}
            onDuplicate={() => duplicateMany(selection.ids)}
            duplicating={duplicateSlides.isPending}
            onRemove={() => askRemoveMany(selection.ids)}
            onSaveBlock={() => setSavingBlock(selection.ids)}
            onStartSection={sections[selection.ids[0]!] ? null : () => setEditingSection(selection.ids[0]!)}
            allSkipped={selection.ids.every((sid) => skipped.has(sid))}
            onToggleSkipped={() => toggleSkipped(selection.ids)}
            onClear={selection.clear}
          />
        ) : selected ? (
          <SlideEditor
            key={selected.id}
            slide={selected}
            presentation={pres.data}
            index={slides.indexOf(selected)}
            readOnly={!canEdit}
            lastEditor={session.lastEditor[selected.id] ?? null}
            others={othersOn(selected.id)}
            me={me}
          />
        ) : (
          <div className={`editor-empty card card-pad stack ${fileOver ? 'is-file-over' : ''}`} {...fileDrop}>
            <h2>Wie möchtest du anfangen?</h2>
            {canEdit ? (
              <>
                {canHost && <p className="muted">Sobald es eine Folie gibt, kannst du live starten oder einen Probelauf machen.</p>}
                <div className="start-options">
                  <button className="start-option" onClick={() => openInsert(null)}>
                    <Plus />
                    <strong>Folie hinzufügen</strong>
                    <span className="small muted">Abstimmung, Quiz, Q&amp;A, Kartenwand … oder ein fertiger Übungsbaustein</span>
                  </button>
                  <button className="start-option" onClick={() => setChoosingTemplate(true)}>
                    <LayoutTemplate />
                    <strong>Vorlage auswählen</strong>
                    <span className="small muted">Fertiger Ablauf für Workshop, Retro, Schulung … mit Notizen und Zeitplan</span>
                  </button>
                  <button className="start-option" onClick={() => openImport(null)}>
                    <FileDown />
                    <strong>PDF importieren</strong>
                    <span className="small muted">Vorhandene Folien übernehmen oder die PDF einfach hierher ziehen</span>
                  </button>
                  <button className="start-option" onClick={() => setShowGoogle(true)}>
                    <Link2 />
                    <strong>Google Slides</strong>
                    <span className="small muted">Per Freigabelink verknüpfen, Änderungen kommen automatisch nach</span>
                  </button>
                  <button className="start-option" onClick={() => setShowPowerPoint(true)}>
                    <PptIcon />
                    <strong>PowerPoint</strong>
                    <span className="small muted">Per Add-in schicken oder PowerPoint-Datei und das daraus exportierte PDF wählen</span>
                  </button>
                  <button className="start-option" onClick={() => loadDemo.mutate()} disabled={loadDemo.isPending}>
                    <BusyIcon busy={loadDemo.isPending}>
                      <Sparkles />
                    </BusyIcon>
                    <strong>{loadDemo.isPending ? 'Lade Demo …' : 'Demo ansehen'}</strong>
                    <span className="small muted">Beispielfolien mit allen Funktionen zum Ausprobieren</span>
                  </button>
                </div>
                <button
                  className="btn btn-ghost btn-small start-takepart"
                  onClick={() => takepartInput.current?.click()}
                  disabled={importTakepart.isPending}
                >
                  <BusyIcon busy={importTakepart.isPending}>
                    <FileArchive />
                  </BusyIcon>{' '}
                  {importTakepart.isPending ? 'Importiere …' : 'TakePart-Datei importieren'}
                </button>
                <input
                  ref={takepartInput}
                  type="file"
                  accept={TAKEPART_ACCEPT}
                  hidden
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) importTakepart.mutate(file);
                  }}
                />
              </>
            ) : (
              <p className="muted">Noch keine Folien.</p>
            )}
          </div>
        )}
      </div>

      {runs.data && runs.data.length > 0 && (
        <section className="card card-pad stack runs-section">
          <div className="row-between">
            <h2 className="row">
              <Archive size={20} /> Durchführungen
            </h2>
            {runs.data.filter((r) => r.endedAt).length >= 2 && (
              <Link className="btn btn-small" to={`/admin/p/${id}/vergleich`}>
                Durchführungen vergleichen
              </Link>
            )}
          </div>
          <ul className="run-list">
            {runs.data
              .filter((r) => !r.rehearsal)
              .map((r) => (
                <li key={r.id}>
                  <span className="grow">
                    <strong>{new Date(r.startedAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}</strong>
                    <span className="small faint"> · {attendees(r.participants)}</span>
                  </span>
                  {r.endedAt ? (
                    <>
                      <button
                        className="btn btn-small"
                        title="Fotoprotokoll dieser Durchführung teilen"
                        onClick={() => setSharingRun(r.id)}
                      >
                        <Share2 /> Teilen
                      </button>
                      <Link className="btn btn-small" to={`/admin/runs/${r.id}`}>
                        Ergebnisse
                      </Link>
                    </>
                  ) : (
                    <Link className="btn btn-small" to={`/admin/live/${r.id}`}>
                      <Radio /> Zum Steuerpult
                    </Link>
                  )}
                </li>
              ))}
          </ul>
          <RehearsalList
            runs={runs.data.filter((r) => r.rehearsal)}
            open={showRehearsals}
            onToggle={() => setShowRehearsals((v) => !v)}
            onRemoveAll={async () => {
              const ok = await confirm({
                title: 'Alle Probeläufe löschen?',
                text: 'Auch ein gerade laufender Probelauf wird beendet und gelöscht.',
                confirmLabel: 'Löschen',
                danger: true,
              });
              if (ok) removeRehearsals.mutate();
            }}
            removing={removeRehearsals.isPending}
          />
        </section>
      )}
      {menu && (
        <SlideMenu
          x={menu.x}
          y={menu.y}
          above={menu.above}
          onClose={() => setMenu(null)}
          items={[
            { label: 'Danach einfügen', icon: <Plus />, run: () => openInsert(menu.slideId) },
            { label: 'PDF danach importieren', icon: <FileDown />, run: () => openImport(menu.slideId) },
            {
              label: menu.ids.length > 1 ? `${menu.ids.length} Folien duplizieren` : 'Duplizieren',
              icon: <Copy />,
              hint: `${modKey}+D`,
              run: () => duplicateMany(menu.ids),
            },
            {
              label: menu.ids.length > 1 ? `${menu.ids.length} Folien kopieren` : 'Kopieren',
              icon: <ClipboardCopy />,
              hint: `${modKey}+C`,
              run: () => copySlides(menu.ids),
            },
            ...(menuClip
              ? [
                  {
                    label: menuClip.ids.length > 1 ? `${menuClip.ids.length} Folien danach einfügen` : 'Kopie danach einfügen',
                    icon: <ClipboardPaste />,
                    hint: `${modKey}+V`,
                    run: () => pasteAfter(menuClip, menu.slideId),
                  },
                ]
              : []),
            ...(menu.moveUp ? [{ label: 'Nach oben', icon: <ArrowUp />, hint: 'Alt+↑', run: menu.moveUp }] : []),
            ...(menu.moveDown ? [{ label: 'Nach unten', icon: <ArrowDown />, hint: 'Alt+↓', run: menu.moveDown }] : []),
            {
              label: menu.sectionTitle ? 'Abschnitt umbenennen' : 'Abschnitt hier beginnen',
              icon: <Heading />,
              run: () => setEditingSection(menu.slideId),
            },
            menu.ids.every((sid) => skipped.has(sid))
              ? { label: 'Einblenden', icon: <Eye />, hint: 'H', run: () => toggleSkipped(menu.ids) }
              : { label: 'Ausblenden', icon: <EyeOff />, hint: 'H', run: () => toggleSkipped(menu.ids) },
            { label: 'Als Baustein speichern', icon: <Blocks />, run: () => setSavingBlock(menu.ids) },
            {
              label: menu.ids.length > 1 ? `${menu.ids.length} Folien löschen` : 'Löschen',
              icon: <Trash2 />,
              hint: 'Entf',
              danger: true,
              run: () => askRemoveMany(menu.ids),
            },
          ]}
        />
      )}
      {importMenu && (
        <SlideMenu
          x={importMenu.x}
          y={importMenu.y}
          above={importMenu.above}
          onClose={() => setImportMenu(null)}
          items={[
            { label: 'PDF importieren', icon: <FileDown />, run: () => openImport(selected?.id ?? null) },
            {
              label: pres.data.source?.kind === 'google' ? 'Google Slides' : 'Google Slides verknüpfen',
              icon: <Link2 />,
              run: () => setShowGoogle(true),
            },
            { label: 'Google-Slides-Seitenleiste einrichten', icon: <Plug />, run: () => setShowAddin('google') },
            {
              label: pres.data.source?.kind === 'file' ? 'PowerPoint-Datei abgleichen' : 'PowerPoint importieren',
              icon: <PptIcon />,
              run: () => setShowPowerPoint(true),
            },
            { label: 'PowerPoint-Add-in verbinden', icon: <Plug />, run: () => setShowAddin('powerpoint') },
            ...(slides.some((s) => s.type === 'image')
              ? [{ label: 'Folienbilder aktualisieren', icon: <RefreshCw />, run: () => setReplacing(true) }]
              : []),
          ]}
        />
      )}
      {inserting && (
        <InsertDialog
          title={insertAfter === null ? 'Folie hinzufügen' : `Nach Folie ${slides.findIndex((s) => s.id === insertAfter) + 1} einfügen`}
          busy={addSlide.isPending || addBatch.isPending}
          onClose={() => setInserting(false)}
        >
          <InsertPicker
            slides={slides}
            disabled={addSlide.isPending || addBatch.isPending}
            onInsert={(batch) => addBatch.mutate({ slides: batch, afterId: insertAfter })}
            typePicker={
              <TypePicker
                disabled={addSlide.isPending || addBatch.isPending}
                slides={slides}
                onInsert={(batch) => addBatch.mutate({ slides: batch, afterId: insertAfter })}
                board={lastBoard(slides, slides.find((s) => s.id === insertAfter) ?? null)}
                onPick={(type, config) => addSlide.mutate({ type, config, afterId: insertAfter })}
              />
            }
          />
        </InsertDialog>
      )}
      {savingBlock !== null && (
        <SaveBlockDialog
          slides={slides}
          notes={pres.data.notes}
          schedule={pres.data.schedule}
          startId={savingBlock[0]!}
          ids={savingBlock.length > 1 ? savingBlock : undefined}
          onClose={() => setSavingBlock(null)}
        />
      )}
      {sharing && <ShareDialog presentationId={id} onClose={() => setSharing(false)} />}
      {sharingRun !== null && <RunShareDialog presentationId={id} runId={sharingRun} onClose={() => setSharingRun(null)} />}
      {showVersions && (
        <VersionsDialog
          presentationId={id}
          canEdit={canEdit}
          live={!!pres.data.liveRun || !!pres.data.rehearsalRun}
          onClose={() => setShowVersions(false)}
          onRestored={async (message) => {
            toast(message);
            await refresh();
          }}
        />
      )}
      {choosingTemplate && (
        <TemplateDialog
          onClose={() => setChoosingTemplate(false)}
          onApply={(template) => applyTemplate.mutate(template)}
          busy={applyTemplate.isPending}
        />
      )}
      {showGoogle && (
        <GoogleSourceDialog
          presentationId={id}
          source={pres.data.source}
          sync={googleSync}
          live={live}
          onClose={() => setShowGoogle(false)}
        />
      )}
      {showAddin && (
        <AddinWizard
          presentationId={id}
          target={showAddin}
          googleLinked={pres.data.source?.kind === 'google'}
          onClose={() => setShowAddin(null)}
          onConnected={(device) => {
            const target = showAddin;
            setShowAddin(null);
            // Die Google-Seitenleiste meldet keinen Fortschritt – nur Bescheid geben
            if (target === 'google') toast('Google Slides ist verbunden');
            else setAddinDevice(device);
          }}
        />
      )}
      {showPowerPoint && (
        <PowerPointSourceDialog
          presentationId={id}
          source={pres.data.source}
          live={live}
          onClose={() => setShowPowerPoint(false)}
          onConnectAddin={() => {
            setShowPowerPoint(false);
            setShowAddin('powerpoint');
          }}
          onDone={(result) => {
            setShowPowerPoint(false);
            toast(syncSummary(result, 'file'));
          }}
        />
      )}
      {replacing && (
        <ReplaceImagesDialog
          presentationId={id}
          imageSlides={slides.flatMap((s) => (s.type === 'image' ? [{ id: s.id, title: s.config.title, skipped: skipped.has(s.id) }] : []))}
          onClose={() => setReplacing(false)}
          onDone={async (count) => {
            setReplacing(false);
            toast(`${counted(count, 'Folienbild', 'Folienbilder')} aktualisiert`);
            await refresh();
          }}
        />
      )}
      {importing && (
        <ImportDialog
          presentationId={id}
          afterId={insertAfter}
          initialFiles={droppedFiles}
          onClose={() => setImporting(false)}
          onDone={async (count, note) => {
            setImporting(false);
            const text = `${count} ${count === 1 ? 'Folie' : 'Folien'} importiert`;
            toast(note ? `${text}. ${note}` : text, note?.includes('prüfen') ? 'error' : 'info');
            await refresh();
          }}
        />
      )}
    </main>
  );
}

/** Anzeige der Befehlstaste in Tastenhinweisen */
const modKey = typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform) ? '⌘' : 'Strg';

/** Rahmen des Einfügen-Dialogs; Escape führt darin erst zurück (`TypePicker`), dann hinaus */
function InsertDialog({ title, busy, onClose, children }: { title: string; busy: boolean; onClose: () => void; children: ReactNode }) {
  const dialog = useDialog(busy ? null : onClose);
  return (
    <div ref={dialog} className="dialog-backdrop" role="dialog" aria-modal="true" aria-labelledby="insert-title" onClick={onClose}>
      <div className="dialog card card-pad stack" onClick={(e) => e.stopPropagation()}>
        <div className="row-between">
          <h2 id="insert-title">{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Schließen">
            <X />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Wer außer mir gerade in diesem Editor ist */
function EditorsBar({ editors }: { editors: string[] }) {
  const unique = [...new Set(editors)];
  if (unique.length === 0) return null;
  return (
    <span
      className="editors-bar"
      role="group"
      tabIndex={0}
      data-tip="tap"
      title={`Gerade im Editor: ${unique.join(', ')}`}
      aria-label={`Gerade im Editor: ${unique.join(', ')}`}
    >
      {unique.slice(0, 5).map((n) => (
        <span key={n} className="editor-chip">
          {initials(n)}
        </span>
      ))}
      {unique.length > 5 && <span className="small muted">+{unique.length - 5}</span>}
    </span>
  );
}

/** Name der Kartenwand, mit der ein neuer Schritt weiterarbeitet: die letzte vor der Auswahl. */
function lastBoard(slides: Slide[], selected: Slide | null): string {
  const upTo = selected ? slides.slice(0, slides.indexOf(selected) + 1) : slides;
  const found = [...upTo].reverse().find((s) => s.type === 'board') ?? slides.find((s) => s.type === 'board');
  return found?.type === 'board' ? found.config.board : 'Karten';
}

/** Antwort des Servers auf das Speichern einer Folie (auch der aktuelle Stand bei einem Konflikt) */
interface SlideState {
  config: Slide['config'];
  notes: string;
  schedule: SlideSchedule;
  rev: number;
}

const conflictState = (data: unknown) => (data as { current?: SlideState } | null)?.current;

/** Speichert ein Feld der Folie auf Basis des zuletzt bekannten Stands und trägt das Ergebnis in den Cache ein */
function useSlideSaver(presentationId: number, slideId: number) {
  const queryClient = useQueryClient();
  return async (body: Record<string, unknown>) => {
    const state = await api<SlideState>(`/api/slides/${slideId}`, { method: 'PATCH', body });
    queryClient.setQueryData<Presentation>(
      ['presentation', presentationId],
      (p) =>
        p && {
          ...p,
          slides: p.slides.map((s) => (s.id === slideId ? ({ ...s, config: state.config } as Slide) : s)),
          notes: { ...p.notes, [slideId]: state.notes },
          schedule: { ...p.schedule, [slideId]: state.schedule },
          revs: { ...p.revs, [slideId]: state.rev },
        },
    );
    return state;
  };
}

/** Hinweis, wenn eigene und fremde Änderungen an derselben Stelle kollidieren */
function ConflictBar({
  who,
  me,
  what,
  onResolve,
}: {
  who: string | null;
  /** Eigener Benutzername – dasselbe Konto in einem anderen Fenster */
  me: string | null;
  what: string;
  onResolve: (c: 'mine' | 'theirs') => void;
}) {
  const self = !!who && who === me;
  return (
    <div className="conflict-bar" role="alert">
      <p className="small">
        {self ? (
          <>Du hast {what} gerade in einem anderen Fenster geändert. Welche Fassung soll gelten?</>
        ) : (
          <>
            {who ? <strong>{who}</strong> : 'Jemand anderes'} hat {what} gerade auch geändert. Welche Fassung soll gelten?
          </>
        )}
      </p>
      <div className="actions">
        <button type="button" className="btn btn-small" onClick={() => onResolve('theirs')}>
          {self ? 'Andere Fassung übernehmen' : who ? `Fassung von ${who} übernehmen` : 'Andere Fassung übernehmen'}
        </button>
        <button type="button" className="btn btn-small" onClick={() => onResolve('mine')}>
          Meine behalten
        </button>
      </div>
    </div>
  );
}

/** Formular + Vorschau einer Folie. Änderungen werden nach kurzer Pause gespeichert. */
function SlideEditor({
  slide,
  presentation,
  index,
  readOnly,
  lastEditor,
  others,
  me,
}: {
  slide: Slide;
  presentation: Presentation;
  index: number;
  readOnly: boolean;
  /** Wer diese Folie zuletzt geändert hat (von anderen) */
  lastEditor: string | null;
  /** Wer außer mir gerade auf dieser Folie ist */
  others: string[];
  me: string | null;
}) {
  const queryClient = useQueryClient();
  const saveSlide = useSlideSaver(presentation.id, slide.id);
  const field = useSyncedField<Slide['config']>({
    key: `config:${slide.id}`,
    server: slide.config,
    send: async (config, baseConfig) => (await saveSlide({ config, baseConfig })).config,
    fromConflict: (data) => conflictState(data)?.config,
  });
  const draft = field.value;

  const previewSlide = { ...slide, config: draft } as Slide;
  const steps = buildSteps(previewSlide);
  // Vorschau eines Aufbau-Schritts; ohne Auswahl der Endzustand
  const [step, setStep] = useState<{ slideId: number; value: number } | null>(null);
  const previewStep = step?.slideId === slide.id ? Math.min(step.value, steps) : steps;
  const preview = staticPreview(previewSlide, {
    title: presentation.title,
    brand: presentation.brand,
    index,
    count: presentation.slides.length,
    buildStep: previewStep,
  });

  return (
    <>
      <section className="card card-pad slide-form">
        <div className="row-between">
          <h2 className="row">
            <SlideIcon type={slide.type} size={20} /> {SLIDE_TYPE_LABELS[slide.type]}
          </h2>
          <span className="small faint" aria-live="polite">
            {readOnly
              ? 'Nur ansehen'
              : field.status === 'pending'
                ? 'Speichert …'
                : field.status === 'saved'
                  ? 'Gespeichert'
                  : others.length > 0
                    ? `Auch hier: ${others.join(', ')}`
                    : ''}
          </span>
        </div>
        {field.status === 'conflict' && <ConflictBar who={lastEditor} me={me} what="diese Folie" onResolve={field.resolve} />}
        <form className="stack" onSubmit={(e) => e.preventDefault()}>
          <fieldset className="plain-fieldset stack" disabled={readOnly}>
            <SlideForm
              presentationId={presentation.id}
              slide={slide}
              value={draft}
              onChange={field.set}
              boards={[...new Set(presentation.slides.flatMap((s) => (s.type === 'board' ? [s.config.board] : [])))]}
              scheduleSummary={scheduleSummary(
                slide.type === 'tasks'
                  ? taskSchedule(draft as SlideConfigs['tasks'], presentation.schedule?.[slide.id])
                  : presentation.schedule?.[slide.id],
                slide.type === 'tasks' ? ['Unteraufgabe', 'Unteraufgaben'] : undefined,
              )}
              schedule={
                <ScheduleFields
                  key={`schedule-${slide.id}`}
                  slideId={slide.id}
                  initial={
                    slide.type === 'tasks'
                      ? taskSchedule(draft as SlideConfigs['tasks'], presentation.schedule?.[slide.id])
                      : (presentation.schedule?.[slide.id] ?? EMPTY_SCHEDULE)
                  }
                  fromSteps={slide.type === 'tasks'}
                  readOnly={readOnly}
                  onSaved={(schedule) =>
                    queryClient.setQueryData<Presentation>(
                      ['presentation', presentation.id],
                      (p) => p && { ...p, schedule: { ...p.schedule, [slide.id]: schedule } },
                    )
                  }
                />
              }
            />
          </fieldset>
        </form>
        {field.error && <div className="error-box">{field.error}</div>}
        <NotesField
          key={slide.id}
          slideId={slide.id}
          presentationId={presentation.id}
          server={presentation.notes[slide.id] ?? ''}
          readOnly={readOnly}
          lastEditor={lastEditor}
          me={me}
        />
      </section>
      <section className="preview-col">
        <div className="preview-frame">
          <InlineEditProvider slide={previewSlide} onChange={readOnly ? null : field.set}>
            <Stage view={preview} />
          </InlineEditProvider>
        </div>
        <div className="row preview-caption">
          {steps > 0 && (
            <span className="build-stepper small">
              <button
                className="icon-btn"
                onClick={() => setStep({ slideId: slide.id, value: Math.max(0, previewStep - 1) })}
                disabled={previewStep <= 0}
                aria-label="Vorheriger Animationsschritt"
              >
                <ChevronLeft size={16} />
              </button>
              <span className="tabular muted">
                {previewStep === 0 ? 'Start' : `Klick ${previewStep}`} / {steps}
              </span>
              <button
                className="icon-btn"
                onClick={() => setStep({ slideId: slide.id, value: Math.min(steps, previewStep + 1) })}
                disabled={previewStep >= steps}
                aria-label="Nächster Animationsschritt"
              >
                <ChevronRight size={16} />
              </button>
            </span>
          )}
        </div>
      </section>
    </>
  );
}

/** Sprechernotizen einer Folie – erscheinen nur in der Referentenansicht. */
function NotesField({
  slideId,
  presentationId,
  server,
  readOnly,
  lastEditor,
  me,
}: {
  slideId: number;
  presentationId: number;
  server: string;
  readOnly: boolean;
  lastEditor: string | null;
  me: string | null;
}) {
  const saveSlide = useSlideSaver(presentationId, slideId);
  const field = useSyncedField<string>({
    key: `notes:${slideId}`,
    server,
    delay: 700,
    send: async (notes, baseNotes) => (await saveSlide({ notes, baseNotes })).notes,
    fromConflict: (data) => conflictState(data)?.notes,
  });

  return (
    <label className="field">
      <span className="row-between">
        Sprechernotizen
        <span className="faint" style={{ fontWeight: 500 }}>
          {field.status === 'pending'
            ? 'Speichert …'
            : field.status === 'saved'
              ? 'Gespeichert'
              : field.status === 'error'
                ? 'Nicht gespeichert'
                : 'nur im Steuerpult'}
        </span>
      </span>
      {field.status === 'conflict' && <ConflictBar who={lastEditor} me={me} what="die Notizen" onResolve={field.resolve} />}
      <textarea
        className="textarea notes-input"
        rows={3}
        maxLength={20000}
        value={field.value}
        readOnly={readOnly}
        placeholder="Was du zu dieser Folie sagen möchtest …"
        onChange={(e) => field.set(e.target.value)}
      />
    </label>
  );
}

/** Ohne Lebenszeichen vom Add-in (Seitenbereich geschlossen, PowerPoint beendet) endet die Anzeige */
const ADDIN_QUIET_MS = 120_000;

/**
 * PowerPoint schickt die Präsentation (Add-in): Fortschritt aus den flüchtigen Meldungen über den
 * Editor-WebSocket – direkt nach dem Verbinden schon vor der ersten Meldung sichtbar.
 */
function AddinBanner({ device, progress, onEnd }: { device: string | null; progress: AddinProgress | null; onEnd: () => void }) {
  const toast = useToast();
  useEffect(() => {
    if (progress?.step === 'done') {
      toast(progress.message ?? 'Folien aus PowerPoint übernommen');
      onEnd();
    }
  }, [progress]);
  useEffect(() => {
    if (!device && (!progress || progress.step === 'error')) return;
    const timer = window.setTimeout(onEnd, ADDIN_QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [device, progress]);

  if (progress?.step === 'error') {
    return (
      <div className="error-box google-banner">
        PowerPoint konnte die Folien nicht schicken: {progress.message}{' '}
        <button className="btn btn-small btn-ghost" onClick={onEnd}>
          Schließen
        </button>
      </div>
    );
  }
  if (!device && (!progress || progress.step === 'done')) return null;
  const name = device ?? 'PowerPoint';
  const count = (p: AddinProgress) => `${Math.min((p.done ?? 0) + 1, p.total ?? 0)} von ${p.total}`;
  const text =
    progress?.step === 'pages' && progress.total
      ? `Folie ${count(progress)} kommt an …`
      : progress?.step === 'saving'
        ? 'Fast fertig …'
        : progress?.step === 'prepare' && progress.total
          ? `${name} bereitet Folie ${count(progress)} vor …`
          : `${name} schickt die Präsentation zu TakePart …`;
  // Vorbereiten (Folienbilder rendern) = erste Hälfte, Ankommen = zweite Hälfte
  const share =
    progress?.step === 'pages' && progress.total
      ? 0.5 + (0.5 * (progress.done ?? 0)) / progress.total
      : progress?.step === 'prepare' && progress.total
        ? (0.5 * (progress.done ?? 0)) / progress.total
        : progress?.step === 'saving'
          ? 1
          : null;
  return (
    <div className="card card-pad google-banner stack-s" aria-live="polite">
      <span className="small">{text}</span>
      <div className={share === null ? 'progress is-indeterminate' : 'progress'}>
        <div style={share === null ? undefined : { width: `${Math.max(share, 0.04) * 100}%` }} />
      </div>
    </div>
  );
}
