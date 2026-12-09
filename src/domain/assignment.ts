import { isBarredGroupCode } from "../utils/text";

export interface AssignmentGroupInput {
  id: string;
  groupCode: string;
  studentCount: number;
  excludedLecturerIds?: string[];
  sourceWorkbookId?: string;
}

export type BalanceMode = "students" | "groups";

export interface AssignmentOptions {
  /**
   * Hệ số tải theo giảng viên (mặc định 1). GV có hệ số > 1 là "GV ưu tiên chấm nhiều":
   * nhận khối lượng tỉ lệ thuận với hệ số và được phép chấm tối đa
   * `maxWorkbooksPerPriorityLecturer` bảng điểm.
   */
  weights?: Record<string, number>;
  /** Số bảng điểm tối đa cho GV thường (mặc định 2). */
  maxWorkbooksPerLecturer?: number;
  /** Số bảng điểm tối đa cho GV ưu tiên chấm nhiều (mặc định 3). */
  maxWorkbooksPerPriorityLecturer?: number;
  /** Số GV chấm tối đa cho mỗi bảng điểm (mặc định 2). */
  maxGradersPerWorkbook?: number;
}

export interface AssignmentResult {
  assignments: Record<string, string>;
  workload: Array<{
    lecturerId: string;
    groupCount: number;
    studentCount: number;
    workbookIds?: string[];
    /** Khối lượng mục tiêu (số nhóm hoặc số SV tùy chế độ). */
    target?: number;
    isPriority?: boolean;
  }>;
  unassignedGroupIds: string[];
  /** Số GV buộc phải vượt giới hạn bảng điểm (chỉ xảy ra khi không còn cách nào khác). */
  workbookLimitViolations?: number;
  /** Số bảng điểm buộc phải có hơn 2 GV chấm (chỉ xảy ra khi không còn cách nào khác). */
  workbookGraderViolations?: number;
}

/** Số GV ưu tiên chấm nhiều tối đa. */
export const MAX_PRIORITY_GRADERS = 3;
export const DEFAULT_PRIORITY_WEIGHT = 1.5;

const DEFAULT_CLUSTER = "_default";

interface Ctx {
  groups: AssignmentGroupInput[];
  clusterOf: string[];
  size: number[];
  /** excluded[g] = tập chỉ số GV bị loại trừ khỏi nhóm g. */
  excluded: Array<Set<number>>;
  lecturerIds: string[];
  target: number[];
  maxClusters: number[];
  maxGradersPerCluster: number;
  isPriority: boolean[];
  mode: BalanceMode;
  clusters: Array<{ id: string; groupIdx: number[]; eligibleCount: number; totalSize: number }>;
}

interface Solution {
  assign: number[];
  load: number[];
  groupCount: number[];
  studentCount: number[];
  clusterCounts: Array<Map<string, number>>;
  clusterGraders: Map<string, Set<number>>;
  unassigned: number;
}

interface Score {
  unassigned: number;
  gvViolations: number;
  graderViolations: number;
  imbalance: number;
  pieces: number;
  spread: number;
}

/**
 * Gợi ý phân công nhóm PBL cho giảng viên chấm.
 *
 * Quy tắc bắt buộc:
 * 1. GV KHÔNG chấm nhóm mình hướng dẫn (excludedLecturerIds).
 * 2. Nhóm là đơn vị phân công, không chia nhỏ.
 * 3. Mỗi GV chấm tối đa 2 bảng điểm; GV ưu tiên chấm nhiều tối đa 3 bảng điểm
 *    (chỉ vượt khi không còn cách nào khác để phân công hết các nhóm).
 *
 * Tiêu chí tối ưu (theo thứ tự): phân công hết nhóm → không vượt giới hạn bảng điểm →
 * khối lượng sát mục tiêu (chia theo hệ số tải; GV ưu tiên nhận nhiều hơn) → ít mảnh bảng điểm nhất.
 *
 * Thuật toán: dựng nghiệm tham lam theo cụm bảng điểm với nhiều thứ tự/chiến lược khác nhau
 * (đa khởi tạo có seed cố định → kết quả xác định), tinh chỉnh cân bằng bằng đường tăng
 * nhiều chặng (BFS), rồi chọn nghiệm có điểm tốt nhất.
 */
