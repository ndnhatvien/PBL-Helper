import type {
  ExamBatch,
  GroupMember,
  Lecturer,
  PblGroup,
  ScoreConfig,
} from "../types";

export interface AppData {
  version: 1;
  batches: ExamBatch[];
  activeBatchId: string | null;
  currentRole: "coordinator" | "advisor";
  currentLecturerId: string | null;
  sourceWorkbooks: import("../types").SourceWorkbook[];
  students: import("../types").Student[];
  groups: PblGroup[];
  members: GroupMember[];
  lecturers: Lecturer[];
  scores: import("../types").Score[];
  reviews: import("../types").ScoreReview[];
  changeLogs: import("../types").ScoreChangeLog[];
  importRuns: import("../types").ImportRun[];
  conflicts: import("../types").ScoreConflict[];
}

export const STORAGE_KEY = "pbl-grading-review-v1";

export function createEmptyData(): AppData {
  return {
    version: 1,
    batches: [],
    activeBatchId: null,
    currentRole: "coordinator",
    currentLecturerId: null,
    sourceWorkbooks: [],
    students: [],
    groups: [],
    members: [],
    lecturers: [],
    scores: [],
    reviews: [],
    changeLogs: [],
    importRuns: [],
    conflicts: [],
  };
}

const ARRAY_KEYS = [
  "batches",
  "sourceWorkbooks",
  "students",
  "groups",
  "members",
  "lecturers",
  "scores",
  "reviews",
  "changeLogs",
  "importRuns",
  "conflicts",
] as const;

export function loadData(storage: Pick<Storage, "getItem">): AppData {
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyData();
    return normalizeAppData(JSON.parse(raw) as Partial<AppData>);
  } catch {
    return createEmptyData();
  }
}

export function normalizeAppData(parsed: Partial<AppData> | null | undefined): AppData {
  const base = createEmptyData();
  if (!parsed || typeof parsed !== "object") return base;
  const merged: AppData = {
    ...base,
    ...parsed,
    version: 1,
  };
  for (const key of ARRAY_KEYS) {
    if (!Array.isArray(merged[key])) {
      (merged as unknown as Record<string, unknown[]>)[key] = [];
    }
  }
  return merged;
}

/**
 * Gộp dữ liệu mới (từ Supabase Cloud hoặc từ file backup JSON) vào dữ liệu máy hiện tại
 * theo từng đợt thi (batchId), giữ nguyên các đợt thi cục bộ chưa có trong bản nhập/cloud.
 */
export function mergeAppDataByBatch(
  current: AppData,
  incomingPartial: Partial<AppData>,
  options: { selectIncomingBatch?: boolean } = {},
): AppData {
  const incoming = normalizeAppData(incomingPartial);
  if (incoming.batches.length === 0) {
    return current;
  }

  const incomingBatchIds = new Set(incoming.batches.map((b) => b.id));
  const preservedLocalBatches = current.batches.filter(
    (b) => !incomingBatchIds.has(b.id),
  );
  const preservedBatchIds = new Set(preservedLocalBatches.map((b) => b.id));

  const preservedGroups = current.groups.filter((g) =>
    preservedBatchIds.has(g.batchId),
  );
  const preservedGroupIds = new Set(preservedGroups.map((g) => g.id));

  const incomingGroupIds = new Set(
    incoming.groups
      .filter((g) => incomingBatchIds.has(g.batchId))
      .map((g) => g.id),
  );

  const mergedBatches = [...incoming.batches, ...preservedLocalBatches];
  const nextActiveBatchId = options.selectIncomingBatch
    ? incoming.activeBatchId && incomingBatchIds.has(incoming.activeBatchId)
      ? incoming.activeBatchId
      : incoming.batches[0].id
    : current.activeBatchId && mergedBatches.some((b) => b.id === current.activeBatchId)
      ? current.activeBatchId
      : mergedBatches[0]?.id ?? null;

  return {
    ...current,
    version: 1,
    batches: mergedBatches,
    activeBatchId: nextActiveBatchId,
    sourceWorkbooks: [
      ...incoming.sourceWorkbooks.filter((w) => incomingBatchIds.has(w.batchId)),
      ...current.sourceWorkbooks.filter((w) => preservedBatchIds.has(w.batchId)),
    ],
    students: [
      ...incoming.students.filter((s) => incomingBatchIds.has(s.batchId)),
      ...current.students.filter((s) => preservedBatchIds.has(s.batchId)),
    ],
    groups: [
      ...incoming.groups.filter((g) => incomingBatchIds.has(g.batchId)),
      ...preservedGroups,
    ],
    members: [
      ...incoming.members.filter((m) => incomingGroupIds.has(m.groupId)),
      ...current.members.filter((m) => preservedGroupIds.has(m.groupId)),
    ],
    lecturers: [
      ...incoming.lecturers.filter((l) => incomingBatchIds.has(l.batchId)),
      ...current.lecturers.filter((l) => preservedBatchIds.has(l.batchId)),
    ],
    scores: [
      ...incoming.scores.filter((s) => incomingBatchIds.has(s.batchId)),
      ...current.scores.filter((s) => preservedBatchIds.has(s.batchId)),
    ],
    reviews: [
      ...incoming.reviews.filter((r) => incomingBatchIds.has(r.batchId)),
      ...current.reviews.filter((r) => preservedBatchIds.has(r.batchId)),
    ],
    changeLogs: [
      ...incoming.changeLogs.filter((c) => incomingBatchIds.has(c.batchId)),
      ...current.changeLogs.filter((c) => preservedBatchIds.has(c.batchId)),
    ],
    importRuns: [
      ...incoming.importRuns.filter((r) => incomingBatchIds.has(r.batchId)),
      ...current.importRuns.filter((r) => preservedBatchIds.has(r.batchId)),
    ],
    conflicts: [
      ...incoming.conflicts.filter((c) => incomingBatchIds.has(c.batchId)),
      ...current.conflicts.filter((c) => preservedBatchIds.has(c.batchId)),
    ],
  };
}

