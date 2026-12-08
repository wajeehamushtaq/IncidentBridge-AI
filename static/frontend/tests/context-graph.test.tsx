import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ContextGraph, layout, type ContextGraphView } from '../src/components/ContextGraph';
import { expectNoA11yViolations } from './a11y';
import { handlers, ok } from './bridge-mock';

const graph = (): ContextGraphView => ({
  incidentId: 'inc-1',
  generatedAt: '2026-12-07T10:00:00.000Z',
  nodes: [
    {
      id: 'incident:inc-1',
      type: 'INCIDENT',
      label: 'Booking errors',
      source: 'INCIDENTBRIDGE',
      attributes: { severity: 'P1' },
    },
    {
      id: 'service:booking-api',
      type: 'SERVICE',
      label: 'Booking API',
      source: 'CONFIGURATION',
      attributes: { tier: 1 },
    },
    { id: 'team:development', type: 'TEAM', label: 'Development', source: 'CONFIGURATION', attributes: {} },
    {
      id: 'deployment:d1',
      type: 'DEPLOYMENT',
      label: 'Booking API 2.4.0',
      source: 'SIMULATOR',
      attributes: { simulated: true },
    },
    {
      id: 'jira:NEX-1',
      type: 'JIRA_ISSUE',
      label: 'NEX-1 Investigate',
      source: 'JIRA',
      jiraKey: 'NEX-1',
      attributes: {},
    },
  ],
  edges: [
    {
      id: 'e1',
      from: 'incident:inc-1',
      to: 'service:booking-api',
      relation: 'OBSERVED_ON',
      basis: 'OBSERVED',
      evidence: '2 alert(s) on this service',
    },
    {
      id: 'e2',
      from: 'service:booking-api',
      to: 'team:development',
      relation: 'OWNED_BY',
      basis: 'CONFIGURED',
      evidence: 'Registry',
    },
    {
      id: 'e3',
      from: 'deployment:d1',
      to: 'incident:inc-1',
      relation: 'SUSPECTED_CAUSE',
      basis: 'CORRELATED',
      confidence: 'HIGH',
      evidence: 'Correlation is not causation.',
    },
    {
      id: 'e4',
      from: 'incident:inc-1',
      to: 'jira:NEX-1',
      relation: 'COORDINATED_IN',
      basis: 'OBSERVED',
      evidence: 'Response task created in Jira',
    },
  ],
  sources: [{ source: 'Atlassian Teamwork Graph', status: 'EMPTY', detail: 'Unknown, not "none".' }],
  answers: {
    affectedServices: ['booking-api'],
    owningTeams: ['development'],
    serviceOwners: [],
    relatedChanges: [{ deploymentId: 'd1', status: 'HYPOTHESIS', confidence: 'HIGH' }],
    connectedJiraIssues: ['NEX-1'],
    runbooks: [],
    teamsToNotify: ['development'],
    downstreamServices: [],
    similarIncidents: [],
  },
});

describe('Incident context graph', () => {
  it('answers the context questions, shows node details with evidence, and passes axe', async () => {
    handlers.set('context.get', () => ok(graph()));
    const { container } = render(<ContextGraph incidentId="inc-1" version={1} />);
    await screen.findByText('Teams to notify');
    expect(screen.getByText(/Booking API 2.4.0 \(hypothesis, high confidence\)/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deployment: Booking API 2.4.0 (simulated)' }));
    // Once in the legend, once on the selected node's suspected-cause connection.
    expect(screen.getAllByText('Correlated (hypothesis)').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('complementary').textContent).toContain('suspected cause');
    expect(screen.getAllByText('Correlation is not causation.').length).toBeGreaterThan(0);
    await expectNoA11yViolations(container);
  });

  it('offers an accessible list view with the basis of every connection', async () => {
    handlers.set('context.get', () => ok(graph()));
    render(<ContextGraph incidentId="inc-1" version={1} />);
    await screen.findByText('Teams to notify');
    fireEvent.click(screen.getByRole('button', { name: 'List' }));
    const table = await screen.findByRole('table');
    expect(table.textContent).toContain('owned by');
    expect(table.textContent).toContain('Configured');
    expect(screen.getAllByRole('row')).toHaveLength(5);
  });

  it('shows an error state with retry', async () => {
    handlers.set('context.get', () => ({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Not permitted.' },
    }));
    render(<ContextGraph incidentId="inc-1" version={1} />);
    await waitFor(() => expect(screen.getByText(/Not permitted/)).toBeTruthy());
  });

  it('lays nodes out deterministically with the incident in the centre', () => {
    const a = layout(graph().nodes);
    const b = layout([...graph().nodes].reverse());
    expect([...a.entries()].sort()).toEqual([...b.entries()].sort());
    expect(a.get('incident:inc-1')).toEqual({ x: 380, y: 260 });
  });
});
