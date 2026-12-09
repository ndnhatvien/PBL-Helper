import { useMemo } from "react";
import type { PendingWorkbook, SourceWorkbook } from "../types";
import type { AppData } from "../store/store";
import { STUDENT_FIELD_LABELS, buildWorkbookUpdateDiff } from "../store/workbookUpdate";
import { Badge, Notice } from "./shared";

interface WorkbookUpdateModalProps {
  data: AppData;
  workbook: SourceWorkbook;
  pending: PendingWorkbook;
  onCancel: () => void;
  onConfirm: () => void;
}

const LIST_LIMIT = 50;

export function WorkbookUpdateModal({
  data,
  workbook,
  pending,
  onCancel,
  onConfirm,
}: WorkbookUpdateModalProps) {
  const diff = useMemo(
    () => buildWorkbookUpdateDiff(data, workbook.id, pending),
    [data, workbook.id, pending],
  );
  const blocked = diff.blockingErrors.length > 0;
  const hasChanges =
    diff.added.length > 0 ||
    diff.removed.length > 0 ||
    diff.changed.length > 0 ||
    pending.fileName !== workbook.fileName;
  const movedCount = diff.changed.filter((c) => c.groupChanged).length;

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(16, 42, 67, 0.45)",
        backdropFilter: "blur(3px)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        zIndex: 1000,
        padding: "20px",
      }}
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Cập nhật file nguồn"
        style={{
          background: "#ffffff",
          borderRadius: "14px",
          boxShadow: "0 20px 40px rgba(0,0,0,0.2)",
          maxWidth: "860px",
          width: "100%",
          maxHeight: "90vh",
          overflowY: "auto",
          padding: "24px",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
          <div>
            <h3 style={{ margin: "0 0 4px 0" }}>🔄 Cập nhật file nguồn từ Excel mới</h3>
            <p className="muted" style={{ margin: 0 }}>
              <strong>{workbook.fileName}</strong> → <strong>{pending.fileName}</strong> (sheet{" "}
              {pending.sheetName}, {pending.rows.length} dòng SV)
            </p>
          </div>
          <button type="button" className="button small ghost" onClick={onCancel} title="Đóng">
            ✕
          </button>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: "10px",
            margin: "16px 0",
          }}
        >
          <SummaryCell label="Thêm mới" value={diff.added.length} color="var(--teal)" />
          <SummaryCell label="Thay đổi thông tin" value={diff.changed.length} color="var(--amber, #b45309)" />
          <SummaryCell label="Bị xóa" value={diff.removed.length} color="var(--red, #b91c1c)" />
          <SummaryCell label="Giữ nguyên" value={diff.unchangedCount} />
        </div>

        {blocked ? (
          <Notice tone="danger">
            <strong>Không thể cập nhật:</strong>
            <ul style={{ margin: "4px 0 0" }}>
              {diff.blockingErrors.slice(0, 15).map((err, i) => (
                <li key={i}>{err}</li>
              ))}
              {diff.blockingErrors.length > 15 ? (
                <li>... và {diff.blockingErrors.length - 15} lỗi khác.</li>
              ) : null}
            </ul>
          </Notice>
        ) : null}

        {diff.courseCodeMismatch ? (
          <Notice tone="warning">
            Mã học phần khác nhau: file cũ <strong>{diff.courseCodeMismatch.oldCode}</strong>, file
            mới <strong>{diff.courseCodeMismatch.newCode}</strong>. Hãy chắc chắn bạn đang cập nhật
            đúng bảng điểm.
          </Notice>
        ) : null}

        {diff.removed.length > 0 ? (
          <Notice tone="warning">
            {diff.removed.length} sinh viên không còn trong file mới sẽ bị xóa khỏi đợt
            {diff.removedInGroupCount > 0 ? `, gỡ khỏi nhóm (${diff.removedInGroupCount} SV)` : ""}
            {diff.removedWithScoreCount > 0
              ? `; ${diff.removedWithScoreCount} SV trong số đó đã có điểm và điểm sẽ bị xóa`
              : ""}
            .
          </Notice>
        ) : null}

        <Notice tone="info">
          Sinh viên được đối chiếu theo MSSV. SV còn trong file giữ nguyên nhóm, phân công chấm,
          điểm và rà soát. GVHD và tiền tố nhóm của file được giữ nguyên.
          {diff.hasGroups
            ? ` File này đã được tạo nhóm: SV mới${movedCount > 0 ? ` và ${movedCount} SV đổi mã nhóm` : ""} sẽ được tự động xếp vào nhóm theo mã nhóm nguồn; nhóm trở nên rỗng sẽ bị xóa. Nhóm mới (nếu có) cần được phân công chấm ở Bước 3.`
            : ""}
        </Notice>

        {diff.added.length > 0 ? (
          <DiffSection title={`Sinh viên thêm mới (${diff.added.length})`} tone="success">
            {diff.added.slice(0, LIST_LIMIT).map((row) => (
              <tr key={`a-${row.mssv}`}>
                <td>{row.mssv}</td>
                <td>{row.name}</td>
                <td>{row.className}</td>
                <td>{row.groupCode || "—"}</td>
              </tr>
            ))}
          </DiffSection>
        ) : null}

        {diff.changed.length > 0 ? (
          <div style={{ marginTop: "12px" }}>
            <h4 style={{ margin: "0 0 6px" }}>
              <Badge tone="warning">Thay đổi thông tin ({diff.changed.length})</Badge>
            </h4>
            <div className="table-wrap" style={{ maxHeight: "220px", overflowY: "auto" }}>
              <table>
                <thead>
                  <tr>
                    <th>MSSV</th>
                    <th>Họ tên</th>
                    <th>Thay đổi</th>
                  </tr>
                </thead>
                <tbody>
                  {diff.changed.slice(0, LIST_LIMIT).map(({ student, row, fields }) => (
                    <tr key={`c-${student.id}`}>
                      <td>{student.mssv}</td>
                      <td>{row.name || student.name}</td>
                      <td>
                        {fields.map((field) => {
                          const before =
                            field === "groupCode"
                              ? student.groupCodeFromSource
                              : field === "advisorName"
                                ? student.advisorNameFromSource
                                : student[field];
                          const after =
                            field === "groupCode"
                              ? row.groupCode
                              : field === "advisorName"
                                ? row.advisorName
                                : row[field];
                          return (
                            <div key={field}>
                              <small>
                                <strong>{STUDENT_FIELD_LABELS[field]}:</strong> {before || "—"} →{" "}
                                {after || "—"}
                              </small>
                            </div>
                          );
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {diff.changed.length > LIST_LIMIT ? (
              <small className="muted">... và {diff.changed.length - LIST_LIMIT} SV khác.</small>
            ) : null}
          </div>
        ) : null}

        {diff.removed.length > 0 ? (
          <DiffSection title={`Sinh viên bị xóa (${diff.removed.length})`} tone="danger">
            {diff.removed.slice(0, LIST_LIMIT).map((student) => (
              <tr key={`r-${student.id}`}>
                <td>{student.mssv}</td>
                <td>{student.name}</td>
                <td>{student.className}</td>
                <td>{student.groupCodeFromSource || "—"}</td>
              </tr>
            ))}
          </DiffSection>
        ) : null}

        {!blocked && !hasChanges ? (
          <p className="muted" style={{ marginTop: "12px" }}>
            Không có thay đổi nào về danh sách sinh viên so với dữ liệu đã nhập.
          </p>
        ) : null}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
          <button type="button" className="button secondary" onClick={onCancel}>
            Hủy
          </button>
          <button type="button" className="button" disabled={blocked} onClick={onConfirm}>
            Xác nhận cập nhật
          </button>
        </div>
      </div>
    </div>
  );
}

function SummaryCell({ label, value, color }: { label: string; value: number; color?: string }) {
  return (
    <div
      style={{
        padding: "10px 12px",
        background: "var(--surface-sunken)",
        borderRadius: "8px",
        border: "1px solid var(--border-soft)",
      }}
    >
      <span className="muted" style={{ fontSize: "0.85rem", display: "block" }}>
        {label}
      </span>
      <strong style={{ fontSize: "1.3rem", color }}>{value}</strong>
    </div>
  );
}

function DiffSection({
  title,
  tone,
  children,
}: {
  title: string;
  tone: "success" | "danger";
  children: React.ReactNode;
}) {
  const count = Array.isArray(children) ? children.length : 1;
  return (
    <div style={{ marginTop: "12px" }}>
      <h4 style={{ margin: "0 0 6px" }}>
        <Badge tone={tone}>{title}</Badge>
      </h4>
      <div className="table-wrap" style={{ maxHeight: "200px", overflowY: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>MSSV</th>
              <th>Họ tên</th>
              <th>Lớp</th>
              <th>Nhóm nguồn</th>
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
      {count >= LIST_LIMIT ? <small className="muted">Chỉ hiển thị {LIST_LIMIT} dòng đầu.</small> : null}
    </div>
  );
}