export function suggestAssignment(
  groups: AssignmentGroupInput[],
  lecturerIds: string[],
  mode: BalanceMode = "groups",
  options: AssignmentOptions = {},
): AssignmentResult {
  const eligibleGroups = groups.filter((g) => !isBarredGroupCode(g.groupCode));

  if (lecturerIds.length === 0) {
    return {
      assignments: {},
      workload: [],
      unassignedGroupIds: eligibleGroups.map((g) => g.id),
    };
  }

  const weights = lecturerIds.map((id) => {
    const w = options.weights?.[id];
    return typeof w === "number" && Number.isFinite(w) && w > 0 ? w : 1;
  });
  const isPriority = weights.map((w) => w > 1);
  const maxNormal = options.maxWorkbooksPerLecturer ?? 2;
  const maxPriority = options.maxWorkbooksPerPriorityLecturer ?? 3;
  const maxGradersPerCluster = options.maxGradersPerWorkbook ?? 2;

  if (eligibleGroups.length === 0) {
    return {
      assignments: {},
      workload: lecturerIds.map((id, i) => ({
        lecturerId: id,
        groupCount: 0,
        studentCount: 0,
        workbookIds: [],
        target: 0,
        isPriority: isPriority[i],
      })),
      unassignedGroupIds: [],
    };
  }

  const lecturerIndex = new Map(lecturerIds.map((id, i) => [id, i]));
  const size = eligibleGroups.map((g) => (mode === "groups" ? 1 : Math.max(0, g.studentCount)));
  const totalSize = size.reduce((a, b) => a + b, 0);
  const target = computeTargets(totalSize, weights, mode === "groups");

  const clusterOf = eligibleGroups.map((g) => g.sourceWorkbookId?.trim() || DEFAULT_CLUSTER);
  const excluded = eligibleGroups.map(
    (g) =>
      new Set(
        (g.excludedLecturerIds ?? [])
          .map((id) => lecturerIndex.get(id))
          .filter((i): i is number => i !== undefined),
      ),
  );

  const clusterMap = new Map<string, number[]>();
  eligibleGroups.forEach((_, gi) => {
    const list = clusterMap.get(clusterOf[gi]) ?? [];
    list.push(gi);
    clusterMap.set(clusterOf[gi], list);
  });
  const clusters = [...clusterMap.entries()].map(([id, groupIdx]) => {
    const sorted = [...groupIdx].sort((a, b) => {
      if (mode === "students" && size[b] !== size[a]) return size[b] - size[a];
      return eligibleGroups[a].groupCode.localeCompare(eligibleGroups[b].groupCode, "vi");
    });
    const eligibleCount = lecturerIds.filter((_, li) =>
      sorted.some((gi) => !excluded[gi].has(li)),
    ).length;
    return {
      id,
      groupIdx: sorted,
      eligibleCount,
      totalSize: sorted.reduce((acc, gi) => acc + size[gi], 0),
    };
  });

  const ctx: Ctx = {
    groups: eligibleGroups,
    clusterOf,
    size,
    excluded,
    lecturerIds,
    target,
    maxClusters: isPriority.map((p) => (p ? maxPriority : maxNormal)),
    maxGradersPerCluster,
    isPriority,
    mode,
    clusters,
  };

  // Các thứ tự giảng viên để đa khởi tạo.
  const identity = lecturerIds.map((_, i) => i);
  const orders: number[][] = [
    identity,
    [...identity].reverse(),
    [...identity].sort((a, b) => weights[b] - weights[a] || a - b),
    [...identity].sort((a, b) => countExclusions(ctx, b) - countExclusions(ctx, a) || a - b),
  ];
  const rand = mulberry32(0x5eed1234);
  for (let i = 0; i < 24; i += 1) orders.push(shuffle(identity, rand));

  const lowerBoundPieces = clusters.filter((c) => c.id !== DEFAULT_CLUSTER).length;

  let best: Solution | null = null;
  let bestScore: Score | null = null;
  outer: for (const order of orders) {
    for (const bestFit of [true, false]) {
      for (const clusterOrder of ["mrv", "size"] as const) {
        const sol = construct(ctx, order, bestFit, clusterOrder);
        rebalance(ctx, sol);
        const score = scoreOf(ctx, sol);
        if (!bestScore || compareScore(score, bestScore) < 0) {
          best = sol;
          bestScore = score;
          if (
            score.unassigned === 0 &&
            score.gvViolations === 0 &&
            score.graderViolations === 0 &&
            score.imbalance === 0 &&
            score.pieces <= lowerBoundPieces
          ) {
            break outer;
          }
        }
      }
    }
  }

  const sol = best!;
  const assignments: Record<string, string> = {};
  const unassignedGroupIds: string[] = [];
  sol.assign.forEach((li, gi) => {
    if (li >= 0) assignments[eligibleGroups[gi].id] = lecturerIds[li];
    else unassignedGroupIds.push(eligibleGroups[gi].id);
  });

  return {
    assignments,
    workload: lecturerIds.map((lecturerId, li) => ({
      lecturerId,
      groupCount: sol.groupCount[li],
      studentCount: sol.studentCount[li],
      workbookIds: [...sol.clusterCounts[li].keys()].filter((k) => k !== DEFAULT_CLUSTER),
      target: target[li],
      isPriority: isPriority[li],
    })),
    unassignedGroupIds,
    workbookLimitViolations: bestScore!.gvViolations,
    workbookGraderViolations: bestScore!.graderViolations,
  };
}

