import {
  currentTaskStep,
  groupTask,
  nextGroupTask,
  placeUrl,
  type Countdown,
  type ParticipantTeam,
  type ParticipantView,
  type PublicTasksConfig,
} from '@slides/shared';
import { Copy, MapPin, Video } from 'lucide-react';
import { useState, type CSSProperties } from 'react';
import { useServerNow } from '../lib/serverNow.ts';
import './tasks.css';
import './taskGroups.css';

/**
 * Bausteine der Aufgaben-Folie mit Gruppen (Rotation, Treffpunkt, Rollen) für Handy, Beamer
 * und Steuerpult. Alles wird beim Anzeigen abgeleitet – die Station wechselt mit dem Countdown.
 */

/** Aktuelle Unteraufgabe für die Rotation (vor dem Start der Phasen: 0) – tickt nur, solange der Countdown dieser Folie läuft */
export function useTaskStep(slideId: number, countdown: Countdown | null | undefined, offset: number): number {
  const now = useServerNow(offset, countdown?.slideId === slideId);
  return currentTaskStep(slideId, countdown, now)?.index ?? 0;
}

/** Treffpunkt: Raum als Text; ein http(s)-Link (Teams, Zoom) nur mit `link` klickbar, sonst gar nicht */
export function TaskPlace({ place, link = true }: { place: string; link?: boolean }) {
  const url = placeUrl(place);
  if (url) {
    if (!link) return null;
    let host = '';
    try {
      host = new URL(url).hostname.replace(/^www\./, '');
    } catch {
      // placeUrl hat geprüft; ohne Host bleibt nur die Beschriftung
    }
    return (
      <a className="task-place" href={url} target="_blank" rel="noopener noreferrer">
        <Video aria-hidden /> Online treffen{host && <span className="task-place-host"> · {host}</span>}
      </a>
    );
  }
  return (
    <span className="task-place">
      <MapPin aria-hidden /> {place}
    </span>
  );
}

/** Rollen hinter einem Namen, klein: „Anna · Moderation, Zeit“ */
export function RoleNote({ roles }: { roles: readonly string[] }) {
  return roles.length > 0 ? <span className="task-role-note"> · {roles.join(', ')}</span> : null;
}

/**
 * Handy: eigene Gruppe mit Aufgabe (bei Rotation die aktuelle Station und „Danach“), eigener
 * Rolle groß, Treffpunkt und den anderen mit ihren Rollen. Ohne eigene Gruppe die Aufgaben aller.
 */
export function TaskGroupCard({
  view,
  slideId,
  config,
  team,
  offset,
}: {
  view: ParticipantView;
  slideId: number;
  config: PublicTasksConfig;
  team: ParticipantTeam | null;
  offset: number;
}) {
  const step = useTaskStep(slideId, view.countdown, offset);
  const extra = team ? view.taskTeam : null;
  if (team) {
    const own = groupTask(config, team.index, step);
    const next = nextGroupTask(config, team.index, step);
    const others = extra?.members ?? team.members.map((name) => ({ name, roles: [] as string[] }));
    return (
      <div className="card card-pad stack-s team-card anim-rise">
        <span className="p-kicker">Deine Gruppe</span>
        <strong className="team-card-name">{team.name}</strong>
        {extra && extra.roles.length > 0 && (
          <p className="task-my-role">
            Deine Rolle: <strong>{extra.roles.join(', ')}</strong>
          </p>
        )}
        {others.length > 0 && (
          <span className="muted">
            mit{' '}
            {others.map((m, i) => (
              <span key={i}>
                {i > 0 && ', '}
                {m.name}
                <RoleNote roles={m.roles} />
              </span>
            ))}
          </span>
        )}
        {extra?.place && <TaskPlace place={extra.place} />}
        {own && (
          <div className="task-own">
            <GroupTaskText text={own} className={worthCopying(own) ? 'is-long' : ''} />
            <CopyTask text={own} />
            {next && (
              <span className="task-own-next">
                Danach: <GroupTaskText text={next} lines={2} />
              </span>
            )}
          </div>
        )}
      </div>
    );
  }
  if (config.groupTasks.length === 0) return null;
  return (
    <div className="card card-pad stack-s">
      <span className="p-kicker">Aufgaben der Gruppen</span>
      <ul className="task-groups">
        {config.groupTasks.map((_, i) => (
          <li key={i}>
            <span className="task-group-name">Gruppe {i + 1}:</span> <GroupTaskText text={groupTask(config, i, step)} lines={4} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * „Aufgabe je Gruppe“ – kann ein ausführlicher Prompt sein: Zeilenumbrüche bleiben, mit `lines`
 * gekürzt (Beamer, Steuerpult, Liste aller Gruppen; ganzer Text im Tooltip).
 */
export function GroupTaskText({ text, lines, className = '' }: { text: string | null; lines?: number; className?: string }) {
  if (!text) return null;
  return (
    <span
      className={`group-task-text ${className}`}
      data-clamp={lines ? '' : undefined}
      style={lines ? ({ '--clamp': lines } as CSSProperties) : undefined}
      title={lines ? text : undefined}
    >
      {text}
    </span>
  );
}

/** Lange oder mehrzeilige Aufgaben (Prompts) auf dem Handy mit einem Knopf kopieren */
const worthCopying = (text: string) => text.length > 80 || text.includes('\n');

function CopyTask({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!worthCopying(text)) return null;
  return (
    <button
      type="button"
      className="btn btn-small task-own-copy"
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => undefined);
      }}
    >
      <Copy aria-hidden /> {copied ? 'Kopiert' : 'Aufgabe kopieren'}
    </button>
  );
}
