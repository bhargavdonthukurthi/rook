import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { useNewDeepLink } from "./use-new-deep-link";

function Page() {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  useNewDeepLink(() => setOpen(true));
  return (
    <div>
      <p data-testid="dialog">{open ? "open" : "closed"}</p>
      <p data-testid="search">{location.search}</p>
      <button onClick={() => setOpen(false)}>Close</button>
      <button onClick={() => navigate("/list?new=1")}>Quick create</button>
    </div>
  );
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Page />
    </MemoryRouter>,
  );
}

describe("useNewDeepLink", () => {
  it("opens on the first render from ?new=1 and removes only that parameter", () => {
    renderAt("/list?new=1&status=active");
    expect(screen.getByTestId("dialog").textContent).toBe("open");
    expect(screen.getByTestId("search").textContent).toBe("?status=active");
  });

  it("stays closed without the parameter", () => {
    renderAt("/list?status=active");
    expect(screen.getByTestId("dialog").textContent).toBe("closed");
    expect(screen.getByTestId("search").textContent).toBe("?status=active");
  });

  it("does not re-open after the dialog is closed", () => {
    renderAt("/list?new=1");
    fireEvent.click(screen.getByText("Close"));
    expect(screen.getByTestId("dialog").textContent).toBe("closed");
    expect(screen.getByTestId("search").textContent).toBe("");
  });

  it("opens again when the link is followed while the page is mounted", () => {
    renderAt("/list");
    expect(screen.getByTestId("dialog").textContent).toBe("closed");
    act(() => {
      fireEvent.click(screen.getByText("Quick create"));
    });
    expect(screen.getByTestId("dialog").textContent).toBe("open");
    expect(screen.getByTestId("search").textContent).toBe("");
    fireEvent.click(screen.getByText("Close"));
    act(() => {
      fireEvent.click(screen.getByText("Quick create"));
    });
    expect(screen.getByTestId("dialog").textContent).toBe("open");
  });
});
