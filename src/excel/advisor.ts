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
import { cellText, isBlankRow, normalizeText } from "../utils/text";

export interface AdvisorExportFile {
  fileName: string;
  buffer: ArrayBuffer;
  studentCount: number;
  workbook: SourceWorkbook;
}

export interface AdvisorExportInput {
  batch: ExamBatch;
  students: Student[];
  groups: PblGroup[];
  members: GroupMember[];
  lecturers: Lecturer[];
  sourceWorkbooks: SourceWorkbook[];
}

/**
 * Xuất file Excel cho giảng viên hướng dẫn (GVHD) dựa trên file gốc đã nhập ở Bước 2.
 * Giữ nguyên định dạng file gốc, bổ sung 2 cột: "Phòng" (Phòng chấm) và "GV Chấm thi".
 * Mục đích: GVHD chuyển danh sách cho sinh viên biết phòng chấm và giảng viên chấm.
 */
export function exportAdvisorWorkbooks(
  input: AdvisorExportInput,
): AdvisorExportFile[] {
  const lecturerById = new Map(
    input.lecturers.map((lecturer) => [lecturer.id, lecturer]),
  );

  // Tạo map: studentId -> { group, grader }
  const studentAssignmentMap = new Map<
    string,
    { group: PblGroup; grader: Lecturer | null }
  >();

  for (const member of input.members) {
    const group = input.groups.find((g) => g.id === member.groupId);
    if (!group) continue;
    const grader = group.graderId ? (lecturerById.get(group.graderId) ?? null) : null;
    studentAssignmentMap.set(member.studentId, { group, grader });
  }

  // Tạo map: mssv.toLowerCase() -> student (để tra cứu nhanh)
  const studentByMssv = new Map<string, Student>();
  for (const student of input.students) {
    if (student.mssv) {
      studentByMssv.set(student.mssv.toLowerCase(), student);
    }
  }

  const results: AdvisorExportFile[] = [];

  for (const sourceWorkbook of input.sourceWorkbooks) {
    // Đọc workbook gốc từ base64
    const buffer = base64ToArrayBuffer(sourceWorkbook.originalBase64);
    const workbook = XLSX.read(new Uint8Array(buffer), {
      type: "array",
      cellDates: false,
    });

    const sheetName = sourceWorkbook.sheetName;
    const sheet = workbook.Sheets[sheetName];
    if (!sheet) continue;

    // Chuyển sheet thành matrix
    const matrix: unknown[][] = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: true,
      defval: null,
      blankrows: true,
    });

    const headerRow = sourceWorkbook.headerRow;
    const dataStartRow = sourceWorkbook.dataStartRow;
    const mapping = sourceWorkbook.mapping;

    // Thêm 2 header mới vào hàng header
    if (matrix[headerRow]) {
      const headerRowData = matrix[headerRow] as unknown[];
      headerRowData.push("Phòng");
      headerRowData.push("GV Chấm thi");
    }

    let studentCount = 0;

    // Điền dữ liệu cho các dòng sinh viên
    for (let rowIndex = dataStartRow; rowIndex < matrix.length; rowIndex += 1) {
      const row = matrix[rowIndex];
      if (!row || isBlankRow(row)) continue;

      // Kiểm tra xem có phải dòng lặp lại header không
      const headers = matrix[headerRow] as unknown[];
      const nonEmpty = (row as unknown[])
        .map((cell, index) => ({ cell: cellText(cell), index }))
        .filter((entry) => entry.cell !== "");
      const isRepeatedHeader =
        nonEmpty.length > 0 &&
        nonEmpty.every((entry) => {
          const headerText = cellText(headers[entry.index]);
          return (
            headerText !== "" &&
            normalizeText(headerText) === normalizeText(entry.cell)
          );
        });
      if (isRepeatedHeader) continue;

      // Lấy MSSV từ cột mapping
      const mssvColIndex = mapping.mssv;
      if (mssvColIndex === null) continue;

      const mssv = cellText((row as unknown[])[mssvColIndex]).trim();
      if (!mssv) continue;

      // Tìm sinh viên theo MSSV
      const student = studentByMssv.get(mssv.toLowerCase());
      if (!student) {
        // Sinh viên không có trong hệ thống, để trống
        (row as unknown[]).push("");
        (row as unknown[]).push("");
        continue;
      }

      // Lấy thông tin phân công
      const assignment = studentAssignmentMap.get(student.id);
      const room = assignment?.grader?.room?.trim() || "—";
      const graderName = assignment?.grader?.displayName || "Chưa phân công";

      // Thêm 2 cột mới
      (row as unknown[]).push(room);
      (row as unknown[]).push(graderName);
      studentCount += 1;
    }

    // Chuyển matrix trở lại sheet
    const newSheet = XLSX.utils.aoa_to_sheet(matrix);

    // Giữ nguyên các thuộc tính định dạng của sheet gốc (nếu có)
    if (sheet["!cols"]) {
      newSheet["!cols"] = [...(sheet["!cols"] || [])];
      // Thêm 2 cột mới với width mặc định
      newSheet["!cols"].push({ wch: 15 }); // Phòng
      newSheet["!cols"].push({ wch: 25 }); // GV Chấm thi
    }

    if (sheet["!merges"]) {
      newSheet["!merges"] = [...(sheet["!merges"] || [])];
    }

    if (sheet["!autofilter"]) {
      // Cập nhật autofilter để bao gồm 2 cột mới
      const oldRef = sheet["!autofilter"].ref;
      if (oldRef) {
        const match = oldRef.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/);
        if (match) {
          const startCol = match[1];
          const startRow = match[2];
          const endRow = match[4];
          // Tính cột cuối mới (thêm 2 cột)
          const oldEndCol = match[3];
          const newEndCol = incrementColumnLetter(
            incrementColumnLetter(oldEndCol),
          );
          newSheet["!autofilter"] = {
            ref: `${startCol}${startRow}:${newEndCol}${endRow}`,
          };
        }
      }
    }

    // Thay sheet trong workbook
    workbook.Sheets[sheetName] = newSheet;

    // Xuất file với tên mới
    const outputFileName = `PhanCong_${sourceWorkbook.fileName}`;
    const outputBuffer = XLSX.write(workbook, {
      type: "array",
      bookType: "xlsx",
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

/**
 * Tăng ký tự cột Excel (A -> B, Z -> AA, AA -> AB, ...)
 */
function incrementColumnLetter(col: string): string {
  let result = "";
  let carry = 1;

  for (let i = col.length - 1; i >= 0; i -= 1) {
    let charCode = col.charCodeAt(i) - 65 + carry; // A=0, B=1, ...
    carry = Math.floor(charCode / 26);
    charCode = charCode % 26;
    result = String.fromCharCode(65 + charCode) + result;
  }

  if (carry > 0) {
    result = String.fromCharCode(64 + carry) + result;
  }

  return result;
}
