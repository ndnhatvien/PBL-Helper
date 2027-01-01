import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { filterBatchContext } from "../domain/selectors";
import { addBatch, autoCreateGroupsFromSource, commitSourceWorkbooks, updateLecturer } from "../store/actions";
import { createEmptyData } from "../store/store";
import { makeSourceWorkbook, makeTestBatch, pendingFrom, readWorkbook, sheetMatrix } from "../test/helpers";
import { exportAdvisorWorkbooks } from "./advisor";

describe("xuất file gửi sinh viên kèm Phòng & GV Chấm", () => {
  it("hiện các cột ẩn đầu bảng phân phòng, giữ các cột và sheet ẩn khác", () => {
    const batch = makeTestBatch("Đợt phân phòng");
    const base = makeSourceWorkbook("Bảng điểm A", "HP001", "PBL A", [
      { mssv: "TEST001", name: "Sinh viên mẫu", className: "TEST", groupCode: "1" },
    ]);
    const original = readWorkbook(base.buffer);
    const name = original.SheetNames[0];
    original.Sheets[name]["!cols"] = [
      { wch: 10, hidden: true }, { wch: 14, hidden: true }, { wch: 20 },
      { wch: 12 }, { wch: 10 }, { wch: 8, hidden: true },
    ];
    XLSX.utils.book_append_sheet(original, XLSX.utils.aoa_to_sheet([["Dữ liệu giả lập"]]), "Nội bộ");
    XLSX.utils.book_set_sheet_visibility(original, "Nội bộ", 1);
    const sourceBuffer = XLSX.write(original, { type: "array", bookType: "xlsx", cellStyles: true }) as ArrayBuffer;
    const sourceBytes = new Uint8Array(sourceBuffer).slice();
    const committed = commitSourceWorkbooks(addBatch(createEmptyData(), batch), batch.id, [
      pendingFrom({ buffer: sourceBuffer, fileName: base.fileName }),
    ]);
    expect(committed.error).toBeUndefined();
    let data = autoCreateGroupsFromSource(committed.data, batch.id).data;
    const graderId = "test_grader";
    data = { ...data, lecturers: [...data.lecturers, { id: graderId, batchId: batch.id, displayName: "GV mẫu", email: "", active: true, room: "E204" }], groups: data.groups.map((group) => ({ ...group, graderId })) };
    const ctx = filterBatchContext(data, batch.id);
    const [file] = exportAdvisorWorkbooks({ batch, students: ctx.students, groups: ctx.groups, members: ctx.members, lecturers: ctx.lecturers, sourceWorkbooks: ctx.sourceWorkbooks });
    const output = readWorkbook(file.buffer);
    const cols = output.Sheets[name]["!cols"]!;
    expect(cols[0]?.hidden).not.toBe(true);
    expect(cols[1]?.hidden).not.toBe(true);
    expect(cols[5]?.hidden).toBe(true);
    expect(output.Workbook?.Sheets?.find((sheet) => sheet.name === "Nội bộ")?.Hidden).toBe(1);
    const matrix = sheetMatrix(output, name);
    const header = matrix[ctx.sourceWorkbooks[0].headerRow];
    const room = header.indexOf("Phòng");
    expect(room).toBeGreaterThan(-1);
    expect(header[room + 1]).toBe("GV Chấm");
    const row = matrix.find((r) => r.includes("TEST001"))!;
    expect(row[room]).toBe("E204");
    expect(row[room + 1]).toBe("GV mẫu");
    expect(new Uint8Array(sourceBuffer)).toEqual(sourceBytes);
    const saved = readWorkbook(sourceBuffer);
    expect(saved.Sheets[name]["!cols"]?.[0]?.hidden).toBe(true);
    expect(saved.Sheets[name]["!cols"]?.[1]?.hidden).toBe(true);
  });

  it("giữ nguyên file nguồn và bổ sung đúng 2 cột Phòng và GV Chấm", () => {
    const batch = makeTestBatch("Đợt phân phòng");
    let data = addBatch(createEmptyData(), batch);
    const committed = commitSourceWorkbooks(data, batch.id, [
      pendingFrom(
        makeSourceWorkbook("Bảng điểm A", "HP001", "PBL A", [
          { mssv: "1001", name: "Nguyễn Văn An", className: "24DT1", groupCode: "1" },
          { mssv: "1002", name: "Trần Thị Bình", className: "24DT1", groupCode: "2" },
          { mssv: "1003", name: "Lê Văn Cường", className: "24DT2", groupCode: "xxx" },
        ]),
      ),
    ]);
    expect(committed.error).toBeUndefined();
    data = autoCreateGroupsFromSource(committed.data, batch.id).data;

    const graderId = "lec_grader";
    data = {
      ...data,
      lecturers: [
        ...data.lecturers,
        { id: graderId, batchId: batch.id, displayName: "TS. Lê Chấm", email: "", active: true, room: "E204" },
      ],
    };
    const group1 = data.groups.find((g) => g.groupCode.endsWith("N01"))!;
    data = {
      ...data,
      groups: data.groups.map((g) => (g.id === group1.id ? { ...g, graderId } : g)),
    };

    const ctx = filterBatchContext(data, batch.id);
    const files = exportAdvisorWorkbooks({
      batch,
      students: ctx.students,
      groups: ctx.groups,
      members: ctx.members,
      lecturers: ctx.lecturers,
      sourceWorkbooks: ctx.sourceWorkbooks,
    });

    expect(files).toHaveLength(1);
    expect(files[0].fileName).toMatch(/^PhanPhong_/);
    expect(files[0].studentCount).toBe(3);

    const wb = readWorkbook(files[0].buffer);
    const matrix = sheetMatrix(wb);
    const wbSource = ctx.sourceWorkbooks[0];
    const header = matrix[wbSource.headerRow];
    const roomCol = header.indexOf("Phòng");
    const graderCol = header.indexOf("GV Chấm");
    expect(roomCol).toBeGreaterThan(-1);
    expect(graderCol).toBe(roomCol + 1);

    const rowAn = matrix.find((r) => String(r[wbSource.mapping.mssv!]) === "1001")!;
    expect(rowAn[roomCol]).toBe("E204");
    expect(rowAn[graderCol]).toBe("TS. Lê Chấm");

    const rowBinh = matrix.find((r) => String(r[wbSource.mapping.mssv!]) === "1002")!;
    expect(rowBinh[roomCol]).toBe("—");
    expect(rowBinh[graderCol]).toBe("Chưa phân công");

    const rowCuong = matrix.find((r) => String(r[wbSource.mapping.mssv!]) === "1003")!;
    expect(rowCuong[roomCol]).toBe("Cấm thi");
    expect(rowCuong[graderCol]).toBe("Cấm thi");

    // Cập nhật phòng trống -> xuất "—"
    data = updateLecturer(data, graderId, { room: "" });
    const ctx2 = filterBatchContext(data, batch.id);
    const files2 = exportAdvisorWorkbooks({
      batch,
      students: ctx2.students,
      groups: ctx2.groups,
      members: ctx2.members,
      lecturers: ctx2.lecturers,
      sourceWorkbooks: ctx2.sourceWorkbooks,
    });
    const rowAn2 = sheetMatrix(readWorkbook(files2[0].buffer)).find(
      (r) => String(r[wbSource.mapping.mssv!]) === "1001",
    )!;
    expect(rowAn2[roomCol]).toBe("—");
  });
});
