import Lozenge from '@atlaskit/lozenge';
import type { Band } from '../release-types';

type Appearance = 'default' | 'success' | 'removed' | 'inprogress' | 'new' | 'moved';

const STATUS: Record<string, Appearance> = {
  DRAFT: 'default',
  ASSESSING: 'inprogress',
  BLOCKED: 'removed',
  AWAITING_APPROVAL: 'moved',
  APPROVED: 'success',
  DEPLOYING: 'inprogress',
  MONITORING: 'inprogress',
  COMPLETED: 'success',
  REJECTED: 'removed',
  CANCELLED: 'default',
  FAILED: 'removed',
  ROLLED_BACK: 'moved',
  // Incident lifecycle (VERIFYING = monitoring recovery, RESTORED = resolved by the IC)
  DETECTED: 'removed',
  TRIAGED: 'moved',
  INVESTIGATING: 'moved',
  MITIGATING: 'inprogress',
  VERIFYING: 'inprogress',
  RESTORED: 'success',
  CLOSED: 'default',
};

const BAND: Record<Band, Appearance> = {
  LOW: 'success',
  MEDIUM: 'moved',
  HIGH: 'removed',
  CRITICAL: 'removed',
};

export const StatusBadge = ({ status }: { status: string }) => (
  <Lozenge appearance={STATUS[status] ?? 'default'}>{status.replace(/_/g, ' ')}</Lozenge>
);

export const BandBadge = ({ band }: { band: Band | null }) =>
  band ? (
    <Lozenge appearance={BAND[band]} isBold={band === 'CRITICAL'}>
      {band}
    </Lozenge>
  ) : (
    <Lozenge>NOT ASSESSED</Lozenge>
  );

const GATE: Record<string, Appearance> = {
  PASS: 'success',
  FAIL: 'removed',
  UNKNOWN: 'moved',
  NOT_APPLICABLE: 'default',
};
export const GateBadge = ({ status }: { status: string }) => (
  <Lozenge appearance={GATE[status] ?? 'default'}>{status === 'NOT_APPLICABLE' ? 'N/A' : status}</Lozenge>
);
