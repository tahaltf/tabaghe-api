import type { Request, Response } from 'express';

/** HttpOnly session cookies — not readable by JS (XSS cannot exfiltrate). */
export const ACCESS_COOKIE = 'tabaghe_access';
export const REFRESH_COOKIE = 'tabaghe_refresh';
/** Stashed admin session while impersonating a user. */
export const IMP_ACCESS_COOKIE = 'tabaghe_imp_access';
export const IMP_REFRESH_COOKIE = 'tabaghe_imp_refresh';
/** Non-httpOnly UI flag so the client can show "exit impersonation". */
export const IMP_FLAG_COOKIE = 'tabaghe_impersonating';

const isProd = () => process.env.NODE_ENV === 'production';

function baseCookieOptions(maxAgeSec: number) {
  return {
    httpOnly: true,
    secure: isProd(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge: Math.max(1, maxAgeSec) * 1000,
  };
}

export function parseCookieHeader(
  cookieHeader: string | undefined,
): Record<string, string> {
  if (!cookieHeader?.trim()) return {};
  const out: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const raw = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

export function readCookie(req: Request, name: string): string | null {
  const cookies = (req as Request & { cookies?: Record<string, string> }).cookies;
  if (cookies && typeof cookies[name] === 'string' && cookies[name]) {
    return cookies[name];
  }
  const parsed = parseCookieHeader(req.headers?.cookie);
  return parsed[name] || null;
}

export function setAuthCookies(
  res: Response,
  tokens: { accessToken: string; refreshToken: string },
  ttl: { accessSec: number; refreshSec: number },
): void {
  res.cookie(ACCESS_COOKIE, tokens.accessToken, baseCookieOptions(ttl.accessSec));
  res.cookie(REFRESH_COOKIE, tokens.refreshToken, baseCookieOptions(ttl.refreshSec));
}

export function clearAuthCookies(res: Response): void {
  const clear = {
    httpOnly: true,
    secure: isProd(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 0,
  };
  res.cookie(ACCESS_COOKIE, '', clear);
  res.cookie(REFRESH_COOKIE, '', clear);
}

export function setImpersonationStashCookies(
  res: Response,
  adminTokens: { accessToken: string; refreshToken: string },
  ttl: { accessSec: number; refreshSec: number },
): void {
  res.cookie(IMP_ACCESS_COOKIE, adminTokens.accessToken, baseCookieOptions(ttl.accessSec));
  res.cookie(IMP_REFRESH_COOKIE, adminTokens.refreshToken, baseCookieOptions(ttl.refreshSec));
  res.cookie(IMP_FLAG_COOKIE, '1', {
    httpOnly: false,
    secure: isProd(),
    sameSite: 'lax',
    path: '/',
    maxAge: ttl.refreshSec * 1000,
  });
}

export function clearImpersonationCookies(res: Response): void {
  const clearHttpOnly = {
    httpOnly: true,
    secure: isProd(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 0,
  };
  const clearFlag = {
    httpOnly: false,
    secure: isProd(),
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 0,
  };
  res.cookie(IMP_ACCESS_COOKIE, '', clearHttpOnly);
  res.cookie(IMP_REFRESH_COOKIE, '', clearHttpOnly);
  res.cookie(IMP_FLAG_COOKIE, '', clearFlag);
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers?.authorization;
  if (!header || typeof header !== 'string') return null;
  const m = header.match(/^Bearer\s+(.+)$/i);
  return m?.[1]?.trim() || null;
}
