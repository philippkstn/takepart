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
import { MapPin, Video } from 'lucide-react';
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
          <p className="task-own">
            {own}
            {next && <span className="task-own-next">Danach: {next}</span>}
          </p>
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
            <span className="task-group-name">Gruppe {i + 1}:</span> {groupTask(config, i, step)}
          </li>
        ))}
      </ul>
    </div>
  );
}
