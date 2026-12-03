import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { AdminApp } from '../src/pages/AdminApp';
import { ReleaseList } from '../src/pages/ReleaseList';
import { expectNoA11yViolations } from './a11y';
import { handlers, ok, users } from './bridge-mock';
import { ALICE } from './fixtures';

const T = '2026-12-03T10:00:00.000Z';

beforeEach(() => {
  users.set(ALICE, 'Wajeeha M');
  handlers.set('me.get', () =>
    ok({
      accountId: ALICE,
      roles: ['ADMIN'],
      teamIds: [],
      isJiraAdmin: true,
      bootstrap: false,
      configVersion: 4,
      demoMode: true,
    }),
  );
  handlers.set('config.getDraft', () =>
    ok({
      draft: { services: [] },
      activeVersion: 4,
      stale: false,
      validation: { valid: true, errors: [], warnings: [] },
    }),
  );
  handlers.set('policyProposal.list', () => ok([]));
  handlers.set('audit.listGlobal', () =>
    ok({
      items: [
        {
          id: 'a1',
          at: T,
          correlationId: 'incident:inc-1',
          actor: { type: 'USER', accountId: ALICE },
          action: 'incident.triage',
          outcome: 'SUCCESS',
          reasons: [],
        },
        {
          id: 'a2',
          at: T,
          correlationId: 'incident:inc-1',
          actor: { type: 'SIMULATOR' },
          action: 'ingest.alert',
          outcome: 'SUCCESS',
          reasons: [],
        },
      ],
      cursor: null,
    }),
  );
  handlers.set('release.formOptions', () =>
    ok({ configured: true, services: [], tags: [], canCreate: false }),
  );
  handlers.set('release.list', () =>
    ok({
      items: [
        {
          id: 'rel-1',
          name: 'Booking 2.5',
          status: 'BLOCKED',
          serviceIds: ['booking-api'],
          band: 'HIGH',
          score: 72,
          decision: 'BLOCKED',
          updatedAt: T,
          version: 2,
        },
      ],
      cursor: null,
    }),
  );
});

describe('admin page', () => {
  it('audit trail shows actor names (or the system actor type) and is accessible', async () => {
    const { container } = render(<AdminApp />);
    fireEvent.click(await screen.findByRole('button', { name: 'Audit trail' }));
    await screen.findByText('Wajeeha M');
    expect(screen.getByText('SIMULATOR')).toBeTruthy();
    await expectNoA11yViolations(container);
  });

  it('configuration and proposals tabs are accessible', async () => {
    const { container } = render(<AdminApp />);
    await expectNoA11yViolations(container);
    fireEvent.click(await screen.findByRole('button', { name: 'Policy proposals' }));
    await expectNoA11yViolations(container);
  });
});

describe('release list', () => {
  it('explains why a user cannot create releases and is accessible', async () => {
    const { container } = render(<ReleaseList onOpen={() => undefined} onCreate={() => undefined} />);
    await screen.findByText('Booking 2.5');
    expect(screen.queryByRole('button', { name: /new release/i })).toBeNull();
    await expectNoA11yViolations(container);
  });
});
