import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  AdminApiError,
  adminFetch,
  getStoredAdminToken,
  setStoredAdminToken,
} from "../api/admin-client";

export type AdminProfile = {
  id: number;
  user_id: number;
  email: string;
  display_name: string;
  role: string;
  mfa_verified?: boolean;
};

export type AdminAuthState =
  | { status: "loading" }
  | { status: "anonymous" }
  | {
      status: "pending_mfa";
      token: string;
      mfaEnrolled: boolean;
      admin: AdminProfile;
    }
  | { status: "authenticated"; token: string; admin: AdminProfile };

type AdminAuthContextValue = {
  state: AdminAuthState;
  login: (
    email: string,
    password: string,
    turnstileToken?: string,
  ) => Promise<void>;
  enrollMfa: () => Promise<{ secret: string; otpauth_uri: string }>;
  verifyMfa: (code: string) => Promise<void>;
  logout: () => Promise<void>;
};

const AdminAuthContext = createContext<AdminAuthContextValue | null>(null);

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AdminAuthState>({ status: "loading" });

  const clearSession = useCallback(() => {
    setStoredAdminToken(null);
    setState({ status: "anonymous" });
  }, []);

  useEffect(() => {
    const token = getStoredAdminToken();
    if (!token) {
      setState({ status: "anonymous" });
      return;
    }
    adminFetch<{ admin: AdminProfile }>("/auth/me", {
      token,
      onUnauthorized: clearSession,
    })
      .then((res) => {
        setState({ status: "authenticated", token, admin: res.admin });
      })
      .catch((err) => {
        if (
          err instanceof AdminApiError &&
          err.status === 403 &&
          err.detail.toLowerCase().includes("mfa")
        ) {
          clearSession();
        } else {
          clearSession();
        }
      });
  }, [clearSession]);

  const login = useCallback(
    async (email: string, password: string, turnstileToken?: string) => {
      const res = await adminFetch<{
        access_token: string;
        mfa_enrolled: boolean;
        admin: AdminProfile;
      }>("/auth/login", {
        method: "POST",
        token: null,
        body: {
          email: email.trim(),
          password,
          ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
        },
      });
      setStoredAdminToken(res.access_token);
      setState({
        status: "pending_mfa",
        token: res.access_token,
        mfaEnrolled: res.mfa_enrolled,
        admin: res.admin,
      });
    },
    [],
  );

  const enrollMfa = useCallback(async () => {
    if (state.status !== "pending_mfa") {
      throw new AdminApiError(400, "No pending MFA session.");
    }
    return await adminFetch<{ secret: string; otpauth_uri: string }>(
      "/auth/mfa/enroll",
      {
        method: "POST",
        token: state.token,
        onUnauthorized: clearSession,
      },
    );
  }, [state, clearSession]);

  const verifyMfa = useCallback(
    async (code: string) => {
      if (state.status !== "pending_mfa") {
        throw new AdminApiError(400, "No pending MFA session.");
      }
      const res = await adminFetch<{ verified: boolean; admin: AdminProfile }>(
        "/auth/mfa/verify",
        {
          method: "POST",
          token: state.token,
          body: { code: code.trim() },
          onUnauthorized: clearSession,
        },
      );
      setState({
        status: "authenticated",
        token: state.token,
        admin: res.admin,
      });
    },
    [state, clearSession],
  );

  const logout = useCallback(async () => {
    const token =
      state.status === "authenticated" || state.status === "pending_mfa"
        ? state.token
        : getStoredAdminToken();
    if (token) {
      await adminFetch("/auth/logout", { method: "POST", token }).catch(
        () => undefined,
      );
    }
    clearSession();
  }, [state, clearSession]);

  return (
    <AdminAuthContext.Provider
      value={{ state, login, enrollMfa, verifyMfa, logout }}
    >
      {children}
    </AdminAuthContext.Provider>
  );
}

export function useAdminAuth(): AdminAuthContextValue {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) {
    throw new Error("useAdminAuth must be used inside AdminAuthProvider");
  }
  return ctx;
}
