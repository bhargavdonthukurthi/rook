import { describe, expect, test } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { MemoryRouter } from "react-router-dom";
import { LineFields } from "./line-fields";
import { emptyLine, entryTotals, type DraftLine } from "./model";
import { WorkspaceContext } from "../../app/workspace-context";
import { AuthProvider } from "../../auth/provider";
import { SessionStore } from "../../auth/session";
import { memoryStorage } from "../../test/identity-fixtures";

type WorkspaceValue = NonNullable<React.ContextType<typeof WorkspaceContext>>;

function TestHarness({
  initialPrice = 10000,
}: {
  initialPrice?: number | null;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const store = new SessionStore({
    baseUrl: "http://api.test",
    storage: memoryStorage(),
    queryClient,
    google: async () => null,
  });
  const form = useForm<{
    lines: DraftLine[];
    amount_minor: number | null;
    mode: "lines" | "total";
  }>({
    defaultValues: {
      mode: "lines",
      amount_minor: null,
      lines: [
        {
          ...emptyLine(),
          description: "Test Item",
          quantity_milli: 1000,
          unit_price_minor: initialPrice,
        },
      ],
    },
  });
  const lines = useWatch({ control: form.control, name: "lines" });
  const totals = entryTotals(
    { mode: "lines", lines: lines ?? [], amount_minor: null },
    null,
  );
  const workspace: WorkspaceValue = {
    context: {
      sessionKey: "s",
      userId: 1,
      generation: 1,
      orgId: 21,
    },
    organization: {
      id: 21,
      name: "Test Shop",
      currency: "INR",
    } as WorkspaceValue["organization"],
    modules: ["customer_accounts", "sales"],
    role: "owner",
  };

  return (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <AuthProvider store={store} bootstrap={false}>
          <WorkspaceContext.Provider value={workspace}>
            <LineFields
              control={form.control}
              setValue={form.setValue}
              getValues={form.getValues}
              errors={form.formState.errors}
              currency="INR"
            />
            <output data-testid="disc-value">
              {String(lines?.[0]?.discount_value ?? "null")}
            </output>
            <output data-testid="total-minor">
              {String(totals?.total_minor ?? "null")}
            </output>
          </WorkspaceContext.Provider>
        </AuthProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe("LineFields Disc % entry", () => {
  test("typing 5 stores discount_value: 5 and calculates a 5% discount rather than 100%", async () => {
    const user = userEvent.setup();
    render(<TestHarness initialPrice={10000} />);
    const disc = screen.getByLabelText("Item 1 discount %");
    await user.click(disc);
    await user.type(disc, "5");
    expect(screen.getByTestId("disc-value")).toHaveTextContent("5");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("9500");
    expect(screen.getByLabelText("Item 1 amount")).toHaveTextContent("95.00");
  });

  test("handles decimal percentages, zero, 100, empty, and out-of-range inputs", async () => {
    const user = userEvent.setup();
    render(<TestHarness initialPrice={10000} />);
    const disc = screen.getByLabelText("Item 1 discount %");

    await user.type(disc, "12.5");
    expect(screen.getByTestId("disc-value")).toHaveTextContent("12.5");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("8750");

    await user.clear(disc);
    expect(screen.getByTestId("disc-value")).toHaveTextContent("null");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("10000");

    await user.type(disc, "0");
    expect(screen.getByTestId("disc-value")).toHaveTextContent("0");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("10000");

    await user.clear(disc);
    await user.type(disc, "100");
    expect(screen.getByTestId("disc-value")).toHaveTextContent("100");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("0");

    await user.clear(disc);
    await user.type(disc, "150");
    expect(screen.getByTestId("disc-value")).toHaveTextContent("100");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("0");

    await user.clear(disc);
    await user.type(disc, "-5");
    expect(screen.getByTestId("disc-value")).toHaveTextContent("0");
    expect(screen.getByTestId("total-minor")).toHaveTextContent("10000");
  });
});
