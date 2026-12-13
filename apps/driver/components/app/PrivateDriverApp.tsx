import type { AppProps } from "next/app";
import { AuthProvider, useAuth } from "@tad/ui";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createSyncStoragePersister } from "@tanstack/query-sync-storage-persister";
import { Toaster } from "sonner";
import { useAntigravity } from "@tad/ui";
import { useState, useEffect } from "react";
import { logger } from "@tad/logging";
import { NotificationProvider } from "@/contexts/NotificationContext";
import { NotificationToast } from "@/components/Notifications/NotificationToast";
import { NotificationCenter } from "@/components/Notifications/NotificationCenter";
import { CookieBanner, ConsentAnalytics } from "@tad/ui";

const PUBLIC_PAGES = [
  "/login",
  "/register",
  "/admin/login",
  "/advertiser/login",
  "/driver/login",
  "/driver/onboarding",
  "/advertiser/onboarding",
  "/check-in",
  "/politica-de-privacidad",
  "/terminos-de-servicio",
  "/politica-de-cookies",
  "/aviso-legal",
];

function AppWrapper({ Component, pageProps, router }: AppProps) {
  const isPublic =
    PUBLIC_PAGES.includes(router.pathname) || router.pathname.startsWith("/p");

  // Initialize Logger
  useEffect(() => {
    if (logger) {
      logger.info("App", `Navigated to ${router.pathname}`);
    }
  }, [router.pathname]);

  // Initialize Realtime Sync Hook
  useAntigravity(!isPublic);

  return (
    <NotificationProvider>
      <div className="font-sans antialiased">
        <Component {...pageProps} />
      </div>
      <NotificationToast />
      <NotificationCenter />
    </NotificationProvider>
  );
}

// Session metadata is a cache scope, not permission to access the API.
function driverQueryScope(
  userId: unknown,
  metadata: unknown,
  localOwner: string | null,
) {
  const id = typeof userId === "string" && userId.trim() ? userId : null;
  const owner =
    typeof metadata === "object" &&
    metadata !== null &&
    "role" in metadata &&
    metadata.role === "DRIVER" &&
    "entityId" in metadata &&
    typeof metadata.entityId === "string" &&
    metadata.entityId.trim()
      ? metadata.entityId
      : null;
  const key = JSON.stringify([id, owner, localOwner]);
  return {
    key,
    storageKey:
      id && owner && (!localOwner || localOwner === owner)
        ? "TAD_DRIVER_QUERY_V2:" + JSON.stringify([id, owner])
        : null,
  };
}

function localDriverHint(): string | null {
  if (typeof window === "undefined") return null;
  try {
    if (!window.localStorage.getItem("tad_driver_token")) return null;
    const raw = window.localStorage.getItem("tad_driver_user");
    const user: unknown = raw ? JSON.parse(raw) : null;
    if (
      typeof user === "object" &&
      user !== null &&
      "role" in user &&
      user.role === "DRIVER" &&
      "entityId" in user &&
      typeof user.entityId === "string" &&
      user.entityId.trim()
    ) {
      return user.entityId;
    }
  } catch {
    // Unavailable storage is not a reason to share a persistent cache.
  }
  return null;
}

// Only the existing local vehicle draft is eligible for persistence.
function shouldPersistDriverQuery(query: {
  queryKey: readonly unknown[];
  state: { status: string };
}): boolean {
  return (
    query.state.status === "success" &&
    query.queryKey.length === 1 &&
    query.queryKey[0] === "onboarding-fleet"
  );
}

function RootProviders({
  storageKey,
  children,
}: {
  storageKey: string | null;
  children: React.ReactNode;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            gcTime: 1000 * 60 * 60 * 24, // 24 hours
            staleTime: 1000 * 60 * 5, // 5 minutes cache
            retry: 3,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );
  const [persister] = useState(() => {
    if (!storageKey || typeof window === "undefined") return undefined;
    try {
      return createSyncStoragePersister({
        storage: window.localStorage,
        key: storageKey,
      });
    } catch {
      return undefined;
    }
  });

  if (persister) {
    return (
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister,
          dehydrateOptions: {
            shouldDehydrateQuery: shouldPersistDriverQuery,
            shouldDehydrateMutation: () => false,
          },
        }}
      >
        {children}
      </PersistQueryClientProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

function SessionQueryProviders({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  const scope = driverQueryScope(
    session?.user?.id,
    session?.user?.app_metadata,
    localDriverHint(),
  );

  return (
    <RootProviders key={scope.key} storageKey={scope.storageKey}>
      {children}
    </RootProviders>
  );
}

export default function PrivateDriverApp(props: AppProps) {
  return (
    <>
      <AuthProvider>
        <SessionQueryProviders>
          <AppWrapper {...props} />
        </SessionQueryProviders>
      </AuthProvider>
      <Toaster richColors position="top-right" theme="dark" />
      <CookieBanner />
      <ConsentAnalytics />
    </>
  );
}
