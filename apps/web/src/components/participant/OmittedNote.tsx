import type { ParticipantView } from '@slides/shared';

/** Handys bekommen höchstens `MAX_POSTS_TO_PHONES` fremde Beiträge – der Rest steht auf dem Beamer */
export function OmittedNote({ view, what = 'Beiträge' }: { view: ParticipantView; what?: string }) {
  const n = view.postsOmitted ?? 0;
  if (n <= 0) return null;
  return (
    <p className="muted small tabular">
      + {n.toLocaleString('de-DE')} weitere {what} nur auf dem Beamer
    </p>
  );
}
