import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  canRephraseItem,
  formatModelLabel,
  MODEL_BRAND_LABEL,
  PROVIDER_CATALOG,
  rephraseItemForRetry,
  type AIConfig,
  type DetectedModelEntry,
  type ModelBrandId,
  type ProviderId,
} from "@kenning/ai";
import { formatAiModelAttribution, type Item } from "@kenning/core";
import { useToast } from "@kenning/ui";
import { buildProvider, loadDetectedModelsCache } from "./aiRuntime.ts";
import { inferModelBrand } from "./ProviderBrandLogos.tsx";

interface RephraseState {
  /** Latest applied rewrite, tagged with the id of the base item it replaces and the brand that wrote it. */
  rewrite: {
    baseId: string;
    item: Item;
    modelBrand: ModelBrandId | null;
    attributionLabel: string | null;
  } | null;
  /** Id of the base item whose rewrite is in flight. */
  pendingId: string | null;
  error: { baseId: string; message: string } | null;
}

const IDLE: RephraseState = { rewrite: null, pendingId: null, error: null };

export interface RephraseController {
  /** True when AI is connected and this item type can be rephrased. */
  canRephrase: (item: Item) => boolean;
  /** The rewrite for `baseId`, or null. Never returns another item's rewrite. */
  rewriteFor: (baseId: string | undefined) => Item | null;
  /** Brand glyph id of the model that produced the current rewrite for `baseId`. */
  rewriteBrandFor: (baseId: string | undefined) => ModelBrandId | null;
  /** Human-readable "Brand · Model/Version" label of the model that produced the rewrite for `baseId`. */
  rewriteLabelFor: (baseId: string | undefined) => string | null;
  isPending: (baseId: string | undefined) => boolean;
  errorFor: (baseId: string | undefined) => string | null;
  /** Active model display title (matches the sidebar footer, e.g. "Gemini 4 Neon (High)"). */
  modelLabel: string | null;
  /** Raw active model identifier / version slug (e.g. "gemini-4-neon-high"). */
  modelId: string | null;
  /** Official brand display name for the active model (e.g. "Google", "Anthropic", "OpenAI"). */
  brandLabel: string | null;
  /** Active provider short name (e.g. "Anthropic", "Antigravity CLI"). */
  providerLabel: string | null;
  /** Short provider route label (e.g. "Signed-in CLI", "Cloud API", "Local"). */
  providerKindLabel: string | null;
  /** Official brand glyph identifier for the active model. */
  modelBrand: ModelBrandId | null;
  /**
   * Ask the active provider for a fresh rewrite anchored to `baseItem` (for concept, difficulty,
   * and target length). Pass `presentedItem` when the currently displayed card is a shuffled
   * variant or prior rewrite so its wording and answer slot are avoided without compounding drift.
   * `onApplied` runs only if the request is still current when it resolves.
   */
  request: (
    baseItem: Item,
    onApplied?: (rewritten: Item) => void,
    baseId?: string,
    presentedItem?: Item,
  ) => Promise<void>;
  /** Cancel an in-flight rewrite and return to the current question without dropping any applied rewrite. */
  cancel: () => void;
  /** Drop the current rewrite and ignore any in-flight response. Call on every navigation. */
  reset: () => void;
}

/**
 * AI rephrase state shared by Practice, Drill and Learn. Each request gets a token;
 * a response is applied only if its token is still the latest, so a slow provider can
 * never swap a stale rewrite onto a different question after the learner moves on.
 */
