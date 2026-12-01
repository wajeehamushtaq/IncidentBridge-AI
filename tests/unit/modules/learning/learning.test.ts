import { describe, expect, it } from 'vitest';
import type { Incident } from '../../../../src/modules/incident/domain/types';
import {
  applyProposalToConfig,
  findSimilar,
  generateDraft,
  historyFor,
  proposalsFrom,
  publish,
  recurringPatterns,
  similarity,
  updateDraft,
  type Postmortem,
} from '../../../../src/modules/learning/domain/postmortem';
import { createNexaWorkTemplate } from '../../../../src/platform/configuration/templates/nexawork';
import { validateConfiguration } from '../../../../src/platform/configuration/validate';

const NOW = new Date('2026-12-02T12:00:00.000Z');
const cfg = createNexaWorkTemplate({ adminAccountId: 'a' });

const incident = {
  id: 'inc-1',
  title: 'Booking API: error rate alert',
  severity: 'P1',
  status: 'RESTORED',
  serviceIds: ['booking-api'],
  detectedAt: '2026-12-02T10:00:00.000Z',
  evidence: [{ id: 'e1', kind: 'ALERT', summary: '5xx 12%', observedAt: '2026-12-02T10:00:00.000Z' }],
  suspectedCauses: [
    {
      id: 'deployment:d1',
      type: 'DEPLOYMENT',
      title: 'Deployment 2.4.0 of booking-api',
      status: 'CONFIRMED',
      confidence: 'HIGH',
    },
    {
      id: 'infrastructure',
      type: 'INFRASTRUCTURE',
      title: 'Infrastructure problem',
      status: 'REJECTED',
      confidence: 'LOW',
    },
  ],
  recovery: { confirmedAt: '2026-12-02T11:30:00.000Z', checks: [] },
} as unknown as Incident;

const draft = () =>
  generateDraft(incident, {
    id: 'pm-1',
    authorId: 'ic-1',
    now: NOW,
    timeline: [
      { at: '2026-12-02T10:01:00.000Z', action: 'incident.triage', actor: 'ic-1', outcome: 'SUCCESS' },
    ],
    mitigations: [{ type: 'ROLLBACK', status: 'VERIFIED', summary: 'Rolled back to 2.3.9' }],
  });

const complete = (): Postmortem =>
  updateDraft(
    draft(),
    {
      summary: 'A pool sizing change exhausted DB connections.',
      tags: ['db-connection'],
      preventionActions: [
        {
          title: 'Load-test connection pool limits before connection-handling releases',
          serviceId: 'booking-api',
          releaseRequirement: { evidenceKind: 'LOAD_TEST', tagsAny: ['db-connection'] },
        },
        { title: 'Add pool saturation alert', serviceId: 'booking-api', releaseRequirement: null },
      ],
    },
    {
      allowedTags: cfg.tags,
      allowedServices: cfg.services.map((s) => s.id),
      ids: () => `pa-${Math.random().toString(16).slice(2, 8)}`,
      now: NOW,
    },
  );

describe('postmortem generation (FR-G1)', () => {
  it('is generated deterministically from incident data, keeping hypotheses distinct from the confirmed cause', () => {
    const d = draft();
    expect(d).toMatchObject({
      id: 'pm-1',
      incidentId: 'inc-1',
      status: 'DRAFT',
      confirmedRootCause: 'Deployment 2.4.0 of booking-api',
      restoredAt: '2026-12-02T11:30:00.000Z',
      tags: [],
    });
    expect(d.hypotheses.map((h) => `${h.id}:${h.status}`)).toEqual([
      'deployment:d1:CONFIRMED',
      'infrastructure:REJECTED',
    ]);
    expect(d.mitigationSummary).toEqual(['ROLLBACK (VERIFIED): Rolled back to 2.3.9']);
    expect(d.timeline).toHaveLength(1);
  });

  it('without a confirmed cause the root cause starts empty (no guessing)', () => {
    const inc = {
      ...incident,
      suspectedCauses: [{ ...incident.suspectedCauses[0]!, status: 'HYPOTHESIS' }],
    } as Incident;
    expect(
      generateDraft(inc, { id: 'x', authorId: 'a', now: NOW, timeline: [], mitigations: [] })
        .confirmedRootCause,
    ).toBe('');
  });
});

