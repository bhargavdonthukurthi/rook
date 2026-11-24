import { expect, test } from "vitest";
import { clientFormSchema, websiteHref } from "./schemas";
const valid = { name: "Acme" };
test("website validation accepts http(s) hosts with or without a scheme and rejects other input", () => {
  expect(websiteHref("example.com")).toBe("https://example.com");
  expect(websiteHref(" https://example.com/path ")).toBe(
    "https://example.com/path",
  );
  expect(websiteHref("http://localhost:3000")).toBe("http://localhost:3000");
  for (const bad of [
    "",
    "not a site",
    "javascript:alert(1)",
    "ftp://example.com",
    "example",
  ])
    expect(websiteHref(bad), bad).toBeUndefined();
});
test("the tax number is trimmed, optional and limited to 50 characters", () => {
  expect(clientFormSchema.parse(valid).tax_id).toBe("");
  expect(clientFormSchema.parse({ ...valid, tax_id: "  GB123  " }).tax_id).toBe("GB123");
  expect(clientFormSchema.safeParse({ ...valid, tax_id: "X".repeat(50) }).success).toBe(true);
  const long = clientFormSchema.safeParse({ ...valid, tax_id: "X".repeat(51) });
  expect(long.success).toBe(false);
  expect(long.error?.issues[0]?.message).toBe("Use 50 characters or fewer");
});
test("client form allows empty email/website and rejects malformed ones with messages", () => {
  expect(clientFormSchema.safeParse(valid).success).toBe(true);
  expect(
    clientFormSchema.safeParse({ ...valid, email: "", website: "" }).success,
  ).toBe(true);
  expect(
    clientFormSchema.safeParse({
      ...valid,
      email: "a@b.co",
      website: "b.co",
    }).success,
  ).toBe(true);
  const bad = clientFormSchema.safeParse({
    ...valid,
    email: "nope",
    website: "no way",
  });
  expect(bad.success).toBe(false);
  expect(bad.error?.issues.map((i) => i.message)).toEqual([
    "Enter a valid email address",
    "Enter a valid website, such as example.com",
  ]);
});
