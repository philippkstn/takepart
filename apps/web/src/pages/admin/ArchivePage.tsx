import {
  isInteractive,
  type BoardConfig,
  type BoardSummary,
  type PublicSlide,
  type SlideResults,
  type SlideType,
  type TaskSummary,
} from '@slides/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, CalendarPlus, ChevronUp, FileText, MoreHorizontal, Radio, Trash2, Upload } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ActionMenu, menuBelowRight } from '../../components/admin/ActionMenu.tsx';
import { downloadFile } from '../../components/admin/DownloadButton.tsx';
import { BoardProtocol } from '../../components/board/BoardProtocol.tsx';
import { ProtocolShare, useFollowup, type ProtocolShareState } from '../../components/protocol/ProtocolShare.tsx';
import { RunNoteEditor } from '../../components/protocol/RunNoteEditor.tsx';
import { RunTimes } from '../../components/protocol/RunTimes.tsx';
import { TaskProtocol } from '../../components/protocol/TaskProtocol.tsx';
import { SlideResultsView } from '../../components/Results.tsx';
import { SlideIcon } from '../../components/slideIcons.tsx';
import { BusyIcon, FullScreenSpinner, useToast } from '../../components/ui.tsx';
import { api, errorMessage } from '../../lib/api.ts';
import { attendees, counted } from '../../lib/plural.ts';
import { useConfirm } from '../../components/ConfirmDialog.tsx';

interface ArchiveSlide {
  id: number;
  type: SlideType;
  typeLabel: string;
  headline: string;
  config: PublicSlide['config'];
  results: SlideResults | null;
  responses: number;
  posts: { id: number; authorName: string | null; text: string; column: number | null; status: string; votes: number }[];
  sentence: string | null;
  board: BoardSummary | null;
  teams: { name: string; members: string[] }[] | null;
  tasks: TaskSummary | null;
  /** Protokollnotiz der Moderation */
  note: string | null;
}

interface RunResults {
  id: number;
  presentationId: number;
  title: string;
  startedAt: string;
  endedAt: string | null;
  participants: number;
  protocol: ProtocolShareState | null;
  slides: ArchiveSlide[];
}

