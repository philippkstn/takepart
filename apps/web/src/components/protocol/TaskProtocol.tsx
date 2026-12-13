import type { TaskSummary } from '@slides/shared';

/**
 * Aufgaben-Folie nach der Durchführung – im Archiv, im Fotoprotokoll (auch geteilt) und
 * (nur die Unteraufgaben mit Zahlen) in der Freigabe. Treffpunkte stehen nur als Text da.
 */

const minutesLabel = (m: number) => (m > 0 ? `${m} Min.` : 'ohne feste Zeit');

/** Unteraufgaben mit Zeit und – wenn abgehakt wurde – der Zahl der Haken */
export function TaskStepTable({ steps, byGroup = false }: { steps: TaskSummary['steps']; byGroup?: boolean }) {
  const checkable = steps.some((s) => s.done !== null);
  return (
    <table className="protocol-table">
      <thead>
        <tr>
          <th>Unteraufgabe</th>
          <th>Zeit</th>
          {checkable && <th>{byGroup ? 'Gruppen mit Haken' : 'Abgehakt'}</th>}
        </tr>
      </thead>
      <tbody>
        {steps.map((s, i) => (
          <tr key={i}>
            <td>
              <span className="faint tabular">{i + 1}.</span> {s.label}
            </td>
            <td className="tabular">{minutesLabel(s.minutes)}</td>
            {checkable && <td className="tabular">{s.done ?? '–'}</td>}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function finishedText(summary: TaskSummary): string {
  const { finished, finishedUnnamed } = summary;
  if (finished.length === 0 && finishedUnnamed === 0)
    return summary.byGroup ? 'Keine Gruppe hat alles abgehakt.' : 'Niemand hat alles abgehakt.';
  if (finished.length === 0) return `${finishedUnnamed} ${finishedUnnamed === 1 ? 'Person' : 'Personen'}`;
  return finishedUnnamed > 0 ? `${finished.join(', ')} und ${finishedUnnamed} ohne Namen` : finished.join(', ');
}

export function TaskProtocol({ summary }: { summary: TaskSummary }) {
  return (
    <div className="stack">
      {summary.body && <p style={{ whiteSpace: 'pre-wrap' }}>{summary.body}</p>}
      <TaskStepTable steps={summary.steps} byGroup={summary.byGroup} />
      {summary.checkable && (
        <p className="small">
          <strong>Alles erledigt:</strong> {finishedText(summary)}
        </p>
      )}
      {summary.groups && (
        <div className="protocol-groups">
          {summary.groups.map((g) => (
            <section key={g.name} className="protocol-group stack-s">
              <h3>
                {g.name} <span className="faint tabular">· {g.size ?? g.members.length}</span>
              </h3>
              {summary.rotate && g.tasks.length > 0 ? (
                <ol className="small">
                  {g.tasks.map((t, i) => (
                    <li key={i} className="group-task-text">
                      {t}
                    </li>
                  ))}
                </ol>
              ) : (
                g.tasks[0] && <p className="small group-task-text">{g.tasks[0]}</p>
              )}
              {g.place && <p className="small muted">Treffpunkt: {g.place}</p>}
              {summary.checkable &&
                (summary.byGroup ? (
                  g.finished > 0 && <p className="small faint">fertig</p>
                ) : (
                  <p className="small faint tabular">{g.finished} fertig</p>
                ))}
              {g.size !== undefined ? (
                <p className="small faint">Namen nicht geteilt</p>
              ) : (
                g.members.length > 0 && (
                  <ul>
                    {g.members.map((m, i) => (
                      <li key={i}>
                        {m}
                        {g.memberRoles?.[i]?.length ? <span className="faint"> ({g.memberRoles[i]!.join(', ')})</span> : null}
                      </li>
                    ))}
                  </ul>
                )
              )}
            </section>
          ))}
        </div>
      )}
      {summary.materials.length > 0 && <p className="small muted">Dateien: {summary.materials.join(', ')}</p>}
    </div>
  );
}
