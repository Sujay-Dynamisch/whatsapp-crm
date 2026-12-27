import { describe, expect, it } from 'vitest';

import { hasAuthCookie, isTransientAuthError, sessionVerdict } from './session-policy';

const DAY = 864e5;
const NOW = Date.parse('2026-12-04T10:00:00Z');

describe('sessionVerdict', () => {
  it('starts, keeps and ends a session at 30 days', () => {
    expect(sessionVerdict('u1', undefined, NOW)).toBe('start');
    expect(sessionVerdict('u1', `u1.${NOW - 10 * DAY}`, NOW)).toBe('ok');
    expect(sessionVerdict('u1', `u1.${NOW - 30 * DAY + 1000}`, NOW)).toBe('ok');
    expect(sessionVerdict('u1', `u1.${NOW - 30 * DAY - 1000}`, NOW)).toBe('expired');
  });
  it('another user or a broken / future mark restarts it', () => {
    expect(sessionVerdict('u2', `u1.${NOW - 40 * DAY}`, NOW)).toBe('start');
    expect(sessionVerdict('u1', 'garbage', NOW)).toBe('start');
    expect(sessionVerdict('u1', `u1.${NOW + 5 * DAY}`, NOW)).toBe('start');
  });
  it('signed out: clears a leftover mark', () => {
    expect(sessionVerdict(null, `u1.${NOW}`, NOW)).toBe('clear');
    expect(sessionVerdict(null, undefined, NOW)).toBe('ok');
  });
});

describe('isTransientAuthError', () => {
  it('outages are transient; invalid sessions are not', () => {
    expect(isTransientAuthError({ name: 'AuthRetryableFetchError', status: 0 })).toBe(true);
    expect(isTransientAuthError({ name: 'AuthApiError', status: 502 })).toBe(true);
    expect(isTransientAuthError({ name: 'AuthApiError', status: 429 })).toBe(true);
    expect(isTransientAuthError({ name: 'AuthApiError', status: 400 })).toBe(false); // bad refresh token
    expect(isTransientAuthError({ name: 'AuthApiError', status: 403 })).toBe(false); // banned user
    expect(isTransientAuthError({ name: 'AuthSessionMissingError', status: 400 })).toBe(false);
    expect(isTransientAuthError(null)).toBe(false);
  });
});

describe('hasAuthCookie', () => {
  it('finds the Supabase session cookie, chunked or not', () => {
    expect(hasAuthCookie([{ name: 'sb-rctz-auth-token' }])).toBe(true);
    expect(hasAuthCookie([{ name: 'sb-rctz-auth-token.0' }, { name: 'sb-rctz-auth-token.1' }])).toBe(true);
    expect(hasAuthCookie([{ name: 'wa_session_start' }])).toBe(false);
  });
});