export function extractSingleBatchAppData(data: AppData, batchId: string): AppData | null {
  const batch = data.batches.find((b) => b.id === batchId);
  if (!batch) return null;
  const batchGroups = data.groups.filter((g) => g.batchId === batchId);
  const groupIds = new Set(batchGroups.map((g) => g.id));
  return {
    version: 1,
    batches: [batch],
    activeBatchId: batch.id,
    currentRole: "coordinator",
    currentLecturerId: null,
    sourceWorkbooks: data.sourceWorkbooks.filter((w) => w.batchId === batchId),
    students: data.students.filter((s) => s.batchId === batchId),
    groups: batchGroups,
    members: data.members.filter((m) => groupIds.has(m.groupId)),
    lecturers: data.lecturers.filter((l) => l.batchId === batchId),
    scores: data.scores.filter((s) => s.batchId === batchId),
    reviews: data.reviews.filter((r) => r.batchId === batchId),
    changeLogs: data.changeLogs.filter((c) => c.batchId === batchId),
    importRuns: data.importRuns.filter((r) => r.batchId === batchId),
    conflicts: data.conflicts.filter((c) => c.batchId === batchId),
  };
}

export function parseBackupJson(rawText: string): {
  data: AppData | null;
  error?: string;
} {
  try {
    const parsed = JSON.parse(rawText) as Partial<AppData>;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.batches)) {
      return {
        data: null,
        error: "File JSON không đúng định dạng sao lưu của PBL Grading & Review.",
      };
    }
    const normalized = normalizeAppData(parsed);
    if (normalized.batches.length === 0) {
      return {
        data: null,
        error: "File sao lưu không chứa đợt thi nào.",
      };
    }
    return { data: normalized };
  } catch (err) {
    return {
      data: null,
      error: `Không đọc được file JSON: ${err instanceof Error ? err.message : "lỗi cú pháp"}`,
    };
  }
}

export function saveData(storage: Pick<Storage, "setItem">, data: AppData): boolean {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export interface CreateBatchInput {
  name: string;
  term: string;
  examDate: string;
  note: string;
  scoreConfig: ScoreConfig;
}

export function buildBatch(input: CreateBatchInput, isDemo = false): ExamBatch {
  const now = new Date().toISOString();
  return {
    id: `batch_${crypto.randomUUID()}`,
    name: input.name.trim(),
    term: input.term.trim(),
    examDate: input.examDate,
    note: input.note.trim(),
    scoreConfig: { ...input.scoreConfig },
    status: "active",
    isDemo,
    createdAt: now,
    updatedAt: now,
  };
}
