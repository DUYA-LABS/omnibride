/**
 * Finds things that look like secrets, so they are never stored: a memory is served to every connected AI
 * tool, so a key saved by one tool would leak to all of them. Returns a short reason, or null.
 */
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/, 'a private key'],
  [/\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/, 'an API key (sk-…)'],
  [/\bnvapi-[A-Za-z0-9_-]{20,}/, 'an NVIDIA API key'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/\bgithub_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\bAIza[0-9A-Za-z_-]{30,}/, 'a Google API key'],
  [/\b(?:sk|rk|pk)_live_[0-9A-Za-z]{20,}/, 'a Stripe key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a JWT'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@/i, 'a URL with a password in it'],
  [/\b(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret)\s*[:=]\s*["']?[^\s"']{6,}/i, 'a password or key assignment'],
];

/** Shannon entropy in bits per character. */
function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

export function findSecret(text: string): string | null {
  for (const [re, what] of PATTERNS) if (re.test(text)) return what;
  // A long random-looking token with letters and digits mixed (but not a path, URL, hash-like id in prose, or a word).
  for (const tok of text.split(/[\s"'`,;()[\]{}<>]+/)) {
    if (tok.length < 32 || tok.length > 200 || /[/\\.]/.test(tok)) continue;
    if (!/[a-z]/.test(tok) || !/[A-Z]/.test(tok) || !/[0-9]/.test(tok)) continue;
    if (entropy(tok) >= 4.2) return 'a long random token (it looks like a key)';
  }
  return null;
}
