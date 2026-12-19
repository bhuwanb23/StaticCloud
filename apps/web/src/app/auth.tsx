import type { PublicUser } from "@staticcloud/shared";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { clearCsrfToken, setUnauthorizedHandler } from "../api/client.js";
import { bootstrapSession, loginUser, logoutUser } from "../services/auth.js";

export type AuthStatus = "loading" | "authenticated" | "anonymous";

export type AuthContextValue = {
  user: PublicUser | null;
  status: AuthStatus;
  login: (username: string, password: string) => Promise<PublicUser>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<PublicUser | null>;
  /** Drop local auth state without calling the API (session already gone). */
  clearSession: () => void;
};

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Session auth provider (Phase 7.2/7.3). Bootstraps from the HttpOnly
 * session cookie, seeds the in-memory CSRF token, and converts any 401
 * from an established session into a graceful redirect to login with a
 * return path (session-expiry recovery).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<PublicUser | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");
  const navigate = useNavigate();
  const location = useLocation();
  const statusRef = useRef<AuthStatus>("loading");
  const locationRef = useRef(location);
  locationRef.current = location;

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    let cancelled = false;
    bootstrapSession()
      .then((me) => {
        if (cancelled) return;
        setUser(me);
        setStatus("authenticated");
      })
      .catch(() => {
        if (cancelled) return;
        clearCsrfToken();
        setUser(null);
        setStatus("anonymous");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (statusRef.current !== "authenticated") return;
      clearCsrfToken();
      setUser(null);
      setStatus("anonymous");
      const here = locationRef.current;
      if (here.pathname.startsWith("/admin/login")) return;
      // Hand the reason to the login page via storage too: the route
      // guard's own redirect races this navigation and would drop
      // router state, but storage survives both.
      try {
        window.sessionStorage.setItem("sc-session-expired", "1");
      } catch {
        // non-fatal — router state below still applies in the common path
      }
      navigate("/admin/login", {
        replace: true,
        state: { from: `${here.pathname}${here.search}`, reason: "session-expired" },
      });
    });
    return () => setUnauthorizedHandler(null);
  }, [navigate]);

  const login = useCallback(async (username: string, password: string) => {
    await loginUser(username, password);
    const me = await bootstrapSession();
    setUser(me);
    setStatus("authenticated");
    return me;
  }, []);

  const logout = useCallback(async () => {
    await logoutUser().catch(() => undefined);
    clearCsrfToken();
    setUser(null);
    setStatus("anonymous");
    navigate("/admin/login", { replace: true });
  }, [navigate]);

  const refreshUser = useCallback(async () => {
    try {
      const me = await bootstrapSession();
      setUser(me);
      setStatus("authenticated");
      return me;
    } catch {
      clearCsrfToken();
      setUser(null);
      setStatus("anonymous");
      return null;
    }
  }, []);

  const clearSession = useCallback(() => {
    clearCsrfToken();
    setUser(null);
    setStatus("anonymous");
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, status, login, logout, refreshUser, clearSession }),
    [user, status, login, logout, refreshUser, clearSession],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within AuthProvider");
  return context;
}
