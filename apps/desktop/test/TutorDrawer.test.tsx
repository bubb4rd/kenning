import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

const askTutorMock = vi.fn();

vi.mock("@kenning/ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@kenning/ai")>();
  return {
    ...actual,
    askTutor: (...args: unknown[]) => askTutorMock(...args),
  };
});

vi.mock("../src/aiRuntime.ts", () => ({
  buildProvider: vi.fn(() => ({ id: "antigravity-cli", name: "Antigravity" })),
}));

import { TutorDrawer } from "../src/TutorDrawer.tsx";

afterEach(() => {
  cleanup();
  askTutorMock.mockReset();
});

describe("TutorDrawer", () => {
  it("renders rich Markdown tutor responses including GFM tables, lists, bold text, inline code, and takeaways", async () => {
    const user = userEvent.setup();
    const pack = createTestPack();
    const item = pack.items[0]!;

    const replyMarkdown = [
      "Here's the correct rule set. First match wins, and anything that matches no rule hits the default deny.",
      "",
      "| # | Action | Source | Destination | Proto | Port |",
      "|---|--------|--------|-------------|-------|------|",
      "| 1 | DENY | 10.168.3.77/32 | 0.0.0.0/0 (any) | any | any |",
      "| 2 | ALLOW | 10.168.3.0/24 | 0.0.0.0/0 (any) | TCP | 443 |",
      "| 3 | ALLOW | 10.168.3.0/24 | 0.0.0.0/0 (any) | UDP | 53 |",
      "| — | (default deny) | any | any | any | any |",
      "",
      "Rules 2 and 3 can swap places. Rule 1 must stay on top.",
      "",
      "**What went wrong in your attempt:**",
      "1. **Your deny was too narrow.** Protocol and port must be `any`.",
      "2. **Wrong destination.** `0.0.0.0/24` is not the internet; use `0.0.0.0/0`.",
      "",
      "**Contrasting example:**",
      "- `.77` sends TCP 443 and is denied.",
      "- `.77` sends UDP 53 and is **Allowed.**",
    ].join("\n");

    askTutorMock.mockResolvedValueOnce({
      reply: replyMarkdown,
      keyTakeaway: "Put a deny for `0.0.0.0/0` **above** the subnet allow rules.",
    });

    const { container } = render(
      <TutorDrawer
        item={item}
        aiConfig={{ ...TEST_AI_CONFIG, noAiMode: false, activeProviderId: "antigravity-cli" }}
        onOpenSettings={() => {}}
      />,
    );

    await user.click(screen.getByRole("button", { name: /Ask AI tutor about this question/i }));
    const input = screen.getByLabelText("Ask AI Tutor");
    await user.type(input, "Can you show what the correct rules would be?{Enter}");

    await waitFor(() => {
      expect(askTutorMock).toHaveBeenCalledTimes(1);
    });

    const tutorMsg = container.querySelector(".tutor-msg-tutor");
    expect(tutorMsg).not.toBeNull();

    // Author label is scoped to .tutor-msg-author and does not collide with markdown <strong>.
    const author = tutorMsg!.querySelector(".tutor-msg-author");
    expect(author?.textContent).toBe("Tutor (antigravity-cli)");

    // GFM table renders semantically inside a scroll wrapper.
    const table = tutorMsg!.querySelector(".k-md-table-wrap table.k-md-table");
    expect(table).not.toBeNull();
    const headers = Array.from(table!.querySelectorAll("thead th")).map((th) => th.textContent);
    expect(headers).toEqual(["#", "Action", "Source", "Destination", "Proto", "Port"]);
    const bodyRows = table!.querySelectorAll("tbody tr");
    expect(bodyRows).toHaveLength(4);
    expect(bodyRows[0]?.querySelectorAll("td")[1]?.textContent).toBe("DENY");

    // Ordered and unordered lists render as real HTML lists.
    expect(tutorMsg!.querySelectorAll(".tutor-msg-body ol li")).toHaveLength(2);
    expect(tutorMsg!.querySelectorAll(".tutor-msg-body ul li")).toHaveLength(2);

    // Inline bold and code spans render without raw markdown syntax leaking into text.
    const strongTexts = Array.from(tutorMsg!.querySelectorAll(".tutor-msg-body strong")).map((el) => el.textContent);
    expect(strongTexts).toContain("Your deny was too narrow.");
    expect(strongTexts).toContain("Allowed.");

    const codeTexts = Array.from(tutorMsg!.querySelectorAll(".tutor-msg-body code")).map((el) => el.textContent);
    expect(codeTexts).toEqual(expect.arrayContaining(["any", "0.0.0.0/24", "0.0.0.0/0", ".77"]));

    expect(tutorMsg!.textContent).not.toContain("**");
    expect(tutorMsg!.textContent).not.toContain("|---|");

    // Takeaway renders inline markdown safely too.
    const takeaway = tutorMsg!.querySelector(".tutor-msg-takeaway");
    expect(takeaway).not.toBeNull();
    expect(takeaway!.querySelector("code")?.textContent).toBe("0.0.0.0/0");
    expect(takeaway!.querySelector("strong")?.textContent).toBe("above");
  });
});
