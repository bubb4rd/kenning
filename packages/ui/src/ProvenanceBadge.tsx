import { provenanceLabel, type Provenance } from "@kenning/core";

export function ProvenanceBadge({ provenance }: { provenance: Provenance }) {
  const { badge, method } = provenanceLabel(provenance);
  return (
    <span className="k-prov" title={`Source: ${badge}. ${method}.`}>
      <span className={`k-prov-badge k-prov-${provenance.origin}`}>{badge}</span>
      <span className="k-prov-method">{method}</span>
    </span>
  );
}
