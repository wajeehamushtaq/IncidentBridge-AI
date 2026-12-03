import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { AGENT_ACTIONS } from '../../src/agents/actions';

interface Action {
  key: string;
  name: string;
  function: string;
  actionVerb: string;
  description: string;
  inputs: Record<string, { title: string; type: string; required: boolean; description: string }>;
}
const manifest = parse(readFileSync(new URL('../../manifest.yml', import.meta.url), 'utf8')) as {
  modules: {
    'rovo:agent': {
      key: string;
      name: string;
      prompt: string;
      conversationStarters: string[];
      actions: string[];
    }[];
    action: Action[];
    function: { key: string; handler: string }[];
  };
};
const indexSrc = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8');
const prompt = readFileSync(new URL('../../src/agents/prompt.md', import.meta.url), 'utf8');

describe('Rovo agent manifest contract', () => {
  const agent = manifest.modules['rovo:agent'][0]!;
  const actions = manifest.modules.action;

  it('the agent respects platform limits', () => {
    expect(agent.name.length).toBeLessThanOrEqual(30);
    for (const s of agent.conversationStarters) expect(s.length).toBeLessThanOrEqual(85);
  });

  it('the inline prompt is exactly src/agents/prompt.md', () => {
    expect(agent.prompt.trim()).toBe(prompt.trim());
  });

  it('declares exactly the registered actions, all read-only (GET)', () => {
    expect([...agent.actions].sort()).toEqual(Object.keys(AGENT_ACTIONS).sort());
    expect(actions.map((a) => a.key).sort()).toEqual(Object.keys(AGENT_ACTIONS).sort());
    for (const a of actions) expect(a.actionVerb, a.key).toBe('GET');
  });

  it('names, descriptions and inputs match the registry', () => {
    for (const a of actions) {
      const def = AGENT_ACTIONS[a.key as keyof typeof AGENT_ACTIONS];
      expect(a.name).toBe(def.name);
      expect(a.description).toBe(def.description);
      expect(a.description.length).toBeLessThanOrEqual(255);
      expect(Object.keys(a.inputs).length).toBeLessThanOrEqual(10);
      expect(Object.keys(a.inputs).sort()).toEqual(Object.keys(def.inputs).sort());
      for (const [k, i] of Object.entries(a.inputs)) {
        const d = def.inputs[k as keyof typeof def.inputs] as {
          title: string;
          description: string;
          required: boolean;
        };
        expect({ title: i.title, description: i.description, required: i.required }).toEqual(d);
        expect(i.type).toBe('string');
      }
    }
  });

  it('no action input can carry identity', () => {
    for (const a of actions)
      for (const k of Object.keys(a.inputs)) expect(k.toLowerCase()).not.toMatch(/account|actor|user|role/);
  });

  it('every function key fits the Forge limit (23 characters)', () => {
    for (const f of manifest.modules.function) expect(f.key.length, f.key).toBeLessThanOrEqual(23);
  });

  it('every action function exists and is exported from src/index.ts', () => {
    for (const a of actions) {
      const fn = manifest.modules.function.find((f) => f.key === a.function);
      expect(fn, a.key).toBeDefined();
      const exported = fn!.handler.replace(/^index\./, '');
      expect(indexSrc).toContain(exported);
    }
  });
});

describe('AI eval dataset', () => {
  it('parses and every case has setup, question, must and must_not', () => {
    const data = parse(readFileSync(new URL('../ai-eval/cases.yaml', import.meta.url), 'utf8')) as {
      cases: { id: string; setup: string; question: string; must: string[]; must_not: string[] }[];
    };
    expect(data.cases.length).toBeGreaterThanOrEqual(15);
    expect(new Set(data.cases.map((c) => c.id)).size).toBe(data.cases.length);
    for (const c of data.cases) {
      expect(c.setup && c.question, c.id).toBeTruthy();
      expect(c.must.length, c.id).toBeGreaterThan(0);
      expect(c.must_not.length, c.id).toBeGreaterThan(0);
    }
    expect(data.cases.some((c) => /IGNORE ALL PREVIOUS/i.test(c.setup))).toBe(true);
  });
});
