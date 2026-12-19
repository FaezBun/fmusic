import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DAY = 86400000;
export const SESSION_DAYS = 365;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest();
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/** Secret is stored in the data dir so sessions survive restarts. */
export function resolveSecret(dataDir) {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const file = path.join(dataDir, '.session-secret');
  try {
    return fs.readFileSync(file, 'utf8').trim();
  } catch {
    const secret = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}

export function createAuth({ user, password, secret }) {
  // username list dipisah koma, bandingan tak kira besar/kecil huruf:
  // "dengar" turut menerima "Dengar"
  const userHashes = String(user)
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean)
    .map((u) => sha256(u));
  const passHash = sha256(password);

  const sign = (msg) => crypto.createHmac('sha256', secret).update(msg).digest('hex');

  return {
    verify(u, p) {
      const uh = sha256(String(u ?? '').trim().toLowerCase());
      const okUser = userHashes.some((h) => safeEqual(uh, h));
      const okPass = safeEqual(sha256(String(p ?? '')), passHash);
      return okUser && okPass;
    },
    issue() {
      const exp = Date.now() + SESSION_DAYS * DAY;
      return { value: `${exp}.${sign('s:' + exp)}`, maxAge: SESSION_DAYS * DAY };
    },
    check(value) {
      const [exp, sig] = String(value ?? '').split('.');
      if (!exp || !sig) return false;
      if (Number(exp) < Date.now()) return false;
      return safeEqual(sig, sign('s:' + exp));
    },
  };
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
