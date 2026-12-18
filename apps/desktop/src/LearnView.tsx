import { LessonVideos } from "./LessonVideos.tsx";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { AIConfig, DetectedModelEntry, ProviderId } from "@kenning/ai";
import {
  acronymsForObjective,
  clipKey,
  createItemVariant,
  findSiblingItem,
  formatTutorDiagnosticContext,
  IS_PBQ,
  normalizeObjectiveId,
  TYPE_LABEL,
  type AnyResponse,
  type AttemptAssist,
  type Grade,
  type Item,
  type LearnerProfile,
  type ObjectiveMastery,
  type Pack,
} from "@kenning/core";
import type { Repository } from "@kenning/storage";
import {
  BookOpenIcon,
  Button,
  CelebrationBurst,
  CheckCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  FileTextIcon,
  ItemView,
  Markdown,
  MasteryRing,
  PlayIcon,
  RefreshIcon,
  ScoreCountUp,
  SparkleIcon,
  StatusBadge,
  StreakPill,
  useToast,
  type RetryActions,
} from "@kenning/ui";
import { AcronymChipsBar } from "./AcronymChipsBar.tsx";
import { BrandGlyph } from "./ProviderBrandLogos.tsx";
import { ReportItemBar } from "./ReportItemBar.tsx";
import { TutorActionBar } from "./tutor/TutorActionBar.tsx";
import { useActiveTimer } from "./useActiveTimer.ts";
import { useRephrase } from "./useRephrase.ts";

type LearnStage = "walkthrough" | "recall" | "applied" | "mistakes" | "done";

interface MistakeEntry {
  baseItem: Item;
  presentedItem: Item;
  mode: "sibling" | "shuffled";
  reason: string;
  seed: number;
}

interface ParsedTakeaway {
  title: string | null;
  body: string;
}

const RECALL_TYPES = new Set<Item["type"]>(["flashcard", "short_answer", "tf"]);

/** Number of formatted concept terms visible before folding behind the expand toggle. */
const CONCEPT_PREVIEW = 6;

const ACRONYM_MAP: Record<string, string> = {
  abac: "ABAC",
  acl: "ACL",
  aes: "AES",
  api: "API",
  apt: "APT",
  arp: "ARP",
  aup: "AUP",
  bcp: "BCP",
  bec: "BEC",
  bgp: "BGP",
  bios: "BIOS",
  byod: "BYOD",
  ca: "CA",
  casb: "CASB",
  cctv: "CCTV",
  cia: "CIA",
  cicd: "CI/CD",
  cidr: "CIDR",
  cli: "CLI",
  cope: "COPE",
  cpu: "CPU",
  crl: "CRL",
  csf: "CSF",
  csr: "CSR",
  csrf: "CSRF",
  cve: "CVE",
  cvss: "CVSS",
  cwe: "CWE",
  cyod: "CYOD",
  ddos: "DDoS",
  dhcp: "DHCP",
  dlp: "DLP",
  dns: "DNS",
  dos: "DoS",
  drp: "DRP",
  eap: "EAP",
  edr: "EDR",
  fido: "FIDO",
  fqdn: "FQDN",
  gdpr: "GDPR",
  gui: "GUI",
  hipaa: "HIPAA",
  hmac: "HMAC",
  hotp: "HOTP",
  hsm: "HSM",
  http: "HTTP",
  https: "HTTPS",
  hvac: "HVAC",
  iaas: "IaaS",
  iac: "IaC",
  iam: "IAM",
  icmp: "ICMP",
  ics: "ICS",
  ids: "IDS",
  ioc: "IoC",
  ios: "iOS",
  iot: "IoT",
  ip: "IP",
  ipsec: "IPsec",
  ips: "IPS",
  ipv4: "IPv4",
  ipv6: "IPv6",
  iso: "ISO",
  it: "IT",
  json: "JSON",
  ldap: "LDAP",
  mac: "MAC",
  macos: "macOS",
  mam: "MAM",
  mdm: "MDM",
  mfa: "MFA",
  mitm: "MitM",
  mitre: "MITRE",
  mou: "MOU",
  mtbf: "MTBF",
  mttr: "MTTR",
  nas: "NAS",
  nat: "NAT",
  nda: "NDA",
  nfc: "NFC",
  nist: "NIST",
  oauth: "OAuth",
  ocsp: "OCSP",
  oidc: "OIDC",
  os: "OS",
  osint: "OSINT",
  owasp: "OWASP",
  paas: "PaaS",
  pam: "PAM",
  pci: "PCI",
  dss: "DSS",
  pki: "PKI",
  ra: "RA",
  radius: "RADIUS",
  raid: "RAID",
  ram: "RAM",
  rat: "RAT",
  rbac: "RBAC",
  rfid: "RFID",
  rpo: "RPO",
  rsa: "RSA",
  rto: "RTO",
  saas: "SaaS",
  saml: "SAML",
  san: "SAN",
  sase: "SASE",
  scada: "SCADA",
  sdk: "SDK",
  sha: "SHA",
  siem: "SIEM",
  sla: "SLA",
  soar: "SOAR",
  soc: "SOC",
  sql: "SQL",
  ssd: "SSD",
  ssh: "SSH",
  sso: "SSO",
  tacacs: "TACACS+",
  tcp: "TCP",
  tls: "TLS",
  totp: "TOTP",
  tpm: "TPM",
  ttp: "TTP",
  udp: "UDP",
  uefi: "UEFI",
  uem: "UEM",
  ups: "UPS",
  uri: "URI",
  url: "URL",
  usb: "USB",
  vlan: "VLAN",
  vm: "VM",
  vpn: "VPN",
  wifi: "Wi-Fi",
  wpa3: "WPA3",
  xdr: "XDR",
  xml: "XML",
  xss: "XSS",
  yaml: "YAML",
  ztna: "ZTNA",
};

const SMALL_WORDS = new Set(["and", "for", "in", "of", "on", "or", "the", "to", "vs", "with"]);

