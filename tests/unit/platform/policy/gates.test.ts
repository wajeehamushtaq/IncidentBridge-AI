import { describe, expect, it } from 'vitest';
import type { GateConfig } from '../../../../src/platform/configuration/schema';
import { evaluateGates, type GateFacts } from '../../../../src/platform/policy/gates';

const gate = (over: Partial<GateConfig> = {}): GateConfig => ({
  id: 'g',
  name: 'Gate',
  mandatory: true,
  when: { always: true },
  requiresAnyOf: ['LOAD_TEST'],
  explanation: 'why',
  ...over,
});

const facts = (over: Partial<GateFacts> = {}): GateFacts => ({
  hasDbMigration: false,
  serviceIds: ['booking'],
  tags: [],
  recurrenceCount: 0,
  evidence: [],
  preventionComplete: true,
  ...over,
});

describe('gate evaluation (docs/specifications/release-guard.md)', () => {
  it('PASS when passing evidence of a required kind exists', () => {
    const [r] = evaluateGates(
      [gate()],
      facts({ evidence: [{ id: 'e1', kind: 'LOAD_TEST', outcome: 'PASSED' }] }),
    );
    expect(r).toMatchObject({ gateId: 'g', status: 'PASS', mandatory: true, evidenceRefs: ['e1'] });
  });

  it('UNKNOWN (never PASS) when required evidence is missing', () => {
    const [r] = evaluateGates([gate()], facts());
    expect(r?.status).toBe('UNKNOWN');
    expect(r?.reason).toMatch(/No LOAD_TEST evidence/);
  });

  it('FAIL when only failing evidence exists', () => {
    const [r] = evaluateGates(
      [gate()],
      facts({ evidence: [{ id: 'e1', kind: 'LOAD_TEST', outcome: 'FAILED' }] }),
    );
    expect(r?.status).toBe('FAIL');
  });

  it('a later passing result supersedes an earlier failure (any passing evidence satisfies)', () => {
    const [r] = evaluateGates(
      [gate()],
      facts({
        evidence: [
          { id: 'e1', kind: 'LOAD_TEST', outcome: 'FAILED' },
          { id: 'e2', kind: 'LOAD_TEST', outcome: 'PASSED' },
        ],
      }),
    );
    expect(r?.status).toBe('PASS');
  });

  it('INFO evidence does not satisfy a gate', () => {
    const [r] = evaluateGates(
      [gate()],
      facts({ evidence: [{ id: 'e1', kind: 'LOAD_TEST', outcome: 'INFO' }] }),
    );
    expect(r?.status).toBe('UNKNOWN');
  });

  describe('applicability', () => {
    it('hasDbMigration gate: NOT_APPLICABLE without migration, UNKNOWN when migration is undeclared', () => {
      const g = gate({ when: { hasDbMigration: true } });
      expect(evaluateGates([g], facts({ hasDbMigration: false }))[0]?.status).toBe('NOT_APPLICABLE');
      const unknown = evaluateGates([g], facts({ hasDbMigration: null }))[0];
      expect(unknown?.status).toBe('UNKNOWN');
      expect(unknown?.reason).toMatch(/database migration/);
      expect(evaluateGates([g], facts({ hasDbMigration: true }))[0]?.status).toBe('UNKNOWN');
    });

    it('service and tag conditions require overlap', () => {
      const g = gate({ when: { serviceIds: ['auth'] } });
      expect(evaluateGates([g], facts())[0]?.status).toBe('NOT_APPLICABLE');
      const t = gate({ when: { tagsAny: ['db-connection'] } });
      expect(evaluateGates([t], facts({ tags: ['db-connection'] }))[0]?.status).toBe('UNKNOWN');
      expect(evaluateGates([t], facts({ tags: ['ui'] }))[0]?.status).toBe('NOT_APPLICABLE');
    });

    it('recurrence condition: applies at threshold, UNKNOWN when history is unavailable', () => {
      const g = gate({
        when: { recurrenceAtLeast: 1 },
        requiresAnyOf: ['PREVENTION_DONE', 'RISK_ACCEPTANCE'],
      });
      expect(evaluateGates([g], facts({ recurrenceCount: 0 }))[0]?.status).toBe('NOT_APPLICABLE');
      expect(evaluateGates([g], facts({ recurrenceCount: null }))[0]?.status).toBe('UNKNOWN');
    });

    it('all conditions must hold (AND)', () => {
      const g = gate({ when: { hasDbMigration: true, serviceIds: ['booking'] } });
      expect(evaluateGates([g], facts({ hasDbMigration: true, serviceIds: ['auth'] }))[0]?.status).toBe(
        'NOT_APPLICABLE',
      );
    });

    it('a gate with no conditions never applies (avoids accidental universal gates)', () => {
      expect(evaluateGates([gate({ when: {} })], facts())[0]?.status).toBe('NOT_APPLICABLE');
    });
  });

  describe('derived evidence', () => {
    const g2 = gate({
      when: { recurrenceAtLeast: 1 },
      requiresAnyOf: ['PREVENTION_DONE', 'RISK_ACCEPTANCE'],
    });

    it('PREVENTION_DONE is satisfied when history shows no open prevention actions', () => {
      const [r] = evaluateGates([g2], facts({ recurrenceCount: 1, preventionComplete: true }));
      expect(r?.status).toBe('PASS');
      expect(r?.reason).toMatch(/prevention actions are complete/);
    });

    it('open prevention actions keep the gate UNKNOWN until risk is explicitly accepted', () => {
      expect(evaluateGates([g2], facts({ recurrenceCount: 2, preventionComplete: false }))[0]?.status).toBe(
        'UNKNOWN',
      );
      const accepted = evaluateGates(
        [g2],
        facts({
          recurrenceCount: 2,
          preventionComplete: false,
          evidence: [{ id: 'ra', kind: 'RISK_ACCEPTANCE', outcome: 'PASSED' }],
        }),
      )[0];
      expect(accepted?.status).toBe('PASS');
    });

    it('preventionComplete null (history unavailable) does not satisfy PREVENTION_DONE', () => {
      expect(evaluateGates([g2], facts({ recurrenceCount: 1, preventionComplete: null }))[0]?.status).toBe(
        'UNKNOWN',
      );
    });
  });

  it('orders results: blocking mandatory first, then other non-pass, then pass, then not applicable', () => {
    const results = evaluateGates(
      [
        gate({ id: 'na', when: { serviceIds: ['x'] } }),
        gate({ id: 'pass', requiresAnyOf: ['QA_RESULT'] }),
        gate({ id: 'optional', mandatory: false }),
        gate({ id: 'blocking' }),
      ],
      facts({ evidence: [{ id: 'q', kind: 'QA_RESULT', outcome: 'PASSED' }] }),
    );
    expect(results.map((r) => r.gateId)).toEqual(['blocking', 'optional', 'pass', 'na']);
  });
});
