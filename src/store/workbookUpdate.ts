import type {
  Lecturer,
  ParsedStudentRow,
  PendingWorkbook,
  SourceWorkbook,
  Student,
} from "../types";
import type { AppData } from "./store";
import { autoCreateGroupsFromSource, type ActionResult } from "./actions";
import { splitLecturerNames } from "../excel/importWorkbook";
import { createId, nowIso } from "../utils/id";
import { normalizeRawGroupCode } from "../utils/text";

/**
 * Cập nhật một file nguồn đã nhập bằng phiên bản Excel mới (Bước 2).
 *
 * Sinh viên được đối chiếu theo MSSV:
 * - MSSV có ở cả hai bản: giữ nguyên id (nên giữ nhóm, phân công chấm, điểm, rà soát),
 *   chỉ cập nhật thông tin (họ tên, lớp, mã nhóm nguồn, dòng trong file...).
 * - MSSV chỉ có trong file mới: thêm sinh viên mới.
 * - MSSV không còn trong file mới: xóa sinh viên cùng thành viên nhóm, điểm, rà soát.
 */

export type StudentChangeField =
  | "name"
  | "className"
  | "courseCode"
  | "courseName"
  | "groupCode"
  | "advisorName";

export const STUDENT_FIELD_LABELS: Record<StudentChangeField, string> = {
  name: "Họ tên",
  className: "Lớp",
  courseCode: "Mã HP",
  courseName: "Tên HP",
  groupCode: "Nhóm",
  advisorName: "GVHD",
};

export interface StudentChange {
  student: Student;
  row: ParsedStudentRow;
  fields: StudentChangeField[];
  groupChanged: boolean;
}

export interface WorkbookUpdateDiff {
  added: ParsedStudentRow[];
  removed: Student[];
  changed: StudentChange[];
  unchangedCount: number;
  /** SV bị xóa đã có điểm. */
  removedWithScoreCount: number;
  /** SV bị xóa đang thuộc một nhóm. */
  removedInGroupCount: number;
  /** File nguồn này đã được tạo nhóm hay chưa. */
  hasGroups: boolean;
  /** Mã học phần trong file mới khác file cũ. */
  courseCodeMismatch: { oldCode: string; newCode: string } | null;
  /** Lỗi chặn cập nhật. */
  blockingErrors: string[];
}

function mssvKey(mssv: string): string {
  return mssv.trim().toLowerCase();
}

function same(a: string | undefined | null, b: string | undefined | null): boolean {
  return (a ?? "").trim() === (b ?? "").trim();
}

function sameGroup(a: string | undefined | null, b: string | undefined | null): boolean {
  return (
    normalizeRawGroupCode(a ?? "").toLowerCase() ===
    normalizeRawGroupCode(b ?? "").toLowerCase()
  );
}

function workbookAdvisorNames(wb: {
  metaLecturerNames?: string[];
  metaLecturerName?: string | null;
}): string[] {
  return (
    wb.metaLecturerNames?.length
      ? wb.metaLecturerNames
      : wb.metaLecturerName
        ? splitLecturerNames(wb.metaLecturerName)
        : []
  )
    .map((n) => n.trim())
    .filter(Boolean);
}

