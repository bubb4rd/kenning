import React from "react";

export interface IconProps {
  size?: number;
  className?: string;
}

/** Kenning brand mark (purple gradient geometric K on dark tile) */
export const KenningMark: React.FC<IconProps> = ({ size = 24, className }) => {
  const uid = React.useId();
  const bgId = `${uid}-bg`;
  const kId = `${uid}-k`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={bgId} x1="16" y1="0" x2="16" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#191919" />
          <stop offset="100%" stopColor="#050505" />
        </linearGradient>
        <linearGradient id={kId} x1="16" y1="5.09" x2="16" y2="26.91" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#B06EF6" />
          <stop offset="52%" stopColor="#9D2FFA" />
          <stop offset="100%" stopColor="#9000FF" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="7" fill={`url(#${bgId})`} />
      <path
        d="M10.53 5.09H21.46C21.04 11.62 17.07 15.37 11.38 15.81V16.19C17.07 16.63 21.04 20.38 21.46 26.91H10.53V5.09Z"
        fill={`url(#${kId})`}
      />
    </svg>
  );
};

/** Kenning official pack emblem (purple gradient geometric K on light tile) */
export const KenningEmblem: React.FC<IconProps> = ({ size = 18, className }) => {
  const uid = React.useId();
  const kId = `${uid}-k`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={kId} x1="16" y1="5.09" x2="16" y2="26.91" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#B06EF6" />
          <stop offset="52%" stopColor="#9D2FFA" />
          <stop offset="100%" stopColor="#9000FF" />
        </linearGradient>
      </defs>
      <path
        d="M10.53 5.09H21.46C21.04 11.62 17.07 15.37 11.38 15.81V16.19C17.07 16.63 21.04 20.38 21.46 26.91H10.53V5.09Z"
        fill={`url(#${kId})`}
      />
    </svg>
  );
};

/** Drawn academic / certification pack emblems (uniform 1.6px stroke + brand violet accent) */
export const SecPlusEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M12 3L4.5 6.2V12c0 4.6 3.1 7.8 7.5 9 4.4-1.2 7.5-4.4 7.5-9V6.2L12 3z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path
      d="M9.5 12l1.8 1.8 3.6-3.8"
      stroke="var(--k-accent, #7C3AED)"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const APlusEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
    <rect x="9.5" y="9.5" width="5" height="5" rx="0.8" fill="var(--k-accent, #7C3AED)" />
    <path
      d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
    />
  </svg>
);

export const NetPlusEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <circle cx="12" cy="5.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
    <circle cx="6" cy="17.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
    <circle cx="18" cy="17.5" r="2.2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M12 7.7v4.3M12 12l-4.5 3.8M12 12l4.5 3.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="12" cy="12" r="2" fill="var(--k-accent, #7C3AED)" />
  </svg>
);

