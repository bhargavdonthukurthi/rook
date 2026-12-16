import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { http, HttpResponse } from "msw";
import { AuthProvider } from "./provider";
import { SessionStore } from "./session";
import LoginPage from "./login-page";
import { base, gate, memoryStorage, server } from "../test/identity-fixtures";

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllEnvs();
});
afterAll(() => server.close());

async function setup(google: () => Promise<string | null> = async () => null) {
  server.use(
    http.post(`${base}/auth/refresh`, () =>
      HttpResponse.json({ detail: "Invalid refresh token" }, { status: 401 }),
    ),
  );
  const store = new SessionStore({
    baseUrl: "http://api.test",
    queryClient: new QueryClient(),
    storage: memoryStorage(),
    google,
  });
  await store.bootstrap();
  render(
    <AuthProvider store={store} bootstrap={false}>
      <MemoryRouter>
        <LoginPage />
      </MemoryRouter>
    </AuthProvider>,
  );
  return { user: userEvent.setup(), store };
}

test("compact sign-in keeps keyboard order, password-manager hints and inline validation", async () => {
  vi.stubEnv("VITE_FIREBASE_API_KEY", "");
  const { user } = await setup();
  const email = screen.getByLabelText(/^Email or username/);
  const password = screen.getByLabelText(/^Password/);
  const submit = screen.getByRole("button", { name: "Sign in" });
  expect(screen.getByRole("main")).toContainElement(submit);
  expect(submit.closest("form")).toContainElement(password);
  expect(email).toHaveAttribute("autocomplete", "username");
  expect(password).toHaveAttribute("autocomplete", "current-password");
  await user.tab();
  expect(email).toHaveFocus();
  await user.tab();
  expect(password).toHaveFocus();
  // The show/hide password control sits between the password field and the submit button.
  await user.tab();
  expect(screen.getByRole("button", { name: "Show password" })).toHaveFocus();
  await user.tab();
  expect(submit).toHaveFocus();
  await user.keyboard("{Enter}");
  expect(
    await screen.findByText("Enter your email or username."),
  ).toBeVisible();
  expect(email).toHaveAccessibleDescription("Enter your email or username.");
  expect(password).toHaveAccessibleDescription("Enter your password.");
  expect(
    screen.getByRole("button", { name: "Continue with Google" }),
  ).toBeDisabled();
});

test("credential request disables both actions, retains safe denial and restores editing", async () => {
  const response = gate<void>();
  server.use(
    http.post(`${base}/auth/login`, async () => {
      await response.promise;
      return HttpResponse.json(
        { detail: "PRIVATE server detail" },
        { status: 401 },
      );
    }),
  );
  const { user, store } = await setup();
  const email = screen.getByLabelText(/^Email or username/);
  const password = screen.getByLabelText(/^Password/);
  await user.type(email, "owner");
  await user.type(password, "incorrect{Enter}");
  const submit = screen.getByRole("button", { name: "Sign in" });
  await waitFor(() => expect(submit).toHaveAttribute("aria-busy", "true"));
  expect(email).toBeDisabled();
  expect(password).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Continue with Google" }),
  ).toBeDisabled();
  response.resolve();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Invalid email or password.",
  );
  expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
  expect(submit).toBeEnabled();
  expect(password).toBeEnabled();
  expect(store.getSnapshot().status).toBe("anonymous");
});

test("server field validation remains associated with the credential field", async () => {
  server.use(
    http.post(`${base}/auth/login`, () =>
      HttpResponse.json(
        {
          detail: [
            {
              loc: ["body", "email"],
              type: "string_too_short",
              input: "PRIVATE",
            },
          ],
        },
        { status: 422 },
      ),
    ),
  );
  const { user } = await setup();
  const email = screen.getByLabelText(/^Email or username/);
  await user.type(email, "owner");
  await user.type(screen.getByLabelText(/^Password/), "password{Enter}");
  expect(await screen.findByText("Enter a longer value.")).toBeVisible();
  expect(email).toHaveAttribute("aria-invalid", "true");
  expect(email).toHaveAccessibleDescription("Enter a longer value.");
  expect(screen.queryByText(/PRIVATE/)).not.toBeInTheDocument();
});

test("Google pending prevents credential submit and cancellation restores the same sign-in", async () => {
  for (const key of [
    "VITE_FIREBASE_API_KEY",
    "VITE_FIREBASE_AUTH_DOMAIN",
    "VITE_FIREBASE_PROJECT_ID",
    "VITE_FIREBASE_APP_ID",
  ])
    vi.stubEnv(key, "test");
  const popup = gate<string | null>();
  const { user, store } = await setup(() => popup.promise);
  const google = screen.getByRole("button", { name: "Continue with Google" });
  await user.click(google);
  expect(google).toHaveAttribute("aria-busy", "true");
  expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  expect(screen.getByLabelText(/^Email or username/)).toBeDisabled();
  await act(async () => popup.resolve(null));
  expect(google).toBeEnabled();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(store.getSnapshot().status).toBe("anonymous");
  expect(
    screen.getByRole("heading", { name: "Sign in to SoloHQ" }),
  ).toBeVisible();
});

test("show password toggles the field type, exposes pressed state and keeps the value", async () => {
  const { user } = await setup();
  const password = screen.getByLabelText(/^Password/);
  const toggle = screen.getByRole("button", { name: "Show password" });
  expect(password).toHaveAttribute("type", "password");
  expect(toggle).toHaveAttribute("aria-pressed", "false");
  await user.type(password, "secret-value");
  await user.click(toggle);
  expect(password).toHaveAttribute("type", "text");
  expect(password).toHaveValue("secret-value");
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  await user.click(toggle);
  expect(password).toHaveAttribute("type", "password");
  expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("a network failure is reported differently from invalid credentials", async () => {
  server.use(http.post(`${base}/auth/login`, () => HttpResponse.error()));
  const { user } = await setup();
  await user.type(screen.getByLabelText(/^Email or username/), "owner");
  await user.type(screen.getByLabelText(/^Password/), "password{Enter}");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Unable to connect.");
  expect(alert).not.toHaveTextContent("Invalid email or password");
});