export function buildWorkbookUpdateDiff(
  data: AppData,
  workbookId: string,
  pending: PendingWorkbook,
): WorkbookUpdateDiff {
  const wb = data.sourceWorkbooks.find((w) => w.id === workbookId);
  const blockingErrors: string[] = [];
  const empty: WorkbookUpdateDiff = {
    added: [],
    removed: [],
    changed: [],
    unchangedCount: 0,
    removedWithScoreCount: 0,
    removedInGroupCount: 0,
    hasGroups: false,
    courseCodeMismatch: null,
    blockingErrors,
  };
  if (!wb) {
    blockingErrors.push("Không tìm thấy file nguồn cần cập nhật.");
    return empty;
  }

  if (pending.mapping.mssv === null) {
    blockingErrors.push("Không xác định được cột MSSV trong file mới.");
  }
  blockingErrors.push(...pending.errors);
  if (pending.rows.length === 0) {
    blockingErrors.push("File mới không có dòng sinh viên nào.");
  }
  const errorRows = pending.rows.filter((row) => row.errors.length > 0);
  for (const row of errorRows.slice(0, 10)) {
    blockingErrors.push(`Dòng ${row.sourceRowNumber}: ${row.errors.join("; ")}`);
  }
  if (errorRows.length > 10) {
    blockingErrors.push(`... và ${errorRows.length - 10} dòng lỗi khác.`);
  }

  const oldStudents = data.students.filter((s) => s.sourceWorkbookId === wb.id);
  const oldByKey = new Map(oldStudents.map((s) => [mssvKey(s.mssv), s]));

  // MSSV trùng với sinh viên thuộc các file khác trong đợt.
  const otherStudents = new Map(
    data.students
      .filter((s) => s.batchId === wb.batchId && s.sourceWorkbookId !== wb.id)
      .map((s) => [mssvKey(s.mssv), s]),
  );
  const otherWorkbooks = new Map(data.sourceWorkbooks.map((w) => [w.id, w]));
  const seen = new Set<string>();
  for (const row of pending.rows) {
    if (!row.mssv) continue;
    const key = mssvKey(row.mssv);
    const other = otherStudents.get(key);
    if (other) {
      blockingErrors.push(
        `MSSV ${row.mssv} (dòng ${row.sourceRowNumber}) đã thuộc file "${otherWorkbooks.get(other.sourceWorkbookId)?.fileName ?? "khác"}" trong đợt.`,
      );
    }
    if (seen.has(key)) {
      blockingErrors.push(`MSSV ${row.mssv} bị lặp trong file mới (dòng ${row.sourceRowNumber}).`);
    }
    seen.add(key);
  }

  const wbAdvisors = workbookAdvisorNames(wb).join(", ");
  const added: ParsedStudentRow[] = [];
  const changed: StudentChange[] = [];
  let unchangedCount = 0;
  const newKeys = new Set<string>();

  for (const row of pending.rows) {
    if (!row.mssv) continue;
    const key = mssvKey(row.mssv);
    newKeys.add(key);
    const student = oldByKey.get(key);
    if (!student) {
      added.push(row);
      continue;
    }
    const fields: StudentChangeField[] = [];
    if (!same(student.name, row.name)) fields.push("name");
    if (!same(student.className, row.className)) fields.push("className");
    if (!same(student.courseCode, row.courseCode)) fields.push("courseCode");
    if (!same(student.courseName, row.courseName)) fields.push("courseName");
    const groupChanged = !sameGroup(student.groupCodeFromSource, row.groupCode);
    if (groupChanged) fields.push("groupCode");
    const nextAdvisor = row.advisorName || wbAdvisors;
    if (row.advisorName && !same(student.advisorNameFromSource, nextAdvisor)) {
      fields.push("advisorName");
    }
    if (fields.length > 0) {
      changed.push({ student, row, fields, groupChanged });
    } else {
      unchangedCount += 1;
    }
  }

  const removed = oldStudents.filter((s) => !newKeys.has(mssvKey(s.mssv)));
  const scoredIds = new Set(data.scores.map((s) => s.studentId));
  const memberIds = new Set(data.members.map((m) => m.studentId));

  const hasGroups =
    data.groups.some((g) => g.sourceWorkbookId === wb.id) ||
    oldStudents.some((s) => memberIds.has(s.id));

  const oldCode = (wb.metaCourseCode ?? "").trim();
  const newCode = (pending.metaCourseCode ?? "").trim();

  return {
    added,
    removed,
    changed,
    unchangedCount,
    removedWithScoreCount: removed.filter((s) => scoredIds.has(s.id)).length,
    removedInGroupCount: removed.filter((s) => memberIds.has(s.id)).length,
    hasGroups,
    courseCodeMismatch:
      oldCode && newCode && oldCode.toLowerCase() !== newCode.toLowerCase()
        ? { oldCode, newCode }
        : null,
    blockingErrors,
  };
}

