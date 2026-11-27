import { describe, expect, it } from 'vitest';
import {
  allowedCommands,
  defineMachine,
  isTerminal,
  resolveTransition,
  runGuards,
  type Guard,
} from '../../../../src/platform/workflow/engine';

type S = 'A' | 'B' | 'C' | 'X';
type C = 'go' | 'finish' | 'cancel';

const valid = {
  name: 'sample',
  initial: 'A' as S,
  states: ['A', 'B', 'C', 'X'] as const,
  terminal: ['C', 'X'] as const,
  transitions: [
    { command: 'go' as C, from: ['A'] as S[], to: 'B' as S },
    { command: 'finish' as C, from: ['B'] as S[], to: 'C' as S },
    { command: 'cancel' as C, from: ['A', 'B'] as S[], to: 'X' as S },
  ],
};

describe('workflow engine: defineMachine', () => {
  it('accepts a well-formed machine', () => {
    expect(() => defineMachine(valid)).not.toThrow();
  });

  it('rejects an initial state that is not declared', () => {
    expect(() => defineMachine({ ...valid, initial: 'Z' as S })).toThrow(/initial state/);
  });

  it('rejects duplicate states', () => {
    expect(() =>
      defineMachine({ ...valid, states: ['A', 'A', 'B', 'C', 'X'] as unknown as typeof valid.states }),
    ).toThrow(/duplicate state/);
  });

  it('rejects transitions referencing unknown states', () => {
    expect(() =>
      defineMachine({
        ...valid,
        transitions: [...valid.transitions, { command: 'go', from: ['Q' as S], to: 'B' }],
      }),
    ).toThrow(/unknown state/);
    expect(() =>
      defineMachine({
        ...valid,
        transitions: [...valid.transitions, { command: 'go', from: ['B'], to: 'Q' as S }],
      }),
    ).toThrow(/unknown state/);
  });

  it('rejects terminal states that are not declared', () => {
    expect(() => defineMachine({ ...valid, terminal: ['Z'] as unknown as typeof valid.terminal })).toThrow(
      /terminal state/,
    );
  });

  it('rejects outgoing transitions from a terminal state', () => {
    expect(() =>
      defineMachine({
        ...valid,
        transitions: [...valid.transitions, { command: 'go', from: ['C'], to: 'B' }],
      }),
    ).toThrow(/terminal/);
  });

  it('rejects ambiguous transitions (same command from same state)', () => {
    expect(() =>
      defineMachine({
        ...valid,
        transitions: [...valid.transitions, { command: 'go', from: ['A'], to: 'X' }],
      }),
    ).toThrow(/ambiguous/);
  });

  it('rejects unreachable states', () => {
    expect(() =>
      defineMachine({ ...valid, transitions: valid.transitions.filter((t) => t.command !== 'cancel') }),
    ).toThrow(/unreachable/);
  });
});

describe('workflow engine: transitions', () => {
  const m = defineMachine(valid);

  it('resolves a valid transition', () => {
    expect(resolveTransition(m, 'A', 'go')).toEqual({
      ok: true,
      data: { from: 'A', to: 'B', command: 'go' },
    });
  });

  it('rejects a command that is not valid from the current state', () => {
    const r = resolveTransition(m, 'A', 'finish');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('INVALID_TRANSITION');
      expect(r.error.message).toContain("'finish'");
    }
  });

  it('rejects any command from a terminal state', () => {
    const r = resolveTransition(m, 'C', 'cancel');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.reasons).toContain('C is a terminal state');
  });

  it('lists allowed commands per state', () => {
    expect(allowedCommands(m, 'A').sort()).toEqual(['cancel', 'go']);
    expect(allowedCommands(m, 'C')).toEqual([]);
  });

  it('identifies terminal states', () => {
    expect(isTerminal(m, 'X')).toBe(true);
    expect(isTerminal(m, 'B')).toBe(false);
  });
});

describe('workflow engine: guards', () => {
  const pass: Guard<number> = () => ({ ok: true });
  const failWith =
    (code: 'FORBIDDEN' | 'PRECONDITION_FAILED' | 'CONFLICT', reason: string): Guard<number> =>
    () => ({ ok: false, code, reason });

  it('passes when every guard passes', () => {
    expect(runGuards(1, [pass, pass])).toEqual({ ok: true, data: undefined });
  });

  it('collects every failure reason and reports the first failing code', () => {
    const r = runGuards(1, [
      pass,
      failWith('FORBIDDEN', 'not an approver'),
      failWith('PRECONDITION_FAILED', 'missing QA'),
    ]);
    expect(r).toEqual({
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: 'Transition blocked by 2 guard(s).',
        reasons: ['not an approver', 'missing QA'],
      },
    });
  });

  it('passes when there are no guards', () => {
    expect(runGuards(1, []).ok).toBe(true);
  });
});
