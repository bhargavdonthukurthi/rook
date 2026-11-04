import { beforeAll, afterAll, afterEach, test, expect } from "vitest";
import { screen } from "@testing-library/react";
import { server } from "../../test/identity-fixtures";
import { coreSetup } from "../../test/core-fixtures";
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
test("supplied NNT stamp and signature presets are identified before any file is applied", async () => {
  await coreSetup("/org/21/doc_stamper", "member", ["doc_stamper"]);
  expect(await screen.findByText("Supplied NNT stamp preset")).toBeVisible();
  expect(screen.getByText("Supplied NNT signature preset")).toBeVisible();
});