/** Chia tổng khối lượng theo hệ số; chế độ nhóm dùng phương pháp phần dư lớn nhất để ra số nguyên. */
export function computeTargets(total: number, weights: number[], integer: boolean): number[] {
  const sumW = weights.reduce((a, b) => a + b, 0) || 1;
  const raw = weights.map((w) => (total * w) / sumW);
  if (!integer) return raw;
  const floors = raw.map((r) => Math.floor(r + 1e-9));
  let remaining = Math.round(total) - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - floors[i] }))
    .sort((a, b) => b.frac - a.frac || weights[b.i] - weights[a.i] || a.i - b.i);
  for (const { i } of order) {
    if (remaining <= 0) break;
    floors[i] += 1;
    remaining -= 1;
  }
  return floors;
}

function countExclusions(ctx: Ctx, li: number): number {
  return ctx.excluded.reduce((acc, set) => acc + (set.has(li) ? 1 : 0), 0);
}

function emptySolution(ctx: Ctx): Solution {
  const n = ctx.lecturerIds.length;
  return {
    assign: ctx.groups.map(() => -1),
    load: new Array(n).fill(0),
    groupCount: new Array(n).fill(0),
    studentCount: new Array(n).fill(0),
    clusterCounts: Array.from({ length: n }, () => new Map<string, number>()),
    clusterGraders: new Map<string, Set<number>>(),
    unassigned: 0,
  };
}

function realClusterCount(map: Map<string, number>): number {
  let n = 0;
  for (const key of map.keys()) if (key !== DEFAULT_CLUSTER) n += 1;
  return n;
}

function graderSlotOk(
  ctx: Ctx,
  sol: Solution,
  li: number,
  cluster: string,
  removingFromLi?: number,
): boolean {
  if (cluster === DEFAULT_CLUSTER) return true;
  if ((sol.clusterCounts[li].get(cluster) ?? 0) > 0) return true;
  const current = sol.clusterGraders.get(cluster)?.size ?? 0;
  const freed =
    removingFromLi !== undefined &&
    removingFromLi !== li &&
    (sol.clusterCounts[removingFromLi].get(cluster) ?? 0) === 1
      ? 1
      : 0;
  return current - freed < ctx.maxGradersPerCluster;
}

function lecturerSlotOk(ctx: Ctx, sol: Solution, li: number, cluster: string): boolean {
  if (cluster === DEFAULT_CLUSTER) return true;
  const map = sol.clusterCounts[li];
  return (map.get(cluster) ?? 0) > 0 || realClusterCount(map) < ctx.maxClusters[li];
}

