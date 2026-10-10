import { createBrowserRouter, RouterProvider } from "react-router-dom";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Settings } from "lucide-react";
import { ThemeProvider } from "../design-system";
import { AppShell, DashboardPage } from "../layouts";
import "../design-system/tokens.css";
const queryClient = new QueryClient({
  defaultOptions: { mutations: { retry: false } },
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
        description="The React workspace foundation is ready for API and authentication integration."
      >
        <section className="setup-note" aria-labelledby="connection-title">
          <h2 id="connection-title">No business data connected</h2>
          <p className="text-secondary">
            Sign-in and organization selection will be available after the
            session integration is implemented. No business records are loaded
            in this foundation.
          </p>
        </section>
      </DashboardPage>
    </AppShell>
  );
}
const router = createBrowserRouter([{ path: "*", element: <App /> }]);
const root = document.getElementById("root");
if (!root) throw new Error("Root element is missing");
createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <RouterProvider router={router} />
      </ThemeProvider>
    </QueryClientProvider>
  </StrictMode>,
);
