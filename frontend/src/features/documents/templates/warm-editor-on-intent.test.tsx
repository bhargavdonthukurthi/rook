import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Button } from "../../../design-system";
import { TemplateCard } from "./template-card";
import { resetWarmEditorOnIntent, warmEditorOnIntent } from "./warm-editor-on-intent";

const prewarm = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock("./page-view/use-page-view", () => ({ prewarmPageView: prewarm.page }));

/** The gallery warms the Page view's worker and pdf.js when a person points at or focuses a card's actions. */
beforeEach(() => {
  resetWarmEditorOnIntent();
  prewarm.page.mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("warming the editor on intent", () => {
  it("does nothing in tests (the default MODE)", async () => {
    warmEditorOnIntent();
    await Promise.resolve();
    expect(prewarm.page).not.toHaveBeenCalled();
  });

  it("warms once, however often the person points at it", async () => {
    vi.stubEnv("MODE", "development");
    warmEditorOnIntent();
    warmEditorOnIntent();
    warmEditorOnIntent();
    await waitFor(() => expect(prewarm.page).toHaveBeenCalledTimes(1));
    warmEditorOnIntent();
    await Promise.resolve();
    expect(prewarm.page).toHaveBeenCalledTimes(1);
  });

  it("is started by pointer enter and by focus on a card's actions, and not by the card itself", async () => {
    vi.stubEnv("MODE", "development");
    render(
      <MemoryRouter>
        <TemplateCard
          name="Quote"
          description="A quote"
          traits={[]}
          accent=""
          actions={<Button variant="secondary">Edit Quote</Button>}
        />
      </MemoryRouter>,
    );
    fireEvent.pointerEnter(screen.getByText("A quote"));
    await Promise.resolve();
    expect(prewarm.page).not.toHaveBeenCalled();
    fireEvent.focus(screen.getByRole("button", { name: "Edit Quote" }));
    await waitFor(() => expect(prewarm.page).toHaveBeenCalledTimes(1));
    fireEvent.pointerEnter(screen.getByRole("button", { name: "Edit Quote" }));
    await Promise.resolve();
    expect(prewarm.page).toHaveBeenCalledTimes(1);
  });
});