function clusterOk(
  ctx: Ctx,
  sol: Solution,
  li: number,
  cluster: string,
  removingFromLi?: number,
): boolean {
  return (
    lecturerSlotOk(ctx, sol, li, cluster) &&
    graderSlotOk(ctx, sol, li, cluster, removingFromLi)
  );
}

function place(ctx: Ctx, sol: Solution, gi: number, li: number) {
  sol.assign[gi] = li;
  sol.load[li] += ctx.size[gi];
  sol.groupCount[li] += 1;
  sol.studentCount[li] += ctx.groups[gi].studentCount;
  const c = ctx.clusterOf[gi];
  const prev = sol.clusterCounts[li].get(c) ?? 0;
  sol.clusterCounts[li].set(c, prev + 1);
  if (prev === 0 && c !== DEFAULT_CLUSTER) {
    let set = sol.clusterGraders.get(c);
    if (!set) {
      set = new Set<number>();
      sol.clusterGraders.set(c, set);
    }
    set.add(li);
  }
}

function unplace(ctx: Ctx, sol: Solution, gi: number) {
  const li = sol.assign[gi];
  if (li < 0) return;
  sol.assign[gi] = -1;
  sol.load[li] -= ctx.size[gi];
  sol.groupCount[li] -= 1;
  sol.studentCount[li] -= ctx.groups[gi].studentCount;
  const c = ctx.clusterOf[gi];
  const next = (sol.clusterCounts[li].get(c) ?? 1) - 1;
  if (next <= 0) {
    sol.clusterCounts[li].delete(c);
    sol.clusterGraders.get(c)?.delete(li);
  } else {
    sol.clusterCounts[li].set(c, next);
  }
}

function construct(
  ctx: Ctx,
  order: number[],
  bestFit: boolean,
  clusterOrder: "mrv" | "size",
): Solution {
  const sol = emptySolution(ctx);
  const rank = new Map(order.map((li, pos) => [li, pos]));
  const clusters = [...ctx.clusters].sort((a, b) => {
    if (clusterOrder === "mrv" && a.eligibleCount !== b.eligibleCount) {
      return a.eligibleCount - b.eligibleCount;
    }
    if (b.totalSize !== a.totalSize) return b.totalSize - a.totalSize;
    return a.id.localeCompare(b.id);
  });
  const capOf = (li: number) => ctx.target[li] - sol.load[li];

  for (const cluster of clusters) {
    let remaining = [...cluster.groupIdx];
    // Nhóm không có GV nào đủ điều kiện → không thể phân công.
    remaining = remaining.filter((gi) => {
      if (ctx.excluded[gi].size >= ctx.lecturerIds.length) {
        sol.unassigned += 1;
        return false;
      }
      return true;
    });

    let guard = 0;
    while (remaining.length > 0 && guard < 1000) {
      guard += 1;
      const need = remaining.reduce((acc, gi) => acc + ctx.size[gi], 0);
      const canServe = (li: number) => remaining.some((gi) => !ctx.excluded[gi].has(li));
      let cands = order.filter((li) => canServe(li) && clusterOk(ctx, sol, li, cluster.id));
      if (cands.length === 0) {
        cands = order.filter((li) => canServe(li) && graderSlotOk(ctx, sol, li, cluster.id));
      }
      if (cands.length === 0) {
        cands = order.filter((li) => canServe(li) && lecturerSlotOk(ctx, sol, li, cluster.id));
      }
      if (cands.length === 0) {
        // Bất khả kháng: chỉ còn cách vượt cả hai giới hạn.
        cands = order.filter(canServe);
      }
      if (cands.length === 0) {
        sol.unassigned += remaining.length;
        break;
      }
      const minSize = Math.min(...remaining.map((gi) => ctx.size[gi]));
      const withCap = cands.filter((li) =>
        ctx.mode === "groups" ? capOf(li) >= 1 : capOf(li) >= minSize / 2,
      );
      const pool = withCap.length > 0 ? withCap : cands;

      let chosen: number | null = null;
      const inCluster = pool.filter((li) => (sol.clusterCounts[li].get(cluster.id) ?? 0) > 0);
      if (inCluster.length > 0) {
        chosen = argBest(inCluster, (a, b) => capOf(b) - capOf(a) || rank.get(a)! - rank.get(b)!);
      }
      if (chosen === null && bestFit) {
        const fits = pool.filter(
          (li) =>
            capOf(li) >= need - 1e-9 && remaining.every((gi) => !ctx.excluded[gi].has(li)),
        );
        if (fits.length > 0) {
          chosen = argBest(
            fits,
            (a, b) =>
              capOf(a) - capOf(b) ||
              realClusterCount(sol.clusterCounts[b]) - realClusterCount(sol.clusterCounts[a]) ||
              rank.get(a)! - rank.get(b)!,
          );
        }
      }
      if (chosen === null) {
        chosen = argBest(
          pool,
          (a, b) =>
            capOf(b) - capOf(a) ||
            realClusterCount(sol.clusterCounts[a]) - realClusterCount(sol.clusterCounts[b]) ||
            rank.get(a)! - rank.get(b)!,
        );
      }

      const li = chosen;
      let budget = withCap.length > 0 ? capOf(li) : 0;
      const taken = new Set<number>();
      for (const gi of remaining) {
        if (ctx.excluded[gi].has(li)) continue;
        const s = ctx.size[gi];
        const fitsBudget =
          ctx.mode === "groups" ? budget >= 1 : budget - s >= -s / 2;
        if (taken.size === 0 || fitsBudget) {
          taken.add(gi);
          place(ctx, sol, gi, li);
          budget -= s;
        }
        if (withCap.length === 0) break; // hết chỉ tiêu: mỗi lượt chỉ giao 1 nhóm
      }
      remaining = remaining.filter((gi) => !taken.has(gi));
    }
  }
  return sol;
}

