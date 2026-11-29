import type { ItemOf } from "./items.ts";

export interface TerminalExecResult {
  command: string;
  output: string;
  clear?: boolean;
}

/** Normalize CLI commands for deterministic matching (trim + collapse whitespace + lowercase). */
export function normalizeCli(input: string): string {
  return input.trim().replace(/\s+/g, " ").toLowerCase();
}

/** Execute a command against a simulated pbq.terminal host deterministically. */
export function runTerminalCommand(item: ItemOf<"pbq.terminal">, rawInput: string): TerminalExecResult {
  const trimmed = rawInput.trim();
  const norm = normalizeCli(trimmed);

  if (!norm) {
    return { command: "", output: "" };
  }
  if (norm === "clear" || norm === "cls") {
    return { command: trimmed, output: "", clear: true };
  }
  if (norm === "help" || norm === "?") {
    const lines = [
      "Available diagnostic commands:",
      ...item.commands.map((c) => `  ${c.match}${c.hint ? `  — ${c.hint}` : ""}`),
      "  clear  — clear terminal output",
    ];
    return { command: trimmed, output: lines.join("\n") };
  }

  // Prefer exact matches first, then longest prefix match.
  const exact = item.commands.find((c) => normalizeCli(c.match) === norm);
  if (exact) {
    return { command: trimmed, output: exact.output };
  }

  const prefixMatches = item.commands
    .filter((c) => {
      if (c.matchMode === "exact") return false;
      const target = normalizeCli(c.match);
      return norm === target || norm.startsWith(`${target} `);
    })
    .sort((a, b) => b.match.length - a.match.length);

  if (prefixMatches[0]) {
    return { command: trimmed, output: prefixMatches[0].output };
  }

  return {
    command: trimmed,
    output: `Command not available in this simulation: "${trimmed}". Type "help" to list supported commands.`,
  };
}

/** Check whether any command in history satisfies a required command prefix. */
export function historySatisfiesCommand(history: string[], requiredPrefix: string): boolean {
  const req = normalizeCli(requiredPrefix);
  return history.some((cmd) => {
    const norm = normalizeCli(cmd);
    return norm === req || norm.startsWith(`${req} `);
  });
}
