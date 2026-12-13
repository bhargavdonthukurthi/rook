import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

const source = readFileSync("public/asset-recovery.js", "utf8");

function setup() {
  const doc = document.implementation.createHTMLDocument();
  let onError: (event: { target: Element }) => void = () => {};
  const win = {
    location: { href: "http://localhost/org/21", origin: "http://localhost" },
    addEventListener: (_name: string, handler: typeof onError) => { onError = handler; },
  };
  runInNewContext(source, { window: win, document: doc, HTMLLinkElement, URL, Date });
  return { doc, fail: (target: Element) => onError({ target }) };
}

test("retries a failed app stylesheet once and keeps the replacement when it loads", () => {
  const { doc, fail } = setup();
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "http://localhost/assets/app.css";
  doc.head.append(link);
  fail(link);
  const replacement = doc.querySelector('link[data-style-retry="true"]') as HTMLLinkElement;
  expect(replacement).not.toBeNull();
  expect(new URL(replacement.href).searchParams.has("style_retry")).toBe(true);
  replacement.dispatchEvent(new Event("load"));
  expect(link.isConnected).toBe(false);
  expect(replacement.isConnected).toBe(true);
});

test("offers a reload after a repeated failure without retrying indefinitely", () => {
  const { doc, fail } = setup();
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "http://localhost/assets/app.css";
  doc.head.append(link);
  fail(link);
  const replacement = doc.querySelector('link[data-style-retry="true"]')!;
  fail(replacement);
  fail(replacement);
  expect(doc.querySelectorAll("link")).toHaveLength(2);
  expect(doc.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(doc.querySelector('[role="alert"]')?.textContent).toContain("Reload page");
});
