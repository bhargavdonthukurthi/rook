import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Settings } from "lucide-react";
import { ThemeProvider, ToastProvider } from "../design-system";
import { AppShell, DashboardPage } from "../layouts";
import { AuthProvider, browserPersistence } from "../auth/provider";
import { SessionStore } from "../auth/session";
import { apiBase } from "../api/client";
import { createAppRoutes } from "./router";
import { tryRecoverChunkError } from "./route-error";
import { initializeFrontendTelemetry } from "../observability/telemetry";
import "../design-system/tokens.css";

initializeFrontendTelemetry();

window.addEventListener("vite:preloadError", (event) => {
  const preloadEvent = event as Event & { payload?: unknown };
  const err =
    preloadEvent.payload ??
    new Error("Failed to fetch dynamically imported module");
  if (tryRecoverChunkError(err)) {
    event.preventDefault();
  }
});
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
    mutations: { retry: false },
  },
});
function App() {
  return (
    <AppShell
      workspace="Workspace connection pending"
      navigation={[
        { label: "Setup", href: "/", icon: Settings, current: true },
      ]}
    >
      <DashboardPage
        title="SoloHQ setup"
        description="Configure the public API address to enable the React workspace."
      >
        <section className="setup-note" aria-labelledby="connection-title">
          <h2 id="connection-title">No business data connected</h2>
          <p className="text-secondary">
            Set VITE_API_BASE_URL to your backend address and rebuild to enable
            sign-in and organization selection. No business records are loaded
            before the API is configured.
          </p>
        </section>
      </DashboardPage>
    </AppShell>
  );
}
const configuredBase = import.meta.env.VITE_API_BASE_URL as string | undefined;
let store: SessionStore | undefined;
if (configuredBase) {
  try {
    store = new SessionStore({
      baseUrl: apiBase(configuredBase),
      queryClient,
      ...browserPersistence(),
    });
  } catch {
    /* Invalid public configuration keeps the safe setup route available. */
  }
}
const router = createBrowserRouter(
  store ? createAppRoutes() : [{ path: "*", element: <App /> }],
);
const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* One toast viewport for the whole app; ToastTenantGuard clears it on org/session change. */}
      <ToastProvider>
        {store ? (
          <AuthProvider store={store}>
            <RouterProvider router={router} />
          </AuthProvider>
        ) : (
          <ThemeProvider>
            <RouterProvider router={router} />
          </ThemeProvider>
        )}
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
