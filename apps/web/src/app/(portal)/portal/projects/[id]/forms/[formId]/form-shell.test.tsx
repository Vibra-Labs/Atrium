import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FormShell } from "./form-shell";

describe("FormShell", () => {
  it("announces the step from one live region that stays put between questions", () => {
    const html: string = renderToStaticMarkup(
      <FormShell title="Kickoff" projectId="proj-1" announce="Question 2 of 8">
        <div data-testid="screen">screen</div>
      </FormShell>,
    );
    const live: RegExpMatchArray | null = html.match(/<p[^>]*aria-live="polite"[^>]*>([^<]*)<\/p>/);
    expect(live?.[1]).toBe("Question 2 of 8");
    // Outside the screen that is swapped per question, so screen readers hear the change.
    expect(html.indexOf('aria-live="polite"')).toBeLessThan(html.indexOf('data-testid="screen"'));
  });
});
