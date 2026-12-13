import { getErrorMessage } from "@tad/services";
import { useState, useEffect, useCallback, useRef } from "react";
import { useAuth } from "@tad/ui";
import { getErrorResponse } from "../lib/error-response";
import api from "@tad/services";

export interface DriverHubData {
  driverId: string;
  driverName: string;
  balance: number;
  projectedEarnings: number;
  activeAds: number;
  activeSlots: number;
  maxSlots: number;
  subscriptionPaid: boolean;
  subscriptionStatus: string;
  deviceId: string | null;
  gpsPoints: number;
  adsPlayed: number;
  contractAccepted: boolean;
  agreementVersion: string | null;
  onboardingStatus: string;
  bankAccountConfigured: boolean;
}

const MAX_DRIVER_SLOTS = 15;

const toNumber = (value: unknown, fallback = 0): number => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
};

const normalizeHubData = (input: unknown): DriverHubData => {
  const raw =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)
      : {};
  const activeAds = toNumber(raw?.activeAds, 0);

  return {
    driverId: String(raw?.driverId || ""),
    driverName: String(raw?.driverName || "Conductor"),
    balance: toNumber(raw?.balance, 0),
    projectedEarnings: toNumber(raw?.projectedEarnings, 0),
    activeAds,
    activeSlots: Math.max(0, Math.min(MAX_DRIVER_SLOTS, activeAds)),
    maxSlots: MAX_DRIVER_SLOTS,
    subscriptionPaid: Boolean(raw?.subscriptionPaid),
    subscriptionStatus: String(raw?.subscriptionStatus || "UNKNOWN"),
    deviceId: raw?.deviceId ? String(raw.deviceId) : null,
    gpsPoints: toNumber(raw?.gpsPoints, 0),
    adsPlayed: toNumber(raw?.adsPlayed, 0),
    contractAccepted: Boolean(raw?.contractAccepted),
    agreementVersion: raw?.agreementVersion
      ? String(raw.agreementVersion)
      : null,
    onboardingStatus: String(raw?.onboardingStatus || "UNKNOWN"),
    bankAccountConfigured: Boolean(raw?.bankAccountConfigured),
  };
};

const HUB_CACHE_KEY = "TAD_DRIVER_HUB_CACHE";

// Local identity is only a cache partition hint, never API authorization.
function driverIdOf(identity: unknown): string | null {
  if (
    typeof identity !== "object" ||
    identity === null ||
    !("role" in identity) ||
    identity.role !== "DRIVER" ||
    !("entityId" in identity) ||
    typeof identity.entityId !== "string" ||
    !identity.entityId.trim()
  ) {
    return null;
  }
  return identity.entityId;
}

function readLocalDriverId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    if (!localStorage.getItem("tad_driver_token")) return null;
    const raw = localStorage.getItem("tad_driver_user");
    return raw ? driverIdOf(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function resolveCacheOwner(
  sessionIdentity: unknown,
  hasSession: boolean,
): string | null {
  const local = readLocalDriverId();
  if (!hasSession) return local;
  const current = driverIdOf(sessionIdentity);
  if (!current || (local && local !== current)) return null;
  return current;
}

const readHubCache = (owner: string | null): DriverHubData | null => {
  if (!owner || typeof window === "undefined") return null;

  try {
    const cached = localStorage.getItem(HUB_CACHE_KEY);
    if (!cached) return null;
    const raw = JSON.parse(cached);
    if (raw?.driverId !== owner) return null;
    return normalizeHubData(raw);
  } catch {
    return null;
  }
};

function writeHubCache(data: DriverHubData, owner: string | null): void {
  if (!owner || data.driverId !== owner || typeof window === "undefined") {
    return;
  }
  try {
    localStorage.setItem(HUB_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Storage failure must not turn a successful API read into an error.
  }
}

function canRecoverHubCache(error: unknown): boolean {
  const response = getErrorResponse(error);
  if (response) {
    const status = response.status;
    return typeof status === "number" && status >= 500 && status <= 599;
  }
  const code =
    error && typeof error === "object" && "code" in error ? error.code : null;
  return (
    code === "ERR_NETWORK" ||
    code === "ECONNABORTED" ||
    code === "ETIMEDOUT" ||
    isDnsResolutionError(error)
  );
}

const isDnsResolutionError = (error: unknown): boolean => {
  const payload = error as {
    message?: string;
    code?: string;
    response?: { data?: { message?: string } };
  };
  const text = [
    payload?.message,
    payload?.code,
    payload?.response?.data?.message,
  ]
    .filter(Boolean)
    .join(" ")
    .toUpperCase();
  return (
    text.includes("EAI_AGAIN") ||
    text.includes("ENOTFOUND") ||
    text.includes("DNS")
  );
};

export function useDriverHub() {
  const { session } = useAuth();
  const identity = session?.user?.app_metadata ?? null;
  const hasSession = !!session;
  const owner = resolveCacheOwner(identity, hasSession);
  const latestIdentity = useRef({ identity, hasSession, owner });
  latestIdentity.current = { identity, hasSession, owner };
  const requestVersion = useRef(0);
  const [snapshot, setSnapshot] = useState<{
    owner: string | null;
    data: DriverHubData;
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [isLocalMode, setIsLocalMode] = useState(false);

  const fetchHub = useCallback(async () => {
    const version = ++requestVersion.current;
    const isCurrent = () => {
      const active = latestIdentity.current;
      return (
        version === requestVersion.current &&
        active.owner === owner &&
        resolveCacheOwner(active.identity, active.hasSession) === owner
      );
    };

    try {
      setLoading(true);
      const res = await api.get("/drivers/me/hub");
      if (!isCurrent()) return;
      const normalized = normalizeHubData(res.data);
      if (!normalized.driverId || (owner && normalized.driverId !== owner)) {
        setSnapshot(null);
        setError("La identidad del conductor no coincide.");
        setIsLocalMode(false);
        return;
      }
      setSnapshot({ owner, data: normalized });
      writeHubCache(normalized, owner);
      setError(null);
      setIsLocalMode(false);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      setError(getErrorMessage(err) || "Error al conectar con el servidor");

      const recoverable = canRecoverHubCache(err);
      const cached = recoverable ? readHubCache(owner) : null;
      setSnapshot(cached ? { owner, data: cached } : null);
      setIsLocalMode(recoverable && !!cached);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [owner]);

  useEffect(() => {
    const cached = readHubCache(owner);
    setSnapshot(cached ? { owner, data: cached } : null);
    setIsLocalMode(!!cached);
    if (cached) setLoading(false);

    fetchHub();
    const interval = setInterval(fetchHub, 300_000);
    return () => {
      requestVersion.current++;
      clearInterval(interval);
    };
  }, [fetchHub, owner]);

  const data = snapshot?.owner === owner ? snapshot.data : null;
  return {
    data,
    loading,
    error,
    isLocalMode: !!data && isLocalMode,
    refresh: fetchHub,
  };
}
