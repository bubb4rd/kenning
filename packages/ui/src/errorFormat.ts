export type ParsedErrorKind =
  | "offline"
  | "timeout"
  | "auth"
  | "model"
  | "policy"
  | "rate_limit"
  | "generic";

export interface ParsedUserError {
  title: string;
  hint: string;
  tone: "error" | "warning";
  kind: ParsedErrorKind;
  rawDetails?: string;
}

function stringifyError(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();
  if (raw instanceof Error) return raw.message.trim();
  if (raw && typeof raw === "object" && "message" in raw && typeof (raw as { message?: unknown }).message === "string") {
    return ((raw as { message: string }).message).trim();
  }
  return String(raw ?? "").trim();
}

/**
 * Turns raw HTTP, CLI, JSON, or runtime errors into direct, actionable copy
 * without leaking stack traces or unparsed JSON onto study screens.
 */
export function parseUserError(
  raw: unknown,
  context?: { action?: string; providerName?: string },
): ParsedUserError {
  const msg = stringifyError(raw);
  const lower = msg.toLowerCase();
  const provider = context?.providerName?.trim();
  const action = context?.action?.trim();

  // 1. Policy blocks (No-AI mode, PBQ generation disabled, opt-in required)
  if (/no-ai mode is active/i.test(msg)) {
    return {
      title: "No-AI mode is on",
      hint: "Turn off No-AI mode in Settings to use AI features.",
      tone: "warning",
      kind: "policy",
      rawDetails: msg,
    };
  }
  if (/pbq generation disabled/i.test(msg)) {
    return {
      title: "Local PBQ generation is off",
      hint: "Enable Allow PBQ generation under Settings, AI & providers for your local server.",
      tone: "warning",
      kind: "policy",
      rawDetails: msg,
    };
  }
  if (/opt-in|disabled by policy|temporarily disabled/i.test(msg)) {
    return {
      title: provider ? `${provider} is not enabled` : "Provider is not enabled",
      hint: "Review this provider's toggle and opt-in setting in AI & privacy.",
      tone: "warning",
      kind: "policy",
      rawDetails: msg,
    };
  }

  // 2. Offline / unreachable / DNS / connection refused
  if (
    /failed to fetch|load failed|networkerror|network request failed|could not reach|connection refused|econnrefused|enotfound|err_internet_disconnected|offline|dns error|error sending request/i.test(
      lower,
    )
  ) {
    return {
      title: provider ? `Could not reach ${provider}` : "Connection failed",
      hint: "Check your internet or Tailscale connection, or switch to another provider.",
      tone: "error",
      kind: "offline",
      rawDetails: msg,
    };
  }

  // 3. Timeouts
  if (/timed out|timeout|aborted|deadline/i.test(lower)) {
    return {
      title: action ? `${action} timed out` : "Request timed out",
      hint: "The model did not respond in time. Try again or pick a faster model.",
      tone: "error",
      kind: "timeout",
      rawDetails: msg,
    };
  }

  // 4. Auth / API key failures
  if (/\b401\b|\b403\b|invalid api key|unauthorized|authentication failed|no api key saved/i.test(lower)) {
    return {
      title: provider ? `${provider} rejected your credentials` : "Authentication failed",
      hint: "Check your API key or CLI sign-in under Settings.",
      tone: "error",
      kind: "auth",
      rawDetails: msg,
    };
  }

  // 5. Rate limits / quota
  if (/\b429\b|rate limit|too many requests|quota exceeded|overloaded/i.test(lower)) {
    return {
      title: provider ? `${provider} is rate limited` : "Provider rate limit reached",
      hint: "Wait a moment and retry, or switch to another model.",
      tone: "warning",
      kind: "rate_limit",
      rawDetails: msg,
    };
  }

  // 6. Unrecognized / unsupported model
  if (/model .*not (found|recognized|supported)|invalid model|unknown model|does not exist/i.test(lower)) {
    const modelMatch = msg.match(/model\s+["'`]?([a-z0-9._:/-]+)["'`]?/i);
    const modelName = modelMatch?.[1];
    return {
      title: modelName ? `Model "${modelName}" is not available` : "Selected model is not available",
      hint: "Choose a supported model in Settings or reset to the default model.",
      tone: "error",
      kind: "model",
      rawDetails: msg,
    };
  }

  // 7. Clean short non-technical message vs noisy JSON/stack error
  const looksTechnical =
    msg.length > 140 ||
    /[{}[\]]/.test(msg) ||
    /error:|exception|typeerror|syntaxerror|zoderror|status \d{3}/i.test(msg);

  if (msg && !looksTechnical) {
    return {
      title: msg.replace(/\.+$/, ""),
      hint: action ? `Try ${action.toLowerCase()} again, or check AI & privacy settings.` : "Try again in a moment.",
      tone: "error",
      kind: "generic",
    };
  }

  return {
    title: action ? `${action} failed` : "Something went wrong",
    hint: "Try again, or open Details to inspect the error.",
    tone: "error",
    kind: "generic",
    rawDetails: msg || undefined,
  };
}
