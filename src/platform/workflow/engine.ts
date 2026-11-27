/**
 * Generic, table-driven state machine (docs/workflows/*).
 * Pure: no I/O. Role, evidence, policy and version checks are expressed as guards evaluated by use cases.
 */
import { fail, ok, type ErrorCode, type Result } from '../../shared/result';

export interface TransitionDef<S extends string, C extends string> {
  command: C;
  from: readonly S[];
  to: S;
}

export interface MachineDef<S extends string, C extends string> {
  name: string;
  initial: S;
  states: readonly S[];
  terminal: readonly S[];
  transitions: readonly TransitionDef<S, C>[];
}

export interface Machine<S extends string, C extends string> extends MachineDef<S, C> {
  /** Maps state, then command, to the target state. */
  readonly table: ReadonlyMap<S, ReadonlyMap<C, S>>;
}

export interface Transition<S extends string, C extends string> {
  from: S;
  to: S;
  command: C;
}

/** Validates the definition and throws on structural errors. These are programming errors, so they fail fast. */
export function defineMachine<S extends string, C extends string>(def: MachineDef<S, C>): Machine<S, C> {
  const states = new Set<S>();
  for (const s of def.states) {
    if (states.has(s)) throw new Error(`[${def.name}] duplicate state '${s}'`);
    states.add(s);
  }
  if (!states.has(def.initial))
    throw new Error(`[${def.name}] initial state '${def.initial}' is not declared`);
  for (const t of def.terminal) {
    if (!states.has(t)) throw new Error(`[${def.name}] terminal state '${t}' is not declared`);
  }
  const terminal = new Set<S>(def.terminal);

  const table = new Map<S, Map<C, S>>();
  for (const tr of def.transitions) {
    for (const s of [...tr.from, tr.to]) {
      if (!states.has(s))
        throw new Error(`[${def.name}] transition '${tr.command}' references unknown state '${s}'`);
    }
    for (const from of tr.from) {
      if (terminal.has(from)) {
        throw new Error(
          `[${def.name}] terminal state '${from}' cannot have outgoing transition '${tr.command}'`,
        );
      }
      const row = table.get(from) ?? new Map<C, S>();
      if (row.has(tr.command))
        throw new Error(`[${def.name}] ambiguous transition '${tr.command}' from '${from}'`);
      row.set(tr.command, tr.to);
      table.set(from, row);
    }
  }

  // Every state must be reachable from the initial state.
  const seen = new Set<S>([def.initial]);
  const queue: S[] = [def.initial];
  while (queue.length > 0) {
    const s = queue.shift() as S;
    for (const next of table.get(s)?.values() ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  const unreachable = def.states.filter((s) => !seen.has(s));
  if (unreachable.length > 0)
    throw new Error(`[${def.name}] unreachable state(s): ${unreachable.join(', ')}`);

  return { ...def, table };
}

export function resolveTransition<S extends string, C extends string>(
  machine: Machine<S, C>,
  current: S,
  command: C,
): Result<Transition<S, C>> {
  const to = machine.table.get(current)?.get(command);
  if (to === undefined) {
    const reasons = isTerminal(machine, current)
      ? [`${current} is a terminal state`]
      : [`Allowed from ${current}: ${allowedCommands(machine, current).join(', ') || 'none'}`];
    return fail(
      'INVALID_TRANSITION',
      `Command '${command}' is not allowed for ${machine.name} in state ${current}.`,
      reasons,
    );
  }
  return ok({ from: current, to, command });
}

export function allowedCommands<S extends string, C extends string>(machine: Machine<S, C>, current: S): C[] {
  return [...(machine.table.get(current)?.keys() ?? [])];
}

export function isTerminal<S extends string, C extends string>(machine: Machine<S, C>, state: S): boolean {
  return machine.terminal.includes(state);
}

export type GuardResult = { ok: true } | { ok: false; code: ErrorCode; reason: string };
export type Guard<Ctx> = (ctx: Ctx) => GuardResult;

/** Runs every guard so the user sees all blocking reasons at once. The first failure's code wins. */
export function runGuards<Ctx>(ctx: Ctx, guards: readonly Guard<Ctx>[]): Result<void> {
  const failures = guards.map((g) => g(ctx)).filter((r): r is Extract<GuardResult, { ok: false }> => !r.ok);
  const first = failures[0];
  if (!first) return ok(undefined);
  return fail(
    first.code,
    `Transition blocked by ${failures.length} guard(s).`,
    failures.map((f) => f.reason),
  );
}
