import { useEffect, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, FlameIcon } from "@kenning/ui";
import { calendarStats, dailyGoal } from "./milestones.ts";
import { dayKey } from "./studyPlan.ts";

export type StudyProgress = ReturnType<typeof dailyGoal> &
  ReturnType<typeof calendarStats> & {
    days: ReadonlySet<string>;
    today: string;
  };

export function useLocalDay() {
  const [day, setDay] = useState(() => dayKey(new Date()));
  useEffect(() => {
    const update = () => setDay(dayKey(new Date()));
    const now = new Date();
    const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const timer = window.setTimeout(update, next.getTime() - now.getTime() + 50);
    window.addEventListener("focus", update);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", update);
    };
  }, [day]);
  return day;
}

export function GoalRing({ progress, small = false }: { progress: StudyProgress; small?: boolean }) {
  const { count, target } = progress;
  if (!target) return null;
  const gap = target === 1 ? 0 : 3.6;
  return (
    <span className={small ? "goal-ring mini" : "goal-ring"} aria-label={`${count} of ${target} reviewed`} role="img">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {Array.from({ length: target }, (_, i) => (
          <circle
            key={i}
            cx="50"
            cy="50"
            r="45"
            pathLength="100"
            style={{ "--segment": 100 / target - gap } as React.CSSProperties}
            strokeDasharray={`${100 / target - gap} 100`}
            transform={`rotate(${-90 + (i * 360) / target + gap * 1.8} 50 50)`}
            className={i < count ? "filled" : ""}
          />
        ))}
      </svg>
      {!small && (
        <span>
          <strong>
            {count} of {target}
          </strong>
          reviewed
        </span>
      )}
    </span>
  );
}

export function StudyStatus({ progress, onOpen }: { progress: StudyProgress; onOpen: () => void }) {
  const { streak, count, target } = progress;
  return (
    <button type="button" className="study-status tabular" onClick={onOpen} title="Open Today">
      <FlameIcon size={16} />
      {streak} {streak === 1 ? "day" : "days"}
      {!!target && (
        <span>
          <GoalRing small progress={progress} />
          {count}/{target}
        </span>
      )}
    </button>
  );
}

export function StreakCalendar({ progress }: { progress: StudyProgress }) {
  const { days, today, streak, longest, from } = progress;
  const [offset, setOffset] = useState(0);
  const now = new Date(today + "T12:00:00");
  const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
  const studied = days.has(today);
  return (
    <section className="sheet streak-calendar">
      <h2 className="sheet-title">
        <FlameIcon size={19} />
        {streak}-day streak
        {streak > 1 && longest === streak && <small>Personal best</small>}
      </h2>
      <p>
        {studied
          ? `One answer tomorrow makes it ${streak + 1} days.`
          : streak
            ? "Answer today to keep your streak."
            : "Answer a question to start your streak."}
      </p>
      <div className="calendar-nav">
        <strong aria-live="polite">{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</strong>
        <button type="button" aria-label="Previous month" onClick={() => setOffset(offset - 1)}>
          <ChevronLeftIcon />
        </button>
        <button type="button" aria-label="Next month" disabled={offset === 0} onClick={() => setOffset(offset + 1)}>
          <ChevronRightIcon />
        </button>
      </div>
      <div className="calendar-days tabular" key={month.getTime()}>
        {["M", "T", "W", "T", "F", "S", "S"].map((d, i) => (
          <small key={i}>{d}</small>
        ))}
        {Array.from({ length: count }, (_, i) => {
          const date = new Date(month.getFullYear(), month.getMonth(), i + 1);
          const key = dayKey(date);
          const active = days.has(key);
          const current = active && streak > 0 && Date.parse(key) / 86400000 >= from && key <= today;
          const label = date.toLocaleDateString(undefined, { dateStyle: "long" });
          return (
            <span
              key={key}
              className={current ? "current" : active ? "studied" : ""}
              style={i ? undefined : { gridColumnStart: ((month.getDay() + 6) % 7) + 1 }}
              aria-current={today === key ? "date" : undefined}
              aria-label={label + (current ? ", current streak" : active ? ", studied" : "")}
            >
              {i + 1}
            </span>
          );
        })}
      </div>
      <footer>
        Studied <b>Current streak</b>
        <span>Best {longest}</span>
      </footer>
    </section>
  );
}