export const NotebookEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="5.5" y="3.5" width="13.5" height="17" rx="1.6" stroke="currentColor" strokeWidth="1.6" />
    <path d="M3.5 7.5h3.5M3.5 12h3.5M3.5 16.5h3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <path d="M10 9h5.5M10 12.5h3.5" stroke="var(--k-accent, #7C3AED)" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

/** Personal / user-uploaded pack emblem (folded-corner file with violet document lines) */
export const FileEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M6.5 3.5h7.5l4 4v12a1.2 1.2 0 0 1-1.2 1.2H6.5a1.2 1.2 0 0 1-1.2-1.2V4.7a1.2 1.2 0 0 1 1.2-1.2z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M14 3.5v4h4" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8.5 12.5h7M8.5 16h4.5" stroke="var(--k-accent, #7C3AED)" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const PdfEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M6.5 3.5h7.5l4 4v12a1.2 1.2 0 0 1-1.2 1.2H6.5a1.2 1.2 0 0 1-1.2-1.2V4.7a1.2 1.2 0 0 1 1.2-1.2z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M14 3.5v4h4" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M8.5 12.5h7M8.5 16h4.5" stroke="var(--k-accent, #7C3AED)" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const AnkiEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="4" y="6" width="13" height="14" rx="2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M8 4h10a2 2 0 0 1 2 2v11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <path d="M7.5 11.5h6M7.5 15h4" stroke="var(--k-accent, #7C3AED)" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const SqliteEmblem: React.FC<IconProps> = ({ size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <ellipse cx="12" cy="6.5" rx="7" ry="2.8" stroke="currentColor" strokeWidth="1.6" />
    <path d="M5 6.5v11c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8v-11" stroke="currentColor" strokeWidth="1.6" />
    <path d="M5 12c0 1.55 3.13 2.8 7 2.8s7-1.25 7-2.8" stroke="var(--k-accent, #7C3AED)" strokeWidth="1.5" />
  </svg>
);

/** Uniform 1.6px-stroke Studio UI Icons (20x20 grid) */
export const CheckIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <path d="M4.5 10.5l3.5 3.5 7.5-8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CrossIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5.5 5.5l9 9M14.5 5.5l-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </svg>
);

export const BookOpenIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path
      d="M3 4.5h5.2c1 0 1.8.8 1.8 1.8v9.2c0-.8-.7-1.5-1.5-1.5H3V4.5zM17 4.5h-5.2c-1 0-1.8.8-1.8 1.8v9.2c0-.8.7-1.5 1.5-1.5H17V4.5z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
  </svg>
);

export const FileTextIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path
      d="M5.5 3h6l3.5 3.5V16a1.2 1.2 0 0 1-1.2 1.2H5.5A1.2 1.2 0 0 1 4.3 16V4.2A1.2 1.2 0 0 1 5.5 3z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M7.2 9.5h5.6M7.2 12.8h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const CalendarIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="4.5" width="14" height="12.5" rx="2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M3 8.5h14M6.8 2.8v2.8M13.2 2.8v2.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const GaugeIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M3.5 14a7 7 0 1 1 13 0" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <path d="M10 12.5l3.5-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="10" cy="12.8" r="1.4" fill="currentColor" />
  </svg>
);

export const ClockIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
    <path d="M10 6.2V10l2.6 1.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const TargetIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
    <circle cx="10" cy="10" r="3.5" stroke="currentColor" strokeWidth="1.5" />
    <circle cx="10" cy="10" r="1.2" fill="currentColor" />
  </svg>
);

export const CheckCircleIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" className="k-ico-ring" />
    <path
      d="M7 10.2l2 2 4-4.2"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="k-ico-check"
    />
  </svg>
);

export const AlertCircleIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
    <path d="M10 6.6v4.2" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="10" cy="13.6" r="0.9" fill="currentColor" />
  </svg>
);

export const ShieldCheckIcon: React.FC<IconProps> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path
      d="M10 2.8L4 5.4V10c0 3.7 2.5 6.3 6 7.3 3.5-1 6-3.6 6-7.3V5.4L10 2.8z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M7.5 10.2l1.8 1.8 3.2-3.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const SlidersIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M4 6h12M4 10h12M4 14h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    <circle cx="7.5" cy="6" r="1.8" fill="currentColor" />
    <circle cx="13" cy="10" r="1.8" fill="currentColor" />
    <circle cx="9" cy="14" r="1.8" fill="currentColor" />
  </svg>
);

export const CpuIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="5.5" y="5.5" width="9" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.6" />
    <path d="M8 3v2.5M12 3v2.5M8 14.5V17M12 14.5V17M3 8h2.5M3 12h2.5M14.5 8H17M14.5 12H17" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const DatabaseIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <ellipse cx="10" cy="5.5" rx="5.8" ry="2.2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M4.2 5.5v9c0 1.2 2.6 2.2 5.8 2.2s5.8-1 5.8-2.2v-9" stroke="currentColor" strokeWidth="1.6" />
    <path d="M4.2 10c0 1.2 2.6 2.2 5.8 2.2s5.8-1 5.8-2.2" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export const PackageIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 2.8L16.5 6.3v7.4L10 17.2l-6.5-3.5V6.3L10 2.8z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M3.8 6.5L10 9.8l6.2-3.3M10 9.8v7.2" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

