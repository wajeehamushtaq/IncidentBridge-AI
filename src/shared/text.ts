/**
 * Sanitizing for free text stored from users or simulators (docs/security/threat-model.md).
 * - Strips control characters (keeps newline and tab).
 * - Redacts common secret patterns before storage.
 * Output is always rendered as text, never as HTML.
 */
// eslint-disable-next-line no-control-regex -- intentionally matches control characters to strip them
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;
const SECRET_PATTERNS: RegExp[] = [
  /\b(api[_-]?key|token|secret|password|passwd|pwd)\s*[:=]\s*\S+/gi,
  /\bBearer\s+[A-Za-z0-9._~+/-]+=*/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, // JWT
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
];

export function sanitizeText(input: string, maxLength: number): string {
  let out = input.replace(CONTROL, '').trim();
  for (const p of SECRET_PATTERNS) out = out.replace(p, '[REDACTED]');
  return out.length > maxLength ? `${out.slice(0, maxLength - 1)}…` : out;
}
