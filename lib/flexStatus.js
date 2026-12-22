// lib/flexStatus.js — one line saying whether the daily IBKR sync ran, and what it found.
//
// The sync (scheduler job flex-sync → /api/flex-sync) writes a note after every applying run, but the console
// only spoke up when something needed you. A quiet, healthy morning and a sync that had stopped
// running looked the same: nothing on screen. This reads the note and says which it is.
//
// WHEN A RUN IS MISSED. The workflow is scheduled for 12:00Z on weekdays and GitHub fires it late —
// 15:30–17:30Z in September 2026 — so a weekday's run is counted as missed only once 18:00Z has
// passed with no note written that UTC day. Weekends have no run and are never a miss.
export const RUN_DEADLINE_UTC_HOUR = 18;

// The most recent weekday deadline at or before `now`.
export function lastDeadline(now = new Date()) {
  const d = new Date(now);
  d.setUTCHours(RUN_DEADLINE_UTC_HOUR, 0, 0, 0);
  if (d > now) d.setUTCDate(d.getUTCDate() - 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() - 1);
  return d;
}

const ago = (ms) => {
  const h = Math.floor(ms / 3600e3);
  if (h < 1) return 'just now';
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
};

// ── WHEN IBKR REFUSES (19 Dec 2026) ──
// The Flex token expired on 17 Dec and every run after it failed with "1012: Token has expired".
// Nothing on screen said so: a failed run wrote no note, so the console showed the last good one,
// and the book quietly stopped taking fills. A failed scheduled run now writes `failure` into the
// note (api/flex-sync.js), and the line says what broke and what to do.
export const TOKEN_WARN_DAYS = 14;
export function flexFailureKind(error) {
  const e = String(error || '');
  if (/\b1012\b|token has expired/i.test(e)) return 'token-expired';
  if (/\b1015\b|token is invalid/i.test(e)) return 'token-invalid';
  if (/\b1003\b|statement is not available/i.test(e)) return 'not-ready';
  return 'other';
}
const FIX = {
  'token-expired': 'the Flex token has expired: Client Portal › Flex Queries › Flex Web Service › Generate New Token, then IBKR_FLEX_TOKEN in Vercel and redeploy',
  'token-invalid': 'IBKR does not recognise the Flex token: check IBKR_FLEX_TOKEN in Vercel matches the newest token, then redeploy',
};
// THE TOKEN'S EXPIRY, KEPT HERE (Stu, 22 Dec 2026): the token renewed on 19 Dec 2026 runs a year.
// When it is renewed again, change this date in the same edit as the Vercel token. The environment
// variable IBKR_FLEX_TOKEN_EXPIRES, where set, still wins.
export const FLEX_TOKEN_EXPIRES = '2027-12-19';
export const flexTokenExpires = (env = process.env) => String(env?.IBKR_FLEX_TOKEN_EXPIRES || '').trim() || FLEX_TOKEN_EXPIRES;
// Days until the token's expiry date (YYYY-MM-DD), or null when not a date.
export function tokenDaysLeft(expires, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(expires || ''))) return null;
  return Math.floor((Date.parse(`${expires}T00:00:00Z`) - now.getTime()) / 864e5);
}

// { tone: 'ok' | 'warn', text, title } — `note` is the stored flex note (api/flex-sync.js noteOf).
export function syncStatus(note, { now = new Date() } = {}) {
  const f = note?.failure;
  if (f?.at && !(note.at && Date.parse(note.at) > Date.parse(f.at))) {
    const kind = f.kind || flexFailureKind(f.error);
    const since = String(f.since || f.at).slice(0, 10);
    return { tone: 'warn', text: `⚠ IBKR sync failing since ${since} — ${FIX[kind] || String(f.error || 'IBKR refused the request').slice(0, 120)}`,
      title: `Last attempt ${f.at}: ${String(f.error || '').slice(0, 200)}${note.at ? ` · last good run ${note.at}` : ''}` };
  }
  if (!note?.at || !Number.isFinite(Date.parse(note.at))) {
    return { tone: 'warn', text: 'IBKR sync has not reported yet', title: 'No note from the daily reconciliation has been stored.' };
  }
  const left = tokenDaysLeft(note.tokenExpires, now);
  if (left != null && left <= TOKEN_WARN_DAYS) {
    const s = syncStatus({ ...note, tokenExpires: null }, { now });
    return { ...s, tone: 'warn', text: `⚠ Flex token ${left < 0 ? 'has expired' : `expires in ${left} day${left === 1 ? '' : 's'}`} (${note.tokenExpires}) · ${s.text}` };
  }
  const at = new Date(note.at);
  const due = lastDeadline(now);
  const dayStart = new Date(Date.UTC(due.getUTCFullYear(), due.getUTCMonth(), due.getUTCDate()));
  const missed = at < dayStart;
  const needs = note.needsYou?.length || 0;
  const bits = [`IBKR synced ${ago(now - at)}`];
  if (note.asOf) bits.push(`statement ${note.asOf}`);
  if (note.agree != null && note.positions != null) bits.push(`${note.agree} of ${note.positions} positions agree`);
  if (note.discarded) bits.push('batch not applied');
  else if (note.held) bits.push('applied, some held back');
  else if (needs) bits.push(`${needs} need${needs === 1 ? 's' : ''} you`);
  else if (note.applied) bits.push('changes applied');
  else bits.push('nothing new');
  if (missed) bits.unshift(`⚠ no sync since ${String(note.at).slice(0, 10)} — the ${due.toISOString().slice(0, 10)} run is missing`);
  return {
    tone: missed || needs || note.discarded || note.held ? 'warn' : 'ok',
    text: missed ? bits.slice(0, 2).join(' · ') : bits.join(' · '),
    title: note.summary ? `Last run ${note.at} — ${note.summary}` : `Last run ${note.at}`,
  };
}
