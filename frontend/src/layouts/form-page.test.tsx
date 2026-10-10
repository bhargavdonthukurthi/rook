import { it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, Link, RouterProvider } from "react-router-dom";
import { FormPage } from "./index";
import { Button } from "../design-system";
it("guards dirty form navigation and lets a user choose to stay or leave", async () => {
  const user = userEvent.setup();
  const router = createMemoryRouter([
    {
      path: "/",
      element: (
        <FormPage
          title="Edit record"
          unsaved
          onSubmit={(event) => event.preventDefault()}
          saveActions={<Button type="submit">Save</Button>}
        >
          <Link to="/other">Other page</Link>
        </FormPage>
      ),
    },
    { path: "/other", element: <h1>Other destination</h1> },
  ]);
  render(<RouterProvider router={router} />);
  await user.click(screen.getByRole("link", { name: "Other page" }));
  expect(screen.getByRole("alertdialog")).toHaveAccessibleName(
    "Leave without saving?",
  );
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.getByRole("heading", { name: "Edit record" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Other page" })).toHaveFocus();
  await user.click(screen.getByRole("link", { name: "Other page" }));
  await user.click(screen.getByRole("button", { name: "Leave page" }));
  expect(
    await screen.findByRole("heading", { name: "Other destination" }),
  ).toBeVisible();
});
it("can cancel a second blocked query navigation while retaining the same form", async () => {
  const user = userEvent.setup();
  const router = createMemoryRouter([
    {
      path: "/",
      element: (
        <FormPage
          title="Edit record"
          unsaved
          onSubmit={(event) => event.preventDefault()}
          saveActions={<Button type="submit">Save</Button>}
        >
          <Link to="?step=one">First step</Link>
          <Link to="?step=two">Second step</Link>
        </FormPage>
      ),
    },
  ]);
  render(<RouterProvider router={router} />);
  await user.click(screen.getByRole("link", { name: "First step" }));
  await user.click(screen.getByRole("button", { name: "Leave page" }));
  expect(router.state.location.search).toBe("?step=one");
  await user.click(screen.getByRole("link", { name: "Second step" }));
  await user.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  expect(router.state.location.search).toBe("?step=one");
});
