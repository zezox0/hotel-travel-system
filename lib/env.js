/* Minimal .env loader + persistent session secret (no extra dependency). */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m || m[1] in process.env) continue;
    let v = m[2];
    if (/^["']/.test(v)) v = v.replace(/^(["'])(.*)\1.*$/, '$2'); // quoted value
    else v = v.replace(/\s+#.*$/, '').trim();                        // strip inline comment
    process.env[m[1]] = v;
  }
}
if (!process.env.SESSION_SECRET) {
  const dir = path.join(__dirname, '..', 'data');
  const f = path.join(dir, '.session-secret');
  fs.mkdirSync(dir, { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(48).toString('hex'), { mode: 0o600 });
  process.env.SESSION_SECRET = fs.readFileSync(f, 'utf8').trim();
}