export const WifiOffIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M3.5 3.5l13 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <path d="M6.5 11.5a5 5 0 0 1 5.6-1M3.8 8.4a8.6 8.6 0 0 1 9.6-1.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="10" cy="14.6" r="1.2" fill="currentColor" />
  </svg>
);

export const TerminalIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M6.2 8.2L8.8 10l-2.6 1.8M10.5 12h3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const PlayIcon: React.FC<IconProps> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M6.5 4.8l8.8 5.2-8.8 5.2V4.8z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
  </svg>
);

export const PauseIcon: React.FC<IconProps> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="5.5" y="4.5" width="3" height="11" rx="0.8" stroke="currentColor" strokeWidth="1.6" />
    <rect x="11.5" y="4.5" width="3" height="11" rx="0.8" stroke="currentColor" strokeWidth="1.6" />
  </svg>
);

export const RefreshIcon: React.FC<IconProps> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M15.8 9.2A5.8 5.8 0 1 0 14.3 14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <path d="M16 4.8v4.4h-4.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CloseIcon: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
);

export const DownloadIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 3.5v9M6.5 9.5L10 13l3.5-3.5M4 15.5h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const UploadIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 13V3.8M6.5 7.2L10 3.8l3.5 3.4M4 13.5v1.8A1.7 1.7 0 0 0 5.7 17h8.6a1.7 1.7 0 0 0 1.7-1.7v-1.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const LibraryIcon: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="3.5" width="3.6" height="13" rx="1" stroke="currentColor" strokeWidth="1.6" />
    <rect x="8.2" y="3.5" width="3.6" height="13" rx="1" stroke="currentColor" strokeWidth="1.6" />
    <path d="M13.6 4.6l3.2-.9 2.4 12.3-3.2.9-2.4-12.3z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>
);

export const ClipboardCheckIcon: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="4" y="4" width="12" height="13.5" rx="1.8" stroke="currentColor" strokeWidth="1.6" />
    <path d="M7.5 2.8h5v2.6h-5z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    <path d="M7.2 11.2l1.9 1.9 3.8-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const CardsIcon: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="6" width="10.5" height="11" rx="1.8" stroke="currentColor" strokeWidth="1.6" />
    <path d="M6.5 3.5h8.7a1.8 1.8 0 0 1 1.8 1.8v8.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const ChartLineIcon: React.FC<IconProps> = ({ size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M3.5 3.5v13h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M6.5 12.5l3-3.2 2.6 2 4-4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const SearchIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="9" cy="9" r="5.2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M13 13l3.8 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const FlagIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5 17.5V3.5M5 4h9.5l-2 3.5 2 3.5H5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ChevronLeftIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M12 5l-5 5 5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ChevronRightIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M8 5l5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ChevronDownIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M5 8l5 5 5-5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Up/down chevron pair for select triggers: says "pick from a list", not "expand this section". */
