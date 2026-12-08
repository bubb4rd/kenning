import { useCallback, useEffect, useRef, useState } from "react";
import { canRephraseItem, rephraseItemForRetry, type AIConfig } from "@kenning/ai";
import type { Item } from "@kenning/core";
import { buildProvider } from "./aiRuntime.ts";

interface RephraseState {
  /** Latest applied rewrite, tagged with the id of the item it replaces. */
  rewrite: { baseId: string; item: Item } | null;
  /** Id of the item whose rewrite is in flight. */
  pendingId: string | null;
  error: { baseId: string; message: string } | null;
}

const IDLE: RephraseState = { rewrite: null, pendingId: null, error: null };

export interface RephraseController {
  /** True when AI is connected and this item type can be rephrased. */
  canRephrase: (item: Item) => boolean;
  /** The rewrite for `baseId`, or null. Never returns another item's rewrite. */
  rewriteFor: (baseId: string | undefined) => Item | null;
  isPending: (baseId: string | undefined) => boolean;
  errorFor: (baseId: string | undefined) => string | null;
  /**
   * Ask the active provider for a rewrite of `target`. `onApplied` runs only if the request
   * is still current when it resolves, i.e. no `reset()` or newer `request()` happened meanwhile.
   */
  request: (target: Item, onApplied?: (rewritten: Item) => void) => Promise<void>;
  /** Drop the current rewrite and ignore any in-flight response. Call on every navigation. */
  reset: () => void;
}

/**
 * AI rephrase state shared by Practice, Drill and Learn. Each request gets a token;
 * a response is applied only if its token is still the latest, so a slow provider can
 * never swap a stale rewrite onto a different question after the learner moves on.
 */
export function useRephrase(aiConfig: AIConfig): RephraseController {
  const [state, setState] = useState<RephraseState>(IDLE);
  const tokenRef = useRef(0);

  const providerId =
    aiConfig.noAiMode ||
    !aiConfig.activeProviderId ||
    aiConfig.disabledProviders?.[aiConfig.activeProviderId]
      ? null
      : aiConfig.activeProviderId;
  const configRef = useRef(aiConfig);
  configRef.current = aiConfig;

  const reset = useCallback(() => {
    tokenRef.current += 1;
    setState((prev) => (prev === IDLE ? prev : IDLE));
  }, []);

  // Switching provider or turning on No-AI mode invalidates anything in flight.
  useEffect(() => {
    reset();
  }, [providerId, reset]);

  // Ignore responses that land after unmount.
  useEffect(
    () => () => {
      tokenRef.current += 1;
    },
    [],
  );

  const request = useCallback(
    async (target: Item, onApplied?: (rewritten: Item) => void) => {
      if (!providerId) return;
      const token = ++tokenRef.current;
      setState((prev) => ({ ...prev, pendingId: target.id, error: null }));
      try {
        const provider = buildProvider(providerId, configRef.current);
        const rewritten = await rephraseItemForRetry(provider, target);
        if (tokenRef.current !== token) return;
        setState({ rewrite: { baseId: target.id, item: rewritten }, pendingId: null, error: null });
        onApplied?.(rewritten);
      } catch (err) {
        if (tokenRef.current !== token) return;
        const message = err instanceof Error ? err.message : "Could not rephrase this item.";
        setState((prev) => ({ ...prev, pendingId: null, error: { baseId: target.id, message } }));
      }
    },
    [providerId],
  );

  return {
    canRephrase: (item) => providerId !== null && canRephraseItem(item),
    rewriteFor: (baseId) =>
      baseId !== undefined && state.rewrite?.baseId === baseId ? state.rewrite.item : null,
    isPending: (baseId) => baseId !== undefined && state.pendingId === baseId,
    errorFor: (baseId) =>
      baseId !== undefined && state.error?.baseId === baseId ? state.error.message : null,
    request,
    reset,
  };
}