export default function ArchivePage() {
  const confirm = useConfirm();
  const runId = Number(useParams().runId);
  const navigate = useNavigate();
  const toast = useToast();
  const data = useQuery({ queryKey: ['run-results', runId], queryFn: () => api<RunResults>(`/api/runs/${runId}/results`) });
  const remove = useMutation({
    mutationFn: () => api(`/api/runs/${runId}`, { method: 'DELETE' }),
    onSuccess: () => navigate(data.data ? `/admin/p/${data.data.presentationId}` : '/admin'),
    onError: (err) => toast(errorMessage(err), 'error'),
  });

  const followup = useFollowup(runId);
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number; above: number } | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const exportCsv = async () => {
    setExportingCsv(true);
    try {
      await downloadFile(`/api/runs/${runId}/export.csv`, `ergebnisse-${runId}.csv`);
    } catch (err) {
      toast(`Export fehlgeschlagen: ${errorMessage(err)}`, 'error');
    } finally {
      setExportingCsv(false);
    }
  };
  if (data.isLoading) return <FullScreenSpinner />;
  if (!data.data) return <main className="page">Nicht gefunden.</main>;
  const run = data.data;

  return (
    <main className="page stack">
      <div className="row-between">
        <div className="row archive-head">
          <Link to={`/admin/p/${run.presentationId}`} className="icon-btn" aria-label="Zurück">
            <ArrowLeft />
          </Link>
          <div>
            <h1>{run.title}</h1>
            <p className="muted small">
              {new Date(run.startedAt).toLocaleDateString('de-DE', { dateStyle: 'full' })} · {attendees(run.participants)}
            </p>
            {run.endedAt ? (
              <div className="muted small">
                <RunTimes key={`${run.startedAt}-${run.endedAt}`} runId={run.id} startedAt={run.startedAt} endedAt={run.endedAt} />
              </div>
            ) : (
              <p className="muted small">Seit {new Date(run.startedAt).toLocaleTimeString('de-DE', { timeStyle: 'short' })} Uhr</p>
            )}
          </div>
        </div>
        <div className="actions">
          <button
            className="btn btn-danger"
            disabled={remove.isPending}
            onClick={async () =>
              (await confirm({
                title: 'Durchführung endgültig löschen?',
                text: 'Alle Ergebnisse dieser Durchführung gehen verloren.',
                confirmLabel: 'Löschen',
                danger: true,
              })) && remove.mutate()
            }
          >
            <BusyIcon busy={remove.isPending}>
              <Trash2 />
            </BusyIcon>{' '}
            {remove.isPending ? 'Lösche …' : 'Löschen'}
          </button>
          <button
            className="btn"
            aria-haspopup="menu"
            aria-expanded={!!moreMenu}
            disabled={followup.busy || exportingCsv}
            onClick={(e) => setMoreMenu(menuBelowRight(e.currentTarget))}
          >
            <BusyIcon busy={followup.busy || exportingCsv}>
              <MoreHorizontal />
            </BusyIcon>{' '}
            {followup.busy ? 'Lege Folgetermin an …' : exportingCsv ? 'Erstelle CSV …' : 'Mehr'}
          </button>
          {moreMenu && (
            <ActionMenu
              {...moreMenu}
              onClose={() => setMoreMenu(null)}
              items={[
                { label: 'Folgetermin anlegen', icon: <CalendarPlus />, run: () => void followup.create() },
                { label: 'CSV-Export', icon: <Upload />, run: () => void exportCsv() },
              ]}
            />
          )}
          {/* Hauptaktion rechts: nach dem Ende das Fotoprotokoll, sonst zurück ins Steuerpult */}
          <Link className={run.endedAt ? 'btn btn-primary' : 'btn'} to={`/admin/runs/${run.id}/protokoll`}>
            <FileText /> Fotoprotokoll
          </Link>
          {!run.endedAt && (
            <Link className="btn btn-primary" to={`/admin/live/${run.id}`}>
              <Radio /> Läuft noch – zum Steuerpult
            </Link>
          )}
        </div>
      </div>

      <ProtocolShare key={`${run.protocol?.url ?? 'none'}-${run.protocol?.expiresAt ?? ''}`} runId={run.id} protocol={run.protocol} />

      {run.slides.map((s, i) => (
        <section key={s.id} className="card card-pad stack archive-slide">
          <div className="row">
            <span className="slide-num tabular">{i + 1}</span>
            <SlideIcon type={s.type} />
            <span className="label">{s.typeLabel}</span>
            <span className="grow" />
            {isInteractive(s.type) && <span className="pill tabular">{counted(s.responses, 'Antwort', 'Antworten')}</span>}
          </div>
          {s.headline && <h2>{s.headline}</h2>}
          {s.sentence && <p className="sentence-preview">{s.sentence}</p>}
          {s.tasks && <TaskProtocol summary={s.tasks} />}
          {s.board && <BoardProtocol config={s.config as BoardConfig} summary={s.board} results={s.results} />}
          {s.teams && s.teams.length > 0 && (
            <div className="protocol-groups">
              {s.teams.map((t) => (
                <section key={t.name} className="protocol-group">
                  <h3>
                    {t.name} <span className="faint tabular">· {t.members.length}</span>
                  </h3>
                  <ul>
                    {t.members.map((m, j) => (
                      <li key={j}>{m}</li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
          {s.results && s.results.voters > 0 && s.type !== 'sentence' && s.type !== 'board' && (
            <SlideResultsView slide={{ id: s.id, type: s.type, position: i, config: s.config } as PublicSlide} results={s.results} />
          )}
          {s.posts.length > 0 && (
            <ul className="mod-list">
              {s.posts.map((p) => (
                <li key={p.id} className={`mod-item ${p.status === 'hidden' ? 'is-hidden' : ''}`}>
                  <div className="mod-text">
                    <span>{p.text}</span>
                    <span className="post-meta">
                      {p.authorName && <span>{p.authorName}</span>}
                      {s.type === 'pinboard' && p.column !== null && 'columns' in s.config && (
                        <span className="pill">{s.config.columns[p.column]}</span>
                      )}
                      {s.type === 'board' && p.column !== null && 'tags' in s.config && (
                        <span className="pill">{s.config.tags[p.column]}</span>
                      )}
                      {p.votes > 0 && (
                        <span className="pill">
                          <ChevronUp /> {p.votes}
                        </span>
                      )}
                      {p.status === 'answered' && <span className="pill pill-good">beantwortet</span>}
                      {p.status === 'hidden' && <span className="pill">ausgeblendet</span>}
                      {p.status === 'pending' && <span className="pill pill-warn">nicht freigegeben</span>}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <RunNoteEditor key={s.id} runId={run.id} slideId={s.id} initial={s.note ?? ''} rows={2} />
        </section>
      ))}
    </main>
  );
}
