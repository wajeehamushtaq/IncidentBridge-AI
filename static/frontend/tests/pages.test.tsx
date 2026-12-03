import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { GlobalApp } from '../src/pages/GlobalApp';
import { IncidentDetail } from '../src/pages/IncidentDetail';
import { ReleaseDetail } from '../src/pages/ReleaseDetail';
import { expectNoA11yViolations } from './a11y';
import { bridge, calls, handlers, ok, rovoState, users } from './bridge-mock';
import { ALICE, BOB, incidentView, releaseView } from './fixtures';

const me = {
  accountId: ALICE,
  roles: ['ADMIN'],
  teamIds: [],
  isJiraAdmin: true,
  bootstrap: false,
  configVersion: 4,
  demoMode: true,
};

beforeEach(() => {
  users.set(ALICE, 'Wajeeha M');
  users.set(BOB, 'Bob Builder');
  handlers.set('me.get', () => ok(me));
  handlers.set('incident.get', () => ok(incidentView()));
  handlers.set('incident.timeline', () =>
    ok([
      {
        id: 'a1',
        at: '2026-12-03T10:00:00.000Z',
        correlationId: 'incident:inc-1',
        actor: { type: 'USER', accountId: ALICE },
        action: 'incident.triage',
        outcome: 'SUCCESS',
        reasons: [],
      },
    ]),
  );
  handlers.set('incident.tasks', () => ok({ tasks: [], blockers: [] }));
  handlers.set('mitigation.list', () => ok([]));
  handlers.set('postmortem.get', () =>
    ok({
      postmortem: null,
      canGenerate: false,
      canEdit: false,
      canPublish: false,
      similar: [],
      recurring: [],
      allowedTags: [],
      services: [],
    }),
  );
  handlers.set('incident.formOptions', () =>
    ok({ configured: true, services: [{ id: 'booking-api', name: 'Booking API' }], canDeclare: true }),
  );
  handlers.set('incident.list', () =>
    ok({
      items: [
        {
          id: 'inc-1',
          title: 'Booking API: error rate alert',
          severity: 'P1',
          status: 'DETECTED',
          classification: 'DEPLOYMENT_CORRELATED',
          serviceIds: ['booking-api'],
          alertCount: 2,
          detectedAt: '2026-12-03T10:00:00.000Z',
          updatedAt: '2026-12-03T10:00:00.000Z',
        },
      ],
    }),
  );
  handlers.set('release.get', () => ok(releaseView()));
  handlers.set('release.timeline', () => ok([]));
  handlers.set('release.deployments', () => ok([]));
});

describe('display names', () => {
  it('shows names instead of account ids, fetched in one batched Jira call', async () => {
    handlers.set('incident.get', () => ok({ ...incidentView(), allowedActions: ['triage'] }));
    render(<IncidentDetail incidentId="inc-1" onBack={() => undefined} />);
    await screen.findByRole('heading', { name: 'Booking API: error rate alert' });
    await waitFor(() => expect(screen.getAllByText('Wajeeha M').length).toBeGreaterThan(0));
    expect(screen.getByRole('option', { name: 'Bob Builder' })).toBeTruthy();
    expect(document.body.textContent).not.toContain(ALICE);
    expect(bridge.requestJira.mock.calls.length).toBeLessThanOrEqual(2);
  });

  it('falls back to a shortened id when Jira hides the name', async () => {
    users.clear();
    render(<IncidentDetail incidentId="inc-1" onBack={() => undefined} />);
    await screen.findByRole('heading', { name: 'Booking API: error rate alert' });
    await waitFor(() => expect(screen.getAllByText('5d78d0…02b0').length).toBeGreaterThan(0));
  });
});

describe('Ask Reliability Commander', () => {
  it('opens the Forge agent with a prompt that contains only the id, never user text', async () => {
    render(<IncidentDetail incidentId="inc-1" onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ask Reliability Commander' }));
    await waitFor(() => expect(bridge.rovo.open).toHaveBeenCalledTimes(1));
    const arg = bridge.rovo.open.mock.calls[0]![0] as unknown as {
      type: string;
      agentKey: string;
      prompt: string;
    };
    expect(arg).toMatchObject({ type: 'forge', agentKey: 'reliability-commander' });
    expect(arg.prompt).toContain('inc-1');
    expect(arg.prompt).not.toMatch(/IGNORE|Booking API/);
  });

  it('is hidden when Rovo is not enabled', async () => {
    rovoState.enabled = false;
    render(<ReleaseDetail releaseId="rel-1" onBack={() => undefined} />);
    await screen.findByRole('heading', { name: 'Booking 2.5' });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('button', { name: 'Ask Reliability Commander' })).toBeNull();
  });
});

describe('frontend never decides identity', () => {
  it('resolver payloads never carry an account id of the caller', async () => {
    render(<IncidentDetail incidentId="inc-1" onBack={() => undefined} />);
    await screen.findByRole('heading', { name: 'Booking API: error rate alert' });
    for (const c of calls) expect(Object.keys(c.payload)).not.toContain('accountId');
  });
});

describe('navigation and accessibility', () => {
  it('global app: tabs switch sections and lazy pages load', async () => {
    const { container } = render(<GlobalApp />);
    await screen.findByRole('navigation', { name: 'IncidentBridge sections' });
    fireEvent.click(screen.getByRole('button', { name: 'Incidents' }));
    await screen.findByText('Booking API: error rate alert');
    expect(screen.getByRole('button', { name: 'Incidents' }).getAttribute('aria-current')).toBe('page');
    await expectNoA11yViolations(container);
    fireEvent.click(screen.getByText('Booking API: error rate alert'));
    await screen.findByRole('heading', { name: 'Booking API: error rate alert' });
  });

  it('incident detail has no detectable WCAG A/AA violations', async () => {
    const { container } = render(<IncidentDetail incidentId="inc-1" onBack={() => undefined} />);
    await screen.findByRole('heading', { name: 'Booking API: error rate alert' });
    await waitFor(() => expect(screen.getAllByText('Wajeeha M').length).toBeGreaterThan(0));
    await expectNoA11yViolations(container);
  });

  it('release detail has no detectable WCAG A/AA violations and shows approver names', async () => {
    const { container } = render(<ReleaseDetail releaseId="rel-1" onBack={() => undefined} />);
    await screen.findByRole('heading', { name: 'Booking 2.5' });
    await screen.findByText('Bob Builder');
    await expectNoA11yViolations(container);
  });

  it('errors are announced, not silent', async () => {
    handlers.set('incident.get', () => ({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Not permitted: incident.get.' },
    }));
    render(<IncidentDetail incidentId="inc-1" onBack={() => undefined} />);
    await screen.findByText(/Not permitted/);
  });
});
