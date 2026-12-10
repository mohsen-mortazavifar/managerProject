"use client";

import { useEffect } from "react";

const TOKEN_KEY = "repairMasterAccessToken";
const CHECK_INTERVAL_MS = 15_000;

type TokenPayload = {
  exp?: number;
  isPlatformUser?: boolean;
  isSystemAdmin?: boolean;
};

function readTokenPayload(token: string): TokenPayload | null {
  try {
    const encoded = token.split(".")[1];
    if (!encoded) return null;
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const decoded = window.atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "="));
    return JSON.parse(decoded) as TokenPayload;
  } catch {
    return null;
  }
}

function getLoginPath(token: string): string {
  const payload = readTokenPayload(token);
  return payload?.isPlatformUser || payload?.isSystemAdmin ? "/login" : "/owner-login";
}

export default function AuthSessionMonitor() {
  useEffect(() => {
    let expired = false;

    const expire = (token: string) => {
      if (expired) return;
      expired = true;
      sessionStorage.removeItem(TOKEN_KEY);
      const loginPath = getLoginPath(token);
      if (window.location.pathname !== loginPath) {
        window.location.replace(loginPath);
      } else {
        window.location.reload();
      }
    };

    const getCurrentToken = () => sessionStorage.getItem(TOKEN_KEY);

    const checkExpiration = () => {
      const token = getCurrentToken();
      if (!token) return;
      const payload = readTokenPayload(token);
      if (!payload || typeof payload.exp !== "number" || payload.exp * 1000 <= Date.now()) {
        expire(token);
      }
    };

    const originalFetch = window.fetch.bind(window);
    const wrappedFetch: typeof window.fetch = async (input, init) => {
      const response = await originalFetch(input, init);
      if (response.status === 401) {
        const requestHeaders = new Headers(
          input instanceof Request ? input.headers : undefined,
        );
        new Headers(init?.headers).forEach((value, key) => requestHeaders.set(key, value));
        const authorization = requestHeaders.get("authorization");
        const match = authorization?.match(/^Bearer\s+(.+)$/i);
        const currentToken = getCurrentToken();
        if (match && currentToken && match[1] === currentToken) {
          expire(currentToken);
        }
      }
      return response;
    };

    window.fetch = wrappedFetch;
    checkExpiration();
    const intervalId = window.setInterval(checkExpiration, CHECK_INTERVAL_MS);

    const handleVisibility = () => {
      if (document.visibilityState === "visible") checkExpiration();
    };
    window.addEventListener("focus", checkExpiration);
    window.addEventListener("pageshow", checkExpiration);
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      window.fetch = originalFetch;
      window.clearInterval(intervalId);
      window.removeEventListener("focus", checkExpiration);
      window.removeEventListener("pageshow", checkExpiration);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  return null;
}
