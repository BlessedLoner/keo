import { describe, expect, it } from 'vitest';
import { adminPage } from '../src/adminPage';

describe('The admin page', () => {
  it('has an Early access tab, and its script is valid JavaScript', async () => {
    const html = await adminPage({ SUPABASE_URL: 'https://db.test', SUPABASE_ANON_KEY: 'anon' }).text();
    expect(html).toContain('data-tab="waitlist">Early access</button>');
    const script = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)![1]!;
    // Throws on a syntax error (it is only compiled here, not run).
    expect(() => new Function(script)).not.toThrow();
    // The CSV keeps a cell that starts like a formula as text, and rows end with CRLF.
    expect(script).toContain("/^[=+\\-@]/.test(s)");
    expect(script).toContain(".join('\\r\\n')");
  });
});