describe('editing and publishing', () => {
  it('only allows configured tags and registered services', () => {
    const opts = { allowedTags: cfg.tags, allowedServices: ['booking-api'], ids: () => 'x', now: NOW };
    expect(() => updateDraft(draft(), { tags: ['made-up'] }, opts)).toThrow(/Unknown tags/);
    expect(() =>
      updateDraft(
        draft(),
        { preventionActions: [{ title: 'Do something', serviceId: 'ghost', releaseRequirement: null }] },
        opts,
      ),
    ).toThrow(/Unknown service/);
  });

  it('publishing requires a confirmed root cause, at least one tag and one prevention action', () => {
    expect(() => publish(draft(), 'ic-1', NOW)).toThrow(
      expect.objectContaining({ code: 'PRECONDITION_FAILED' }),
    );
    const pub = publish(complete(), 'ic-1', NOW);
    expect(pub).toMatchObject({ status: 'PUBLISHED', publishedBy: 'ic-1' });
    expect(() =>
      updateDraft(pub, { summary: 'x' }, { allowedTags: [], allowedServices: [], ids: () => 'x', now: NOW }),
    ).toThrow(/published/);
  });
});

describe('closing the loop (FR-G2, FR-G6)', () => {
  it('a published postmortem becomes incident history + open prevention actions per service', () => {
    const pub = publish(complete(), 'ic-1', NOW);
    const h = historyFor(pub);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({
      serviceId: 'booking-api',
      incident: { id: 'inc-1', serviceIds: ['booking-api'], tags: ['db-connection'], severity: 'P1' },
    });
    expect(h[0]?.preventionActions.map((p) => p.status)).toEqual(['OPEN', 'OPEN']);
  });

  it('prevention actions with a release requirement become policy proposals (AI/app propose, admins activate)', () => {
    const [p] = proposalsFrom(publish(complete(), 'ic-1', NOW));
    expect(p?.gate).toMatchObject({
      mandatory: true,
      when: { serviceIds: ['booking-api'], tagsAny: ['db-connection'] },
      requiresAnyOf: ['LOAD_TEST'],
    });
    expect(p?.status).toBe('PROPOSED');
  });

  it('applying a proposal yields a valid configuration with the new gate (idempotent by gate id)', () => {
    const [p] = proposalsFrom(publish(complete(), 'ic-1', NOW));
    const next = applyProposalToConfig(cfg, p!);
    expect(validateConfiguration(next).errors).toEqual([]);
    expect(next.riskConfig.gates.at(-1)?.id).toBe(p!.gate.id);
    expect(applyProposalToConfig(next, p!).riskConfig.gates).toHaveLength(next.riskConfig.gates.length);
  });
});

describe('similarity and recurrence (FR-G4, FR-G5)', () => {
  const pm = (id: string, serviceIds: string[], tags: string[], publishedAt: string) =>
    ({
      id,
      incidentId: id,
      title: id,
      serviceIds,
      tags,
      publishedAt,
      status: 'PUBLISHED',
    }) as unknown as Postmortem;

  it('Jaccard similarity over services and tags', () => {
    expect(similarity({ serviceIds: ['a'], tags: ['x'] }, { serviceIds: ['a'], tags: ['x'] })).toBe(1);
    expect(similarity({ serviceIds: ['a'], tags: ['x'] }, { serviceIds: ['a'], tags: ['y'] })).toBeCloseTo(
      1 / 3,
    );
    expect(similarity({ serviceIds: [], tags: [] }, { serviceIds: [], tags: [] })).toBe(0);
  });

  it('finds similar published incidents above 0.3, best first, excluding itself', () => {
    const cands = [
      pm('same', ['booking-api'], ['db-connection'], '2026-11-01T00:00:00.000Z'),
      pm('weak', ['auth-service'], ['ui'], '2026-11-02T00:00:00.000Z'),
      pm('partial', ['booking-api'], ['capacity'], '2026-11-03T00:00:00.000Z'),
      pm('self', ['booking-api'], ['db-connection'], '2026-11-04T00:00:00.000Z'),
    ];
    const r = findSimilar({ id: 'self', serviceIds: ['booking-api'], tags: ['db-connection'] }, cands);
    expect(r.map((x) => x.postmortemId)).toEqual(['same', 'partial']);
  });

  it('flags a recurring service+tag pattern (>= 2 in 180 days)', () => {
    const cands = [
      pm('a', ['booking-api'], ['db-connection'], '2026-10-01T00:00:00.000Z'),
      pm('b', ['booking-api'], ['db-connection'], '2026-11-20T00:00:00.000Z'),
      pm('old', ['booking-api'], ['capacity'], '2025-01-01T00:00:00.000Z'),
      pm('c', ['booking-api'], ['capacity'], '2026-11-01T00:00:00.000Z'),
    ];
    expect(recurringPatterns(cands, NOW)).toEqual([
      { serviceId: 'booking-api', tag: 'db-connection', count: 2, postmortemIds: ['a', 'b'] },
    ]);
  });
});

