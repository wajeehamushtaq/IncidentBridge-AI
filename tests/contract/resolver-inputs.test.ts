import { describe, expect, it } from 'vitest';
import { RESOLVER_INPUTS } from '../../src/contracts/resolvers';

const ok = (name: keyof typeof RESOLVER_INPUTS, payload: unknown) =>
  RESOLVER_INPUTS[name].safeParse(payload).success;

const createPayload = {
  name: 'Booking 2.4',
  serviceIds: ['booking-api'],
  changeProfile: {
    complexity: 'LOW',
    hasDbMigration: null,
    dbMigrationReversible: null,
    requiredQaSuites: [],
  },
};

describe('resolver input contracts (contracts/api/resolvers.md)', () => {
  it('every resolver input is strict: identity or bypass fields are rejected', () => {
    for (const [name, schema] of Object.entries(RESOLVER_INPUTS)) {
      for (const smuggled of [{ accountId: 'x' }, { roles: ['ADMIN'] }, { force: true }]) {
        expect(schema.safeParse(smuggled).success, `${name} accepted ${JSON.stringify(smuggled)}`).toBe(
          false,
        );
      }
    }
  });

  it('release.create applies defaults and normalises Jira keys', () => {
    const r = RESOLVER_INPUTS['release.create'].parse({ ...createPayload, jiraIssueKeys: [' nex-12 '] });
    expect(r).toMatchObject({ description: '', tags: [], plannedStart: null, jiraIssueKeys: ['NEX-12'] });
  });

  it('release.create rejects malformed values', () => {
    expect(ok('release.create', { ...createPayload, serviceIds: [] })).toBe(false);
    expect(ok('release.create', { ...createPayload, jiraIssueKeys: ['not a key'] })).toBe(false);
    expect(ok('release.create', { ...createPayload, name: 'x' })).toBe(false);
    expect(
      ok('release.create', {
        ...createPayload,
        changeProfile: { ...createPayload.changeProfile, complexity: 'EXTREME' },
      }),
    ).toBe(false);
    expect(ok('release.create', { ...createPayload, plannedStart: 'tomorrow' })).toBe(false);
  });

  it('evidence links must be https; summaries are bounded', () => {
    const base = {
      releaseId: 'r1',
      expectedVersion: 1,
      evidence: { kind: 'QA_RESULT', outcome: 'PASSED', summary: 'ok' },
    };
    expect(ok('release.addEvidence', base)).toBe(true);
    expect(
      ok('release.addEvidence', {
        ...base,
        evidence: { ...base.evidence, url: 'https://ci.example.com/run/1' },
      }),
    ).toBe(true);
    expect(
      ok('release.addEvidence', { ...base, evidence: { ...base.evidence, url: 'javascript:alert(1)' } }),
    ).toBe(false);
    expect(
      ok('release.addEvidence', { ...base, evidence: { ...base.evidence, url: 'http://ci.example.com' } }),
    ).toBe(false);
    expect(
      ok('release.addEvidence', { ...base, evidence: { ...base.evidence, summary: 'x'.repeat(2001) } }),
    ).toBe(false);
    expect(ok('release.addEvidence', { ...base, evidence: { ...base.evidence, kind: 'APPROVAL' } })).toBe(
      false,
    );
  });

  it('state-changing commands require a positive expectedVersion', () => {
    expect(ok('release.approve', { releaseId: 'r1' })).toBe(false);
    expect(ok('release.approve', { releaseId: 'r1', expectedVersion: 0 })).toBe(false);
    expect(ok('release.approve', { releaseId: 'r1', expectedVersion: 3 })).toBe(true);
    expect(ok('release.reject', { releaseId: 'r1', expectedVersion: 3, reason: 'too short' })).toBe(false);
  });

  it('list limits are bounded', () => {
    expect(ok('release.list', { limit: 51 })).toBe(false);
    expect(RESOLVER_INPUTS['release.list'].parse({})).toEqual({ limit: 20 });
  });
});
