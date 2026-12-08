import type { ReactNode } from "react";
import { formatAiModelAttribution, provenanceLabel, type Provenance } from "@kenning/core";
import { SparkleIcon } from "./Icons.tsx";

export interface ProvenanceBadgeProps {
  provenance: Provenance;
  compact?: boolean;
  /** Optional model brand mark shown inside the AI Rephrased pill (falls back to SparkleIcon). */
  icon?: ReactNode;
}

export function ProvenanceBadge({ provenance, compact = false, icon }: ProvenanceBadgeProps) {
  if (provenance.rephrased) {
    const modelAttribution = formatAiModelAttribution(provenance);
    const originTitle = provenanceLabel({ ...provenance, rephrased: false }).badge;
    const brandPrefix =
      provenance.brandLabel &&
      modelAttribution &&
      !modelAttribution.toLowerCase().startsWith(provenance.brandLabel.toLowerCase())
        ? `${provenance.brandLabel} · `
        : "";
    const slugSuffix =
      provenance.modelId && (!modelAttribution || !modelAttribution.includes(provenance.modelId))
        ? ` (${provenance.modelId})`
        : "";
    const routeSuffix =
      provenance.providerLabel &&
      provenance.brandLabel &&
      provenance.providerLabel.toLowerCase() !== provenance.brandLabel.toLowerCase()
        ? ` via ${provenance.providerLabel}`
        : "";
    const tooltip = modelAttribution
      ? `Rephrased by ${brandPrefix}${modelAttribution}${slugSuffix}${routeSuffix} · Original source: ${originTitle}`
      : `Rephrased by AI · Original source: ${originTitle}`;

    return (
      <span className="k-prov k-prov-is-rephrased" title={tooltip}>
        <span className="k-prov-badge k-prov-ai-rephrased">AI Rephrased</span>
        {!compact && modelAttribution && (
          <span className="k-prov-method k-prov-ai-model">
            <span className="k-prov-ai-icon" aria-hidden="true">
              {icon ?? <SparkleIcon size={12} />}
            </span>
            <span>{modelAttribution}</span>
          </span>
        )}
      </span>
    );
  }

  const { badge, method } = provenanceLabel(provenance);
  return (
    <span className="k-prov" title={`Source: ${badge}. ${method}.`}>
      <span className={`k-prov-badge k-prov-${provenance.origin}`}>{badge}</span>
      {!compact && <span className="k-prov-method">{method}</span>}
    </span>
  );
}