export interface WorkbookUpdateResult extends ActionResult {
  summary?: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
    movedGroup: number;
    newGroups: number;
    removedGroups: number;
  };
}

export function applyWorkbookUpdate(
  data: AppData,
  workbookId: string,
  pending: PendingWorkbook,
): WorkbookUpdateResult {
  const wb = data.sourceWorkbooks.find((w) => w.id === workbookId);
  if (!wb) return { data, error: "Không tìm thấy file nguồn cần cập nhật." };
  const batchId = wb.batchId;

  const diff = buildWorkbookUpdateDiff(data, workbookId, pending);
  if (diff.blockingErrors.length > 0) {
    return { data, error: diff.blockingErrors.join(" ") };
  }

  const now = nowIso();

  // 1. GVHD: giữ GVHD đã chỉnh sửa của file cũ; nếu file cũ chưa có thì lấy theo file mới.
  const keptAdvisors = workbookAdvisorNames(wb);
  const advisors = keptAdvisors.length > 0 ? keptAdvisors : workbookAdvisorNames(pending);

  const lecturerNames = new Set(
    data.lecturers
      .filter((l) => l.batchId === batchId)
      .map((l) => l.displayName.trim().toLowerCase()),
  );
  const newLecturers: Lecturer[] = [];
  const candidateNames = [
    ...advisors,
    ...pending.rows.flatMap((row) =>
      row.advisorName ? splitLecturerNames(row.advisorName) : [],
    ),
  ];
  for (const raw of candidateNames) {
    const name = raw.trim();
    if (name && !lecturerNames.has(name.toLowerCase())) {
      lecturerNames.add(name.toLowerCase());
      newLecturers.push({
        id: createId("lec"),
        batchId,
        displayName: name,
        email: "",
        active: true,
        room: "",
      });
    }
  }

  // 2. Cập nhật metadata file nguồn (giữ id, tiền tố nhóm và GVHD).
  const nextWorkbook: SourceWorkbook = {
    ...wb,
    fileName: pending.fileName,
    fileSize: pending.fileSize,
    sheetName: pending.sheetName,
    sheetNames: pending.sheetNames,
    headerRow: pending.headerRow,
    dataStartRow: pending.dataStartRow,
    mapping: { ...pending.mapping },
    headers: [...pending.headers],
    originalBase64: pending.originalBase64,
    importedAt: now,
    metaCourseCode: pending.metaCourseCode ?? wb.metaCourseCode,
    metaCourseName: pending.metaCourseName ?? wb.metaCourseName,
    metaLecturerNames: advisors,
    metaLecturerName: advisors.join(", ") || null,
    sourceTemplate: pending.sourceTemplate ?? wb.sourceTemplate,
  };

  // 3. Sinh viên.
  const advisorText = advisors.length > 0 ? advisors.join(", ") : undefined;
  const rowByKey = new Map(
    pending.rows.filter((r) => r.mssv).map((r) => [mssvKey(r.mssv), r]),
  );
  const removedIds = new Set(diff.removed.map((s) => s.id));
  const movedIds = new Set(diff.changed.filter((c) => c.groupChanged).map((c) => c.student.id));

  const keptStudents: Student[] = [];
  for (const student of data.students) {
    if (removedIds.has(student.id)) continue;
    if (student.sourceWorkbookId !== wb.id) {
      keptStudents.push(student);
      continue;
    }
    const row = rowByKey.get(mssvKey(student.mssv));
    if (!row) {
      keptStudents.push(student);
      continue;
    }
    keptStudents.push({
      ...student,
      name: row.name,
      className: row.className,
      courseCode: row.courseCode,
      courseName: row.courseName,
      groupCodeFromSource: row.groupCode,
      advisorNameFromSource: row.advisorName || student.advisorNameFromSource || advisorText,
      sourceSheetName: pending.sheetName,
      sourceRowNumber: row.sourceRowNumber,
      originalRowData: row.originalRowData,
    });
  }
  const addedStudents: Student[] = diff.added.map((row) => ({
    id: createId("stu"),
    batchId,
    mssv: row.mssv,
    name: row.name,
    className: row.className,
    courseCode: row.courseCode,
    courseName: row.courseName,
    groupCodeFromSource: row.groupCode,
    advisorNameFromSource: row.advisorName || advisorText,
    sourceWorkbookId: wb.id,
    sourceSheetName: pending.sheetName,
    sourceRowNumber: row.sourceRowNumber,
    originalRowData: row.originalRowData,
    importedAt: now,
  }));

  // 4. Gỡ dữ liệu phụ thuộc của SV bị xóa; gỡ khỏi nhóm SV đổi mã nhóm (nếu đã tạo nhóm).
  const detachIds = new Set<string>(removedIds);
  if (diff.hasGroups) for (const id of movedIds) detachIds.add(id);

  const groupsBefore = new Set(
    data.members.filter((m) => detachIds.has(m.studentId)).map((m) => m.groupId),
  );

  let nextData: AppData = {
    ...data,
    sourceWorkbooks: data.sourceWorkbooks.map((w) => (w.id === wb.id ? nextWorkbook : w)),
    students: [...keptStudents, ...addedStudents],
    lecturers: newLecturers.length > 0 ? [...data.lecturers, ...newLecturers] : data.lecturers,
    members: data.members.filter((m) => !detachIds.has(m.studentId)),
    scores: data.scores.filter((s) => !removedIds.has(s.studentId)),
    reviews: data.reviews.filter((r) => !removedIds.has(r.studentId)),
    conflicts: data.conflicts.filter((c) => !c.studentId || !removedIds.has(c.studentId)),
  };

  // 5. Nếu file đã được tạo nhóm: đưa SV mới / SV đổi nhóm vào nhóm tương ứng.
  let newGroups = 0;
  let removedGroups = 0;
  if (diff.hasGroups) {
    const scope = new Set<string>([...addedStudents.map((s) => s.id), ...movedIds]);
    if (scope.size > 0) {
      const auto = autoCreateGroupsFromSource(nextData, batchId, { onlyStudentIds: scope });
      if (!auto.error) {
        nextData = auto.data;
        newGroups = auto.createdCount;
      }
    }
    // Xóa các nhóm trở nên rỗng do cập nhật.
    const activeGroupIds = new Set(nextData.members.map((m) => m.groupId));
    const emptied = new Set(
      [...groupsBefore].filter((groupId) => !activeGroupIds.has(groupId)),
    );
    if (emptied.size > 0) {
      removedGroups = emptied.size;
      nextData = {
        ...nextData,
        groups: nextData.groups.filter((g) => !emptied.has(g.id)),
      };
    }
  }

  const report = [
    `Cập nhật từ file "${pending.fileName}" (thay cho "${wb.fileName}").`,
    `Thêm ${diff.added.length} SV, xóa ${diff.removed.length} SV, cập nhật ${diff.changed.length} SV, giữ nguyên ${diff.unchangedCount} SV.`,
    ...diff.removed.map((s) => `Đã xóa: ${s.mssv} - ${s.name}`),
    ...diff.added.map((r) => `Đã thêm: ${r.mssv} - ${r.name}`),
    ...pending.warnings,
  ];
  nextData = {
    ...nextData,
    importRuns: [
      ...nextData.importRuns,
      {
        id: createId("run"),
        batchId,
        kind: "source",
        fileName: pending.fileName,
        createdAt: now,
        status: pending.warnings.length > 0 ? "warning" : "success",
        validationReport: report,
      },
    ],
  };

  return {
    data: nextData,
    warnings: pending.warnings,
    summary: {
      added: diff.added.length,
      removed: diff.removed.length,
      changed: diff.changed.length,
      unchanged: diff.unchangedCount,
      movedGroup: diff.hasGroups ? movedIds.size : 0,
      newGroups,
      removedGroups,
    },
  };
}
