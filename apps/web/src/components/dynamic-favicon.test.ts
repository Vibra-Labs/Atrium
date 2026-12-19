import { describe, expect, it } from "bun:test";
import { showIcon } from "./dynamic-favicon";

interface FakeLink {
  rel: string;
  attrs: Record<string, string>;
  getAttribute: (name: string) => string | null;
  setAttribute: (name: string, value: string) => void;
}

function fakeLink(href: string | null): FakeLink {
  const attrs: Record<string, string> = href === null ? {} : { href };
  return {
    rel: "",
    attrs,
    getAttribute: (name: string) => attrs[name] ?? null,
    setAttribute: (name: string, value: string) => { attrs[name] = value; },
  };
}

/** Just enough of a document for one icon link. */
function fakeDocument(initialHref: string | null): { doc: Document; href: () => string | null } {
  let link: FakeLink | null = initialHref === null ? null : fakeLink(initialHref);
  const doc = {
    head: { appendChild: (el: FakeLink) => { link = el; } },
    querySelector: () => link,
    createElement: () => fakeLink(null),
  } as unknown as Document;
  return { doc, href: () => link?.getAttribute("href") ?? null };
}

describe("showIcon", () => {
  it("shows the logo, then puts the page's own icon back", () => {
    const { doc, href } = fakeDocument("/app-icon?size=192&v=abc");
    const restore = showIcon(doc, "/logo.png");
    expect(href()).toBe("/logo.png");
    restore();
    expect(href()).toBe("/app-icon?size=192&v=abc");
  });

  it("adds an icon link when the page has none", () => {
    const { doc, href } = fakeDocument(null);
    showIcon(doc, "/logo.png");
    expect(href()).toBe("/logo.png");
  });
});