export function useRephrase(
  aiConfig: AIConfig,
  detectedModelsByProvider?: Partial<Record<ProviderId, DetectedModelEntry[]>>,
  options?: { onOpenSettings?: () => void },
): RephraseController {
  const [state, setState] = useState<RephraseState>(IDLE);
  const { pushError, dismissToast } = useToast();
  const onOpenSettingsRef = useRef(options?.onOpenSettings);
  onOpenSettingsRef.current = options?.onOpenSettings;
  const tokenRef = useRef(0);
  const historyRef = useRef<{ baseId: string; items: Item[] } | null>(null);

  const providerId =
    aiConfig.noAiMode ||
    !aiConfig.activeProviderId ||
    aiConfig.disabledProviders?.[aiConfig.activeProviderId]
      ? null
      : aiConfig.activeProviderId;
  const configRef = useRef(aiConfig);
  configRef.current = aiConfig;

  const activeModelMeta = useMemo(() => {
    if (!providerId) {
      return {
        modelLabel: null,
        modelId: null,
        brandLabel: null,
        providerLabel: null,
        providerKindLabel: null,
        modelBrand: null,
      };
    }
    const entry = PROVIDER_CATALOG.find((p) => p.id === providerId) ?? null;
    if (!entry) {
      return {
        modelLabel: null,
        modelId: null,
        brandLabel: null,
        providerLabel: null,
        providerKindLabel: null,
        modelBrand: null,
      };
    }
    const modelId = aiConfig.models[entry.id]?.trim() || entry.defaultModel || null;
    const detected = detectedModelsByProvider?.[entry.id] ?? loadDetectedModelsCache()[entry.id];
    const modelLabel = modelId ? formatModelLabel(modelId, entry, detected) : entry.shortName;
    const modelBrand = inferModelBrand(modelId ?? "", entry.id);
    const brandLabel = MODEL_BRAND_LABEL[modelBrand] ?? entry.shortName;
    return {
      modelLabel: modelLabel || entry.shortName,
      modelId,
      brandLabel,
      providerLabel: entry.shortName,
      providerKindLabel: entry.kindLabel,
      modelBrand,
    };
  }, [providerId, aiConfig.models, detectedModelsByProvider]);

  const activeModelMetaRef = useRef(activeModelMeta);
  activeModelMetaRef.current = activeModelMeta;

  const reset = useCallback(() => {
    tokenRef.current += 1;
    historyRef.current = null;
    dismissToast("rephrase-error");
    setState((prev) => (prev === IDLE ? prev : IDLE));
  }, [dismissToast]);

  const cancel = useCallback(() => {
    tokenRef.current += 1;
    setState((prev) => (prev.pendingId === null ? prev : { ...prev, pendingId: null }));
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
    async (
      baseItem: Item,
      onApplied?: (rewritten: Item) => void,
      baseId?: string,
      presentedItem?: Item,
    ) => {
      if (!providerId) return;
      const trackId = baseId ?? baseItem.id;
      const token = ++tokenRef.current;
      const metaSnapshot = activeModelMetaRef.current;
      const recorded = historyRef.current?.baseId === trackId ? historyRef.current.items : [];
      const previousItems =
        presentedItem && presentedItem.id !== baseItem.id && !recorded.some((p) => p.id === presentedItem.id)
          ? [...recorded, presentedItem]
          : recorded;
      const rephraseOptions =
        previousItems.length > 0 || (presentedItem && presentedItem !== baseItem)
          ? {
              previousItems: previousItems.length > 0 ? previousItems : undefined,
              slotAnchor: presentedItem ?? previousItems[previousItems.length - 1] ?? baseItem,
            }
          : undefined;
      setState((prev) => ({ ...prev, pendingId: trackId, error: null }));
      try {
        const provider = buildProvider(providerId, configRef.current);
        const rewritten = await rephraseItemForRetry(
          provider,
          baseItem,
          Date.now(),
          {
            brandLabel: metaSnapshot.brandLabel ?? undefined,
            modelLabel: metaSnapshot.modelLabel ?? undefined,
            modelId: metaSnapshot.modelId ?? undefined,
            providerLabel: metaSnapshot.providerLabel ?? undefined,
          },
          rephraseOptions,
        );
        if (tokenRef.current !== token) return;
        historyRef.current = { baseId: trackId, items: [...previousItems, rewritten].slice(-5) };
        const attributionLabel = formatAiModelAttribution(rewritten.provenance);
        setState({
          rewrite: {
            baseId: trackId,
            item: rewritten,
            modelBrand: metaSnapshot.modelBrand,
            attributionLabel,
          },
          pendingId: null,
          error: null,
        });
        onApplied?.(rewritten);
      } catch (err) {
        if (tokenRef.current !== token) return;
        const message =
          err instanceof Error
            ? err.message
            : typeof err === "string" && err.trim()
              ? err.trim()
              : "Could not rephrase this item.";
        const openSettings = onOpenSettingsRef.current;
        const toastId = pushError(err, {
          id: "rephrase-error",
          action: "AI rephrase",
          providerName: metaSnapshot.modelLabel ?? metaSnapshot.providerLabel ?? undefined,
          actions: [
            {
              label: "Retry",
              onClick: () => void request(baseItem, onApplied, baseId, presentedItem),
            },
            ...(openSettings ? [{ label: "AI settings", onClick: openSettings }] : []),
          ],
        });
        setState((prev) => ({
          ...prev,
          pendingId: null,
          error: toastId ? null : { baseId: trackId, message },
        }));
      }
    },
    [providerId, pushError],
  );

  return {
    canRephrase: (item) => providerId !== null && canRephraseItem(item),
    rewriteFor: (baseId) =>
      baseId !== undefined && state.rewrite?.baseId === baseId ? state.rewrite.item : null,
    rewriteBrandFor: (baseId) =>
      baseId !== undefined && state.rewrite?.baseId === baseId ? state.rewrite.modelBrand : null,
    rewriteLabelFor: (baseId) =>
      baseId !== undefined && state.rewrite?.baseId === baseId ? state.rewrite.attributionLabel : null,
    isPending: (baseId) => baseId !== undefined && state.pendingId === baseId,
    errorFor: (baseId) =>
      baseId !== undefined && state.error?.baseId === baseId ? state.error.message : null,
    modelLabel: activeModelMeta.modelLabel,
    modelId: activeModelMeta.modelId,
    brandLabel: activeModelMeta.brandLabel,
    providerLabel: activeModelMeta.providerLabel,
    providerKindLabel: activeModelMeta.providerKindLabel,
    modelBrand: activeModelMeta.modelBrand,
    request,
    cancel,
    reset,
  };
}