function argBest(items: number[], cmp: (a: number, b: number) => number): number {
  let best = items[0];
  for (let i = 1; i < items.length; i += 1) if (cmp(items[i], best) < 0) best = items[i];
  return best;
}

/** Tinh chỉnh cân bằng khối lượng quanh mục tiêu. */
function rebalance(ctx: Ctx, sol: Solution) {
  if (ctx.mode === "groups") rebalanceGroups(ctx, sol);
  else rebalanceStudents(ctx, sol);
}

/**
 * Chế độ nhóm: tìm đường tăng nhiều chặng (BFS) từ GV vượt mục tiêu tới GV thiếu mục tiêu,
 * mỗi cạnh là việc chuyển 1 nhóm hợp lệ (không phải GVHD, không vượt giới hạn bảng điểm).
 */
function rebalanceGroups(ctx: Ctx, sol: Solution) {
  const n = ctx.lecturerIds.length;
  for (let iter = 0; iter < 500; iter += 1) {
    const over = [...Array(n).keys()]
      .filter((li) => sol.load[li] > ctx.target[li])
      .sort((a, b) => sol.load[b] - ctx.target[b] - (sol.load[a] - ctx.target[a]));
    if (over.length === 0) return;
    let moved = false;
    for (const src of over) {
      const parent = new Map<number, { from: number; gi: number }>();
      const visited = new Set<number>([src]);
      const queue = [src];
      let dest = -1;
      while (queue.length > 0 && dest < 0) {
        const cur = queue.shift()!;
        if (cur !== src && sol.load[cur] < ctx.target[cur]) {
          dest = cur;
          break;
        }
        for (let gi = 0; gi < sol.assign.length; gi += 1) {
          if (sol.assign[gi] !== cur) continue;
          const c = ctx.clusterOf[gi];
          for (let next = 0; next < n; next += 1) {
            if (visited.has(next) || ctx.excluded[gi].has(next)) continue;
            if (!clusterOk(ctx, sol, next, c, cur)) continue;
            visited.add(next);
            parent.set(next, { from: cur, gi });
            queue.push(next);
          }
        }
      }
      if (dest >= 0) {
        // Áp dụng đường đi từ đích ngược về nguồn.
        const path: Array<{ from: number; to: number; gi: number }> = [];
        let cur = dest;
        while (cur !== src) {
          const edge = parent.get(cur)!;
          path.push({ from: edge.from, to: cur, gi: edge.gi });
          cur = edge.from;
        }
        for (const step of path) {
          unplace(ctx, sol, step.gi);
          place(ctx, sol, step.gi, step.to);
        }
        moved = true;
        break;
      }
    }
    if (!moved) return;
  }
}

