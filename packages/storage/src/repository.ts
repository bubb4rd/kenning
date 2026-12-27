import type { VideoMark } from "./videoMarks.ts";
import type {
  AnyResponse,
  ConceptMastery,
  ExamSession,
  Grade,
  Item,
  ObjectiveMastery,
  Pack,
  ReviewCard,
} from "@kenning/core";

/** Minimal async SQL runner satisfied by @tauri-apps/plugin-sql and test SQLite drivers. */
export interface SqlExecutor {
  execute(sql: string, params?: unknown[]): Promise<{ rowsAffected: number; lastInsertId?: number }>;
  select<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface PackSummary {
  id: string;
  version: string;
  title: string;
  license: string;
  certName: string;
  certVendor: string;
  itemCount: number;
  installedAt: string;
}

export interface RecordResponseInput {
  id?: string;
  pack: Pack;
  examCode: string;
  item: Item;
  mode: "practice" | "exam" | "drill" | "review" | "explain";
  examSessionId?: string | null;
  response: AnyResponse;
  grade: Grade;
  elapsedMs?: number;
  /** True if the learner opened the progressive hint box before submitting. */
  hintUsed?: boolean;
  /** Number of wrong MCQ distractors eliminated before submitting. */
  eliminatedCount?: number;
  createdAt?: string;
}

export interface StudyActivity {
  /** Local calendar dates with recorded answers, across all certifications. */
  days: string[];
  /** Distinct underlying cards reviewed today in the selected exam. */
  reviewed: string[];
}

export interface StoredResponse {
  id: string;
  packId: string;
  examCode: string;
  examSessionId: string | null;
  itemId: string;
  mode: "practice" | "exam" | "drill" | "review" | "explain";
  response: AnyResponse;
  grade: Grade;
  score: number;
  correct: boolean;
  elapsedMs: number;
  hintUsed: boolean;
  eliminatedCount: number;
  createdAt: string;
}

export interface ItemReportInput {
  id?: string;
  packId: string;
  itemId: string;
  reason: "wrong_answer" | "ambiguous" | "outdated" | "typo" | "other";
  note: string;
  createdAt?: string;
}

export interface ItemReport {
  id: string;
  packId: string;
  itemId: string;
  reason: "wrong_answer" | "ambiguous" | "outdated" | "typo" | "other";
  note: string;
  createdAt: string;
}

export interface ResetStudyProgressOptions {
  packId?: string;
  examCode?: string;
}

export interface SnapshotImportSummary {
  packs: number;
  responses: number;
  mastery: number;
  conceptMastery: number;
  reviews: number;
  examSessions: number;
  reports: number;
}

/**
 * Storage boundary between the UI and the database (plan §10).
 * Desktop uses SQLite (via Tauri SQL plugin); browser dev / web can swap adapters without touching UI.
 */
export interface Repository {
  init(): Promise<void>;
  listVideoMarks(packId: string, examCode: string): Promise<VideoMark[]>;
  setVideoMark(mark: VideoMark): Promise<void>;
  clearVideoMarks(): Promise<void>;

  upsertPack(pack: Pack): Promise<void>;
  deletePack(packId: string): Promise<void>;
  getPack(packId: string): Promise<Pack | null>;
  listPacks(): Promise<PackSummary[]>;

  recordResponse(input: RecordResponseInput): Promise<StoredResponse>;
  studyActivity(packId: string, examCode: string, today: string): Promise<StudyActivity>;
  listResponses(
    packId: string,
    opts?: { examCode?: string; itemId?: string; mode?: string; limit?: number },
  ): Promise<StoredResponse[]>;
  getLatestGradesByItem(packId: string, examCode?: string): Promise<Record<string, Grade>>;

  getMastery(packId: string, examCode: string): Promise<ObjectiveMastery[]>;
  upsertMastery(mastery: ObjectiveMastery): Promise<void>;

  getConceptMastery(packId: string, examCode: string): Promise<ConceptMastery[]>;
  upsertConceptMastery(mastery: ConceptMastery): Promise<void>;

  listReviewSchedule(packId: string): Promise<ReviewCard[]>;
  getDueReviews(packId: string, nowIso?: string): Promise<ReviewCard[]>;
  upsertReviewCard(card: ReviewCard): Promise<void>;

  saveExamSession(session: ExamSession): Promise<void>;
  deleteExamSession(sessionId: string): Promise<void>;
  getExamSession(sessionId: string): Promise<ExamSession | null>;
  listExamSessions(packId: string, examCode?: string): Promise<ExamSession[]>;

  reportItem(report: ItemReportInput): Promise<ItemReport>;
  deleteItemReport(reportId: string): Promise<void>;
  listItemReports(packId: string): Promise<ItemReport[]>;

  getBundledPackHash?(packId: string): Promise<string | null>;
  setBundledPackHash?(packId: string, version: string, contentHash: string): Promise<void>;

  exportSnapshot?(): Promise<Record<string, unknown>>;
  importSnapshot?(snapshot: Record<string, unknown>): Promise<SnapshotImportSummary>;
  resetStudyProgress?(opts?: ResetStudyProgressOptions): Promise<void>;
}
