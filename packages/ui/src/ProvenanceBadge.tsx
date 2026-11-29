import { provenanceLabel, type Provenance } from "@kenning/core";

export function ProvenanceBadge({ provenance, compact = false }: { provenance: Provenance; compact?: boolean }) {
  const { badge, method } = provenanceLabel(provenance);
  return (
    <span className="k-prov" title={`Source: ${badge}. ${method}.`}>
      <span className={`k-prov-badge k-prov-${provenance.origin}`}>{badge}</span>
      {!compact && <span className="k-prov-method">{method}</span>}
    </span>
  );
}
