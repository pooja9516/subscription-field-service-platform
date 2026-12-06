import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, setAccessToken, setUnauthorizedHandler } from '../api/client';
import type { AuthResult, Profile, Role } from '../api/types';

const STORAGE_KEY = 'fs.session';

interface Session {
  token: string;
  expiresAt: number;
  profile: Profile;
}

interface AuthValue {
  profile: Profile | null;
  login(email: string, password: string): Promise<Profile>;
  register(input: { email: string; password: string; fullName: string; phone?: string; branchId: string }): Promise<Profile>;
  logout(): void;
  hasRole(...roles: Role[]): boolean;
}

const AuthContext = createContext<AuthValue | null>(null);

/**
 * Keeps the access token. It is stored in localStorage so an engineer who
 * reloads the app while offline is still signed in; the token is short-lived
 * (15 min by default) and the server re-checks the user on every request.
 * Trade-off documented in README "Known limitations" (httpOnly cookies would
 * remove XSS token theft).
 */
function loadSession(): Session | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as Session;
    return session.expiresAt > Date.now() ? session : null;
  } catch {
    return null;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(() => loadSession());

  const persist = useCallback((next: Session | null) => {
    setSession(next);
    setAccessToken(next?.token ?? null);
    if (next) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else localStorage.removeItem(STORAGE_KEY);
  }, []);

  const logout = useCallback(() => persist(null), [persist]);

  useEffect(() => {
    setAccessToken(session?.token ?? null);
    setUnauthorizedHandler(logout);
    return () => setUnauthorizedHandler(null);
  }, [session, logout]);

  // Log out when the token expires (the offline outbox stays in IndexedDB).
  useEffect(() => {
    if (!session) return;
    const timer = setTimeout(logout, Math.max(0, session.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [session, logout]);

  const start = useCallback(
    async (result: AuthResult) => {
      setAccessToken(result.accessToken);
      const profile = await api.get<Profile>('/auth/me');
      persist({ token: result.accessToken, expiresAt: Date.now() + result.expiresIn * 1000, profile });
      return profile;
    },
    [persist],
  );

  const value = useMemo<AuthValue>(
    () => ({
      profile: session?.profile ?? null,
      login: async (email, password) => start(await api.post<AuthResult>('/auth/login', { email, password })),
      register: async (input) => start(await api.post<AuthResult>('/auth/register', input)),
      logout,
      hasRole: (...roles) => !!session && roles.includes(session.profile.role),
    }),
    [session, start, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
