import { describe, expect, it } from "vitest";
import { addBatch, autoCreateGroupsFromSource, commitSourceWorkbooks } from "./actions";
import { createEmptyData } from "./store";
import { applyWorkbookUpdate, buildWorkbookUpdateDiff } from "./workbookUpdate";
import { makeSourceWorkbook, makeTestBatch, pendingFrom } from "../test/helpers";

const original = [
  { mssv: "1001", name: "Nguyễn Văn An", className: "24DT1", groupCode: "1" },
  { mssv: "1002", name: "Trần Thị Bình", className: "24DT1", groupCode: "1" },
  { mssv: "1003", name: "Lê Văn Cường", className: "24DT2", groupCode: "2" },
];

function setup() {
  const batch = makeTestBatch("Đợt cập nhật");
  let data = addBatch(createEmptyData(), batch);
  const committed = commitSourceWorkbooks(data, batch.id, [
    pendingFrom(makeSourceWorkbook("Bảng điểm A", "HP001", "PBL A", original)),
  ]);
  expect(committed.error).toBeUndefined();
  data = autoCreateGroupsFromSource(committed.data, batch.id).data;
  const wb = data.sourceWorkbooks[0];
  return { batch, data, wb };
}

describe("cập nhật file nguồn bằng Excel mới", () => {
  it("đối chiếu theo MSSV: thêm, sửa, xóa và giữ nhóm/điểm của SV còn lại", () => {
    const { batch, data: initial, wb } = setup();
    const an = initial.students.find((s) => s.mssv === "1001")!;
    const cuong = initial.students.find((s) => s.mssv === "1003")!;
    const anGroupBefore = initial.members.find((m) => m.studentId === an.id)!.groupId;
    const groupN01 = initial.groups.find((g) => g.id === anGroupBefore)!;
    // Gán GV chấm và điểm để kiểm tra dữ liệu được giữ.
    const data = {
      ...initial,
      groups: initial.groups.map((g) =>
        g.id === groupN01.id ? { ...g, graderId: "lec_grader" } : g,
      ),
      scores: [
        { id: "sc1", batchId: batch.id, studentId: an.id, value: 8, graderId: null, sourceFileName: "x", updatedAt: "" },
        { id: "sc2", batchId: batch.id, studentId: cuong.id, value: 7, graderId: null, sourceFileName: "x", updatedAt: "" },
      ],
    };

    const updated = pendingFrom(
      makeSourceWorkbook("Bảng điểm A", "HP001", "PBL A", [
        { mssv: "1001", name: "Nguyễn Văn An", className: "24DT1", groupCode: "1" },
        { mssv: "1002", name: "Trần Thị Bình (sửa)", className: "24DT1", groupCode: "2" },
        { mssv: "1004", name: "Phạm Thị Dung", className: "24DT2", groupCode: "1" },
      ]),
    );

    const diff = buildWorkbookUpdateDiff(data, wb.id, updated);
    expect(diff.blockingErrors).toEqual([]);
    expect(diff.added.map((r) => r.mssv)).toEqual(["1004"]);
    expect(diff.removed.map((s) => s.mssv)).toEqual(["1003"]);
    expect(diff.changed).toHaveLength(1);
    expect(diff.changed[0].fields).toEqual(["name", "groupCode"]);
    expect(diff.unchangedCount).toBe(1);
    expect(diff.removedWithScoreCount).toBe(1);
    expect(diff.hasGroups).toBe(true);

    const result = applyWorkbookUpdate(data, wb.id, updated);
    expect(result.error).toBeUndefined();
    const next = result.data;

    // SV giữ nguyên id, nhóm, điểm.
    const anAfter = next.students.find((s) => s.mssv === "1001")!;
    expect(anAfter.id).toBe(an.id);
    expect(next.members.find((m) => m.studentId === an.id)?.groupId).toBe(anGroupBefore);
    expect(next.scores.map((s) => s.studentId)).toEqual([an.id]);
    expect(next.groups.find((g) => g.id === groupN01.id)?.graderId).toBe("lec_grader");

    // SV mới vào nhóm N01 hiện có; SV đổi nhóm chuyển sang N02.
    const dung = next.students.find((s) => s.mssv === "1004")!;
    expect(next.members.find((m) => m.studentId === dung.id)?.groupId).toBe(anGroupBefore);
    const binh = next.students.find((s) => s.mssv === "1002")!;
    expect(binh.name).toBe("Trần Thị Bình (sửa)");
    const binhGroup = next.groups.find(
      (g) => g.id === next.members.find((m) => m.studentId === binh.id)?.groupId,
    );
    expect(binhGroup?.groupCode).toMatch(/N02$/);

    // SV bị xóa không còn; nhóm N02 cũ của Cường được dùng lại cho Bình (không bị xóa).
    expect(next.students.some((s) => s.mssv === "1003")).toBe(false);
    expect(next.members.some((m) => m.studentId === cuong.id)).toBe(false);
    expect(next.groups.filter((g) => g.batchId === batch.id)).toHaveLength(2);
    expect(next.sourceWorkbooks[0].id).toBe(wb.id);
    expect(result.summary).toMatchObject({ added: 1, removed: 1, changed: 1, unchanged: 1 });
  });

  it("xóa nhóm trở nên rỗng sau khi cập nhật", () => {
    const { data, wb } = setup();
    const updated = pendingFrom(
      makeSourceWorkbook("Bảng điểm A", "HP001", "PBL A", original.slice(0, 2)),
    );
    const result = applyWorkbookUpdate(data, wb.id, updated);
    expect(result.error).toBeUndefined();
    expect(result.data.groups).toHaveLength(1);
    expect(result.summary?.removedGroups).toBe(1);
  });

  it("chặn cập nhật khi MSSV đã thuộc file khác trong đợt", () => {
    const { batch, data, wb } = setup();
    const other = commitSourceWorkbooks(data, batch.id, [
      pendingFrom(
        makeSourceWorkbook("Bảng điểm B", "HP002", "PBL B", [
          { mssv: "2001", name: "SV B", className: "24DT3", groupCode: "1" },
        ]),
      ),
    ]).data;
    const updated = pendingFrom(
      makeSourceWorkbook("Bảng điểm A", "HP001", "PBL A", [
        ...original,
        { mssv: "2001", name: "SV B", className: "24DT3", groupCode: "1" },
      ]),
    );
    const diff = buildWorkbookUpdateDiff(other, wb.id, updated);
    expect(diff.blockingErrors.some((e) => e.includes("2001"))).toBe(true);
    expect(applyWorkbookUpdate(other, wb.id, updated).error).toBeDefined();
  });
});
