import {
  formatBucketLabel,
  type LearnerProfile,
} from "@kenning/core";
import { Button, PlayIcon, SparkleIcon, TargetIcon } from "@kenning/ui";

interface PatternCard {
  id: string;
  tone: "weak" | "gap" | "strong";
  kicker: string;
  title: string;
  detail: string;
  ctaLabel?: string;
  onAction?: () => void;
}

/**
 * Restrained, high-signal strip surfacing up to 3 actionable patterns from the deterministic
 * LearnerProfile: a bottleneck/stuck topic, a format transfer gap, and a strong-topic boost target.
 * Stays hidden until the learner has enough responses (>= 8) to avoid noisy early callouts.
 */
export function LearningPatternsStrip({
  profile,
  onPracticeObjective,
  onOpenPractice,
}: {
  profile: LearnerProfile | null | undefined;
  onPracticeObjective: (objectiveId: string) => void;
  onOpenPractice?: () => void;
}) {
  if (!profile || profile.totalResponses < 8) return null;

  const cards: PatternCard[] = [];

  const topSpin = profile.wheelSpinning[0];
  const topBottleneck = profile.bottleneckConcepts[0];
  if (topSpin) {
    cards.push({
      id: `spin-${topSpin.targetId}`,
      tone: "weak",
      kicker: "Needs reset",
      title: topSpin.label,
      detail: `${topSpin.recentMisses} of ${topSpin.recentAttempts} missed recently — step back to fundamentals or space it out.`,
      ctaLabel: `Practice ${topSpin.objectiveId}`,
      onAction: () => onPracticeObjective(topSpin.objectiveId),
    });
  } else if (topBottleneck) {
    const primaryObj = topBottleneck.objectiveIds[0];
    cards.push({
      id: `bottleneck-${topBottleneck.concept}`,
      tone: "weak",
      kicker: "Concept bottleneck",
      title: topBottleneck.displayLabel,
      detail: `${Math.round(topBottleneck.score * 100)}% across ${topBottleneck.attempts} attempts${
        topBottleneck.objectiveIds.length > 1
          ? ` spanning ${topBottleneck.objectiveIds.length} objectives`
          : ""
      }.`,
      ctaLabel: primaryObj ? `Practice ${primaryObj}` : undefined,
      onAction: primaryObj ? () => onPracticeObjective(primaryObj) : undefined,
    });
  }

  const topGap = profile.formatGaps[0];
  if (topGap) {
    cards.push({
      id: `gap-${topGap.scope}-${topGap.domainId ?? "exam"}`,
      tone: "gap",
      kicker: "Format transfer gap",
      title: `${formatBucketLabel(topGap.weakerBucket)} trails ${formatBucketLabel(topGap.strongerBucket)}`,
      detail: `${Math.round(topGap.weakerAccuracy * 100)}% vs ${Math.round(topGap.strongerAccuracy * 100)}% (${topGap.label}).`,
      ctaLabel: onOpenPractice ? "Open smart mix" : undefined,
      onAction: onOpenPractice,
    });
  }

  const topBoost = profile.strongBoostTargets[0];
  if (topBoost) {
    cards.push({
      id: `boost-${topBoost.objectiveId}`,
      tone: "strong",
      kicker: "Ready to level up",
      title: `${topBoost.objectiveId} ${topBoost.title}`,
      detail: `${Math.round(topBoost.score * 100)}% mastery · ${topBoost.detail}.`,
      ctaLabel: `Boost ${topBoost.objectiveId}`,
      onAction: () => onPracticeObjective(topBoost.objectiveId),
    });
  }

  if (cards.length === 0) return null;

  return (
    <section className="patterns-strip" aria-label="Learning patterns">
      <div className="patterns-strip-head">
        <h2 className="patterns-strip-title">Learning patterns</h2>
        <span className="k-muted-text tabular">Based on your last {profile.totalResponses} answers</span>
      </div>
      <div className="patterns-grid">
        {cards.map((card) => (
          <article key={card.id} className={`pattern-card is-${card.tone}`}>
            <span className="pattern-label">
              {card.tone === "strong" ? <SparkleIcon size={12} /> : <TargetIcon size={12} />}
              <span>{card.kicker}</span>
            </span>
            <h3 className="pattern-title">{card.title}</h3>
            <p className="pattern-detail tabular">{card.detail}</p>
            {card.ctaLabel && card.onAction && (
              <div className="pattern-actions">
                <Button variant="secondary" size="sm" icon={<PlayIcon size={11} />} onClick={card.onAction}>
                  {card.ctaLabel}
                </Button>
              </div>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}
