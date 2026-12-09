import { useMemo, useState } from "react";
import type { BalanceMode } from "../domain/assignment";
import { suggestAssignment } from "../domain/assignment";
import { getGroupAdvisorIds } from "../domain/advisor";
import type { BatchContext } from "../domain/selectors";
import { getGroupViews } from "../domain/selectors";
import type { AppData } from "../store/store";
import type { ExamBatch } from "../types";
import { applyAssignments, getWorkbookLabel, updateGroup, updateLecturer } from "../store/actions";
import { isBarredGroupCode } from "../utils/text";
import { Badge, EditableRoomCell, EmptyState, Notice, PageHeader } from "./shared";
import { LecturersPanel } from "./LecturersPanel";
import { exportAdvisorWorkbooks, type AdvisorExportFile } from "../excel/advisor";
import { downloadBlob, arrayBufferToBlob } from "../utils/base64";

export function AssignmentPage({
  data,
  setData,
  context,
  batch,
  onNavigate,
  onNotice,
  notice,
  onCloseNotice,
}: {
  data: AppData;
  setData: React.Dispatch<React.SetStateAction<AppData>>;
  context: BatchContext;
  batch: ExamBatch | null;
  onNavigate: (page: string) => void;
  onNotice: (tone: "info" | "success" | "warning" | "danger", text: string) => void;
  notice: { tone: "info" | "success" | "warning" | "danger"; text: string } | null;
  onCloseNotice: () => void;
}) {
  const [mode, setMode] = useState<BalanceMode>("groups");
  const [lastAdvisorExport, setLastAdvisorExport] = useState<AdvisorExportFile[]>([]);
  const groupViews = useMemo(() => getGroupViews(context), [context]);
  const barredCount = useMemo(
    () => groupViews.filter((v) => isBarredGroupCode(v.group.groupCode)).length,
    [groupViews],
  );
  const activeLecturers = context.lecturers.filter((lecturer) => lecturer.active);
  const lecturerById = useMemo(
    () => new Map(context.lecturers.map((lecturer) => [lecturer.id, lecturer])),
    [context.lecturers],
  );
  const workbookById = useMemo(
    () => new Map(context.sourceWorkbooks.map((w) => [w.id, w])),
    [context.sourceWorkbooks],
  );

  const workload = useMemo(
    () =>
      activeLecturers
        .map((lecturer) => {
          const groups = groupViews.filter(
            (view) => view.group.graderId === lecturer.id,
          );
          const wbMap = new Map<string, { label: string; count: number }>();
          for (const view of groups) {
            const wbId =
              view.group.sourceWorkbookId ||
              view.members[0]?.student.sourceWorkbookId ||
              context.students.find((s) =>
                context.members.some(
                  (m) => m.groupId === view.group.id && m.studentId === s.id,
                ),
              )?.sourceWorkbookId;
            const wb = wbId ? workbookById.get(wbId) : null;
            const label = wb
              ? wb.groupPrefix
                ? `${wb.groupPrefix} (${getWorkbookLabel(wb)})`
                : getWorkbookLabel(wb)
              : "Khác";
            const key = wbId || "unknown";
            const existing = wbMap.get(key);
            if (existing) {
              existing.count += 1;
            } else {
              wbMap.set(key, { label, count: 1 });
            }
          }
          return {
            lecturer,
            groupCount: groups.length,
            studentCount: groups.reduce(
              (total, view) => total + view.studentCount,
              0,
            ),
            wbClusters: Array.from(wbMap.values()),
          };
        })
        .sort((a, b) => b.groupCount - a.groupCount),
    [activeLecturers, groupViews, context.students, context.members, workbookById],
  );

  if (!batch) {
    return (
      <div className="page">
        <PageHeader title="Phân công giảng viên chấm" description="Chọn đợt thi trước." />
        <EmptyState title="Chưa có đợt thi" />
      </div>
    );
  }

  function handleSuggest() {
    if (groupViews.length === 0) {
      onNotice("danger", "Chưa có nhóm PBL để phân công.");
      return;
    }
    if (activeLecturers.length === 0) {
      onNotice("danger", "Chưa có giảng viên đang hoạt động. Hãy thêm giảng viên trước.");
      return;
    }
    const result = suggestAssignment(
      groupViews.map((view) => ({
        id: view.group.id,
        groupCode: view.group.groupCode,
        studentCount: view.studentCount,
        excludedLecturerIds: getGroupAdvisorIds(
          view.group,
          context.members,
          context.students,
          context.lecturers,
          context.sourceWorkbooks,
        ),
        sourceWorkbookId:
          view.group.sourceWorkbookId ||
          view.members[0]?.student.sourceWorkbookId ||
          context.students.find((s) =>
            context.members.some(
              (m) => m.groupId === view.group.id && m.studentId === s.id,
            ),
          )?.sourceWorkbookId,
      })),
      activeLecturers.map((lecturer) => lecturer.id),
      mode,
    );
    setData(applyAssignments(data, result.assignments));
    onNotice(
      "success",
      `Đã gợi ý phân công theo ${mode === "students" ? "số sinh viên" : "số nhóm"} (Ưu tiên: không chấm SV hướng dẫn, tối thiểu số bảng điểm <= 2). Có thể chỉnh thủ công từng nhóm.`,
    );
  }

  function handleExportForAdvisors() {
    if (!batch) {
      onNotice("danger", "Chưa chọn đợt thi.");
      return;
    }
    if (context.sourceWorkbooks.length === 0) {
      onNotice("danger", "Chưa có file gốc để xuất. Hãy nhập file ở Bước 2 trước.");
      return;
    }

    const files = exportAdvisorWorkbooks({
      batch,
      students: context.students,
      groups: context.groups,
      members: context.members,
      lecturers: context.lecturers,
      sourceWorkbooks: context.sourceWorkbooks,
    });

    setLastAdvisorExport(files);

    // Tự động tải các file
    files.forEach((file, index) => {
      window.setTimeout(() => {
        downloadBlob(arrayBufferToBlob(file.buffer), file.fileName);
      }, index * 250);
    });

    onNotice(
      "success",
      `Đã tạo ${files.length} file danh sách cho GVHD. Nếu trình duyệt chặn tải nhiều file, hãy dùng nút tải từng file bên dưới.`,
    );
  }

  return (
    <div className="page">
      <PageHeader
        title="Phân công giảng viên chấm"
        description="Cân bằng khối lượng theo số sinh viên (mặc định) hoặc theo số nhóm. Nhóm PBL luôn là đơn vị nguyên vẹn."
        actions={
          <button type="button" className="button secondary" onClick={() => onNavigate("grader-export")}>
            Sang xuất file chấm
          </button>
        }
      />

      {notice ? (
        <Notice tone={notice.tone} onClose={onCloseNotice}>
          {notice.text}
        </Notice>
      ) : null}

      <LecturersPanel data={data} batch={batch} onDataChange={setData} onNotice={onNotice} />

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Gợi ý phân công</h2>
            <p className="muted">
              Thuật toán sắp xếp nhóm giảm dần theo sĩ số, chọn giảng viên có tổng sinh viên ít
              nhất; hòa thì ưu tiên người ít nhóm hơn, sau đó theo thứ tự ổn định.
            </p>
          </div>
          <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
            <Badge tone="info">{groupViews.length - barredCount} nhóm cần chấm</Badge>
            {barredCount > 0 ? (
              <Badge tone="danger">⛔ {barredCount} cấm thi</Badge>
            ) : null}
          </div>
        </div>

        <div className="radio-row">
          <label className="checkbox-line">
            <input
              type="radio"
              name="balance-mode"
              checked={mode === "students"}
              onChange={() => setMode("students")}
            />
            <span>Cân bằng theo số sinh viên (mặc định)</span>
          </label>
          <label className="checkbox-line">
            <input
              type="radio"
              name="balance-mode"
              checked={mode === "groups"}
              onChange={() => setMode("groups")}
            />
            <span>Cân bằng theo số nhóm</span>
          </label>
          <button type="button" className="button" onClick={handleSuggest}>
            Gợi ý phân công
          </button>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Giảng viên chấm</th>
                <th>Email</th>
                <th>Phòng chấm</th>
                <th>Số nhóm</th>
                <th>Số sinh viên</th>
                <th>Bảng điểm phân chấm</th>
              </tr>
            </thead>
            <tbody>
              {workload.map((row) => (
                <tr key={row.lecturer.id}>
                  <td>
                    <strong>{row.lecturer.displayName}</strong>
                  </td>
                  <td>{row.lecturer.email || "—"}</td>
                  <td>
                    <EditableRoomCell
                      value={row.lecturer.room ?? ""}
                      onSave={(next) => {
                        setData(updateLecturer(data, row.lecturer.id, { room: next }));
                        onNotice(
                          "success",
                          `Đã cập nhật phòng chấm cho ${row.lecturer.displayName}: ${next || "(trống)"}`,
                        );
                      }}
                    />
                  </td>
                  <td>
                    <Badge tone="purple">{row.groupCount} nhóm</Badge>
                  </td>
                  <td>{row.studentCount} SV</td>
                  <td>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap", alignItems: "center" }}>
                      {row.wbClusters.map((cluster, cIdx) => (
                        <Badge key={cIdx} tone="info">
                          {cluster.label}: {cluster.count} nhóm
                        </Badge>
                      ))}
                      {row.wbClusters.length > 2 ? (
                        <Badge tone="warning">⚠️ &gt; 2 bảng điểm</Badge>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2>Điều chỉnh thủ công</h2>
        {groupViews.length === 0 ? (
          <EmptyState title="Chưa có nhóm PBL">Tạo nhóm trước khi phân công.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Nhóm PBL</th>
                  <th>Số sinh viên</th>
                  <th>Giảng viên hướng dẫn (GVHD)</th>
                  <th>Giảng viên chấm</th>
                </tr>
              </thead>
              <tbody>
                {groupViews.map((view) => {
                  const advisorIds = getGroupAdvisorIds(
                    view.group,
                    context.members,
                    context.students,
                    context.lecturers,
                    context.sourceWorkbooks,
                  );
                  const advisorNames = advisorIds
                    .map((id) => lecturerById.get(id)?.displayName)
                    .filter(Boolean);
                  const isConflict = Boolean(
                    view.group.graderId && advisorIds.includes(view.group.graderId),
                  );
                  const isBarred = isBarredGroupCode(view.group.groupCode);
                  return (
                    <tr key={view.group.id}>
                      <td>
                        <strong>{view.group.groupCode}</strong>
                        {isBarred ? (
                          <>
                            {" "}
                            <Badge tone="danger">⛔ Cấm thi</Badge>
                          </>
                        ) : null}
                        {view.sizeWarning ? (
                          <small className="cell-sub">{view.sizeWarning}</small>
                        ) : null}
                      </td>
                      <td>{view.studentCount} SV</td>
                      <td>
                        {advisorNames.length > 0 ? (
                          <Badge tone="purple">{advisorNames.join(" & ")}</Badge>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td>
                        {isBarred ? (
                          <Badge tone="danger">⛔ Cấm thi (Không phân chấm)</Badge>
                        ) : (
                          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                            <select
                              value={view.group.graderId ?? ""}
                              onChange={(event) => {
                                const result = updateGroup(data, view.group.id, {
                                  graderId: event.target.value || null,
                                });
                                if (result.error) onNotice("danger", result.error);
                                else setData(result.data);
                              }}
                            >
                              <option value="">— Chưa phân công —</option>
                              {context.lecturers.map((lecturer) => (
                                <option key={lecturer.id} value={lecturer.id}>
                                  {lecturer.displayName}
                                  {lecturer.active ? "" : " (tạm ẩn)"}
                                  {advisorIds.includes(lecturer.id) ? " (GVHD - Không được chấm)" : ""}
                                </option>
                              ))}
                            </select>
                            {isConflict ? (
                              <Badge tone="danger">⛔ Trùng GVHD!</Badge>
                            ) : null}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-header">
          <div>
            <h2>Xuất danh sách cho GVHD</h2>
            <p className="muted">
              Xuất file Excel dựa trên file gốc đã nhập, bổ sung 2 cột: <strong>Phòng</strong> (Phòng chấm) và <strong>GV Chấm thi</strong>.
              GVHD có thể chuyển danh sách này cho sinh viên để biết phòng chấm và giảng viên chấm.
            </p>
          </div>
          {context.sourceWorkbooks.length > 0 ? (
            <button type="button" className="button" onClick={handleExportForAdvisors}>
              Xuất tất cả ({context.sourceWorkbooks.length} file)
            </button>
          ) : null}
        </div>

        {context.sourceWorkbooks.length === 0 ? (
          <EmptyState title="Chưa có file gốc">
            Hãy nhập file danh sách sinh viên ở Bước 2 trước.
          </EmptyState>
        ) : (
          <div>
            <Notice tone="info">
              File xuất sẽ giữ nguyên định dạng file gốc và thêm 2 cột mới ở cuối.
              Tên file sẽ có prefix <code>PhanCong_</code> để phân biệt với file gốc.
            </Notice>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>File gốc</th>
                    <th>Sheet</th>
                    <th>Số sinh viên</th>
                    <th>File xuất dự kiến</th>
                  </tr>
                </thead>
                <tbody>
                  {context.sourceWorkbooks.map((wb) => {
                    const studentCount = context.students.filter(
                      (s) => s.sourceWorkbookId === wb.id,
                    ).length;
                    return (
                      <tr key={wb.id}>
                        <td>{wb.fileName}</td>
                        <td><Badge tone="info">{wb.sheetName}</Badge></td>
                        <td>{studentCount} SV</td>
                        <td>
                          <code>PhanCong_{wb.fileName}</code>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {lastAdvisorExport.length > 0 ? (
          <div style={{ marginTop: "24px" }}>
            <h3>File vừa tạo</h3>
            <div className="download-list">
              {lastAdvisorExport.map((file) => (
                <div className="download-item" key={file.workbook.id}>
                  <div>
                    <strong>{file.fileName}</strong>
                    <small>
                      {file.studentCount} sinh viên · Từ file gốc: {file.workbook.fileName}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="button small secondary"
                    onClick={() => downloadBlob(arrayBufferToBlob(file.buffer), file.fileName)}
                  >
                    Tải lại
                  </button>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