describe('edge cases', () => {
  const opts = {
    allowedTags: cfg.tags,
    allowedServices: cfg.services.map((s) => s.id),
    ids: () => 'new-id',
    now: NOW,
  };

  it('patches text fields, records co-authors, and keeps ids/status/task of existing prevention actions', () => {
    const withAction = updateDraft(
      draft(),
      {
        preventionActions: [
          { title: 'Alert on saturation', serviceId: 'booking-api', releaseRequirement: null },
        ],
      },
      opts,
    );
    const kept = {
      ...withAction,
      preventionActions: withAction.preventionActions.map((a) => ({
        ...a,
        taskId: 't-1',
        status: 'DONE' as const,
      })),
    };
    const next = updateDraft(
      kept,
      {
        impact: '12% of bookings failed',
        confirmedRootCause: 'Pool regression',
        contributingFactors: ['No load test'],
        preventionActions: [
          {
            id: 'new-id',
            title: 'Alert on pool saturation',
            serviceId: 'booking-api',
            releaseRequirement: null,
          },
        ],
      },
      { ...opts, authorId: 'em-1' },
    );
    expect(next).toMatchObject({
      impact: '12% of bookings failed',
      confirmedRootCause: 'Pool regression',
      contributingFactors: ['No load test'],
      authors: ['ic-1', 'em-1'],
    });
    expect(next.preventionActions[0]).toMatchObject({
      id: 'new-id',
      taskId: 't-1',
      status: 'DONE',
      title: 'Alert on pool saturation',
    });
    expect(updateDraft(next, {}, { ...opts, authorId: 'em-1' }).authors).toEqual(['ic-1', 'em-1']);
  });

  it('rejects unknown tags inside release requirements; double publish is refused', () => {
    expect(() =>
      updateDraft(
        draft(),
        {
          preventionActions: [
            {
              title: 'x',
              serviceId: 'booking-api',
              releaseRequirement: { evidenceKind: 'LOAD_TEST', tagsAny: ['nope'] },
            },
          ],
        },
        opts,
      ),
    ).toThrow(/Unknown tags/);
    const pub = publish(complete(), 'ic-1', NOW);
    expect(() => publish(pub, 'ic-1', NOW)).toThrow(/Already published/);
  });

  it('proposals without tags apply to every change of the service; history for multiple services', () => {
    const pm = updateDraft(
      draft(),
      {
        confirmedRootCause: 'Pool sizing regression',
        tags: ['capacity'],
        preventionActions: [
          {
            title: 'Rollback plan for auth',
            serviceId: 'auth-service',
            releaseRequirement: { evidenceKind: 'ROLLBACK_PLAN', tagsAny: [] },
          },
        ],
      },
      opts,
    );
    const pub = publish({ ...pm, serviceIds: ['booking-api', 'auth-service'] }, 'ic', NOW);
    const [p] = proposalsFrom(pub);
    expect(p?.gate.when).toEqual({ serviceIds: ['auth-service'] });
    const h = historyFor(pub);
    expect(h.map((x) => `${x.serviceId}:${x.preventionActions.length}`)).toEqual([
      'booking-api:0',
      'auth-service:1',
    ]);
  });

  it('similarity ties are broken by recency; unpublished postmortems are ignored', () => {
    const mk = (id: string, publishedAt: string | null, status = 'PUBLISHED') =>
      ({
        id,
        incidentId: id,
        title: id,
        serviceIds: ['booking-api'],
        tags: ['db-connection'],
        publishedAt,
        status,
      }) as unknown as Postmortem;
    const r = findSimilar({ id: 'x', serviceIds: ['booking-api'], tags: ['db-connection'] }, [
      mk('older', '2026-10-01T00:00:00.000Z'),
      mk('newer', '2026-11-01T00:00:00.000Z'),
      mk('draft', null, 'DRAFT'),
      mk('nodate', null),
    ]);
    expect(r.map((x) => x.postmortemId)).toEqual(['newer', 'older', 'nodate']);
    expect(recurringPatterns([mk('d1', null), mk('d2', null)], NOW)).toEqual([]);
  });
});
