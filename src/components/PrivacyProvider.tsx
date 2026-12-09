"use client";

import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
  type ReactNode,
} from "react";

const STORAGE_KEY = "vestra:privacy-mode";
const COOKIE_NAME = "vestra_privacy_mode";
const PRIVACY_EVENT = "vestra:privacy-mode-change";

export interface PrivacyContextValue {
  privacyMode: boolean;
  setPrivacyMode: (enabled: boolean) => void;
  togglePrivacyMode: () => void;
}

const PrivacyContext = createContext<PrivacyContextValue | null>(null);

function readPrivacySnapshot(fallback = false): boolean {
  if (typeof window === "undefined") {
    return fallback;
  }
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    if (stored === "true" || stored === "1") {
      return true;
    }
    if (stored === "false" || stored === "0") {
      return false;
    }
  } catch {
    // Ignore storage access errors in restricted contexts
  }

  const cookiePair = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`));
  if (cookiePair === `${COOKIE_NAME}=1`) {
    return true;
  }
  if (cookiePair === `${COOKIE_NAME}=0`) {
    return false;
  }
  return fallback;
}

function persistPrivacyPreference(enabled: boolean): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage access errors
  }
  document.cookie = `${COOKIE_NAME}=${enabled ? "1" : "0"}; Path=/; SameSite=Lax; Max-Age=31536000`;
  window.dispatchEvent(new Event(PRIVACY_EVENT));
}

function subscribePrivacyStore(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") {
    return () => {};
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === STORAGE_KEY) {
      onStoreChange();
    }
  };
  window.addEventListener("storage", handleStorage);
  window.addEventListener(PRIVACY_EVENT, onStoreChange);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(PRIVACY_EVENT, onStoreChange);
  };
}

export function PrivacyProvider({
  children,
  defaultEnabled = false,
}: {
  children: ReactNode;
  defaultEnabled?: boolean;
}) {
  const privacyMode = useSyncExternalStore(
    subscribePrivacyStore,
    () => readPrivacySnapshot(defaultEnabled),
    () => defaultEnabled,
  );

  const setPrivacyMode = useCallback((enabled: boolean) => {
    persistPrivacyPreference(enabled);
  }, []);

  const togglePrivacyMode = useCallback(() => {
    const next = !readPrivacySnapshot(defaultEnabled);
    persistPrivacyPreference(next);
  }, [defaultEnabled]);

  return (
    <PrivacyContext.Provider
      value={{ privacyMode, setPrivacyMode, togglePrivacyMode }}
    >
      {children}
    </PrivacyContext.Provider>
  );
}

export function usePrivacyMode(): PrivacyContextValue {
  const ctx = useContext(PrivacyContext);
  if (!ctx) {
    throw new Error("usePrivacyMode must be used within a PrivacyProvider");
  }
  return ctx;
}

export function MonetaryValue({
  value,
  currency = "PLN",
  className = "",
}: {
  value: string;
  currency?: string;
  className?: string;
}) {
  const { privacyMode } = usePrivacyMode();
  if (privacyMode) {
    return (
      <span
        data-monetary="true"
        data-masked="true"
        className={`ui-tabular ui-privacy-mask ${className}`.trim()}
      >
        {currency ? `•••• ${currency}` : "••••"}
      </span>
    );
  }
  return (
    <span
      data-monetary="true"
      data-masked="false"
      className={`ui-tabular ${className}`.trim()}
    >
      {value}
    </span>
  );
}
