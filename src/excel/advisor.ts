import * as XLSX from "xlsx";
import type {
  ExamBatch,
  GroupMember,
  Lecturer,
  PblGroup,
  SourceWorkbook,
  Student,
} from "../types";
import { base64ToArrayBuffer } from "../utils/base64";
import { isBarredGroupCode } from "../utils/text";
import { safeFileName } from "./grader";

export interface AdvisorExportInput {
  batch: ExamBatch;
  students: Student[];
  groups: PblGroup[];
  members: GroupMember[];
  lecturers: Lecturer[];
  sourceWorkbooks: SourceWorkbook[];
}

export interface AdvisorExportFile {
  fileName: string;
  buffer: ArrayBuffer;
  studentCount: number;
  workbook: SourceWorkbook;
}

/**
 * Xuất file Excel từ file nguồn ở Bước 2, giữ nguyên định dạng gốc và bổ sung 2 cột
 * "Phòng" và "GV Chấm" để gửi cho sinh viên biết phòng bảo vệ và giảng viên chấm.
 */
export function exportAdvisorWorkbooks(
  input: AdvisorExportInput,
): AdvisorExportFile[] {
  const lecturerById = new Map(
    input.lecturers.map((lecturer) => [lecturer.id, lecturer]),
  );
  const groupById = new Map(input.groups.map((group) => [group.id, group]));

  const studentAssignmentMap = new Map<
    string,
    { group: PblGroup; grader: Lecturer | null }
  >();
  for (const member of input.members) {
    const group = groupById.get(member.groupId);
    if (!group) continue;
    const grader = group.graderId ? (lecturerById.get(group.graderId) ?? null) : null;
    studentAssignmentMap.set(member.studentId, { group, grader });
  }

  const results: AdvisorExportFile[] = [];

  for (const sourceWorkbook of input.sourceWorkbooks) {
    const buffer = base64ToArrayBuffer(sourceWorkbook.originalBase64);
    const workbook = XLSX.read(new Uint8Array(buffer), {
      type: "array",
      cellDates: false,
      cellStyles: true,
    });

    const sheet = workbook.Sheets[sourceWorkbook.sheetName];
    if (!sheet) continue;

    const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1");
    let lastHeaderCol = -1;
    for (let c = 0; c <= range.e.c; c += 1) {
      const cell = sheet[XLSX.utils.encode_cell({ r: sourceWorkbook.headerRow, c })];
      if (cell && String(cell.v ?? "").trim() !== "") {
        lastHeaderCol = c;
      }
    }
    if (lastHeaderCol < 0) lastHeaderCol = range.e.c;

    const roomCol = lastHeaderCol + 1;
    const graderCol = lastColPlus(lastHeaderCol, 2);

    const templateHeaderCell =
      sheet[XLSX.utils.encode_cell({ r: sourceWorkbook.headerRow, c: lastHeaderCol })];
    const headerStyle = (templateHeaderCell as { s?: unknown } | undefined)?.s;

    sheet[XLSX.utils.encode_cell({ r: sourceWorkbook.headerRow, c: roomCol })] = {
      t: "s",
      v: "Phòng",
      ...(headerStyle ? { s: headerStyle } : {}),
    } as XLSX.CellObject;
    sheet[XLSX.utils.encode_cell({ r: sourceWorkbook.headerRow, c: graderCol })] = {
      t: "s",
      v: "GV Chấm",
      ...(headerStyle ? { s: headerStyle } : {}),
    } as XLSX.CellObject;

    const wbStudents = input.students.filter(
      (s) => s.sourceWorkbookId === sourceWorkbook.id,
    );
    let studentCount = 0;

    for (const student of wbStudents) {
      if (student.sourceRowNumber < 1) continue;
      const r = student.sourceRowNumber - 1;
      const assignment = studentAssignmentMap.get(student.id);
      const isBarred =
        isBarredGroupCode(assignment?.group.groupCode) ||
        isBarredGroupCode(student.groupCodeFromSource);

      const room = isBarred ? "Cấm thi" : assignment?.grader?.room?.trim() || "—";
      const graderName = isBarred
        ? "Cấm thi"
        : assignment?.grader?.displayName || "Chưa phân công";

      sheet[XLSX.utils.encode_cell({ r, c: roomCol })] = { t: "s", v: room };
      sheet[XLSX.utils.encode_cell({ r, c: graderCol })] = { t: "s", v: graderName };
      range.e.r = Math.max(range.e.r, r);
      studentCount += 1;
    }

    range.e.c = Math.max(range.e.c, graderCol);
    sheet["!ref"] = XLSX.utils.encode_range(range);

    const cols = Array.isArray(sheet["!cols"]) ? [...sheet["!cols"]] : [];
    // Chỉ hiện dải cột ẩn liên tiếp từ đầu bảng; không mở các cột ẩn khác.
    for (let c = 0; c < roomCol && cols[c]?.hidden; c += 1) {
      cols[c] = { ...cols[c], hidden: false };
    }
    while (cols.length <= graderCol) cols.push({});
    cols[roomCol] = { wch: 14 };
    cols[graderCol] = { wch: 24 };
    sheet["!cols"] = cols;

    if (sheet["!autofilter"]?.ref) {
      const match = sheet["!autofilter"].ref.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
      if (match) {
        const endCol = XLSX.utils.encode_col(graderCol);
        sheet["!autofilter"] = {
          ref: `${match[1]}${match[2]}:${endCol}${match[4]}`,
        };
      }
    }

    const outputFileName = safeFileName(`PhanPhong_${sourceWorkbook.fileName}`);
    const outputBuffer = XLSX.write(workbook, {
      type: "array",
      bookType: "xlsx",
      cellStyles: true,
    }) as ArrayBuffer;

    results.push({
      fileName: outputFileName,
      buffer: outputBuffer,
      studentCount,
      workbook: sourceWorkbook,
    });
  }

  return results;
}

function lastColPlus(col: number, offset: number): number {
  return col + offset;
}
