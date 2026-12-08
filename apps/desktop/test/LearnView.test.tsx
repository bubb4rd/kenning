import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MemoryRepository } from "@kenning/storage";
import { LearnView } from "../src/LearnView.tsx";
import { createTestPack, TEST_AI_CONFIG } from "./fixtures.ts";

afterEach(cleanup);

describe("LearnView", () => {
  it("renders an objective's Markdown lesson in the walkthrough", () => {
    const pack = createTestPack();
    const exam = pack.exams[0]!;
    exam.objectives = exam.objectives.map((o) => ({ ...o, lesson: "Use **least privilege** first.\n\n- Audit admins" }));
    render(
      <LearnView
        pack={pack}
        examCode={exam.code}
        masteries={[]}
        aiConfig={TEST_AI_CONFIG}
        repo={new MemoryRepository()}
        onGraded={vi.fn(async () => {})}
      />,
    );
    expect(screen.getByRole("heading", { name: "Lesson" })).toBeTruthy();
    expect(screen.getByText("least privilege").tagName).toBe("STRONG");
    expect(screen.getByText("Audit admins")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Key takeaways" })).toBeTruthy();
  });
});