/** Turns a raw pack concept slug (e.g. `security-governance`, `pci-dss`) into a readable term. */
export function formatConceptLabel(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return "";
  // If it already contains uppercase letters or spaces (not a kebab/snake slug), preserve it.
  if (/[A-Z]/.test(cleaned) && !cleaned.includes("_")) return cleaned;
  const words = cleaned.split(/[-_\s]+/).filter(Boolean);
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      const acronym = ACRONYM_MAP[lower];
      if (acronym) return acronym;
      if (index > 0 && SMALL_WORDS.has(lower)) return lower;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

function buildTakeaways(items: Item[]): ParsedTakeaway[] {
  const rawNotes = [...new Set(items.map((i) => i.explanation.trim()).filter(Boolean))];
  const seenTitles = new Set<string>();
  const parsed: ParsedTakeaway[] = [];

  for (const note of rawNotes) {
    if (parsed.length >= 5) break;
    const match = note.match(/^([A-Za-z0-9][A-Za-z0-9\s/&,'()-]{2,52}):\s+(.+)$/s);
    if (match && !/^https?$/i.test(match[1]!)) {
      const title = match[1]!.trim();
      const body = match[2]!.trim();
      const key = title.toLowerCase();
      if (seenTitles.has(key)) continue;
      seenTitles.add(key);
      parsed.push({ title, body });
    } else {
      parsed.push({ title: null, body: note });
    }
  }

  return parsed;
}

export function LearnView({
  pack,
  examCode,
  masteries,
  learnerProfile = null,
  initialObjectiveId = null,
  onConsumeInitialObjective,
  aiConfig,
  detectedModelsByProvider,
  repo,
  onGraded,
  onOpenSettings,
  onOpenAcronym,
  singleKeyShortcuts = true,
  covered = false,
}: {
  pack: Pack;
  examCode: string;
  masteries: ObjectiveMastery[];
  learnerProfile?: LearnerProfile | null;
  initialObjectiveId?: string | null;
  onConsumeInitialObjective?: () => void;
  aiConfig: AIConfig;
  detectedModelsByProvider?: Partial<Record<ProviderId, DetectedModelEntry[]>>;
  repo: Repository;
  onGraded: () => Promise<void>;
  onOpenSettings?: () => void;
  onOpenAcronym?: (term: string) => void;
  singleKeyShortcuts?: boolean;
  covered?: boolean;
}) {
  const exam = pack.exams.find((e) => e.code === examCode) ?? pack.exams[0]!;
  const { pushError } = useToast();
  const masteryByObj = useMemo(() => new Map(masteries.map((m) => [m.objectiveId, m])), [masteries]);
  const drawerDomainIdPrefix = useId();
  const syllabusDrawerId = useId();

  // Open on the requested objective, or the first objective not started yet; once all are, the weakest one.
  const [objectiveId, setObjectiveId] = useState(() => {
    if (initialObjectiveId && exam.objectives.some((o) => o.id === initialObjectiveId)) {
      return initialObjectiveId;
    }
    if (exam.objectives.length === 0) return "";
    const unstarted = exam.objectives.find((o) => !(masteryByObj.get(o.id)?.attempts ?? 0));
    if (unstarted) return unstarted.id;
    const weakest = [...exam.objectives].sort(
      (a, b) => (masteryByObj.get(a.id)?.score ?? 0) - (masteryByObj.get(b.id)?.score ?? 0),
    )[0];
    return (weakest ?? exam.objectives[0]!).id;
  });
  const [stage, setStage] = useState<LearnStage>("walkthrough");
  const [recallIndex, setRecallIndex] = useState(0);
  const [gradedCurrent, setGradedCurrent] = useState(false);
  const [lastGradeCorrect, setLastGradeCorrect] = useState(false);
  const [lastAttempt, setLastAttempt] = useState<{ itemId: string; grade: Grade; response: AnyResponse } | null>(null);
  const [sessionScores, setSessionScores] = useState<number[]>([]);
  const [lessonStreak, setLessonStreak] = useState(0);
  const [completionRun, setCompletionRun] = useState(0);
  const [lessonMistakes, setLessonMistakes] = useState<Item[]>([]);
  const [mistakeQueue, setMistakeQueue] = useState<MistakeEntry[]>([]);
  const [mistakeTotal, setMistakeTotal] = useState(0);
  const [mistakeCleared, setMistakeCleared] = useState(0);
  const [navFocusToken, setNavFocusToken] = useState(0);
  const [syllabusOpen, setSyllabusOpen] = useState(false);
  const [savedObjectives, setSavedObjectives] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!syllabusOpen || !exam.objectives.some(o => o.resources?.length)) return;
    let active = true;
    repo.listVideoMarks(pack.id, exam.code).then(rows => {
      if (!active) return;
      const saved = rows.filter(m => m.saved);
      setSavedObjectives(new Set(exam.objectives.filter(o => o.resources?.some(v =>
        saved.some(m => m.objectiveId === o.id && m.resourceId === v.id && m.clip === clipKey(v))
      )).map(o => o.id)));
    }).catch(() => { if (active) setSavedObjectives(new Set()); });
    return () => { active = false; };
  }, [repo, exam, pack.id, syllabusOpen]);

  const [checkedTakeaways, setCheckedTakeaways] = useState<number[]>([]);
  const [readingsOpen, setReadingsOpen] = useState(false);
  const [showAllConcepts, setShowAllConcepts] = useState(false);

  const rephrase = useRephrase(aiConfig, detectedModelsByProvider, { onOpenSettings });
  const activeTimer = useActiveTimer();
  const userNavigatedRef = useRef(false);
  const lessonHeadingRef = useRef<HTMLHeadingElement>(null);
  const syllabusTriggerRef = useRef<HTMLButtonElement>(null);
  const drawerRef = useRef<HTMLElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerBodyRef = useRef<HTMLDivElement>(null);

  // Scroll the current objective into view and bind Escape + Tab trap whenever the Syllabus drawer opens.
  useEffect(() => {
    if (!syllabusOpen) return;
    drawerCloseRef.current?.focus({ preventScroll: true });
    const body = drawerBodyRef.current;
    const row = body?.querySelector<HTMLElement>(".learn-drawer-item.is-current");
    if (body && row) {
      const top = row.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
      const visible = top >= body.scrollTop && top + row.offsetHeight <= body.scrollTop + body.clientHeight;
      if (!visible) body.scrollTop = Math.max(0, top - (body.clientHeight - row.offsetHeight) / 2);
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setSyllabusOpen(false);
        syllabusTriggerRef.current?.focus();
        return;
      }
      if (e.key === "Tab" && drawerRef.current) {
        const focusables = Array.from(
          drawerRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          e.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement as HTMLElement | null;
        if (!active || !drawerRef.current.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        } else if (e.shiftKey && active === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [syllabusOpen, objectiveId]);

  // Transfer focus to the consistent lesson heading and reset scroll after user-initiated transitions.
  useEffect(() => {
    if (!userNavigatedRef.current) return;
    document.getElementById("main")?.scrollTo({ top: 0 });
    lessonHeadingRef.current?.focus({ preventScroll: true });
  }, [objectiveId, stage, navFocusToken]);

  const objective = exam.objectives.find((o) => o.id === objectiveId) ?? exam.objectives[0] ?? null;
  const domain = objective ? exam.blueprint.domains.find((d) => d.id === objective.domainId) ?? null : null;

  const itemCountsByObj = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of pack.items) {
      for (const ref of item.objectives) {
        const id = normalizeObjectiveId(exam, ref);
        if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }, [pack.items, exam]);

  const { concepts, takeaways, readings, recallItems, appliedItem, objItemCount } = useMemo(() => {
    if (!objective) {
      return {
        concepts: [] as string[],
        takeaways: [] as ParsedTakeaway[],
        readings: [] as string[],
        recallItems: [] as Item[],
        appliedItem: null as Item | null,
        objItemCount: 0,
      };
    }
    const objItems = pack.items.filter((i) =>
      i.objectives.some((ref) => normalizeObjectiveId(exam, ref) === objective.id),
    );
    const conceptList = [...new Set(objItems.flatMap((i) => i.concepts))];
    const parsedNotes = buildTakeaways(objItems);

    const readingList = [
      ...new Set(
        objItems.flatMap(({ provenance }) => {
          const ref = provenance.sourceRef;
          return ref?.page ? [`${ref.title}, p. ${ref.page}`] : [];
        }),
      ),
    ];

    const recall = objItems
      .filter((i) => RECALL_TYPES.has(i.type))
      .sort((a, b) => a.difficulty - b.difficulty)
      .slice(0, 3);

    const pbqs = objItems.filter((i) => IS_PBQ[i.type]);
    const mcqs = objItems.filter((i) => i.type === "mcq.single" || i.type === "mcq.multi");
    const applied = pbqs[0] ?? mcqs[0] ?? objItems[0] ?? null;

    const warmup =
      recall.length > 0
        ? recall
        : objItems.filter((i) => i.id !== applied?.id).slice(0, 2);

    return {
      concepts: conceptList,
      takeaways: parsedNotes,
      readings: readingList,
      recallItems: warmup,
      appliedItem: applied,
      objItemCount: objItems.length,
    };
  }, [pack, exam, objective]);

  const readMinutes = useMemo(() => {
    const lessonWords = objective?.lesson ? objective.lesson.trim().split(/\s+/).length : 0;
    const takeawayWords = takeaways.reduce(
      (sum, t) => sum + (t.title ? t.title.split(/\s+/).length : 0) + t.body.split(/\s+/).length,
      0,
    );
    const totalWords = lessonWords + takeawayWords;
    if (totalWords === 0) return 0;
    return Math.max(1, Math.round(totalWords / 160));
  }, [objective?.lesson, takeaways]);

  // The question the current step shows; a rewrite only renders if it was made for this exact item.
  const stepItem: Item | null =
    stage === "recall"
      ? (recallItems[recallIndex] ?? null)
      : stage === "applied"
        ? appliedItem
        : stage === "mistakes"
          ? (mistakeQueue[0]?.presentedItem ?? null)
          : null;
  const rephrasedOverride = rephrase.rewriteFor(stepItem?.id);

  // Every step transition calls this, which also drops any in-flight rephrase response.
  const clearRephraseState = rephrase.reset;

  const resetLesson = (nextId: string) => {
    setObjectiveId(nextId);
    setStage("walkthrough");
    setRecallIndex(0);
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    setSessionScores([]);
    setLessonStreak(0);
    setLessonMistakes([]);
    setMistakeQueue([]);
    setMistakeTotal(0);
    setMistakeCleared(0);
    setCheckedTakeaways([]);
    setReadingsOpen(false);
    setShowAllConcepts(false);
    setSyllabusOpen(false);
    clearRephraseState();
    activeTimer.reset();
  };

  const selectObjective = (nextId: string) => {
    userNavigatedRef.current = true;
    resetLesson(nextId);
    setNavFocusToken((t) => t + 1);
  };

  const onConsumeRef = useRef(onConsumeInitialObjective);
  onConsumeRef.current = onConsumeInitialObjective;

  // A deep link (e.g. the Practice pivot banner) restarts the lesson on that objective.
  useEffect(() => {
    if (!initialObjectiveId) return;
    if (exam.objectives.some((o) => o.id === initialObjectiveId)) {
      resetLesson(initialObjectiveId);
    }
    onConsumeRef.current?.();
  }, [initialObjectiveId, exam.objectives]); // once per deep link; resetLesson identity changes every render

  const toggleTakeaway = (index: number) => {
    setCheckedTakeaways((prev) => (prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]));
  };

  const jumpToStage = (target: "walkthrough" | "recall" | "applied") => {
    if (target === "recall" && recallItems.length === 0) return;
    if (target === "applied" && !appliedItem) return;
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    if (target === "recall") setRecallIndex(0);
    setStage(target);
    activeTimer.reset();
  };

  const recordItemGrade = async (item: Item, g: Grade, response: AnyResponse, assist?: AttemptAssist) => {
    const elapsedMs = activeTimer.getElapsedMs();
    setSessionScores((s) => [...s, g.score]);
    setLessonStreak((st) => (g.correct ? st + 1 : 0));
    setGradedCurrent(true);
    setLastGradeCorrect(g.correct);
    setLastAttempt({ itemId: (rephrasedOverride ?? stepItem ?? item).id, grade: g, response });
    if (stage === "recall" || stage === "applied") {
      setLessonMistakes((prev) => {
        if (g.correct) return prev.filter((m) => m.id !== item.id);
        return prev.some((m) => m.id === item.id) ? prev : [...prev, item];
      });
    }
    try {
      await repo.recordResponse({
        pack,
        examCode: exam.code,
        item,
        mode: "practice",
        response,
        grade: g,
        elapsedMs,
        hintUsed: assist?.hintOpened,
        eliminatedCount: assist?.eliminatedCount,
      });
      await onGraded();
    } catch (err) {
      pushError(err, { id: "save-progress-error", action: "Saving lesson progress" });
    }
  };

  const finishLesson = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setLastAttempt(null);
    setCompletionRun((n) => n + 1);
    setStage("done");
  };

  const enterMistakesOrFinish = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    activeTimer.reset();
    if (lessonMistakes.length === 0) {
      finishLesson();
      return;
    }

    const usedIds = new Set<string>([
      ...recallItems.map((i) => i.id),
      ...(appliedItem ? [appliedItem.id] : []),
    ]);
    const baseSeed = Date.now();
    const queue: MistakeEntry[] = lessonMistakes.map((missed, idx) => {
      const sibling = findSiblingItem(missed, pack.items, { exam, excludeIds: usedIds });
      const seed = baseSeed + (idx + 1) * 131;
      if (sibling) {
        usedIds.add(sibling.item.id);
        return {
          baseItem: missed,
          presentedItem: createItemVariant(sibling.item, seed),
          mode: "sibling",
          reason: sibling.reason,
          seed,
        };
      }
      return {
        baseItem: missed,
        presentedItem: createItemVariant(missed, seed),
        mode: "shuffled",
        reason: "Shuffled retry",
        seed,
      };
    });

    setMistakeQueue(queue);
    setMistakeTotal(queue.length);
    setMistakeCleared(0);
    setStage("mistakes");
  };

  const advanceFromWalkthrough = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    activeTimer.reset();
    if (recallItems.length > 0) {
      setRecallIndex(0);
      setStage("recall");
    } else if (appliedItem) {
      setStage("applied");
    } else {
      finishLesson();
    }
  };

  const advanceFromRecall = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastGradeCorrect(false);
    setLastAttempt(null);
    activeTimer.reset();
    if (recallIndex + 1 < recallItems.length) {
      setRecallIndex(recallIndex + 1);
    } else if (appliedItem) {
      setStage("applied");
    } else {
      enterMistakesOrFinish();
    }
  };

  const advanceFromMistake = () => {
    userNavigatedRef.current = true;
    clearRephraseState();
    setGradedCurrent(false);
    setLastAttempt(null);
    activeTimer.reset();
    const current = mistakeQueue[0];
    if (!current) {
      finishLesson();
      return;
    }
    const rest = mistakeQueue.slice(1);
    if (lastGradeCorrect) {
      setMistakeCleared((c) => c + 1);
      setMistakeQueue(rest);
      if (rest.length === 0) {
        finishLesson();
      }
    } else {
      const nextSeed = current.seed + 197;
      const rotated: MistakeEntry = {
        ...current,
        presentedItem: createItemVariant(current.presentedItem, nextSeed),
        seed: nextSeed,
        reason:
          current.mode === "sibling"
            ? current.reason.endsWith(", shuffled")
              ? current.reason
              : `${current.reason}, shuffled`
            : "Shuffled retry",
      };
      setMistakeQueue([...rest, rotated]);
    }
    setLastGradeCorrect(false);
  };

  const handleRephrase = (baseItem: Item, sourceItem: Item) => {
    void rephrase.request(
      baseItem,
      () => {
        setGradedCurrent(false);
        setLastAttempt(null);
        activeTimer.reset();
      },
      baseItem.id,
      sourceItem,
    );
  };

  const buildRetryActions = (target: Item): RetryActions | undefined => {
    if (!rephrase.canRephrase(target)) return undefined;
    const currentPresented = rephrase.rewriteFor(target.id) ?? target;
    const rephrasedBrand = rephrase.rewriteBrandFor(target.id);
    return {
      onRephrase: () => handleRephrase(target, currentPresented),
      rephrasing: rephrase.isPending(target.id),
      rephraseError: rephrase.errorFor(target.id),
      onCancelRephrase: rephrase.cancel,
      rephraseModelLabel: rephrase.modelLabel ?? undefined,
      rephraseModelId: rephrase.modelId ?? undefined,
      rephraseProviderLabel: rephrase.providerLabel ?? undefined,
      rephraseProviderKind: rephrase.providerKindLabel ?? undefined,
      rephraseModelIcon: rephrase.modelBrand ? (
        <BrandGlyph brand={rephrase.modelBrand} size={rephrase.modelBrand === "acp" ? 22 : 18} />
      ) : undefined,
      rephrasedModelIcon: rephrasedBrand ? (
        <BrandGlyph brand={rephrasedBrand} size={rephrasedBrand === "acp" ? 15 : 13} />
      ) : undefined,
    };
  };

  const avgScore =
    sessionScores.length > 0
      ? Math.round((sessionScores.reduce((a, b) => a + b, 0) / sessionScores.length) * 100)
      : null;

  const currentIndex = objective ? exam.objectives.findIndex((o) => o.id === objective.id) : -1;
  const prevObjective = currentIndex > 0 ? exam.objectives[currentIndex - 1]! : null;
  const nextSequentialObjective =
    currentIndex >= 0 && currentIndex + 1 < exam.objectives.length ? exam.objectives[currentIndex + 1]! : null;

  const nextObjective = useMemo(() => {
    if (!objective || exam.objectives.length === 0) return undefined;
    const idx = exam.objectives.findIndex((o) => o.id === objective.id);
    return exam.objectives[(idx + 1) % exam.objectives.length];
  }, [exam.objectives, objective]);

  const nextObjectiveWithItems = useMemo(() => {
    if (!objective || exam.objectives.length <= 1) return null;
    const startIdx = exam.objectives.findIndex((o) => o.id === objective.id);
    for (let offset = 1; offset < exam.objectives.length; offset++) {
      const candidate = exam.objectives[(startIdx + offset) % exam.objectives.length]!;
      if ((itemCountsByObj.get(candidate.id) ?? 0) > 0) return candidate;
    }
    return null;
  }, [exam.objectives, objective, itemCountsByObj]);

  const showMistakesStep = lessonMistakes.length > 0 || stage === "mistakes" || mistakeTotal > 0;
  const walkthroughDone = stage !== "walkthrough";
  const recallDone = stage === "applied" || stage === "mistakes" || stage === "done";
  const appliedDone = stage === "mistakes" || stage === "done";
  const mistakesDone = stage === "done" && mistakeTotal > 0;

  const baseSteps = 1 + recallItems.length + (appliedItem ? 1 : 0);
  const totalSteps = baseSteps + (stage === "mistakes" || mistakeTotal > 0 ? mistakeTotal : lessonMistakes.length);
  const walkthroughFraction =
    takeaways.length > 0 ? checkedTakeaways.length / takeaways.length : 0;
  const completedSteps =
    stage === "done"
      ? totalSteps
      : stage === "walkthrough"
        ? walkthroughFraction
        : stage === "recall"
          ? 1 + recallIndex + (gradedCurrent ? 1 : 0)
          : stage === "applied"
            ? 1 + recallItems.length + (gradedCurrent ? 1 : 0)
            : baseSteps + mistakeCleared + (gradedCurrent && lastGradeCorrect ? 1 : 0);
  const progressPct = totalSteps > 0 ? Math.min(100, Math.round((completedSteps / totalSteps) * 100)) : 100;

  const startedCount = exam.objectives.filter((o) => (masteryByObj.get(o.id)?.attempts ?? 0) > 0).length;
  const stepClass = (active: boolean, done: boolean) => (active ? "step-active" : done ? "step-done" : "");

  if (!objective) {
    return (
      <div className="stack-page">
        <header className="screen-head">
          <div>
            <h1 className="screen-title">Learn</h1>
            <p className="screen-sub">No objectives are defined for {exam.code} yet.</p>
          </div>
        </header>
        <section className="sheet">
          <p className="k-muted-text">This exam does not have any objectives configured for guided lessons.</p>
        </section>
      </div>
    );
  }

  const objMastery = masteryByObj.get(objective.id);
  const objPct = objMastery && objMastery.attempts > 0 ? Math.round(objMastery.score * 100) : null;
  const ringValue = objPct !== null ? objPct / 100 : walkthroughFraction;
  const ringTone = objPct === null ? "cobalt" : objPct >= 75 ? "emerald" : objPct >= 55 ? "amber" : "rose";
  const ringAriaLabel =
    objPct !== null
      ? `Objective mastery ${objPct} percent`
      : `Lesson review ${Math.round(walkthroughFraction * 100)} percent`;

  const closeSyllabus = () => {
    setSyllabusOpen(false);
    syllabusTriggerRef.current?.focus();
  };

  const syllabusDrawerPortal =
    syllabusOpen && typeof document !== "undefined"
      ? createPortal(
          <div className="learn-drawer-layer">
            <div
              className="learn-drawer-backdrop"
              aria-hidden="true"
              onClick={closeSyllabus}
            />
            <aside
              ref={drawerRef}
              id={syllabusDrawerId}
              className="learn-syllabus-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Course syllabus"
            >
              <div className="learn-drawer-head">
                <div>
                  <h2 className="learn-drawer-title">Syllabus</h2>
                  <p className="learn-drawer-sub tabular">
                    {startedCount} of {exam.objectives.length} objectives started
                  </p>
                </div>
                <button
                  ref={drawerCloseRef}
                  type="button"
                  className="learn-drawer-close"
                  aria-label="Close syllabus"
                  onClick={closeSyllabus}
                >
                  <CloseIcon size={15} />
                </button>
              </div>
              <div className="learn-drawer-body" ref={drawerBodyRef}>
                {exam.blueprint.domains.map((d) => {
                  const domainHeadId = `${drawerDomainIdPrefix}-domain-${d.id}`;
                  const weight = Math.round(d.weight * 100);
                  return (
                    <div key={d.id} className="learn-drawer-group">
                      <div id={domainHeadId} className="learn-drawer-domain">
                        <span>
                          <span className="tabular">{d.id}.0</span> {d.title}
                        </span>
                        <span className="learn-drawer-weight tabular">{weight}%</span>
                      </div>
                      <ul className="learn-drawer-list" aria-labelledby={domainHeadId}>
                        {exam.objectives
                          .filter((o) => o.domainId === d.id)
                          .map((o) => {
                            const m = masteryByObj.get(o.id);
                            const pct = m && m.attempts > 0 ? Math.round(m.score * 100) : null;
                            const current = o.id === objective.id;
                            return (
                              <li key={o.id}>
                                <button
                                  type="button"
                                  className={`learn-drawer-item ${current ? "is-current" : ""}`}
                                  aria-current={current ? "true" : undefined}
                                  onClick={() => selectObjective(o.id)}
                                >
                                  <span className="learn-drawer-id tabular">{o.id}</span>
                                  <span className="learn-drawer-item-title">
                                    {o.title}
                                    {savedObjectives.has(o.id) && <span className="learn-saved-label">Saved video</span>}
                                  </span>
                                  <span className={`learn-drawer-pct tabular ${pct === null ? "is-new" : meterTone(pct)}`}>
                                    <span className="learn-drawer-meter" aria-hidden="true">
                                      <span style={{ width: `${pct ?? 0}%` }} />
                                    </span>
                                    <span aria-hidden="true">{pct === null ? "New" : `${pct}%`}</span>
                                    <span className="sr-only">
                                      {pct === null ? ", not started" : `, ${pct}% mastery`}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                      </ul>
                    </div>
                  );
                })}
              </div>
            </aside>
          </div>,
          document.body,
        )
      : null;

  return (
    <div className="stack-page learn-page">
      <div className="learn-stage">
        {/* Top Study Context & Underline Stage Bar */}
        <div className="learn-study-bar">
          <div className="learn-syllabus-controls">
            <button
              ref={syllabusTriggerRef}
              type="button"
              className="learn-syllabus-trigger"
              aria-expanded={syllabusOpen}
              aria-controls={syllabusDrawerId}
              onClick={() => setSyllabusOpen(true)}
            >
              <BookOpenIcon size={14} />
              <span>Syllabus</span>
              <span className="learn-syllabus-count tabular">
                {startedCount} of {exam.objectives.length} started
              </span>
              <ChevronDownIcon size={13} />
            </button>

            {exam.objectives.length > 1 && (
              <div className="learn-step-group" role="group" aria-label="Adjacent objectives">
                <button
                  type="button"
                  className="learn-step-nav-btn tabular"
                  disabled={!prevObjective}
                  aria-label={
                    prevObjective
                      ? `Previous objective: ${prevObjective.id} ${prevObjective.title}`
                      : "No previous objective"
                  }
                  onClick={() => prevObjective && selectObjective(prevObjective.id)}
                >
                  <ChevronLeftIcon size={13} />
                  <span>{prevObjective ? prevObjective.id : "Start"}</span>
                </button>
                <button
                  type="button"
                  className="learn-step-nav-btn tabular"
                  disabled={!nextSequentialObjective}
                  aria-label={
                    nextSequentialObjective
                      ? `Next objective: ${nextSequentialObjective.id} ${nextSequentialObjective.title}`
                      : "No next objective"
                  }
                  onClick={() => nextSequentialObjective && selectObjective(nextSequentialObjective.id)}
                >
                  <span>{nextSequentialObjective ? nextSequentialObjective.id : "End"}</span>
                  <ChevronRightIcon size={13} />
                </button>
              </div>
            )}
          </div>

          <div className="learn-bar-right">
            <StreakPill streak={lessonStreak} />
            <ol className="learn-stage-tabs" aria-label="Lesson steps">
              <li className={stepClass(stage === "walkthrough", walkthroughDone)}>
                <button
                  type="button"
                  className="learn-stage-tab"
                  aria-current={stage === "walkthrough" ? "step" : undefined}
                  onClick={() => jumpToStage("walkthrough")}
                >
                  {walkthroughDone ? (
                    <CheckCircleIcon size={15} className="learn-step-check" />
                  ) : (
                    <span className="learn-step-dot">1</span>
                  )}
                  <span>
                    Read{walkthroughDone && <span className="sr-only"> (completed)</span>}
                  </span>
                </button>
              </li>

              <li className={stepClass(stage === "recall", recallDone)}>
                <button
                  type="button"
                  className="learn-stage-tab"
                  disabled={recallItems.length === 0}
                  aria-current={stage === "recall" ? "step" : undefined}
                  onClick={() => jumpToStage("recall")}
                >
                  {recallDone ? (
                    <CheckCircleIcon size={15} className="learn-step-check" />
                  ) : (
                    <span className="learn-step-dot">2</span>
                  )}
                  <span className="tabular">
                    Recall{recallItems.length > 0 ? ` (${recallItems.length})` : ""}
                    {recallDone && <span className="sr-only"> (completed)</span>}
                  </span>
                </button>
              </li>

              <li className={stepClass(stage === "applied", appliedDone)}>
                <button
                  type="button"
                  className="learn-stage-tab"
                  disabled={!appliedItem}
                  aria-current={stage === "applied" ? "step" : undefined}
                  onClick={() => jumpToStage("applied")}
                >
                  {appliedDone ? (
                    <CheckCircleIcon size={15} className="learn-step-check" />
                  ) : (
                    <span className="learn-step-dot">3</span>
                  )}
                  <span>
                    Apply{appliedDone && <span className="sr-only"> (completed)</span>}
                  </span>
                </button>
              </li>

              {showMistakesStep && (
                <li
                  className={`${stepClass(stage === "mistakes", mistakesDone)} step-mistakes`}
                  aria-current={stage === "mistakes" ? "step" : undefined}
                >
                  <span className="learn-stage-tab is-static">
                    {mistakesDone ? (
                      <CheckCircleIcon size={15} className="learn-step-check" />
                    ) : (
                      <span className="learn-step-dot">4</span>
                    )}
                    <span className="tabular">
                      Fix mistakes ({stage === "mistakes" ? mistakeQueue.length : lessonMistakes.length})
                      {mistakesDone && <span className="sr-only"> (completed)</span>}
                    </span>
                  </span>
                </li>
              )}
            </ol>
          </div>
        </div>

        {/* Stage 1: Single-Surface Editorial Walkthrough Sheet */}
        {stage === "walkthrough" && (
          <section key={`walk-${objective.id}`} className="learn-sheet sheet-enter">
            <div
              className="learn-sheet-progress"
              role="progressbar"
              aria-label="Lesson progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
            >
              <span style={{ width: `${progressPct}%` }} />
            </div>

            <div className="learn-sheet-body">
              <div className="learn-lesson-head">
                <div className="learn-meta-row">
                  <div className="learn-domain-line">
                    {domain && (
                      <>
                        <span>
                          <span className="tabular">{domain.id}.0</span> {domain.title}
                        </span>
                        <span className="learn-weight-chip tabular">
                          {Math.round(domain.weight * 100)}% of exam
                        </span>
                      </>
                    )}
                  </div>
                  <div className="learn-status-meta">
                    <span className={`learn-status-pill tabular ${objPct === null ? "is-new" : meterTone(objPct)}`}>
                      {objPct === null ? "Not started" : `${objPct}% mastery`}
                    </span>
                    {readMinutes > 0 && <span className="tabular">{readMinutes} min read</span>}
                    <span className="tabular">
                      {objItemCount} pack {objItemCount === 1 ? "item" : "items"}
                    </span>
                  </div>
                </div>

                <div className="learn-title-row">
                  <div className="learn-title-group">
                    <MasteryRing
                      value={ringValue}
                      size={40}
                      stroke={3.5}
                      tone={ringTone}
                      ariaLabel={ringAriaLabel}
                    />
                    <h1 ref={lessonHeadingRef} tabIndex={-1} className="learn-lesson-title">
                      <span className="learn-obj-code tabular">{objective.id}</span>{" "}
                      {objective.title}
                    </h1>
                  </div>

                  {(recallItems.length > 0 || appliedItem) && (
                    <button type="button" className="learn-skip-btn" onClick={advanceFromWalkthrough}>
                      <span>{recallItems.length > 0 ? "Skip to Recall" : "Skip to Apply"}</span>
                      <ChevronRightIcon size={13} />
                    </button>
                  )}
                </div>
              </div>

              {!!objective.resources?.length && (
                <LessonVideos
                  key={JSON.stringify([pack.id, pack.version, exam.code, objective.id])}
                  repo={repo}
                  packId={pack.id}
                  examCode={exam.code}
                  objectiveId={objective.id}
                  videos={objective.resources}
                  onSettings={onOpenSettings}
                  covered={covered || syllabusOpen}
                />
              )}

              {objective.lesson && (
                <div className="learn-section learn-lesson">
                  <div className="learn-section-head">
                    <h2 className="learn-section-title">Lesson</h2>
                  </div>
                  <Markdown content={objective.lesson} baseHeadingLevel={3} />
                </div>
              )}

              <div className="learn-section">
                <div className="learn-section-head">
                  <h2 className="learn-section-title">Key takeaways</h2>
                  {takeaways.length > 0 && (
                    <span className="learn-section-note tabular">
                      {checkedTakeaways.length} of {takeaways.length} reviewed
                    </span>
                  )}
                </div>

                {takeaways.length > 0 ? (
                  <ul className="learn-takeaway-list">
                    {takeaways.map((t, idx) => {
                      const checked = checkedTakeaways.includes(idx);
                      return (
                        <li key={idx}>
                          <button
                            type="button"
                            className={`learn-takeaway-row ${checked ? "is-checked" : ""}`}
                            aria-pressed={checked}
                            onClick={() => toggleTakeaway(idx)}
                          >
                            <span className="learn-takeaway-check" aria-hidden="true">
                              {checked ? <CheckIcon size={12} /> : <span className="tabular">{idx + 1}</span>}
                            </span>
                            <span className="learn-takeaway-content">
                              {t.title && <span className="learn-takeaway-title">{t.title}</span>}
                              <span className={`learn-takeaway-body ${t.title ? "" : "is-standalone"}`}>
                                {t.body}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="k-muted-text">No study items are mapped to this objective yet.</p>
                )}
              </div>

              <AcronymChipsBar
                pack={pack}
                examCode={exam.code}
                explicitAcronyms={acronymsForObjective(exam, objective.id)}
                heading="Acronyms in this objective"
                onOpenAcronym={onOpenAcronym}
              />

              {concepts.length > 0 && (
                <div className="learn-glossary">
                  <span className="learn-glossary-label">Key terms</span>
                  {(showAllConcepts ? concepts : concepts.slice(0, CONCEPT_PREVIEW)).map((c) => (
                    <span key={c} className="learn-term-chip">
                      {formatConceptLabel(c)}
                    </span>
                  ))}
                  {concepts.length > CONCEPT_PREVIEW && (
                    <button
                      type="button"
                      className="learn-term-more tabular"
                      aria-expanded={showAllConcepts}
                      onClick={() => setShowAllConcepts((v) => !v)}
                    >
                      {showAllConcepts ? "Show fewer" : `${concepts.length - CONCEPT_PREVIEW} more terms`}
                    </button>
                  )}
                </div>
              )}

              {readingsOpen && readings.length > 0 && (
                <div className="learn-readings-panel">
                  <p className="learn-readings-title">Course reading references</p>
                  <ul className="learn-readings-list">
                    {readings.map((reading) => (
                      <li key={reading}>{reading}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="learn-sheet-footer">
              <div className="learn-footer-secondary">
                {readings.length > 0 && (
                  <button
                    type="button"
                    className="learn-quiet-btn"
                    aria-expanded={readingsOpen}
                    onClick={() => setReadingsOpen((v) => !v)}
                  >
                    <FileTextIcon size={14} />
                    <span className="tabular">Course reading ({readings.length})</span>
                  </button>
                )}
              </div>

              <div className="learn-footer-primary">
                {recallItems.length === 0 && !appliedItem ? (
                  <div className="learn-empty-inline">
                    <span className="k-muted-text">No questions available for this objective yet.</span>
                    {nextObjectiveWithItems && (
                      <Button
                        variant="primary"
                        icon={<ChevronRightIcon size={14} />}
                        onClick={() => selectObjective(nextObjectiveWithItems.id)}
                      >
                        Skip to next objective ({nextObjectiveWithItems.id})
                      </Button>
                    )}
                  </div>
                ) : (
                  <Button variant="primary" icon={<PlayIcon size={14} />} onClick={advanceFromWalkthrough}>
                    {recallItems.length > 0
                      ? `Check what you recall (${recallItems.length} ${recallItems.length === 1 ? "item" : "items"})`
                      : "Try the applied question"}
                  </Button>
                )}
              </div>
            </div>
          </section>
        )}

        {/* Active Quiz Progress Rail (for Recall, Applied, Mistakes) */}
        {(stage === "recall" || stage === "applied" || stage === "mistakes") && (
          <div
            className="review-progress-track learn-progress-track"
            role="progressbar"
            aria-label="Lesson progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
          >
            <span style={{ width: `${progressPct}%` }} />
          </div>
        )}

        {/* Stage 2: Recall */}
        {stage === "recall" && recallItems[recallIndex] && (
          <section className="stage-active">
            <h1 ref={lessonHeadingRef} tabIndex={-1} className="learn-stage-heading">
              <span className="learn-obj-code tabular">{objective.id}</span>{" "}
              {objective.title}
            </h1>
            <div className="stage-meta-bar">
              <span className="tabular">
                Recall {recallIndex + 1} of {recallItems.length},{" "}
                <strong>{TYPE_LABEL[recallItems[recallIndex]!.type]}</strong>
              </span>
              <div className="stage-meta-actions">
                <Button variant="quiet" size="sm" onClick={() => jumpToStage("walkthrough")}>
                  Back to notes
                </Button>
              </div>
            </div>
            <ItemView
              key={`learn-recall-${recallItems[recallIndex]!.id}-${rephrasedOverride?.id ?? "base"}`}
              item={rephrasedOverride ?? recallItems[recallIndex]!}
              streak={lessonStreak}
              retryActions={buildRetryActions(recallItems[recallIndex]!)}
              onGraded={(g, r, assist) => void recordItemGrade(recallItems[recallIndex]!, g, r, assist)}
              hotkeys={singleKeyShortcuts}
              onNext={advanceFromRecall}
              nextLabel={
                recallIndex + 1 < recallItems.length
                  ? "Next recall item"
                  : appliedItem
                    ? "Move to applied check"
                    : lessonMistakes.length > 0
                      ? "Fix mistakes"
                      : "Finish lesson"
              }
            />
          </section>
        )}

        {/* Stage 3: Applied */}
        {stage === "applied" && appliedItem && (
          <section className="stage-active">
            <h1 ref={lessonHeadingRef} tabIndex={-1} className="learn-stage-heading">
              <span className="learn-obj-code tabular">{objective.id}</span>{" "}
              {objective.title}
            </h1>
            <div className="stage-meta-bar">
              <span>
                Applied question, <strong>{TYPE_LABEL[appliedItem.type]}</strong>
              </span>
              <div className="stage-meta-actions">
                <Button variant="quiet" size="sm" onClick={() => jumpToStage("walkthrough")}>
                  Back to notes
                </Button>
              </div>
            </div>
            <ItemView
              key={`learn-applied-${appliedItem.id}-${rephrasedOverride?.id ?? "base"}`}
              item={rephrasedOverride ?? appliedItem}
              streak={lessonStreak}
              retryActions={buildRetryActions(appliedItem)}
              onGraded={(g, r, assist) => void recordItemGrade(appliedItem, g, r, assist)}
              hotkeys={singleKeyShortcuts}
              onNext={enterMistakesOrFinish}
              nextLabel={
                lessonMistakes.length > 0
                  ? `Fix ${lessonMistakes.length} mistake${lessonMistakes.length === 1 ? "" : "s"}`
                  : "Finish lesson"
              }
            />
          </section>
        )}

        {/* Stage 4: Fix Mistakes */}
        {stage === "mistakes" && mistakeQueue[0] && (
          <section className="stage-active">
            <h1 ref={lessonHeadingRef} tabIndex={-1} className="learn-stage-heading">
              <span className="learn-obj-code tabular">{objective.id}</span>{" "}
              {objective.title}
            </h1>
            <div className="stage-meta-bar stage-meta-mistakes">
              <span className="tabular">
                <strong>Fix mistakes</strong>, {mistakeQueue.length} remaining
              </span>
              <div className="stage-meta-actions">
                <StatusBadge
                  status={mistakeQueue[0].mode === "sibling" ? "info" : "learning"}
                  label={mistakeQueue[0].reason}
                />
                {!gradedCurrent && (
                  <Button variant="quiet" size="sm" onClick={finishLesson}>
                    Skip to summary
                  </Button>
                )}
              </div>
            </div>
            <ItemView
              key={`learn-mistake-${mistakeQueue[0].presentedItem.id}-${mistakeQueue[0].seed}-${rephrasedOverride?.id ?? "base"}`}
              item={rephrasedOverride ?? mistakeQueue[0].presentedItem}
              streak={lessonStreak}
              retryActions={buildRetryActions(mistakeQueue[0].presentedItem)}
              onGraded={(g, r, assist) =>
                void recordItemGrade(
                  mistakeQueue[0]!.mode === "sibling" ? mistakeQueue[0]!.presentedItem : mistakeQueue[0]!.baseItem,
                  g,
                  r,
                  assist,
                )
              }
              hotkeys={singleKeyShortcuts}
              onNext={advanceFromMistake}
              nextLabel={
                lastGradeCorrect ? (mistakeQueue.length === 1 ? "Finish lesson" : "Next mistake") : "Re-queue & continue"
              }
            />
          </section>
        )}

        {stepItem &&
          !rephrase.isPending(stepItem.id) &&
          lastAttempt?.itemId === (rephrasedOverride ?? stepItem).id && (
            <AcronymChipsBar
              pack={pack}
              examCode={exam.code}
              item={rephrasedOverride ?? stepItem}
              onOpenAcronym={onOpenAcronym}
            />
          )}

        {stepItem && onOpenSettings && !rephrase.isPending(stepItem.id) && (
          <TutorActionBar
            item={rephrasedOverride ?? stepItem}
            aiConfig={aiConfig}
            lastGrade={lastAttempt?.itemId === (rephrasedOverride ?? stepItem).id ? lastAttempt.grade : null}
            lastResponse={lastAttempt?.itemId === (rephrasedOverride ?? stepItem).id ? lastAttempt.response : null}
            diagnosticContext={formatTutorDiagnosticContext(learnerProfile, stepItem, exam)}
            surfaceLabel="Learn"
            onOpenSettings={onOpenSettings}
          />
        )}
        {stepItem && !rephrase.isPending(stepItem.id) && (
          <ReportItemBar repo={repo} packId={pack.id} itemId={stepItem.id} />
        )}

        {/* Stage 5: Completion Summary */}
        {stage === "done" && (
          <section key={`done-${objective.id}-${completionRun}`} className="sheet sheet-celebrate">
            <CelebrationBurst
              active
              triggerKey={`${objective.id}-${completionRun}`}
              tone={avgScore !== null && avgScore >= 75 ? "emerald" : "cobalt"}
              count={30}
              spread={1.15}
            />
            <div className="celebrate-head">
              <MasteryRing
                value={(avgScore ?? 100) / 100}
                size={56}
                stroke={5}
                tone={avgScore === null || avgScore >= 75 ? "emerald" : avgScore >= 50 ? "amber" : "cobalt"}
                ariaLabel={`Lesson score ${avgScore ?? 100} percent`}
              />
              <div>
                <span className="learn-complete-badge">
                  <SparkleIcon size={13} />
                  <span>Lesson complete</span>
                </span>
                <h1 ref={lessonHeadingRef} tabIndex={-1} className="learn-lesson-title">
                  <span className="learn-obj-code tabular">{objective.id}</span>{" "}
                  {objective.title}
                </h1>
              </div>
            </div>
            <p className="k-muted-text learn-done-summary">
              <span className="tabular">{sessionScores.length}</span> check{sessionScores.length === 1 ? "" : "s"} answered
              {avgScore !== null ? (
                <>
                  ,{" "}
                  <strong className="tabular">
                    <ScoreCountUp value={avgScore} suffix="%" />
                  </strong>{" "}
                  average
                </>
              ) : (
                ""
              )}
              . Missed items are queued for Review.
            </p>
            <div className="form-actions">
              <Button variant="secondary" icon={<RefreshIcon size={14} />} onClick={() => selectObjective(objective.id)}>
                Repeat lesson
              </Button>
              {nextObjective && (
                <Button
                  variant="primary"
                  icon={<ChevronRightIcon size={14} />}
                  onClick={() => selectObjective(nextObjective.id)}
                >
                  Next: {nextObjective.id} {nextObjective.title}
                </Button>
              )}
            </div>
          </section>
        )}
      </div>

      {syllabusDrawerPortal}
    </div>
  );
}

function meterTone(pct: number): string {
  return pct >= 75 ? "is-good" : pct >= 55 ? "is-mid" : "is-low";
}