export const ChevronUpDownIcon: React.FC<IconProps> = ({ size = 12, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <path
      d="M6.5 7.5L10 4l3.5 3.5M6.5 12.5L10 16l3.5-3.5"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const PlusIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 4.5v11M4.5 10h11" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const SidebarIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <rect x="3" y="4" width="14" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
    <path d="M8 4v12M5 7h1M5 9.5h1" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const GripIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
    <circle cx="7.5" cy="5.5" r="1.2" />
    <circle cx="12.5" cy="5.5" r="1.2" />
    <circle cx="7.5" cy="10" r="1.2" />
    <circle cx="12.5" cy="10" r="1.2" />
    <circle cx="7.5" cy="14.5" r="1.2" />
    <circle cx="12.5" cy="14.5" r="1.2" />
  </svg>
);

export const ArrowUpIcon: React.FC<IconProps> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 15.5v-11M5.5 9L10 4.5 14.5 9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const ArrowDownIcon: React.FC<IconProps> = ({ size = 14 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 4.5v11M5.5 11l4.5 4.5 4.5-4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const MessageIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M4 4.5h12a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H9l-4 3v-3H4A1.5 1.5 0 0 1 2.5 13V6A1.5 1.5 0 0 1 4 4.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M6.5 8.5h7M6.5 11h4.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const TimerIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="11" r="6" stroke="currentColor" strokeWidth="1.6" />
    <path d="M8 2.8h4M10 2.8v2.2M10 11V8M15 5.5l1.2-1.2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const ProgressCircleIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="6.6" stroke="currentColor" strokeWidth="1.6" strokeDasharray="2.6 2.6" strokeLinecap="round" />
  </svg>
);

export const MinusCircleIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
    <path d="M6.8 10h6.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const XCircleIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <circle cx="10" cy="10" r="7" stroke="currentColor" strokeWidth="1.6" />
    <path d="M7.6 7.6l4.8 4.8M12.4 7.6l-4.8 4.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);

export const PencilIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M12.8 4.2l3 3L7.5 15.5 4 16.2l.7-3.5 8.1-8.5z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
  </svg>
);

export const LayersIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <path d="M10 3.2l7 3.6-7 3.6-7-3.6 7-3.6z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="M3 10.2l7 3.6 7-3.6M3 13.6l7 3.6 7-3.6" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
  </svg>
);

export const GearIcon: React.FC<IconProps> = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
    <circle cx="10" cy="10" r="2.5" stroke="currentColor" strokeWidth="1.6" />
    <path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    <circle cx="10" cy="10" r="5.4" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

export const LightbulbIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <path
      d="M7.6 13.4c-.3-1.1-1.9-2.2-1.9-4.5a4.3 4.3 0 1 1 8.6 0c0 2.3-1.6 3.4-1.9 4.5H7.6z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
    />
    <path d="M8 15.8h4M8.6 17.5h2.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
  </svg>
);

export const FlameIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <path
      d="M10.4 2.8c.4 2.6-1.2 3.8-2.2 5.1-.8 1-1.7 2.1-1.7 3.8a4.5 4.5 0 0 0 9 0c0-2.5-1.5-4.3-2.9-5.6-.3 1.2-1 2-1.7 2.3.5-1.7.4-3.7-.5-5.6z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const SparkleIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <path
      d="M10 2.8l1.6 4.8L16.4 9.2l-4.8 1.6L10 15.6l-1.6-4.8-4.8-1.6 4.8-1.6L10 2.8z"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <path d="M15.4 3.4v2.4M14.2 4.6h2.4" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
);

export const SunIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <circle cx="10" cy="10" r="3.4" stroke="currentColor" strokeWidth="1.6" />
    <path
      d="M10 2.6v1.9M10 15.5v1.9M2.6 10h1.9M15.5 10h1.9M4.8 4.8l1.3 1.3M13.9 13.9l1.3 1.3M15.2 4.8l-1.3 1.3M6.1 13.9l-1.3 1.3"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
    />
  </svg>
);

export const MoonIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <path
      d="M16.2 12.2A6.4 6.4 0 0 1 7.8 3.8a6.6 6.6 0 1 0 8.4 8.4z"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

export const MonitorIcon: React.FC<IconProps> = ({ size = 15, className }) => (
  <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" className={className}>
    <rect x="2.6" y="3.5" width="14.8" height="10.2" rx="1.8" stroke="currentColor" strokeWidth="1.6" />
    <path d="M7.2 16.5h5.6M10 13.7v2.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
  </svg>
);
