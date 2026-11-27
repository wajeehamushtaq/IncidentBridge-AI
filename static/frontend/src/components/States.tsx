import SectionMessage, { SectionMessageAction } from '@atlaskit/section-message';
import Spinner from '@atlaskit/spinner';
import type { ErrorDetail } from '../api';

export function Loading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{ display: 'flex', gap: 8, alignItems: 'center', padding: 16 }}
    >
      <Spinner size="medium" label={label} />
      <span>{label}</span>
    </div>
  );
}

/** Covers the error, permission-denied and unauthenticated states in one place. */
export function ErrorState({ error, onRetry }: { error: ErrorDetail; onRetry?: () => void }) {
  const forbidden = error.code === 'FORBIDDEN' || error.code === 'UNAUTHENTICATED';
  return (
    <SectionMessage
      appearance={forbidden ? 'warning' : 'error'}
      title={forbidden ? 'You do not have access to this' : 'Something went wrong'}
      actions={
        onRetry
          ? [
              <SectionMessageAction key="retry" onClick={onRetry}>
                Try again
              </SectionMessageAction>,
            ]
          : []
      }
    >
      <p>{error.message}</p>
      {error.reasons && error.reasons.length > 0 && (
        <ul>
          {error.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
    </SectionMessage>
  );
}
