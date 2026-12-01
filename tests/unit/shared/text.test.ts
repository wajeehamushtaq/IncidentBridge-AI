import { describe, expect, it } from 'vitest';
import { sanitizeText } from '../../../src/shared/text';

describe('sanitizeText (threat model: redaction + output safety)', () => {
  it('redacts secrets and tokens', () => {
    expect(sanitizeText('api_key=abc123 and token: xyz', 200)).toBe('[REDACTED] and [REDACTED]');
    expect(sanitizeText('Authorization: Bearer abc.def.ghi', 200)).toBe('Authorization: [REDACTED]');
    expect(sanitizeText('jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4', 200)).toBe(
      'jwt [REDACTED]',
    );
    // Synthetic AWS-style key id, assembled at runtime so secret scanners don't flag the fixture.
    const fakeAwsKeyId = ['AKIA', 'EXAMPLE', 'FAKE', 'KEY1'].join('').padEnd(20, 'X');
    expect(sanitizeText(`key ${fakeAwsKeyId}`, 200)).toBe('key [REDACTED]');
  });
  it('strips control characters but keeps newlines, and truncates', () => {
    expect(sanitizeText('a\u0000b\nc\u0007', 200)).toBe('ab\nc');
    expect(sanitizeText('abcdefghij', 5)).toBe('abcd…');
  });
  it('leaves HTML as inert text (rendered as text nodes by the UI)', () => {
    expect(sanitizeText('<img src=x onerror=alert(1)>', 200)).toBe('<img src=x onerror=alert(1)>');
  });
});
