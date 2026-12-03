/**
 * Finds things that look like secrets, so they are never stored: a memory is served to every connected AI
 * tool, so a key saved by one tool would leak to all of them. Returns a short reason, or null.
 *
 * Two kinds of mistake matter: storing a real key (the worse one), and refusing ordinary developer text such as
 * "api_key: string" or "read it from process.env.API_KEY" (which teaches people to work around the check).
 */
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/, 'a private key'],
  [/(?<![A-Za-z0-9])sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/, 'an API key (sk-…)'],
  [/(?<![A-Za-z0-9])nvapi-[A-Za-z0-9_-]{20,}/, 'an NVIDIA API key'],
  [/(?<![A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{30,}/, 'a GitHub token'],
  [/(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}/, 'a GitLab token'],
  [/(?<![A-Za-z0-9])npm_[A-Za-z0-9]{30,}/, 'an npm token'],
  [/(?<![A-Za-z0-9])xox[abposr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/, 'an AWS access key'],
  [/(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/, 'a Google API key'],
  [/(?<![A-Za-z0-9])(?:sk|rk|pk)_(?:live|test)_[0-9A-Za-z]{20,}/, 'a Stripe key'],
  [/(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a JWT'],
  [/\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]{3,}@/i, 'a URL with a password in it'],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{20,}=*/, 'a bearer token'],
];

// A key-like name (DB_PASSWORD, apiKey, client-secret, AWS_SECRET_ACCESS_KEY, token, dsn ...) assigned a value.
// The name and value lengths are bounded, so a long input cannot make the regex backtrack for long (no ReDoS);
// the name is then tested for a key-like word on its own.
const ASSIGNMENT = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9_.-]{0,79})\s{0,3}[:=]\s{0,3}["'`]?([^\s"'`,;)}\]]{1,300})/g;
const KEY_NAME = /(?:^|[_.-])pass(?:$|[_.-])|password|passwd|pwd|secret|api[_-]?key|apikey|access[_-]?key|private[_-]?key|token|credential|dsn|auth/i;

/** Values that are clearly not a secret: exact placeholder or type words, or a reference to where the secret lives. */
function harmlessValue(v: string): boolean {
  if (v.length < 6) return true;
  if (/^(?:string|number|boolean|bigint|any|unknown|null|undefined|true|false|none|required|optional|redacted|changeme|example|placeholder|x{3,}|\*+|\.\.\.)$/i.test(v)) return true;
  if (/^(?:process\.env\.|os\.environ|os\.getenv|import\.meta\.env\.|\$\{|\$[A-Z_]{2,}|<[^>]+>|\{\{)/.test(v)) return true;
  // Another setting's NAME, e.g. password=DB_PASSWORD (a reference, not the value).
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(v) && /(?:KEY|SECRET|TOKEN|PASSWORD|PASS|PWD|DSN|URL|CREDENTIALS?)$/.test(v)) return true;
  // A path with at least two segments (pwd: /home/me/code).
  if (/^(?:~|\.{1,2})?\/[^/]+\/|^[a-z]:[\\/][^\\/]+[\\/]/i.test(v)) return true;
  return false;
}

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

/** CamelCase identifiers like useInfiniteDashboardQueryV2 split into word-like parts; random keys do not. */
function looksLikeIdentifier(tok: string): boolean {
  const parts = tok.split(/(?<=[a-z0-9])(?=[A-Z])|[_:-]/).filter(Boolean);
  if (parts.length < 3) return false;
  const wordy = parts.filter((p) => /^[A-Z]?[a-z]+[0-9]{0,4}$|^[A-Z]{1,5}[0-9]{0,4}$|^[0-9]{1,4}$/.test(p)).length;
  return wordy / parts.length >= 0.8;
}

function randomLooking(tok: string): boolean {
  if (tok.length < 24 || tok.length > 300) return false;
  if (/^[0-9a-f]{32,}$/i.test(tok)) return true; // a long hex key (only reached after a key-like name)
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/].filter((r) => r.test(tok)).length;
  if (kinds < 2) return false;
  if (looksLikeIdentifier(tok)) return false;
  return entropy(tok) >= 4.0;
}

export function findSecret(input: string): string | null {
  // Trimmed first, the same as the stored text, so the scanned part always covers everything that could be stored
  // (stored text is at most 2,000 characters); the bound keeps this fast on any input.
  const trimmed = input.trim();
  const text = trimmed.length > 6000 ? trimmed.slice(0, 6000) : trimmed;
  for (const [re, what] of PATTERNS) if (re.test(text)) return what;

  // When a name is not key-like ("env: DB_PASSWORD=..."), scanning resumes right after that name, so its "value"
  // is examined as a possible assignment of its own instead of being skipped.
  const re = new RegExp(ASSIGNMENT.source, 'g');
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (KEY_NAME.test(m[1]!)) {
      if (!harmlessValue(m[2]!)) return 'a password or key assignment';
    } else {
      re.lastIndex = m.index + m[1]!.length;
    }
  }

  // A long random-looking token on its own (not a commit hash, which is lowercase hex without a key-like name).
  for (const tok of text.split(/[\s"'`,;()[\]{}<>=]+/)) {
    if (tok.length < 32 || /^[0-9a-f]+$/.test(tok) || /^(?:https?:|[./~])/.test(tok) || /\.[a-z]{2,4}$/i.test(tok)) continue;
    if (!/[a-z]/.test(tok) || !/[A-Z]/.test(tok) || !/[0-9]/.test(tok)) continue;
    if (randomLooking(tok) && entropy(tok) >= 4.3) return 'a long random token (it looks like a key)';
  }
  return null;
}
