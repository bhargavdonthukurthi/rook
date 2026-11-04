import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PageThumbnailRail } from "./page-thumbnail-rail";
import { StudioToolbar } from "./studio-toolbar";

describe("Studio UI Components", () => {
  it("renders page thumbnails and handles active page selection", () => {
    const onSelect = vi.fn();
    render(
      <PageThumbnailRail
        pageCount={3}
        activePage={1}
        onSelectPage={onSelect}
      />
    );

    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();

    fireEvent.click(screen.getByText("2"));
    expect(onSelect).toHaveBeenCalledWith(2);
  });

  it("renders studio toolbar with zoom controls", () => {
    const onZoom = vi.fn();
    render(
      <StudioToolbar
        scale={1}
        onZoomChange={onZoom}
        currentPage={1}
        totalPages={2}
      />
    );

    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(onZoom).toHaveBeenCalledWith(1.1);
  });

  it("handles zoom out and zoom reset / fit", () => {
    const onZoom = vi.fn();
    render(
      <StudioToolbar
        scale={1.2}
        onZoomChange={onZoom}
        currentPage={1}
        totalPages={3}
      />
    );

    expect(screen.getByText("120%")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(onZoom).toHaveBeenCalledWith(1.1);

    fireEvent.click(screen.getByRole("button", { name: "Fit" }));
    expect(onZoom).toHaveBeenCalledWith(1);
  });

  it("triggers onAddPage in PageThumbnailRail when add page button is clicked", () => {
    const onAdd = vi.fn();
    render(
      <PageThumbnailRail
        pageCount={2}
        activePage={1}
        onSelectPage={vi.fn()}
        onAddPage={onAdd}
      />
    );

    const addBtn = screen.getByRole("button", { name: /add page/i });
    expect(addBtn).toBeInTheDocument();
    fireEvent.click(addBtn);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("triggers tool selection in StudioToolbar", () => {
    const onToolSelect = vi.fn();
    render(
      <StudioToolbar
        scale={1}
        onZoomChange={vi.fn()}
        activeTool="select"
        onToolSelect={onToolSelect}
      />
    );

    const drawBtn = screen.getByRole("button", { name: /draw/i });
    fireEvent.click(drawBtn);
    expect(onToolSelect).toHaveBeenCalledWith("draw");

    const textBtn = screen.getByRole("button", { name: /add text/i });
    fireEvent.click(textBtn);
    expect(onToolSelect).toHaveBeenCalledWith("text");

    const signBtn = screen.getByRole("button", { name: /sign/i });
    fireEvent.click(signBtn);
    expect(onToolSelect).toHaveBeenCalledWith("sign");
  });
});