/** Chế độ sinh viên: chuyển/hoán đổi nhóm nếu giảm tổng bình phương độ lệch so với mục tiêu. */
function rebalanceStudents(ctx: Ctx, sol: Solution) {
  const n = ctx.lecturerIds.length;
  const dev = (li: number, delta = 0) => sol.load[li] + delta - ctx.target[li];
  for (let iter = 0; iter < 300; iter += 1) {
    let improved = false;
    for (let gi = 0; gi < sol.assign.length && !improved; gi += 1) {
      const a = sol.assign[gi];
      if (a < 0) continue;
      const s = ctx.size[gi];
      const c = ctx.clusterOf[gi];
      for (let b = 0; b < n && !improved; b += 1) {
        if (b === a || ctx.excluded[gi].has(b) || !clusterOk(ctx, sol, b, c, a)) continue;
        const before = dev(a) ** 2 + dev(b) ** 2;
        const after = dev(a, -s) ** 2 + dev(b, s) ** 2;
        if (after < before - 1e-9) {
          unplace(ctx, sol, gi);
          place(ctx, sol, gi, b);
          improved = true;
        }
      }
    }
    for (let g1 = 0; g1 < sol.assign.length && !improved; g1 += 1) {
      const a = sol.assign[g1];
      if (a < 0) continue;
      for (let g2 = g1 + 1; g2 < sol.assign.length && !improved; g2 += 1) {
        const b = sol.assign[g2];
        if (b < 0 || b === a || ctx.clusterOf[g1] !== ctx.clusterOf[g2]) continue;
        if (ctx.excluded[g1].has(b) || ctx.excluded[g2].has(a)) continue;
        const d = ctx.size[g1] - ctx.size[g2];
        if (d === 0) continue;
        const before = dev(a) ** 2 + dev(b) ** 2;
        const after = dev(a, -d) ** 2 + dev(b, d) ** 2;
        if (after < before - 1e-9) {
          unplace(ctx, sol, g1);
          unplace(ctx, sol, g2);
          place(ctx, sol, g1, b);
          place(ctx, sol, g2, a);
          improved = true;
        }
      }
    }
    if (!improved) return;
  }
}

function scoreOf(ctx: Ctx, sol: Solution): Score {
  let gvViolations = 0;
  let graderViolations = 0;
  let pieces = 0;
  let imbalance = 0;
  let maxDev = -Infinity;
  let minDev = Infinity;
  for (let li = 0; li < ctx.lecturerIds.length; li += 1) {
    const k = realClusterCount(sol.clusterCounts[li]);
    pieces += k;
    if (k > ctx.maxClusters[li]) gvViolations += 1;
    const d = sol.load[li] - ctx.target[li];
    imbalance += Math.abs(d);
    maxDev = Math.max(maxDev, d);
    minDev = Math.min(minDev, d);
  }
  for (const [cid, graders] of sol.clusterGraders.entries()) {
    if (cid !== DEFAULT_CLUSTER && graders.size > ctx.maxGradersPerCluster) {
      graderViolations += 1;
    }
  }
  const unassigned = sol.assign.filter((li) => li < 0).length;
  return {
    unassigned,
    gvViolations,
    graderViolations,
    imbalance: ctx.mode === "groups" ? imbalance : Math.round(maxDev - minDev),
    pieces,
    spread: Math.round((maxDev - minDev) * 100),
  };
}

function compareScore(a: Score, b: Score): number {
  return (
    a.unassigned - b.unassigned ||
    a.gvViolations + a.graderViolations - (b.gvViolations + b.graderViolations) ||
    a.imbalance - b.imbalance ||
    a.pieces - b.pieces ||
    a.spread - b.spread
  );
}

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items: number[], rand: () => number): number[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
