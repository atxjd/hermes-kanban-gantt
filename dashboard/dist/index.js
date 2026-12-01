/*
 * Hermes Kanban Gantt — Web Dashboard bundle (BUILD ARTIFACT).
 * Source of truth: src/web-dashboard.tsx + src/core/ — run `npm run build` after editing.
 */
(() => {
  // src/core/gantt-core.ts
  var DAY = 86400;
  var MIN_BAR = 2 * 3600;
  var STATUS_TONE = {
    triage: "var(--ui-text-tertiary)",
    todo: "var(--ui-text-secondary)",
    scheduled: "#a78bfa",
    ready: "#60a5fa",
    running: "#34d399",
    blocked: "#e0a13a",
    review: "#f472b6",
    done: "var(--ui-text-tertiary)",
    archived: "var(--ui-text-quaternary)"
  };
  function statusTone(status) {
    return STATUS_TONE[status] || "var(--ui-text-secondary)";
  }
  var HARD_FAILURES = ["crashed", "failed", "spawn_failed", "gave_up"];
  var FAIL_TONE = "#ef5350";
  var RUN_TONE = "#5b8def";
  function runTone(outcome, ongoing) {
    if (ongoing) return statusTone("running");
    const o = String(outcome || "").toLowerCase();
    if (HARD_FAILURES.includes(o)) return FAIL_TONE;
    if (o === "blocked") return statusTone("blocked");
    if (o === "completed" || o === "done") return statusTone("done");
    return RUN_TONE;
  }
  var PERIODS = [6 * 3600, 12 * 3600, 24 * 3600, 3 * DAY, 7 * DAY];
  var PERIOD_TOLERANCE = 6 * 3600;
  function descendantsOf(tasks, rootId) {
    const adj = /* @__PURE__ */ new Map();
    for (const t of tasks) adj.set(t.id, t.children || []);
    const out = /* @__PURE__ */ new Set();
    const stack = [...adj.get(rootId) || []];
    while (stack.length) {
      const id = stack.pop();
      if (out.has(id)) continue;
      out.add(id);
      stack.push(...adj.get(id) || []);
    }
    return out;
  }
  function barRange(task, now, minBarSec) {
    const min = minBarSec || MIN_BAR;
    const rs = task.run_started_at;
    const re = task.run_ended_at;
    const realRun = rs != null && re != null && rs < re;
    if (task.status === "done" || task.status === "archived") {
      if (realRun) {
        return { t0: rs, t1: Math.max(rs + min, re), kind: "done", tone: statusTone(task.status) };
      }
      const anchor = task.completed_at ?? task.created_at;
      if (anchor == null) return null;
      return { t0: anchor, t1: anchor + min, kind: "done-instant" };
    }
    if (task.status === "running" || task.status === "review") {
      const start = task.run_started_at ?? task.started_at ?? task.created_at ?? now;
      return { t0: start, t1: Math.max(start + min, now), kind: "progress", tone: statusTone(task.status) };
    }
    if (task.started_at) {
      return { t0: task.started_at, t1: now, kind: "progress", tone: statusTone(task.status) };
    }
    const c = task.created_at;
    return c ? { t0: c, t1: c + min, kind: "todo", tone: statusTone(task.status) } : null;
  }
  function taskBars(task, now, minBarSec) {
    const min = minBarSec || MIN_BAR;
    const runs = Array.isArray(task.runs) ? task.runs : [];
    const validRuns = runs.filter((r) => r && r.started_at != null);
    if (task.status === "blocked") {
      const bars = [];
      for (const r of validRuns) {
        const s = r.started_at;
        const e = r.ended_at;
        if (e == null || e <= s) continue;
        bars.push({
          t0: s,
          t1: Math.max(s + min, e),
          kind: "done",
          tone: runTone(r.outcome || r.status),
          runId: r.id,
          profile: r.profile,
          outcome: r.outcome || r.status
        });
      }
      const waitStart = bars.length ? bars[bars.length - 1].t1 : task.created_at ?? task.started_at ?? now;
      bars.push({
        t0: waitStart,
        t1: Math.max(waitStart + min, now),
        kind: "blocked-wait",
        tone: statusTone("blocked")
      });
      return bars;
    }
    if (validRuns.length > 1) {
      const bars = [];
      for (const r of validRuns) {
        const s = r.started_at;
        const e = r.ended_at;
        const isOngoing = (e == null || r.status === "running") && (task.status === "running" || task.status === "review");
        const t1 = isOngoing ? Math.max(s + min, now) : e != null ? Math.max(s + min, e) : s + min;
        const tone = runTone(r.outcome || r.status, isOngoing);
        bars.push({
          t0: s,
          t1,
          kind: isOngoing ? "progress" : "done",
          tone,
          runId: r.id,
          profile: r.profile,
          outcome: r.outcome || r.status,
          isOngoing
        });
      }
      return bars;
    }
    const single = barRange(task, now, min);
    return single ? [single] : [];
  }
  function shortId(id) {
    return (id || "").replace(/^t_/, "").slice(0, 6);
  }
  function splitTitlePrefix(title) {
    const text = typeof title === "string" ? title.trim() : "";
    if (!text.startsWith("[")) return { prefix: null, rest: text };
    const end = text.indexOf("]");
    if (end < 2) return { prefix: null, rest: text };
    const prefix = text.slice(1, end).trim();
    if (!prefix) return { prefix: null, rest: text };
    return { prefix, rest: text.slice(end + 1).trim() };
  }
  function titleParts(title, asTags) {
    const full = typeof title === "string" ? title.trim() : "";
    const { prefix, rest } = splitTitlePrefix(full);
    return asTags && prefix ? { prefix, text: rest } : { prefix: null, text: full };
  }
  function matchesSearch(task, query) {
    const q = (query || "").trim().toLowerCase();
    if (!q) return true;
    const label = (task.label || "").toLowerCase();
    const title = (task.title || "").toLowerCase();
    const id = (task.id || "").toLowerCase();
    return label.includes(q) || title.includes(q) || id.includes(q) || q.startsWith("t_") && id.startsWith(q) || id.startsWith(`t_${q}`);
  }
  var TREE_SLOT = 16;
  var TREE_SQUARE = 13;
  var TREE_AXIS = TREE_SQUARE / 2;
  var TREE_INSET = 6;
  function treeMarks(depth, continuation = [], lastSibling = false) {
    const guides = [];
    for (let level = 0; level < continuation.length; level++) {
      if (continuation[level]) guides.push(TREE_INSET + level * TREE_SLOT + TREE_AXIS);
    }
    const child = depth > 0;
    const elbowX = child ? TREE_INSET + (depth - 1) * TREE_SLOT + TREE_AXIS : null;
    return {
      indent: TREE_INSET + depth * TREE_SLOT,
      squareX: TREE_INSET + depth * TREE_SLOT,
      guides,
      elbowX,
      elbowW: child ? TREE_SLOT - TREE_AXIS : 0,
      elbowHalf: child && Boolean(lastSibling)
    };
  }
  function treeRows(tasks, opts = {}) {
    const fold = opts.fold || /* @__PURE__ */ new Map();
    const search = opts.search || "";
    const selected = opts.selected || /* @__PURE__ */ new Set();
    const set = new Set(tasks.map((t) => t.id));
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const adj = /* @__PURE__ */ new Map();
    for (const t of tasks) adj.set(t.id, (t.children || []).filter((c) => set.has(c)));
    const hasParent = /* @__PURE__ */ new Set();
    for (const t of tasks) for (const p of t.parents || []) if (set.has(p)) hasParent.add(t.id);
    const halo = /* @__PURE__ */ new Set();
    for (const id of selected) for (const d of descendantsOf(tasks, id)) halo.add(d);
    const rows = [];
    const shown = /* @__PURE__ */ new Set();
    const covered = /* @__PURE__ */ new Set();
    const markCovered = (root) => {
      const stack = [...adj.get(root) || []];
      const seen = /* @__PURE__ */ new Set();
      while (stack.length) {
        const id = stack.pop();
        if (seen.has(id)) continue;
        seen.add(id);
        covered.add(id);
        for (const c of adj.get(id) || []) stack.push(c);
      }
    };
    const walk = (id, depth, isChild, secondary, cont, hasFollowing, parent) => {
      const task = byId.get(id);
      const kids = adj.get(id) || [];
      markCovered(id);
      const onlySecondary = kids.length > 0 && kids.every((c) => shown.has(c));
      const open = search ? true : fold.has(id) ? !fold.get(id) : !onlySecondary;
      const collapsed = kids.length > 0 && !open;
      rows.push({
        task,
        depth,
        isChild,
        secondary,
        parentId: parent || null,
        continuation: cont,
        lastSibling: !hasFollowing,
        hasChildren: kids.length > 0,
        secondaryOnly: onlySecondary,
        collapsed,
        hiddenCount: 0,
        matched: Boolean(search) && matchesSearch(task, search),
        descendantOfSelected: halo.has(id)
      });
      if (secondary || !open) return;
      const ordered = [...kids.filter((c) => !shown.has(c)), ...kids.filter((c) => shown.has(c))];
      ordered.forEach((c, i) => {
        const isSecondary = shown.has(c);
        const isLast = i === ordered.length - 1;
        if (!isSecondary) shown.add(c);
        walk(c, depth + 1, true, isSecondary, [...cont, hasFollowing], !isLast, id);
      });
    };
    for (const t of tasks) {
      if (hasParent.has(t.id) || shown.has(t.id)) continue;
      shown.add(t.id);
      walk(t.id, 0, false, false, [], false, null);
    }
    for (const t of tasks) {
      if (shown.has(t.id) || covered.has(t.id)) continue;
      shown.add(t.id);
      walk(t.id, 0, hasParent.has(t.id), false, [], false, null);
    }
    const printed = new Set(rows.map((r) => r.task.id));
    for (const row of rows) {
      if (!row.collapsed) continue;
      let n = 0;
      const stack = [...adj.get(row.task.id) || []];
      const seen = /* @__PURE__ */ new Set();
      while (stack.length) {
        const id = stack.pop();
        if (seen.has(id)) continue;
        seen.add(id);
        if (!printed.has(id)) n += 1;
        for (const c of adj.get(id) || []) stack.push(c);
      }
      row.hiddenCount = n;
    }
    return rows;
  }
  function computeDomain(visible, minBarSec) {
    const min = minBarSec || MIN_BAR;
    let lo = Infinity, hi = -Infinity, hasProgress = false;
    const now = Date.now() / 1e3;
    for (const t of visible) {
      for (const ts of [t.created_at, t.started_at, t.run_started_at, t.run_ended_at, t.completed_at]) {
        if (ts != null && Number.isFinite(ts)) {
          if (ts < lo) lo = ts;
          if (ts > hi) hi = ts;
        }
      }
      if (Array.isArray(t.runs)) {
        for (const r of t.runs) {
          if (r && r.started_at != null && Number.isFinite(r.started_at)) {
            if (r.started_at < lo) lo = r.started_at;
            if (r.started_at > hi) hi = r.started_at;
          }
          if (r && r.ended_at != null && Number.isFinite(r.ended_at)) {
            if (r.ended_at < lo) lo = r.ended_at;
            if (r.ended_at > hi) hi = r.ended_at;
          }
        }
      }
      if (t.status !== "done" && t.status !== "archived") hasProgress = true;
    }
    if (hasProgress) hi = Math.max(hi, now);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      lo = now - 6 * DAY;
      hi = now;
    }
    if (hi - lo < 7 * DAY) {
      lo = hi - 7 * DAY;
    }
    hi += min;
    return { min: lo, max: hi };
  }
  function lastActivity(task) {
    const stamps = [task.completed_at, task.run_ended_at, task.run_started_at, task.started_at, task.created_at];
    for (const run of task.runs || []) stamps.push(run.ended_at, run.started_at);
    const valid = stamps.filter((s) => typeof s === "number" && s > 0);
    return valid.length ? Math.max(...valid) : null;
  }
  function relativeAge(ts, now, units = {}) {
    const u = { now: "now", m: "m", h: "h", d: "d", w: "w", mo: "mo", y: "y", ...units };
    if (ts == null) return "";
    if (!Number.isFinite(Number(ts)) || !Number.isFinite(Number(now))) return "";
    const s = Math.max(0, now - ts);
    if (s < 60) return u.now;
    if (s < 3600) return `${Math.floor(s / 60)}${u.m}`;
    if (s < DAY) return `${Math.floor(s / 3600)}${u.h}`;
    if (s < 14 * DAY) return `${Math.floor(s / DAY)}${u.d}`;
    if (s < 60 * DAY) return `${Math.floor(s / (7 * DAY))}${u.w}`;
    if (s < 365 * DAY) return `${Math.floor(s / (30 * DAY))}${u.mo}`;
    return `${Math.floor(s / (365 * DAY))}${u.y}`;
  }
  function tickUnit(span) {
    return span <= 120 * DAY ? "day" : span <= 730 * DAY ? "week" : "month";
  }
  function ticks(min, max, unit) {
    const step = unit === "week" ? 7 * DAY : unit === "month" ? 30 * DAY : DAY;
    const out = [];
    let t = Math.floor(min / step) * step;
    while (t <= max) {
      out.push(t);
      t += step;
    }
    return out;
  }

  // src/core/graph-core.ts
  var NODE_W = 172;
  var NODE_H = 62;
  var NODE_GAP = 14;
  var RANK_GAP = 52;
  var COL_HEAD = 26;
  var COL_PAD = 8;
  var COL_GAP = 10;
  var COL_RAIL = 34;
  var idOf = (ref) => ref && typeof ref === "object" ? ref.id : ref;
  function graphNodes(tasks) {
    return (tasks || []).map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority ?? null,
      assignee: t.assignee || "",
      board: t.board || "",
      attachmentCount: t.attachment_count || 0,
      // What the bundled card shows under its title and in its footer. `summary` is the worker's own
      // last word (`latest_summary`), never the task body: the body is a spec, not a status line.
      summary: t.latest_summary || "",
      commentCount: t.comment_count || 0,
      blockKind: t.block_kind || "",
      // Kept whole: the sparkline needs them and a second fetch per node is not a thing.
      events: t.events || [],
      runs: t.runs || [],
      // The backend's own bucketed series (`/gantt` computes it in one aggregate pass), when
      // it is there: the desktop then has nothing to derive, and a 500-task board ships 24
      // small integers per touched task instead of every event.
      activity: Array.isArray(t.activity) && t.activity.length ? t.activity : null,
      startedAt: t.started_at || null,
      completedAt: t.completed_at || null,
      createdAt: t.created_at || null
    }));
  }
  function dedupeEdges(edges, { keepSelf = false } = {}) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const e of edges || []) {
      const from = idOf(e && e.from);
      const to = idOf(e && e.to);
      if (typeof from !== "string" || typeof to !== "string" || !from || !to) continue;
      if (from === to && !keepSelf) continue;
      const key = from + "\0" + to;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ from, to });
    }
    return out;
  }
  function graphEdges(tasks) {
    const edges = [];
    for (const t of tasks || []) {
      for (const p of t.parents || []) {
        const pid = idOf(p);
        if (pid) edges.push({ from: pid, to: t.id });
      }
      for (const c of t.children || []) {
        const cid = idOf(c);
        if (cid) edges.push({ from: t.id, to: cid });
      }
    }
    return dedupeEdges(edges);
  }
  function edgesWithin(nodes, edges) {
    const known = new Set((nodes || []).map((n) => typeof n === "string" ? n : n.id));
    const kept = [];
    let dangling = 0;
    for (const e of dedupeEdges(edges)) {
      if (known.has(e.from) && known.has(e.to)) kept.push(e);
      else dangling++;
    }
    return { edges: kept, dangling };
  }
  function ranks(nodes, edges, { depthCap = 4096 } = {}) {
    const ids = (nodes || []).map((n) => typeof n === "string" ? n : n.id);
    const out = new Map(ids.map((id) => [id, 0]));
    const { edges: es } = edgesWithin(ids, edges);
    const children = new Map(ids.map((id) => [id, []]));
    const indegree = new Map(ids.map((id) => [id, 0]));
    for (const e of es) {
      children.get(e.from).push(e.to);
      indegree.set(e.to, indegree.get(e.to) + 1);
    }
    const queue = ids.filter((id) => indegree.get(id) === 0).sort();
    const settled = new Set(queue);
    let head = 0;
    while (head < queue.length) {
      const id = queue[head++];
      for (const child of children.get(id)) {
        if (out.get(id) + 1 > out.get(child)) out.set(child, out.get(id) + 1);
        indegree.set(child, indegree.get(child) - 1);
        if (indegree.get(child) === 0 && !settled.has(child)) {
          settled.add(child);
          queue.push(child);
        }
      }
    }
    const topo = queue.slice();
    for (let i = topo.length - 1; i >= 0; i--) {
      const kids = (children.get(topo[i]) || []).filter((c) => settled.has(c));
      if (!kids.length) continue;
      out.set(topo[i], Math.min(...kids.map((c) => out.get(c))) - 1);
    }
    const lo = Math.min(...ids.map((id) => out.get(id)));
    if (lo !== 0) for (const id of ids) out.set(id, out.get(id) - lo);
    const leftover = ids.filter((id) => !settled.has(id));
    const cyclic = [];
    let truncated = false;
    if (leftover.length) {
      const inLeftover = new Set(leftover);
      const onLoop = /* @__PURE__ */ new Set();
      for (const id of leftover) {
        const seen = /* @__PURE__ */ new Set();
        const stack = (children.get(id) || []).filter((c) => inLeftover.has(c));
        while (stack.length) {
          const cur = stack.pop();
          if (cur === id) {
            onLoop.add(id);
            break;
          }
          if (seen.has(cur)) continue;
          seen.add(cur);
          for (const next of children.get(cur) || []) if (inLeftover.has(next)) stack.push(next);
        }
      }
      const band = Math.max(0, ...[...settled].map((id) => out.get(id))) + 1;
      for (const id of onLoop) out.set(id, Math.min(band, depthCap));
      cyclic.push(...[...onLoop].sort());
      const rest = leftover.filter((id) => !onLoop.has(id));
      const restSet = new Set(rest);
      const rounds = Math.min(rest.length + 1, depthCap);
      for (let round = 0; round < rounds && rest.length; round++) {
        let changed = false;
        for (const e of es) {
          if (!restSet.has(e.to) || !inLeftover.has(e.from)) continue;
          const candidate = Math.min(out.get(e.from) + 1, depthCap);
          if (candidate > out.get(e.to)) {
            out.set(e.to, candidate);
            changed = true;
          }
        }
        if (!changed) break;
        if (round === rounds - 1) truncated = true;
      }
    }
    return { ranks: out, cyclic, truncated };
  }
  var STATUS_ORDER = ["triage", "todo", "scheduled", "ready", "running", "review", "blocked", "done", "archived"];
  var priorityValue = (p) => typeof p === "number" ? p : Number(p) || 0;
  function rankComparator(by) {
    const title = (a, b) => String(a.title || "").localeCompare(String(b.title || ""), void 0, { numeric: true });
    return (a, b) => {
      let d = 0;
      if (by === "status") {
        const sa = STATUS_ORDER.indexOf(a.status), sb = STATUS_ORDER.indexOf(b.status);
        d = (sa < 0 ? 99 : sa) - (sb < 0 ? 99 : sb);
      } else if (by === "assignee") {
        d = String(a.assignee || "￿").localeCompare(String(b.assignee || "￿"));
      } else if (by === "priority") {
        d = priorityValue(a.priority) - priorityValue(b.priority);
      } else if (by === "updated") {
        d = (b.startedAt || 0) - (a.startedAt || 0);
      }
      if (d !== 0) return d;
      return title(a, b) || String(a.id).localeCompare(String(b.id));
    };
  }
  function reduceEdges(nodes, edges) {
    const { edges: es } = edgesWithin(nodes, edges);
    const children = /* @__PURE__ */ new Map();
    for (const e of es) {
      if (!children.has(e.from)) children.set(e.from, []);
      children.get(e.from).push(e.to);
    }
    const kept = [];
    let implied = 0;
    for (const e of es) {
      const seen = /* @__PURE__ */ new Set();
      const stack = (children.get(e.from) || []).filter((c) => c !== e.to);
      let bypass = false;
      while (stack.length) {
        const cur = stack.pop();
        if (cur === e.to) {
          bypass = true;
          break;
        }
        if (seen.has(cur)) continue;
        seen.add(cur);
        for (const next of children.get(cur) || []) stack.push(next);
      }
      if (bypass) implied++;
      else kept.push(e);
    }
    return { edges: kept, implied };
  }
  function lineage(nodes, edges, id) {
    const { edges: es } = edgesWithin(nodes, edges);
    const up = /* @__PURE__ */ new Map();
    const down = /* @__PURE__ */ new Map();
    for (const e of es) {
      if (!up.has(e.to)) up.set(e.to, []);
      up.get(e.to).push(e.from);
      if (!down.has(e.from)) down.set(e.from, []);
      down.get(e.from).push(e.to);
    }
    const walk = (start, adjacency) => {
      const seen = /* @__PURE__ */ new Set();
      const stack = [...adjacency.get(start) || []];
      while (stack.length) {
        const cur = stack.pop();
        if (seen.has(cur) || cur === start) continue;
        seen.add(cur);
        for (const next of adjacency.get(cur) || []) stack.push(next);
      }
      return seen;
    };
    return { upstream: walk(id, up), downstream: walk(id, down) };
  }
  function layoutGraph(nodes, edges, {
    arrangement = "down",
    sortBy = "status",
    // Status columns the reader has folded away. They keep their header rail — the dot, the name and
    // the count are how a folded column still says what it holds — but give up their cards and their
    // width, so the columns beside them close up.
    collapsed = [],
    // How tall a card is in the status arrangement, per task: a card with no summary does not need the
    // room one with a two-line summary needs, and in a column the empty space is what makes a short
    // list look long. Ignored by the graph arrangements, where the rows are a grid.
    heightOf = null,
    // Grouping is what makes an all-boards graph readable: layout each group on its own and
    // stack the blocks, so a board is a CONTIGUOUS, framed region instead of its members being
    // interleaved with another board's and each card needing a badge to say where it belongs.
    groupBy = null,
    groupGap = 22,
    groupHead = 52,
    groupPad = 12,
    // `nodeH` exists so the reader can ask for taller cards (two lines of title) without the
    // layout lying about it: the height is a CONSTANT the equations use, not a CSS accident, and
    // it has to travel through the rank spacing as well as the boxes.
    nodeH = NODE_H,
    // Same reasoning as `nodeH` for the width: a caller that wants three lines of title needs a
    // wider card, and the equations (rank centring, gaps) have to know it.
    nodeW = NODE_W
  } = {}) {
    const list = (nodes || []).map((n) => typeof n === "string" ? { id: n, title: n } : n);
    const keys = groupBy ? [...new Set(list.map((n) => groupBy(n)))].filter((k) => k != null && k !== "") : [];
    if (keys.length <= 1) {
      return { ...layoutOne(list, edges, arrangement, sortBy, nodeH, nodeW, collapsed, heightOf), groups: [] };
    }
    const blocks = keys.map((key) => ({
      key,
      block: layoutOne(list.filter((n) => groupBy(n) === key), edges, arrangement, sortBy, nodeH, nodeW, collapsed, heightOf)
    }));
    const inner = Math.max(...blocks.map((b) => b.block.width));
    const width = inner + groupPad * 2;
    const groups = [];
    const out = [];
    const columns = [];
    const drawnEdges = [];
    let cursor = 0;
    for (const { key, block } of blocks) {
      const h = block.height + groupHead + groupPad;
      const dx = groupPad + (inner - block.width) / 2;
      const dy = cursor + groupHead;
      for (const b of block.nodes) out.push({ ...b, x: b.x + dx, y: b.y + dy });
      for (const c of block.columns || []) columns.push({ ...c, x: c.x + dx, y: c.y + dy });
      groups.push({ key, x: 0, y: cursor, w: width, h });
      for (const e of block.edges) {
        drawnEdges.push({ ...e, x1: e.x1 + dx, y1: e.y1 + dy, x2: e.x2 + dx, y2: e.y2 + dy });
      }
      cursor += h + groupGap;
    }
    const height = cursor - groupGap;
    return {
      nodes: out,
      edges: drawnEdges,
      columns,
      groups,
      width,
      height,
      ranks: Math.max(...blocks.map((b) => b.block.ranks)),
      implied: blocks.reduce((n, b) => n + b.block.implied, 0),
      dangling: blocks.reduce((n, b) => n + b.block.dangling, 0),
      cyclic: blocks.some((b) => b.block.cyclic),
      truncated: blocks.some((b) => b.block.truncated)
    };
  }
  function arrangeRows(list, rankMap, edges, by = "status", { orderSweeps = 4, placeSweeps = 4 } = {}) {
    const cmp = rankComparator(by);
    const buckets = [];
    for (const n of list || []) {
      const r = rankMap.get(n.id) ?? 0;
      (buckets[r] = buckets[r] || []).push(n);
    }
    const rows = buckets.filter(Boolean);
    for (const row of rows) row.sort(cmp);
    const parents = new Map((list || []).map((n) => [n.id, []]));
    const children = new Map((list || []).map((n) => [n.id, []]));
    for (const e of edges || []) {
      if (!parents.has(e.to) || !children.has(e.from)) continue;
      parents.get(e.to).push(e.from);
      children.get(e.from).push(e.to);
    }
    const mean = (xs, f, dflt) => xs.length ? xs.reduce((sum, x) => sum + f(x), 0) / xs.length : dflt;
    const at = /* @__PURE__ */ new Map();
    rows.forEach((row) => row.forEach((n, i) => at.set(n.id, i)));
    for (let s = 0; s < orderSweeps; s++) {
      const nb = s % 2 ? children : parents;
      const sweep = s % 2 ? [...rows].reverse() : rows;
      for (const row of sweep) {
        const key = new Map(row.map((n) => [n.id, mean((nb.get(n.id) || []).map((id) => at.get(id)), (v) => v, at.get(n.id))]));
        row.sort((a, b) => key.get(a.id) - key.get(b.id) || at.get(a.id) - at.get(b.id));
        row.forEach((n, i) => at.set(n.id, i));
      }
    }
    const pos = /* @__PURE__ */ new Map();
    rows.forEach((row) => row.forEach((n, i) => pos.set(n.id, i - (row.length - 1) / 2)));
    for (let s = 0; s < placeSweeps; s++) {
      const sweep = s % 2 ? [...rows].reverse() : rows;
      for (const row of sweep) {
        const wish = row.map((n) => mean(
          [...parents.get(n.id) || [], ...children.get(n.id) || []].map((id) => pos.get(id)).filter((v) => v !== void 0),
          (v) => v,
          pos.get(n.id)
        ));
        const out = [];
        wish.forEach((w, i) => out.push(i ? Math.max(w, out[i - 1] + 1) : w));
        const shift = mean(wish.map((w, i) => w - out[i]), (v) => v, 0);
        row.forEach((n, i) => pos.set(n.id, out[i] + shift));
      }
    }
    const values = [...pos.values()];
    const lo = values.length ? Math.min(...values) : 0;
    return { rows, slots: new Map([...pos].map(([id, v]) => [id, v - lo])) };
  }
  function centreOverChildren(rows, pos, edges) {
    const kids = /* @__PURE__ */ new Map();
    for (const e of edges || []) {
      if (!kids.has(e.from)) kids.set(e.from, []);
      kids.get(e.from).push(e.to);
    }
    const out = new Map(pos);
    const list = rows || [];
    const where = /* @__PURE__ */ new Map();
    list.forEach((row, r) => row.forEach((n, i) => where.set(n.id, { r, i })));
    const parents = /* @__PURE__ */ new Map();
    for (const e of edges || []) {
      if (!parents.has(e.to)) parents.set(e.to, []);
      parents.get(e.to).push(e.from);
    }
    const room = (id) => {
      const spot = where.get(id);
      if (!spot) return null;
      const row = list[spot.r];
      const left = spot.i > 0 ? out.get(row[spot.i - 1].id) : -Infinity;
      const right = spot.i < row.length - 1 ? out.get(row[spot.i + 1].id) : Infinity;
      return left + 1 <= right - 1 ? { lo: left + 1, hi: right - 1 } : null;
    };
    const fit = (id, want) => {
      const r = room(id);
      if (!r) return null;
      return Math.min(Math.max(want, r.lo), r.hi);
    };
    for (let r = list.length - 1; r >= 0; r--) {
      const row = list[r];
      for (let i = 0; i < row.length; i++) {
        const id = row[i].id;
        const children = (kids.get(id) || []).filter((c) => out.has(c));
        if (!children.length) continue;
        const want = children.reduce((sum, c) => sum + out.get(c), 0) / children.length;
        if (!Number.isFinite(want)) continue;
        const target = fit(id, want);
        if (target === null) continue;
        out.set(id, target);
      }
    }
    for (const row of list) {
      for (let i = 0; i < row.length; i++) {
        const id = row[i].id;
        const children = (kids.get(id) || []).filter((c) => out.has(c));
        if (children.length !== 1) continue;
        const child = children[0];
        if (out.get(child) === out.get(id)) continue;
        if ((kids.get(child) || []).length) continue;
        if ((parents.get(child) || []).length !== 1) continue;
        const target = fit(child, out.get(id));
        if (target === null) continue;
        out.set(child, target);
      }
    }
    return out;
  }
  function components(nodes, edges) {
    const ids = (nodes || []).map((n) => n.id);
    const root = new Map(ids.map((id) => [id, id]));
    const find = (v) => {
      while (root.get(v) !== v) {
        root.set(v, root.get(root.get(v)));
        v = root.get(v);
      }
      return v;
    };
    for (const e of edges || []) {
      if (!root.has(e.from) || !root.has(e.to)) continue;
      root.set(find(e.from), find(e.to));
    }
    const groups = /* @__PURE__ */ new Map();
    for (const id of ids) {
      const r = find(id);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(id);
    }
    const linked = [];
    const singles = [];
    for (const group of groups.values()) {
      if (group.length > 1) linked.push(group);
      else singles.push(group[0]);
    }
    return { linked, singles };
  }
  function rankedOnly(list, rankMap) {
    const out = /* @__PURE__ */ new Map();
    if (!list.length) return out;
    const values = list.map((n) => rankMap.get(n.id) ?? 0);
    const lo = Math.min(...values);
    for (const n of list) out.set(n.id, (rankMap.get(n.id) ?? 0) - lo);
    return out;
  }
  function layoutOne(list, edges, arrangement, sortBy, nodeH = NODE_H, nodeW = NODE_W, collapsed = [], heightOf = null) {
    const { edges: es, dangling } = edgesWithin(list, edges);
    const { ranks: rankMap, cyclic, truncated } = ranks(list, es);
    const reduced = reduceEdges(list, es);
    let rows;
    let slots;
    let rowStatus = [];
    let quiet = false;
    let soloIds = [];
    if (arrangement === "status") {
      const cmp = rankComparator(sortBy);
      const order = ["triage", "todo", "scheduled", "ready", "running", "blocked", "review", "done", "archived"];
      const present = [...new Set((list || []).map((n) => n.status || "todo"))].sort((a, b) => {
        const ia = order.indexOf(a), ib = order.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      });
      rows = present.map((st) => (list || []).filter((n) => (n.status || "todo") === st).sort((a, b) => (rankMap.get(a.id) ?? 0) - (rankMap.get(b.id) ?? 0) || cmp(a, b)));
      rowStatus = present;
      slots = /* @__PURE__ */ new Map();
      for (const row of rows) row.forEach((n, i) => slots.set(n.id, i));
    } else if (arrangement === "compact") {
      quiet = true;
      const cmp = rankComparator(sortBy);
      const sorted = [...list || []].sort(cmp);
      const cols = Math.max(1, Math.round(Math.sqrt(Math.max(1, sorted.length) * 1.8)));
      rows = [];
      slots = /* @__PURE__ */ new Map();
      sorted.forEach((n, i) => {
        const r = Math.floor(i / cols);
        if (!rows[r]) rows[r] = [];
        rows[r].push(n);
        slots.set(n.id, i % cols);
      });
    } else {
      const { linked, singles } = components(list, es);
      const linkedSet = new Set(linked.flat());
      const layered = (list || []).filter((n) => linkedSet.has(n.id));
      soloIds = singles;
      const arranged = layered.length ? arrangeRows(layered, rankedOnly(layered, rankMap), es, sortBy) : { rows: [], slots: /* @__PURE__ */ new Map() };
      rows = arranged.rows;
      slots = arranged.slots;
    }
    slots = centreOverChildren(rows, slots, es);
    const crossAlongY = arrangement === "flow" || arrangement === "status";
    const rankStep = crossAlongY ? nodeW + RANK_GAP : nodeH + RANK_GAP;
    const crossStep = crossAlongY ? nodeH + NODE_GAP : nodeW + NODE_GAP;
    const folded = new Set(collapsed || []);
    const colWidth = nodeW + COL_PAD * 2;
    const colX = [];
    if (arrangement === "status") {
      let x = 0;
      rows.forEach((row, r) => {
        colX[r] = x;
        x += (folded.has(rowStatus[r]) ? COL_RAIL : colWidth) + COL_GAP;
      });
    }
    const boxes = /* @__PURE__ */ new Map();
    const placed = [];
    rows.forEach((row, r) => {
      if (arrangement === "status" && folded.has(rowStatus[r])) return;
      let cursorY = 0;
      for (const node of row) {
        const h = arrangement === "status" && heightOf ? heightOf(node) : nodeH;
        const cross = arrangement === "status" ? cursorY : (slots.get(node.id) ?? 0) * crossStep;
        const along = arrangement === "status" ? colX[r] + COL_PAD : r * rankStep;
        const box = crossAlongY ? { id: node.id, x: along, y: cross, w: nodeW, h, rank: r } : { id: node.id, x: cross, y: along, w: nodeW, h, rank: r };
        boxes.set(node.id, box);
        placed.push(box);
        if (arrangement === "status") cursorY += h + NODE_GAP;
      }
    });
    if (soloIds.length) {
      const byId = new Map((list || []).map((n) => [n.id, n]));
      const cmp = rankComparator(sortBy);
      const solos = soloIds.filter((id) => byId.has(id)).sort((a, b) => cmp(byId.get(a), byId.get(b)));
      const crossMin = placed.length ? Math.min(...placed.map((b) => crossAlongY ? b.y : b.x)) : 0;
      const crossMax = placed.length ? Math.max(...placed.map((b) => crossAlongY ? b.y + b.h : b.x + b.w)) : 0;
      const alongMax = placed.length ? Math.max(...placed.map((b) => crossAlongY ? b.x + b.w : b.y + b.h)) : -RANK_GAP;
      const SOLO_COLS = 5;
      const fits = Math.round((crossMax - crossMin + NODE_GAP) / crossStep) || 1;
      const cols = Math.max(1, Math.min(solos.length, Math.max(Math.min(SOLO_COLS, solos.length), fits)));
      solos.forEach((id, i) => {
        const line = Math.floor(i / cols);
        const cross = crossMin + i % cols * crossStep;
        const along = alongMax + (crossAlongY ? RANK_GAP : RANK_GAP) + line * crossStep;
        const box = crossAlongY ? { id, x: along, y: cross, w: nodeW, h: nodeH, rank: rows.length + line } : { id, x: cross, y: along, w: nodeW, h: nodeH, rank: rows.length + line };
        boxes.set(id, box);
        placed.push(box);
      });
    }
    const columns = arrangement === "status" ? rows.map((row, r) => {
      const foldedHere = folded.has(rowStatus[r]);
      const bs = row.map((n) => boxes.get(n.id)).filter(Boolean);
      if (!bs.length && !foldedHere) return null;
      const top = bs.length ? Math.min(...bs.map((b) => b.y)) : 0;
      const bottom = bs.length ? Math.max(...bs.map((b) => b.y + b.h)) : 0;
      return {
        status: rowStatus[r] || "todo",
        collapsed: foldedHere,
        x: colX[r],
        y: top - COL_HEAD,
        w: foldedHere ? COL_RAIL : colWidth,
        // A folded column has no cards to size it: it takes the tallest column's height, so the
        // rails line up with the columns beside them instead of ending in mid-air.
        h: foldedHere ? 0 : bottom - top + COL_HEAD + COL_PAD,
        count: row.length
      };
    }).filter(Boolean) : [];
    const openCols = columns.filter((c) => !c.collapsed);
    if (openCols.length) {
      const top = Math.min(...openCols.map((c) => c.y));
      const bottom = Math.max(...openCols.map((c) => c.y + c.h));
      for (const c of columns) if (c.collapsed) {
        c.y = top;
        c.h = bottom - top;
      }
    } else {
      for (const c of columns) {
        c.y = -COL_HEAD;
        c.h = COL_HEAD + COL_PAD + nodeH;
      }
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const b of placed) {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    for (const c of columns) {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y);
      maxX = Math.max(maxX, c.x + c.w);
      maxY = Math.max(maxY, c.y + c.h);
    }
    if (!placed.length && !columns.length) {
      minX = 0;
      minY = 0;
      maxX = 0;
      maxY = 0;
    }
    for (const b of placed) {
      b.x -= minX;
      b.y -= minY;
    }
    for (const c of columns) {
      c.x -= minX;
      c.y -= minY;
    }
    const drawn = [];
    if (!quiet) {
      for (const e of reduced.edges) {
        const a = boxes.get(e.from), b = boxes.get(e.to);
        if (!a || !b) continue;
        drawn.push(crossAlongY ? { from: e.from, to: e.to, x1: a.x + a.w, y1: a.y + a.h / 2, x2: b.x, y2: b.y + b.h / 2 } : { from: e.from, to: e.to, x1: a.x + a.w / 2, y1: a.y + a.h, x2: b.x + b.w / 2, y2: b.y });
      }
    }
    return {
      nodes: placed,
      edges: drawn,
      columns,
      width: maxX - minX,
      height: maxY - minY,
      ranks: rows.length,
      implied: reduced.implied,
      dangling,
      cyclic,
      truncated,
      quiet
    };
  }

  // src/web-dashboard.tsx
  var SDK = typeof window !== "undefined" ? window.__HERMES_PLUGIN_SDK__ : null;
  var PLUGINS = typeof window !== "undefined" ? window.__HERMES_PLUGINS__ : null;
  if (!SDK || !PLUGINS) {
    if (typeof console !== "undefined") {
      console.warn("[kanban-gantt] dashboard SDK unavailable; page not registered");
    }
  } else {
    let readStorage = function(key, fallback) {
      try {
        const val = localStorage.getItem(STORAGE_PREFIX + key);
        return val != null ? val : fallback;
      } catch {
        return fallback;
      }
    }, writeStorage = function(key, value) {
      try {
        localStorage.setItem(STORAGE_PREFIX + key, value);
      } catch {
      }
    }, toneFor = function(status) {
      return STATUS_DOT[status] || "#94a3b8";
    }, resolveWebBarTone = function(rawTone, status) {
      if (rawTone && /^#[0-9a-fA-F]{6}$/.test(rawTone.trim())) {
        return rawTone.trim();
      }
      return toneFor(status);
    }, hexAlpha = function(hexColor, alphaHex) {
      const clean = resolveWebBarTone(hexColor, "todo");
      return `${clean}${alphaHex}`;
    }, formatDurationShort = function(sec) {
      const s = Math.max(0, Math.round(sec));
      if (s < 60) return `${s}s`;
      if (s < 3600) return `${Math.round(s / 60)}m`;
      if (s < DAY) {
        const hrs = Math.floor(s / 3600);
        const mins = Math.round(s % 3600 / 60);
        return mins > 0 && hrs < 6 ? `${hrs}h ${mins}m` : `${hrs}h`;
      }
      const days = Math.floor(s / DAY);
      const remHrs = Math.round(s % DAY / 3600);
      return remHrs > 0 && days < 7 ? `${days}d ${remHrs}h` : `${days}d`;
    }, webTaskBars = function(task, now) {
      const coreBars = taskBars(task, now) || [];
      const isQueuedOpen = task.status === "todo" || task.status === "ready" || task.status === "scheduled" || task.status === "triage";
      if (isQueuedOpen) {
        const created = task.created_at ?? now;
        const hasRealRuns = Array.isArray(task.runs) && task.runs.some((r) => r && r.started_at != null);
        if (!hasRealRuns) {
          return [
            {
              t0: created,
              t1: Math.max(created + 1800, now),
              kind: "queued-wait",
              tone: toneFor(task.status)
            }
          ];
        }
        const lastEnd = coreBars.reduce((mx, b) => Math.max(mx, b.t1 ?? b.t0 ?? 0), created);
        if (lastEnd < now) {
          return [
            ...coreBars,
            {
              t0: lastEnd,
              t1: Math.max(lastEnd + 1800, now),
              kind: "queued-wait",
              tone: toneFor(task.status)
            }
          ];
        }
      }
      return coreBars;
    }, sortTasksActiveFirst = function(tasks) {
      return [...tasks].sort((a, b) => {
        const ra = STATUS_PRIORITY_RANK[a.status] ?? 7;
        const rb = STATUS_PRIORITY_RANK[b.status] ?? 7;
        if (ra !== rb) return ra - rb;
        const la = lastActivity(a) ?? a.created_at ?? 0;
        const lb = lastActivity(b) ?? b.created_at ?? 0;
        if (lb !== la) return lb - la;
        return String(a.id || "").localeCompare(String(b.id || ""));
      });
    }, formatRelation = function(rel) {
      if (!rel) return "";
      return RELATION_LABELS[rel] || rel.replace(/_/g, " ");
    }, formatStamp = function(ts) {
      if (!ts || !Number.isFinite(ts)) return "—";
      try {
        return new Date(Number(ts) * 1e3).toLocaleString();
      } catch {
        return "—";
      }
    }, projectTaskEdges = function(tasks, edgeMode) {
      return (tasks || []).map((t) => {
        if (edgeMode === "lineage" && Array.isArray(t.lineage_parents)) {
          return {
            ...t,
            exec_parents: t.parents || [],
            exec_children: t.children || [],
            parents: t.lineage_parents,
            children: t.lineage_children || []
          };
        }
        return {
          ...t,
          exec_parents: t.parents || [],
          exec_children: t.children || [],
          parents: t.parents || [],
          children: t.children || []
        };
      });
    }, StatusPill = function({ status }) {
      const color = toneFor(status);
      return /* @__PURE__ */ h(
        "span",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: "5px",
            padding: "2px 8px",
            borderRadius: "999px",
            fontSize: "11px",
            fontWeight: 600,
            border: `1px solid ${color}55`,
            backgroundColor: `${color}18`,
            color
          }
        },
        /* @__PURE__ */ h(
          "span",
          {
            style: {
              width: "6px",
              height: "6px",
              borderRadius: "999px",
              backgroundColor: color
            }
          }
        ),
        STATUS_LABELS[status] || status || "unknown"
      );
    }, PrefixBadge = function({ label }) {
      if (!label) return null;
      return /* @__PURE__ */ h(
        "span",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            padding: "1px 6px",
            borderRadius: "4px",
            fontSize: "10.5px",
            fontWeight: 600,
            backgroundColor: "rgba(99, 102, 241, 0.14)",
            border: "1px solid rgba(99, 102, 241, 0.35)",
            color: "#818cf8",
            whiteSpace: "nowrap"
          }
        },
        label
      );
    }, RelationChip = function({ relation }) {
      const text = formatRelation(relation);
      if (!text || text === "task link") return null;
      return /* @__PURE__ */ h(
        "span",
        {
          style: {
            display: "inline-flex",
            alignItems: "center",
            padding: "0 5px",
            borderRadius: "4px",
            fontSize: "10px",
            fontFamily: "monospace",
            backgroundColor: "rgba(148, 163, 184, 0.12)",
            border: "1px solid rgba(148, 163, 184, 0.25)",
            color: "var(--text-tertiary, #94a3b8)",
            whiteSpace: "nowrap"
          }
        },
        text
      );
    }, Segmented = function({
      options,
      value,
      onChange,
      ariaLabel
    }) {
      return /* @__PURE__ */ h(
        "div",
        {
          role: "group",
          "aria-label": ariaLabel,
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: "2px",
            padding: "2px",
            borderRadius: "6px",
            backgroundColor: "rgba(148, 163, 184, 0.14)",
            border: "1px solid rgba(148, 163, 184, 0.2)"
          }
        },
        options.map((opt) => {
          const active = opt.id === value;
          return /* @__PURE__ */ h(
            "button",
            {
              key: opt.id,
              type: "button",
              title: opt.hint || opt.label,
              "aria-pressed": active,
              onClick: () => onChange(opt.id),
              style: {
                display: "inline-flex",
                alignItems: "center",
                gap: "5px",
                padding: "4px 10px",
                borderRadius: "4px",
                fontSize: "12px",
                fontWeight: active ? 600 : 500,
                border: "none",
                cursor: "pointer",
                backgroundColor: active ? "var(--bg-elevated, rgba(30, 41, 59, 0.95))" : "transparent",
                color: active ? "var(--text-primary, #f8fafc)" : "var(--text-secondary, #94a3b8)",
                boxShadow: active ? "0 1px 2px rgba(0,0,0,0.2)" : "none"
              }
            },
            /* @__PURE__ */ h("span", null, opt.label),
            opt.badge != null ? /* @__PURE__ */ h("span", { style: { opacity: 0.75, fontSize: "11px", fontVariantNumeric: "tabular-nums" } }, "· ", opt.badge) : null
          );
        })
      );
    }, InitiativesView = function({
      initiatives,
      tasksById,
      now,
      selectedTaskId,
      onOpenTask,
      showArchived,
      scope,
      search
    }) {
      const [expandedIds, setExpandedIds] = useState({});
      const filtered = useMemo(() => {
        const q = (search || "").trim().toLowerCase();
        return (initiatives || []).filter((init) => {
          if (!showArchived && init.open_cards === 0 && init.status === "archived") {
            return false;
          }
          if (scope === "open" && init.open_cards === 0) return false;
          if (scope === "running" && !(init.counts?.running > 0)) return false;
          if (scope === "blocked" && !(init.counts?.blocked > 0)) return false;
          if (!q) return true;
          if (String(init.initiative || "").toLowerCase().includes(q) || String(init.title || "").toLowerCase().includes(q) || String(init.origin_id || "").toLowerCase().includes(q) || String(init.purpose || "").toLowerCase().includes(q) || String(init.problem || "").toLowerCase().includes(q)) {
            return true;
          }
          return (init.task_ids || []).some((tid) => {
            const t = tasksById.get(tid);
            return t && matchesSearch(t, q);
          });
        });
      }, [initiatives, showArchived, scope, search, tasksById]);
      if (!filtered.length) {
        return /* @__PURE__ */ h(
          "div",
          {
            style: {
              padding: "40px 24px",
              textAlign: "center",
              border: "1px dashed rgba(148,163,184,0.28)",
              borderRadius: "8px",
              color: "var(--text-secondary, #94a3b8)"
            }
          },
          /* @__PURE__ */ h("div", { style: { fontSize: "14px", fontWeight: 600, marginBottom: "6px" } }, "No matching initiatives for the current filter"),
          /* @__PURE__ */ h("div", { style: { fontSize: "12.5px", opacity: 0.8 } }, "Switch Scope to “All” or enable “Show archived” to inspect completed Spark trees.")
        );
      }
      return /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "12px" } }, filtered.map((init, initIdx) => {
        const isOpen = expandedIds[init.id] ?? (initIdx < 5 && init.open_cards > 0);
        const memberTasks = (init.task_ids || []).map((tid) => tasksById.get(tid)).filter(Boolean).map((t) => ({
          ...t,
          parents: t.lineage_parents || t.parents || [],
          children: t.lineage_children || t.children || []
        }));
        const rows = isOpen ? treeRows(memberTasks, { search }) : [];
        const doneCount = (init.counts?.done || 0) + (init.counts?.archived || 0);
        const pct = init.total_cards > 0 ? Math.round(doneCount / init.total_cards * 100) : 0;
        const shown = titleParts(init.title || init.origin_id, true);
        return /* @__PURE__ */ h(
          "div",
          {
            key: init.id,
            "data-initiative-id": init.id,
            style: {
              border: "1px solid rgba(148, 163, 184, 0.24)",
              borderRadius: "8px",
              backgroundColor: "var(--bg-card, rgba(15, 23, 42, 0.55))",
              overflow: "hidden"
            }
          },
          /* @__PURE__ */ h(
            "div",
            {
              style: {
                padding: "12px 14px",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
                borderBottom: isOpen ? "1px solid rgba(148, 163, 184, 0.16)" : "none"
              }
            },
            /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" } }, /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0, flex: "1 1 320px", flexWrap: "wrap" } }, /* @__PURE__ */ h(
              "button",
              {
                type: "button",
                onClick: () => setExpandedIds((prev) => ({ ...prev, [init.id]: !isOpen })),
                style: {
                  width: "22px",
                  height: "22px",
                  borderRadius: "4px",
                  border: "1px solid rgba(148, 163, 184, 0.3)",
                  background: "transparent",
                  color: "inherit",
                  cursor: "pointer",
                  fontWeight: 700,
                  fontSize: "12px"
                },
                title: isOpen ? "Collapse descendant tree" : "Expand descendant tree"
              },
              isOpen ? "−" : "+"
            ), /* @__PURE__ */ h(PrefixBadge, { label: init.initiative }), /* @__PURE__ */ h(
              "button",
              {
                type: "button",
                onClick: () => onOpenTask(init.origin_id),
                style: {
                  background: "transparent",
                  border: "none",
                  padding: 0,
                  color: "var(--text-primary, #f8fafc)",
                  fontWeight: 600,
                  fontSize: "14px",
                  cursor: "pointer",
                  textAlign: "left"
                },
                title: "Open originating Spark card"
              },
              shown.text || init.title
            ), /* @__PURE__ */ h(
              "span",
              {
                style: {
                  fontFamily: "monospace",
                  fontSize: "11px",
                  color: "var(--text-tertiary, #94a3b8)",
                  padding: "1px 5px",
                  borderRadius: "4px",
                  backgroundColor: "rgba(148,163,184,0.1)"
                },
                title: "Originating Spark card ID"
              },
              "Spark ",
              init.origin_id
            ), /* @__PURE__ */ h(StatusPill, { status: init.status })), /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "11.5px" } }, Object.entries(init.counts || {}).map(([st, cnt]) => /* @__PURE__ */ h(
              "span",
              {
                key: st,
                style: {
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  color: toneFor(st),
                  fontWeight: 600
                }
              },
              STATUS_LABELS[st] || st,
              ": ",
              String(cnt)
            )), /* @__PURE__ */ h("span", { style: { color: "var(--text-tertiary, #94a3b8)" } }, "· ", init.total_cards, " card", init.total_cards === 1 ? "" : "s", " (", pct, "% complete)"), init.last_activity_at ? /* @__PURE__ */ h("span", { style: { color: "var(--text-tertiary, #94a3b8)" } }, "· active ", relativeAge(init.last_activity_at, now, { now: "now", m: "m", h: "h", d: "d", w: "w", mo: "mo", y: "y" }), " ago") : null)),
            init.problem || init.purpose ? /* @__PURE__ */ h(
              "div",
              {
                style: {
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
                  gap: "8px",
                  padding: "8px 10px",
                  borderRadius: "6px",
                  backgroundColor: "rgba(148, 163, 184, 0.07)",
                  fontSize: "12px",
                  lineHeight: 1.45
                }
              },
              init.problem ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("span", { style: { fontWeight: 600, color: "var(--text-secondary, #cbd5e1)" } }, "Why Now / Problem: "), /* @__PURE__ */ h("span", { style: { color: "var(--text-secondary, #94a3b8)" } }, init.problem)) : null,
              init.purpose ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("span", { style: { fontWeight: 600, color: "var(--text-secondary, #cbd5e1)" } }, "Scope / Intent: "), /* @__PURE__ */ h("span", { style: { color: "var(--text-secondary, #94a3b8)" } }, init.purpose)) : null
            ) : null
          ),
          isOpen ? /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column" } }, rows.map((row, idx) => {
            const t = row.task;
            const tShown = titleParts(t.title, true);
            const isSelected = selectedTaskId === t.id;
            const isSpark = t.id === init.origin_id;
            return /* @__PURE__ */ h(
              "div",
              {
                key: row.secondary ? `${t.id}@${row.parentId}` : t.id,
                onClick: () => onOpenTask(t.id),
                style: {
                  display: "grid",
                  gridTemplateColumns: "minmax(260px, 2fr) 120px 105px 72px minmax(160px, 1.4fr)",
                  alignItems: "center",
                  gap: "8px",
                  padding: "7px 14px",
                  cursor: "pointer",
                  borderTop: idx === 0 ? "none" : "1px solid rgba(148, 163, 184, 0.1)",
                  backgroundColor: isSelected ? "rgba(99, 102, 241, 0.16)" : idx % 2 === 1 ? "rgba(148, 163, 184, 0.03)" : "transparent"
                }
              },
              /* @__PURE__ */ h(
                "div",
                {
                  style: {
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    paddingLeft: `${row.depth * 18}px`,
                    minWidth: 0
                  }
                },
                row.depth > 0 ? /* @__PURE__ */ h("span", { style: { color: "rgba(148,163,184,0.55)", fontFamily: "monospace", fontSize: "12px" } }, row.lastSibling ? "└─" : "├─") : null,
                isSpark ? /* @__PURE__ */ h(
                  "span",
                  {
                    style: {
                      fontSize: "10px",
                      fontWeight: 700,
                      padding: "0 5px",
                      borderRadius: "3px",
                      backgroundColor: "rgba(245, 158, 11, 0.18)",
                      color: "#fbbf24",
                      border: "1px solid rgba(245, 158, 11, 0.35)"
                    }
                  },
                  "SPARK"
                ) : /* @__PURE__ */ h(RelationChip, { relation: t.lineage_relation }),
                /* @__PURE__ */ h(
                  "span",
                  {
                    style: {
                      fontSize: "12.5px",
                      fontWeight: isSpark || t.status === "running" ? 600 : 400,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap"
                    },
                    title: t.title
                  },
                  tShown.text || t.title
                ),
                /* @__PURE__ */ h("span", { style: { fontFamily: "monospace", fontSize: "10.5px", opacity: 0.6, flexShrink: 0 } }, shortId(t.id))
              ),
              /* @__PURE__ */ h("div", { style: { fontSize: "11.5px", color: "var(--text-secondary, #94a3b8)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, t.assignee || /* @__PURE__ */ h("span", { style: { opacity: 0.5, fontStyle: "italic" } }, "unassigned")),
              /* @__PURE__ */ h("div", null, /* @__PURE__ */ h(StatusPill, { status: t.status })),
              /* @__PURE__ */ h("div", { style: { fontSize: "11px", color: "var(--text-tertiary, #94a3b8)", textAlign: "right", fontVariantNumeric: "tabular-nums" } }, relativeAge(lastActivity(t), now, { now: "now", m: "m", h: "h", d: "d", w: "w", mo: "mo", y: "y" })),
              /* @__PURE__ */ h(
                "div",
                {
                  style: {
                    fontSize: "11.5px",
                    color: "var(--text-tertiary, #94a3b8)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  },
                  title: t.latest_summary || t.purpose || ""
                },
                t.latest_summary || t.purpose || "—"
              )
            );
          })) : null
        );
      }));
    }, wakeLabel = function(wakeAt, now) {
      const at = Number(wakeAt);
      if (!Number.isFinite(at) || at <= 0) return "";
      if (at >= now) {
        const until = relativeAge(now, at, AGE_UNITS);
        return until === AGE_UNITS.now ? "wakes now" : `wakes in ${until}`;
      }
      const late = relativeAge(at, now, AGE_UNITS);
      return late === AGE_UNITS.now ? "wake due now" : `wake ${late} overdue`;
    }, waitingOnIds = function(task, tasksById) {
      if (Array.isArray(task.waiting_on)) return task.waiting_on;
      const parents = task.exec_parents || task.parents || [];
      return parents.filter((id) => {
        const parent = tasksById.get(id);
        return parent && !FINISHED_STATUSES.has(parent.status);
      });
    }, finishedPrerequisites = function(task, tasksById) {
      const parents = task.exec_parents || task.parents || [];
      return parents.map((id) => tasksById.get(id)).filter((parent) => parent && FINISHED_STATUSES.has(parent.status));
    }, CardChip = function({ task, id, onOpenTask }) {
      const title = task ? titleParts(task.title, true).text || task.title || id : id;
      const status = task?.status || "";
      return /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          title: `${id}${status ? ` (${STATUS_LABELS[status] || status})` : ""}: ${title}`,
          onClick: (e) => {
            e.stopPropagation();
            onOpenTask(id);
          },
          style: {
            display: "inline-flex",
            alignItems: "center",
            gap: "4px",
            maxWidth: "100%",
            padding: "1px 6px",
            borderRadius: "4px",
            border: `1px solid ${hexAlpha(toneFor(status), "55")}`,
            backgroundColor: hexAlpha(toneFor(status), "14"),
            color: "var(--text-secondary, #cbd5e1)",
            fontSize: "10.5px",
            cursor: "pointer"
          }
        },
        /* @__PURE__ */ h("span", { style: { width: "6px", height: "6px", borderRadius: "999px", backgroundColor: toneFor(status), flexShrink: 0 } }),
        /* @__PURE__ */ h("span", { style: { fontFamily: "monospace", flexShrink: 0 } }, shortId(id)),
        /* @__PURE__ */ h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, title)
      );
    }, GroupsView = function({
      groups,
      tasksById,
      now,
      selectedTaskId,
      onOpenTask,
      matchTask
    }) {
      const [collapsed, setCollapsed] = useState({});
      const [openPrereqs, setOpenPrereqs] = useState({});
      return /* @__PURE__ */ h(
        "div",
        {
          "data-groups-view": "true",
          style: {
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
            gap: "12px",
            alignItems: "start"
          }
        },
        (groups || []).map((group) => {
          const tone = resolveWebBarTone(group.tone, "todo");
          const members = (group.task_ids || []).map((id) => tasksById.get(id)).filter((task) => task && matchTask(task));
          const isCollapsed = Boolean(collapsed[group.id]);
          return /* @__PURE__ */ h(
            "section",
            {
              key: group.id,
              "data-group-id": group.id,
              style: {
                border: "1px solid rgba(148, 163, 184, 0.24)",
                borderTop: `3px solid ${tone}`,
                borderRadius: "8px",
                backgroundColor: "var(--bg-card, rgba(15, 23, 42, 0.55))",
                overflow: "hidden"
              }
            },
            /* @__PURE__ */ h(
              "button",
              {
                type: "button",
                onClick: () => setCollapsed((prev) => ({ ...prev, [group.id]: !isCollapsed })),
                title: isCollapsed ? "Show cards" : "Hide cards",
                style: {
                  display: "flex",
                  flexDirection: "column",
                  gap: "3px",
                  width: "100%",
                  padding: "10px 12px",
                  border: "none",
                  background: "transparent",
                  color: "inherit",
                  textAlign: "left",
                  cursor: "pointer"
                }
              },
              /* @__PURE__ */ h("span", { style: { display: "flex", alignItems: "center", gap: "8px" } }, /* @__PURE__ */ h("span", { style: { fontSize: "13.5px", fontWeight: 700 } }, group.label || group.id), /* @__PURE__ */ h("span", { style: { fontSize: "13px", fontWeight: 700, color: tone, fontVariantNumeric: "tabular-nums" } }, members.length), /* @__PURE__ */ h("span", { style: { marginLeft: "auto", fontSize: "11px", opacity: 0.6 } }, isCollapsed ? "+" : "−")),
              group.description ? /* @__PURE__ */ h("span", { style: { fontSize: "11px", color: "var(--text-tertiary, #94a3b8)", lineHeight: 1.35 } }, group.description) : null
            ),
            isCollapsed ? null : /* @__PURE__ */ h("div", { style: { maxHeight: "72vh", overflowY: "auto" } }, members.length === 0 ? /* @__PURE__ */ h("div", { style: { padding: "10px 12px", fontSize: "11.5px", color: "var(--text-tertiary, #94a3b8)" } }, "Nothing here.") : null, members.map((task) => {
              const shown = titleParts(task.title, true);
              const waits = waitingOnIds(task, tasksById);
              const finished = finishedPrerequisites(task, tasksById);
              const showFinished = Boolean(openPrereqs[`${group.id}:${task.id}`]);
              const wake = wakeLabel(task.wake_at, now);
              return /* @__PURE__ */ h(
                "div",
                {
                  key: task.id,
                  "data-group-task": task.id,
                  onClick: () => onOpenTask(task.id),
                  style: {
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                    padding: "8px 12px",
                    cursor: "pointer",
                    borderTop: "1px solid rgba(148, 163, 184, 0.12)",
                    backgroundColor: selectedTaskId === task.id ? "rgba(99, 102, 241, 0.16)" : "transparent"
                  }
                },
                /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "flex-start", gap: "6px" } }, /* @__PURE__ */ h(StatusPill, { status: task.status }), /* @__PURE__ */ h(
                  "span",
                  {
                    title: task.title,
                    style: { fontSize: "12.5px", fontWeight: 600, lineHeight: 1.35, minWidth: 0, overflowWrap: "anywhere" }
                  },
                  shown.text || task.title
                )),
                /* @__PURE__ */ h("div", { style: { display: "flex", flexWrap: "wrap", gap: "6px", fontSize: "11px", color: "var(--text-tertiary, #94a3b8)" } }, /* @__PURE__ */ h("span", { style: { fontFamily: "monospace" } }, shortId(task.id)), /* @__PURE__ */ h("span", null, task.assignee || "unassigned"), /* @__PURE__ */ h("span", null, "· ", relativeAge(lastActivity(task), now, AGE_UNITS) || "—"), wake ? /* @__PURE__ */ h("span", { style: { color: tone } }, "· ", wake) : null),
                task.group_note ? /* @__PURE__ */ h("div", { style: { fontSize: "11.5px", lineHeight: 1.4, color: "var(--text-secondary, #cbd5e1)", overflowWrap: "anywhere" } }, task.group_note) : null,
                waits.length > 0 ? /* @__PURE__ */ h("div", { style: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { fontSize: "10.5px", color: "var(--text-tertiary, #94a3b8)" } }, "Waiting on"), waits.map((id) => /* @__PURE__ */ h(CardChip, { key: id, id, task: tasksById.get(id), onOpenTask }))) : null,
                finished.length > 0 ? /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "3px" } }, /* @__PURE__ */ h(
                  "button",
                  {
                    type: "button",
                    "data-finished-prerequisites": task.id,
                    onClick: (e) => {
                      e.stopPropagation();
                      const key = `${group.id}:${task.id}`;
                      setOpenPrereqs((prev) => ({ ...prev, [key]: !showFinished }));
                    },
                    style: {
                      alignSelf: "flex-start",
                      padding: 0,
                      border: "none",
                      background: "transparent",
                      color: "var(--text-tertiary, #94a3b8)",
                      fontSize: "10.5px",
                      cursor: "pointer"
                    }
                  },
                  `${showFinished ? "▾" : "▸"} ${finished.length} finished prerequisite${finished.length === 1 ? "" : "s"}`
                ), showFinished ? /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "3px", paddingLeft: "12px" } }, finished.map((parent) => /* @__PURE__ */ h(CardChip, { key: parent.id, id: parent.id, task: parent, onOpenTask }))) : null) : null
              );
            }))
          );
        })
      );
    }, WebGraphView = function({
      tasks,
      selectedId,
      onOpenTask
    }) {
      const [arrangement, setArrangement] = useState(() => readStorage("graphArrange", "down"));
      const [zoom, setZoom] = useState(1);
      const changeArrange = (next) => {
        setArrangement(next);
        writeStorage("graphArrange", next);
      };
      const MAX_GRAPH_NODES = 240;
      const { layout, nodesById, activeSet, truncatedFrom } = useMemo(() => {
        const capped = tasks.length > MAX_GRAPH_NODES ? sortTasksActiveFirst(tasks).slice(0, MAX_GRAPH_NODES) : tasks;
        const nodes = graphNodes(capped);
        const edges = graphEdges(capped);
        const cardW = NODE_W + 36;
        const cardH = NODE_H + 18;
        const computed = layoutGraph(nodes, edges, {
          arrangement,
          sortBy: "status",
          nodeW: cardW,
          nodeH: cardH
        });
        const map = new Map(capped.map((t) => [t.id, t]));
        let highlighted = null;
        if (selectedId && map.has(selectedId)) {
          const lin = lineage(nodes, edges, selectedId);
          highlighted = /* @__PURE__ */ new Set([selectedId, ...lin.upstream, ...lin.downstream]);
        }
        return {
          layout: computed,
          nodesById: map,
          activeSet: highlighted,
          truncatedFrom: tasks.length > MAX_GRAPH_NODES ? tasks.length : 0
        };
      }, [tasks, arrangement, selectedId]);
      if (!tasks.length) {
        return /* @__PURE__ */ h("div", { style: { padding: "36px", textAlign: "center", color: "var(--text-secondary, #94a3b8)" } }, "No tasks match the current filter.");
      }
      const pad = 28;
      const canvasW = Math.max(480, (layout.width || 480) + pad * 2);
      const canvasH = Math.max(320, (layout.height || 320) + pad * 2);
      return /* @__PURE__ */ h(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "8px",
            border: "1px solid rgba(148,163,184,0.24)",
            borderRadius: "8px",
            backgroundColor: "var(--bg-card, rgba(15, 23, 42, 0.5))",
            overflow: "hidden"
          }
        },
        /* @__PURE__ */ h(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "8px 12px",
              borderBottom: "1px solid rgba(148,163,184,0.16)",
              flexWrap: "wrap",
              gap: "8px"
            }
          },
          /* @__PURE__ */ h(
            Segmented,
            {
              ariaLabel: "Graph arrangement",
              value: arrangement,
              onChange: changeArrange,
              options: [
                { id: "down", label: "Top → Down" },
                { id: "flow", label: "Left → Right" },
                { id: "status", label: "By Status" },
                { id: "compact", label: "Compact Grid" }
              ]
            }
          ),
          /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px" } }, /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              onClick: () => setZoom((z) => Math.max(0.4, Math.round((z - 0.15) * 100) / 100)),
              style: { padding: "2px 8px", borderRadius: "4px", border: "1px solid rgba(148,163,184,0.3)", background: "transparent", color: "inherit", cursor: "pointer" }
            },
            "−"
          ), /* @__PURE__ */ h("span", { style: { minWidth: "44px", textAlign: "center", fontVariantNumeric: "tabular-nums" } }, Math.round(zoom * 100), "%"), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              onClick: () => setZoom((z) => Math.min(1.8, Math.round((z + 0.15) * 100) / 100)),
              style: { padding: "2px 8px", borderRadius: "4px", border: "1px solid rgba(148,163,184,0.3)", background: "transparent", color: "inherit", cursor: "pointer" }
            },
            "+"
          ), /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              onClick: () => setZoom(1),
              style: { padding: "2px 8px", borderRadius: "4px", border: "1px solid rgba(148,163,184,0.3)", background: "transparent", color: "inherit", cursor: "pointer" }
            },
            "100%"
          ), /* @__PURE__ */ h("span", { style: { marginLeft: "8px", color: "var(--text-tertiary, #94a3b8)", fontSize: "11.5px" } }, layout.nodes.length, " nodes · ", layout.edges.length, " edges", layout.implied ? ` (${layout.implied} transitive hidden)` : "", truncatedFrom ? ` · capped from ${truncatedFrom} (narrow by Initiative or Search)` : ""))
        ),
        /* @__PURE__ */ h("div", { style: { overflow: "auto", maxHeight: "72vh", position: "relative" } }, /* @__PURE__ */ h(
          "div",
          {
            style: {
              width: `${Math.round(canvasW * zoom)}px`,
              height: `${Math.round(canvasH * zoom)}px`,
              position: "relative"
            }
          },
          /* @__PURE__ */ h(
            "div",
            {
              style: {
                width: `${canvasW}px`,
                height: `${canvasH}px`,
                transform: `scale(${zoom})`,
                transformOrigin: "0 0",
                position: "relative"
              }
            },
            /* @__PURE__ */ h(
              "svg",
              {
                width: canvasW,
                height: canvasH,
                style: { position: "absolute", inset: 0, pointerEvents: "none" }
              },
              /* @__PURE__ */ h("defs", null, /* @__PURE__ */ h(
                "marker",
                {
                  id: "kg-web-arrow",
                  viewBox: "0 0 10 10",
                  refX: "8",
                  refY: "5",
                  markerWidth: "6",
                  markerHeight: "6",
                  orient: "auto-start-reverse"
                },
                /* @__PURE__ */ h("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "#64748b" })
              ), /* @__PURE__ */ h(
                "marker",
                {
                  id: "kg-web-arrow-hi",
                  viewBox: "0 0 10 10",
                  refX: "8",
                  refY: "5",
                  markerWidth: "6",
                  markerHeight: "6",
                  orient: "auto-start-reverse"
                },
                /* @__PURE__ */ h("path", { d: "M 0 1 L 10 5 L 0 9 z", fill: "#818cf8" })
              )),
              (layout.edges || []).map((e, idx) => {
                const x1 = e.x1 + pad;
                const y1 = e.y1 + pad;
                const x2 = e.x2 + pad;
                const y2 = e.y2 + pad;
                const hi = activeSet ? activeSet.has(e.from) && activeSet.has(e.to) : false;
                const dimmed = activeSet && !hi;
                const d = arrangement === "flow" || arrangement === "status" ? `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}` : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`;
                return /* @__PURE__ */ h(
                  "path",
                  {
                    key: `${e.from}->${e.to}:${idx}`,
                    d,
                    fill: "none",
                    stroke: hi ? "#818cf8" : "#64748b",
                    strokeWidth: hi ? 2 : 1.35,
                    strokeOpacity: dimmed ? 0.2 : 0.75,
                    markerEnd: hi ? "url(#kg-web-arrow-hi)" : "url(#kg-web-arrow)"
                  }
                );
              })
            ),
            (layout.columns || []).map((col) => /* @__PURE__ */ h(
              "div",
              {
                key: `col:${col.status}`,
                style: {
                  position: "absolute",
                  left: `${col.x + pad}px`,
                  top: `${col.y + pad}px`,
                  width: `${col.w}px`,
                  height: `${col.h}px`,
                  borderRadius: "8px",
                  border: "1px solid rgba(148,163,184,0.18)",
                  backgroundColor: "rgba(148,163,184,0.04)",
                  padding: "6px 8px",
                  fontSize: "11px",
                  fontWeight: 600,
                  color: toneFor(col.status)
                }
              },
              STATUS_LABELS[col.status] || col.status,
              " · ",
              col.count
            )),
            (layout.nodes || []).map((n) => {
              const raw = nodesById.get(n.id) || n;
              const shown = titleParts(raw.title || n.id, true);
              const isSelected = selectedId === n.id;
              const dimmed = activeSet && !activeSet.has(n.id);
              const tone = toneFor(raw.status);
              return /* @__PURE__ */ h(
                "div",
                {
                  key: n.id,
                  "data-web-graph-node": n.id,
                  onClick: () => onOpenTask(n.id),
                  style: {
                    position: "absolute",
                    left: `${n.x + pad}px`,
                    top: `${n.y + pad}px`,
                    width: `${n.w}px`,
                    height: `${n.h}px`,
                    borderRadius: "6px",
                    border: isSelected ? "2px solid #818cf8" : "1px solid rgba(148,163,184,0.28)",
                    borderLeft: `5px solid ${tone}`,
                    backgroundColor: "var(--bg-elevated, #0f172a)",
                    padding: "6px 8px",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: "space-between",
                    cursor: "pointer",
                    opacity: dimmed ? 0.32 : 1,
                    boxShadow: isSelected ? "0 0 0 3px rgba(129,140,248,0.25)" : "0 1px 3px rgba(0,0,0,0.25)",
                    overflow: "hidden"
                  },
                  title: `${raw.title} (${n.id})`
                },
                /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "4px", minWidth: 0 } }, raw.initiative || shown.prefix ? /* @__PURE__ */ h(
                  "span",
                  {
                    style: {
                      fontSize: "9.5px",
                      fontWeight: 600,
                      padding: "0 4px",
                      borderRadius: "3px",
                      backgroundColor: "rgba(99,102,241,0.16)",
                      color: "#a5b4fc",
                      maxWidth: "92px",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                      flexShrink: 0
                    }
                  },
                  raw.initiative || shown.prefix
                ) : null, /* @__PURE__ */ h(RelationChip, { relation: raw.lineage_relation })),
                /* @__PURE__ */ h(
                  "div",
                  {
                    style: {
                      fontSize: "11.5px",
                      fontWeight: 600,
                      lineHeight: 1.28,
                      color: "var(--text-primary, #f8fafc)",
                      display: "-webkit-box",
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: "vertical",
                      overflow: "hidden"
                    }
                  },
                  shown.text || raw.title
                ),
                /* @__PURE__ */ h(
                  "div",
                  {
                    style: {
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "6px",
                      fontSize: "10px",
                      color: "var(--text-tertiary, #94a3b8)"
                    }
                  },
                  /* @__PURE__ */ h("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, raw.assignee || STATUS_LABELS[raw.status] || raw.status),
                  /* @__PURE__ */ h("span", { style: { fontFamily: "monospace", flexShrink: 0 } }, shortId(n.id))
                )
              );
            })
          )
        ))
      );
    }, WebTimelineAndListView = function({
      rows,
      tasks,
      fold,
      search,
      now,
      listMode,
      selectedId,
      onOpenTask,
      onToggleFold
    }) {
      const [windowSec, setWindowSec] = useState(() => {
        const saved = Number(readStorage("timelineWindowSec", String(7 * DAY)));
        return Number.isFinite(saved) && saved >= 0 ? saved : 7 * DAY;
      });
      const [zoomFactor, setZoomFactor] = useState(1);
      const handleWindowChange = (val) => {
        const next = Number(val);
        setWindowSec(next);
        writeStorage("timelineWindowSec", String(next));
      };
      const domain = useMemo(() => {
        if (!windowSec) return computeDomain(tasks);
        return { min: now - windowSec, max: now + Math.max(900, Math.round(windowSec * 0.02)) };
      }, [tasks, now, windowSec]);
      const timelineRows = useMemo(() => {
        if (listMode || !windowSec) return rows;
        const byId = new Map(tasks.map((t) => [t.id, t]));
        const inWin = /* @__PURE__ */ new Set();
        for (const t of tasks) {
          const bs = webTaskBars(t, now);
          if (bs.some((b) => (b.t1 ?? b.t0) >= domain.min && b.t0 <= domain.max)) {
            inWin.add(t.id);
          }
        }
        const withAncestors = new Set(inWin);
        const stack = [...inWin];
        while (stack.length) {
          const cid = stack.pop();
          const cur = byId.get(cid);
          if (!cur) continue;
          for (const pid of cur.parents || []) {
            if (!withAncestors.has(pid) && byId.has(pid)) {
              withAncestors.add(pid);
              stack.push(pid);
            }
          }
        }
        const subset = sortTasksActiveFirst(tasks.filter((t) => withAncestors.has(t.id)));
        return treeRows(subset, {
          fold,
          search,
          selected: selectedId ? /* @__PURE__ */ new Set([selectedId]) : /* @__PURE__ */ new Set()
        });
      }, [listMode, windowSec, rows, tasks, now, domain.min, domain.max, fold, search, selectedId]);
      const span = Math.max(1800, domain.max - domain.min);
      const rulerMarks = useMemo(() => {
        if (span <= 12 * 3600) {
          const step = 3600;
          const out = [];
          let t = Math.ceil(domain.min / step) * step;
          while (t <= domain.max) {
            const d = new Date(t * 1e3);
            out.push({
              ts: t,
              label: d.toLocaleTimeString(void 0, { hour: "2-digit", minute: "2-digit" }),
              major: d.getHours() % 3 === 0
            });
            t += step;
          }
          return out;
        }
        if (span <= 48 * 3600) {
          const step = 4 * 3600;
          const out = [];
          let t = Math.ceil(domain.min / step) * step;
          while (t <= domain.max) {
            const d = new Date(t * 1e3);
            const isMidnight = d.getHours() === 0;
            out.push({
              ts: t,
              label: isMidnight ? d.toLocaleDateString(void 0, { month: "short", day: "numeric" }) : d.toLocaleTimeString(void 0, { hour: "2-digit", minute: "2-digit" }),
              major: isMidnight
            });
            t += step;
          }
          return out;
        }
        const unit = tickUnit(span);
        const raw = ticks(domain.min, domain.max, unit);
        return raw.filter((t) => t >= domain.min && t <= domain.max).map((t) => {
          const d = new Date(t * 1e3);
          const label = unit === "month" ? d.toLocaleDateString(void 0, { month: "short", year: "2-digit" }) : d.toLocaleDateString(void 0, { month: "short", day: "numeric" });
          return { ts: t, label, major: true };
        });
      }, [domain.min, domain.max, span]);
      const nowPct = now >= domain.min && now <= domain.max ? (now - domain.min) / span * 100 : null;
      const displayRows = listMode ? rows : timelineRows;
      if (!displayRows.length) {
        return /* @__PURE__ */ h(
          "div",
          {
            style: {
              padding: "36px 24px",
              textAlign: "center",
              border: "1px solid rgba(148,163,184,0.24)",
              borderRadius: "8px",
              backgroundColor: "var(--bg-card, rgba(15, 23, 42, 0.5))",
              color: "var(--text-secondary, #94a3b8)"
            }
          },
          /* @__PURE__ */ h("div", { style: { fontSize: "14px", fontWeight: 600, marginBottom: "8px" } }, !listMode && windowSec && tasks.length > 0 ? "No task bars fall inside the selected time window." : "No tasks match the current filter."),
          !listMode && windowSec && tasks.length > 0 ? /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              onClick: () => handleWindowChange("0"),
              style: {
                padding: "6px 12px",
                borderRadius: "6px",
                border: "1px solid rgba(129,140,248,0.45)",
                backgroundColor: "rgba(99,102,241,0.18)",
                color: "#c7d2fe",
                fontSize: "12px",
                fontWeight: 600,
                cursor: "pointer"
              }
            },
            "Show Full Span (",
            tasks.length,
            " tasks)"
          ) : null
        );
      }
      const ganttGridCols = listMode ? "minmax(300px, 2.2fr) 130px 110px 110px 75px minmax(180px, 1.5fr)" : `380px minmax(${Math.round(680 * zoomFactor)}px, ${zoomFactor > 1 ? `${Math.round(1100 * zoomFactor)}px` : "1fr"})`;
      return /* @__PURE__ */ h(
        "div",
        {
          style: {
            border: "1px solid rgba(148,163,184,0.24)",
            borderRadius: "8px",
            backgroundColor: "var(--bg-card, rgba(15, 23, 42, 0.5))",
            overflow: "hidden"
          }
        },
        !listMode ? /* @__PURE__ */ h(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "8px 12px",
              borderBottom: "1px solid rgba(148,163,184,0.16)",
              gap: "10px",
              flexWrap: "wrap"
            }
          },
          /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", fontSize: "11.5px", color: "var(--text-secondary, #94a3b8)" } }, /* @__PURE__ */ h("span", null, "Showing ", /* @__PURE__ */ h("strong", null, displayRows.length), " ", displayRows.length === 1 ? "row" : "rows", windowSec && rows.length > displayRows.length ? ` in window (${rows.length} matching overall)` : ""), /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "10px", opacity: 0.9 } }, /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { width: "10px", height: "8px", borderRadius: "2px", backgroundColor: "#34d399", display: "inline-block" } }), " Running"), /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { width: "10px", height: "8px", borderRadius: "2px", backgroundColor: "#5b8def", display: "inline-block" } }), " Executed Run"), /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { width: "10px", height: "8px", borderRadius: "2px", border: "1px dashed #f59e0b", backgroundColor: "#f59e0b33", display: "inline-block" } }), " Blocked Wait"), /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { width: "10px", height: "8px", borderRadius: "2px", border: "1px dashed #94a3b8", backgroundColor: "#94a3b829", display: "inline-block" } }), " Queued"), /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { width: "10px", height: "8px", borderRadius: "2px", backgroundColor: "#22c55e", display: "inline-block" } }), " Done"), /* @__PURE__ */ h("span", { style: { display: "inline-flex", alignItems: "center", gap: "4px" } }, /* @__PURE__ */ h("span", { style: { width: "10px", height: "8px", borderRadius: "2px", backgroundColor: "#ef5350", display: "inline-block" } }), " Failed Run"))),
          /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, /* @__PURE__ */ h(
            Segmented,
            {
              ariaLabel: "Timeline zoom",
              value: String(zoomFactor),
              onChange: (v) => setZoomFactor(Number(v)),
              options: [
                { id: "1", label: "Fit" },
                { id: "1.6", label: "1.6×" },
                { id: "2.5", label: "2.5×" }
              ]
            }
          ), /* @__PURE__ */ h(
            Segmented,
            {
              ariaLabel: "Timeline span",
              value: String(windowSec),
              onChange: handleWindowChange,
              options: [
                { id: String(6 * 3600), label: "6h" },
                { id: String(24 * 3600), label: "24h" },
                { id: String(3 * DAY), label: "3d" },
                { id: String(7 * DAY), label: "7d" },
                { id: String(30 * DAY), label: "30d" },
                { id: "0", label: "Full Span" }
              ]
            }
          ))
        ) : null,
        /* @__PURE__ */ h("div", { style: { overflowX: "auto" } }, /* @__PURE__ */ h(
          "div",
          {
            style: {
              display: "grid",
              gridTemplateColumns: ganttGridCols,
              borderBottom: "1px solid rgba(148,163,184,0.2)",
              fontSize: "11px",
              fontWeight: 600,
              textTransform: "uppercase",
              color: "var(--text-tertiary, #94a3b8)",
              backgroundColor: "rgba(15, 23, 42, 0.75)"
            }
          },
          /* @__PURE__ */ h("div", { style: { padding: "8px 12px", borderRight: listMode ? "none" : "1px solid rgba(148,163,184,0.18)" } }, "Task & Lineage"),
          listMode ? /* @__PURE__ */ h(Fragment, null, /* @__PURE__ */ h("div", { style: { padding: "8px" } }, "Spark Origin"), /* @__PURE__ */ h("div", { style: { padding: "8px" } }, "Assignee"), /* @__PURE__ */ h("div", { style: { padding: "8px" } }, "Status"), /* @__PURE__ */ h("div", { style: { padding: "8px", textAlign: "right" } }, "Updated"), /* @__PURE__ */ h("div", { style: { padding: "8px 12px" } }, "Latest Summary / Intent")) : /* @__PURE__ */ h("div", { style: { position: "relative", height: "30px", overflow: "hidden" } }, rulerMarks.map((mark) => {
            const pct = (mark.ts - domain.min) / span * 100;
            if (pct < 0 || pct > 100) return null;
            return /* @__PURE__ */ h(
              "div",
              {
                key: mark.ts,
                style: {
                  position: "absolute",
                  left: `${pct.toFixed(3)}%`,
                  top: 0,
                  bottom: 0,
                  borderLeft: mark.major ? "1px solid rgba(148,163,184,0.32)" : "1px dashed rgba(148,163,184,0.16)",
                  paddingLeft: "5px",
                  paddingTop: "7px",
                  fontSize: "10px",
                  fontWeight: mark.major ? 600 : 400,
                  whiteSpace: "nowrap"
                }
              },
              mark.label
            );
          }), nowPct != null ? /* @__PURE__ */ h(
            "div",
            {
              style: {
                position: "absolute",
                left: `${nowPct.toFixed(3)}%`,
                top: "4px",
                transform: "translateX(-50%)",
                padding: "1px 5px",
                borderRadius: "3px",
                backgroundColor: "rgba(217, 70, 239, 0.25)",
                border: "1px solid rgba(217, 70, 239, 0.6)",
                color: "#f0abfc",
                fontSize: "9px",
                fontWeight: 700,
                pointerEvents: "none"
              }
            },
            "NOW"
          ) : null)
        ), displayRows.map((row, idx) => {
          const t = row.task;
          const marks = treeMarks(row.depth, row.continuation, row.lastSibling);
          const shown = titleParts(t.title, true);
          const bars = listMode ? [] : webTaskBars(t, now);
          const isSelected = selectedId === t.id;
          return /* @__PURE__ */ h(
            "div",
            {
              key: row.secondary ? `${t.id}@${row.parentId}` : t.id,
              "data-web-row-id": t.id,
              onClick: () => onOpenTask(t.id),
              style: {
                display: "grid",
                gridTemplateColumns: ganttGridCols,
                alignItems: "center",
                minHeight: "34px",
                borderBottom: "1px solid rgba(148,163,184,0.1)",
                cursor: "pointer",
                backgroundColor: isSelected ? "rgba(99, 102, 241, 0.16)" : row.descendantOfSelected ? "rgba(99, 102, 241, 0.07)" : idx % 2 === 1 ? "rgba(148,163,184,0.025)" : "transparent"
              }
            },
            /* @__PURE__ */ h(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  paddingLeft: `${marks.indent + TREE_INSET}px`,
                  paddingRight: "8px",
                  minWidth: 0,
                  borderRight: listMode ? "none" : "1px solid rgba(148,163,184,0.14)",
                  height: "100%"
                }
              },
              row.hasChildren ? /* @__PURE__ */ h(
                "button",
                {
                  type: "button",
                  onClick: (e) => {
                    e.stopPropagation();
                    onToggleFold(t.id, !row.collapsed);
                  },
                  style: {
                    width: "15px",
                    height: "15px",
                    borderRadius: "3px",
                    border: "1px solid rgba(148,163,184,0.38)",
                    background: "transparent",
                    color: "inherit",
                    fontSize: "10px",
                    lineHeight: 1,
                    cursor: "pointer",
                    flexShrink: 0,
                    padding: 0
                  }
                },
                row.collapsed ? "+" : "−"
              ) : /* @__PURE__ */ h("span", { style: { width: "15px", flexShrink: 0 } }),
              /* @__PURE__ */ h(
                "span",
                {
                  style: {
                    width: "7px",
                    height: "7px",
                    borderRadius: "999px",
                    backgroundColor: toneFor(t.status),
                    flexShrink: 0
                  }
                }
              ),
              /* @__PURE__ */ h(PrefixBadge, { label: t.initiative || shown.prefix }),
              /* @__PURE__ */ h(RelationChip, { relation: t.lineage_relation }),
              /* @__PURE__ */ h(
                "span",
                {
                  style: {
                    fontSize: "12px",
                    fontWeight: t.status === "running" || isSelected ? 600 : 400,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap"
                  },
                  title: t.title
                },
                shown.text || t.title
              )
            ),
            listMode ? /* @__PURE__ */ h(Fragment, null, /* @__PURE__ */ h("div", { style: { padding: "4px 8px", fontFamily: "monospace", fontSize: "11px", color: "var(--text-tertiary, #94a3b8)" } }, t.origin_id ? t.origin_id === t.id ? "★ Spark" : t.origin_id : "—"), /* @__PURE__ */ h("div", { style: { padding: "4px 8px", fontSize: "11.5px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, t.assignee || "—"), /* @__PURE__ */ h("div", { style: { padding: "4px 8px" } }, /* @__PURE__ */ h(StatusPill, { status: t.status })), /* @__PURE__ */ h("div", { style: { padding: "4px 8px", fontSize: "11px", textAlign: "right", color: "var(--text-tertiary, #94a3b8)", fontVariantNumeric: "tabular-nums" } }, relativeAge(lastActivity(t), now, { now: "now", m: "m", h: "h", d: "d", w: "w", mo: "mo", y: "y" })), /* @__PURE__ */ h("div", { style: { padding: "4px 12px", fontSize: "11.5px", color: "var(--text-tertiary, #94a3b8)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, t.latest_summary || t.purpose || "—")) : /* @__PURE__ */ h("div", { style: { position: "relative", height: "32px", overflow: "hidden" } }, rulerMarks.map((mark) => {
              const pct = (mark.ts - domain.min) / span * 100;
              if (pct < 0 || pct > 100) return null;
              return /* @__PURE__ */ h(
                "div",
                {
                  key: `grid:${mark.ts}`,
                  style: {
                    position: "absolute",
                    left: `${pct.toFixed(3)}%`,
                    top: 0,
                    bottom: 0,
                    width: "1px",
                    backgroundColor: mark.major ? "rgba(148, 163, 184, 0.09)" : "rgba(148, 163, 184, 0.04)",
                    pointerEvents: "none"
                  }
                }
              );
            }), nowPct != null ? /* @__PURE__ */ h(
              "div",
              {
                style: {
                  position: "absolute",
                  left: `${nowPct.toFixed(3)}%`,
                  top: 0,
                  bottom: 0,
                  width: "1.5px",
                  backgroundColor: "rgba(217, 70, 239, 0.65)",
                  pointerEvents: "none",
                  zIndex: 2
                }
              }
            ) : null, bars.map((b, bIdx) => {
              const bStart = b.t0;
              const bEnd = b.t1 ?? b.t0 + 1800;
              if (bEnd < domain.min || bStart > domain.max) return null;
              const clamped0 = Math.max(domain.min, bStart);
              const clamped1 = Math.min(domain.max, Math.max(clamped0 + 60, bEnd));
              const leftPct = Math.max(0, Math.min(99.4, (clamped0 - domain.min) / span * 100));
              const widthPct = Math.max(0.6, Math.min(100 - leftPct, (clamped1 - clamped0) / span * 100));
              const tone = resolveWebBarTone(b.tone, t.status);
              const isDashedWait = b.kind === "todo" || b.kind === "blocked-wait" || b.kind === "queued-wait";
              const durText = formatDurationShort(Math.max(0, bEnd - bStart));
              const tip = `${t.title}
Status: ${STATUS_LABELS[t.status] || t.status}${b.outcome ? ` (${b.outcome})` : ""}
Start: ${formatStamp(bStart)}
End: ${b.isOngoing || isDashedWait ? "now" : formatStamp(bEnd)} (${durText})`;
              return /* @__PURE__ */ h(
                "div",
                {
                  key: b.runId || `${b.kind || "bar"}:${bIdx}`,
                  "data-gantt-bar": t.id,
                  title: tip,
                  style: {
                    position: "absolute",
                    left: `${leftPct.toFixed(3)}%`,
                    width: `${widthPct.toFixed(3)}%`,
                    minWidth: "8px",
                    top: "7px",
                    height: "18px",
                    borderRadius: "4px",
                    backgroundColor: isDashedWait ? hexAlpha(tone, "2e") : hexAlpha(tone, "db"),
                    border: isDashedWait ? `1px dashed ${tone}` : `1px solid ${tone}`,
                    boxShadow: t.status === "running" ? `0 0 8px ${hexAlpha(tone, "66")}` : "none",
                    display: "flex",
                    alignItems: "center",
                    padding: "0 5px",
                    overflow: "hidden",
                    zIndex: 1
                  }
                },
                widthPct >= 6 ? /* @__PURE__ */ h(
                  "span",
                  {
                    style: {
                      fontSize: "9.5px",
                      fontWeight: 600,
                      color: isDashedWait ? tone : "#0f172a",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis"
                    }
                  },
                  isDashedWait ? `${STATUS_LABELS[t.status] || t.status} · ${durText}` : `${b.outcome || STATUS_LABELS[t.status] || t.status} · ${durText}`
                ) : null
              );
            }))
          );
        }))
      );
    }, TaskDetailDrawer = function({
      taskId,
      board,
      tasksById,
      onSelectTask,
      onClose
    }) {
      const [detail, setDetail] = useState(null);
      const [loading, setLoading] = useState(false);
      const [err, setErr] = useState(null);
      const [tab, setTab] = useState("lineage");
      const [copied, setCopied] = useState(false);
      useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setErr(null);
        apiGet(`/tasks/${encodeURIComponent(taskId)}${board ? `?board=${encodeURIComponent(board)}` : ""}`).then((res) => {
          if (!cancelled) {
            setDetail(res.task || null);
            setLoading(false);
          }
        }).catch((e) => {
          if (!cancelled) {
            setErr(String(e?.message || e));
            setLoading(false);
          }
        });
        return () => {
          cancelled = true;
        };
      }, [taskId, board]);
      const summaryTask = tasksById.get(taskId) || {};
      const task = detail || summaryTask;
      const ancestors = Array.isArray(task?.ancestors) ? [...task.ancestors].reverse() : [];
      const descendants = Array.isArray(task?.descendants) ? task.descendants : [];
      const execParents = (task?.parents || []).map((pid) => tasksById.get(pid) || { id: pid, title: pid, status: "" });
      const execChildren = (task?.children || []).map((cid) => tasksById.get(cid) || { id: cid, title: cid, status: "" });
      const cliCmd = `hermes kanban${board && board !== "all" ? ` --board ${board}` : ""} show ${taskId}`;
      return /* @__PURE__ */ h(
        "aside",
        {
          "aria-label": "Task detail and lineage drawer",
          style: {
            width: "440px",
            maxWidth: "100%",
            flexShrink: 0,
            border: "1px solid rgba(148,163,184,0.26)",
            borderRadius: "8px",
            backgroundColor: "var(--bg-elevated, #0f172a)",
            padding: "14px",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            maxHeight: "82vh",
            overflowY: "auto"
          }
        },
        /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" } }, /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } }, /* @__PURE__ */ h(StatusPill, { status: task?.status || "todo" }), /* @__PURE__ */ h(PrefixBadge, { label: task?.initiative || task?.label }), /* @__PURE__ */ h("span", { style: { fontFamily: "monospace", fontSize: "11.5px", color: "var(--text-tertiary, #94a3b8)" } }, taskId)), /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            onClick: onClose,
            style: {
              border: "none",
              background: "transparent",
              color: "var(--text-secondary, #94a3b8)",
              fontSize: "15px",
              cursor: "pointer"
            },
            title: "Close detail drawer"
          },
          "✕"
        )),
        /* @__PURE__ */ h("div", { style: { fontSize: "15px", fontWeight: 600, lineHeight: 1.35, color: "var(--text-primary, #f8fafc)" } }, task?.title || taskId),
        /* @__PURE__ */ h("div", { style: { display: "flex", flexWrap: "wrap", gap: "10px", fontSize: "11.5px", color: "var(--text-secondary, #94a3b8)" } }, /* @__PURE__ */ h("span", null, /* @__PURE__ */ h("strong", null, "Assignee:"), " ", task?.assignee || "unassigned"), task?.priority != null ? /* @__PURE__ */ h("span", null, /* @__PURE__ */ h("strong", null, "Priority:"), " ", String(task.priority)) : null, /* @__PURE__ */ h("span", null, /* @__PURE__ */ h("strong", null, "Created:"), " ", formatStamp(task?.created_at))),
        task?.problem || task?.purpose || task?.origin_id ? /* @__PURE__ */ h(
          "div",
          {
            style: {
              padding: "10px",
              borderRadius: "6px",
              backgroundColor: "rgba(99, 102, 241, 0.08)",
              border: "1px solid rgba(99, 102, 241, 0.25)",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              fontSize: "12px"
            }
          },
          /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px" } }, /* @__PURE__ */ h("span", { style: { fontWeight: 700, fontSize: "11px", textTransform: "uppercase", color: "#a5b4fc" } }, "Originating Spark & Intent"), task?.origin_id && task.origin_id !== taskId ? /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              onClick: () => onSelectTask(task.origin_id),
              style: {
                border: "1px solid rgba(129,140,248,0.4)",
                borderRadius: "4px",
                background: "rgba(99,102,241,0.15)",
                color: "#c7d2fe",
                fontSize: "11px",
                padding: "2px 6px",
                cursor: "pointer"
              }
            },
            "Jump to Spark ",
            task.origin_id,
            " →"
          ) : /* @__PURE__ */ h("span", { style: { fontSize: "10.5px", color: "#fbbf24", fontWeight: 600 } }, "★ This card is the Spark")),
          task?.origin_title && task?.origin_id !== taskId ? /* @__PURE__ */ h("div", { style: { fontSize: "12px", color: "var(--text-primary, #e2e8f0)" } }, /* @__PURE__ */ h("strong", null, "Spark:"), " ", task.origin_title) : null,
          task?.problem ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("strong", null, "Why Now:"), " ", task.problem) : null,
          task?.purpose ? /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("strong", null, "Scope:"), " ", task.purpose) : null
        ) : null,
        /* @__PURE__ */ h(
          Segmented,
          {
            ariaLabel: "Task detail sections",
            value: tab,
            onChange: (v) => setTab(v),
            options: [
              { id: "lineage", label: "Lineage & Gates", badge: ancestors.length + descendants.length },
              { id: "description", label: "Brief" },
              { id: "runs", label: "Runs", badge: (task?.runs || []).length },
              { id: "comments", label: "Comments", badge: (task?.comments || []).length }
            ]
          }
        ),
        loading && !detail ? /* @__PURE__ */ h("div", { style: { padding: "16px", fontSize: "12px", color: "var(--text-tertiary, #94a3b8)" } }, "Loading task detail…") : err ? /* @__PURE__ */ h("div", { style: { padding: "12px", borderRadius: "6px", backgroundColor: "rgba(239,68,68,0.12)", color: "#fca5a5", fontSize: "12px" } }, err) : null,
        tab === "lineage" ? /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "12px", fontSize: "12px" } }, /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("div", { style: { fontSize: "10.5px", fontWeight: 700, textTransform: "uppercase", color: "var(--text-tertiary, #94a3b8)", marginBottom: "6px" } }, "Causal Ancestor Path (Spark → Current)"), ancestors.length === 0 ? /* @__PURE__ */ h("div", { style: { fontSize: "11.5px", opacity: 0.7, fontStyle: "italic" } }, "Root Spark (no upstream causal ancestors)") : /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } }, ancestors.map((anc, i) => /* @__PURE__ */ h(
          "button",
          {
            key: anc.id,
            type: "button",
            onClick: () => onSelectTask(anc.id),
            style: {
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "5px 8px",
              paddingLeft: `${8 + i * 12}px`,
              borderRadius: "5px",
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(148,163,184,0.05)",
              color: "inherit",
              cursor: "pointer",
              textAlign: "left"
            }
          },
          /* @__PURE__ */ h("span", { style: { width: "7px", height: "7px", borderRadius: "999px", backgroundColor: toneFor(anc.status), flexShrink: 0 } }),
          /* @__PURE__ */ h("span", { style: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, anc.title),
          /* @__PURE__ */ h(RelationChip, { relation: anc.relation }),
          /* @__PURE__ */ h("span", { style: { fontFamily: "monospace", fontSize: "10.5px", opacity: 0.65 } }, shortId(anc.id))
        )))), /* @__PURE__ */ h("div", null, /* @__PURE__ */ h("div", { style: { fontSize: "10.5px", fontWeight: 700, textTransform: "uppercase", color: "var(--text-tertiary, #94a3b8)", marginBottom: "6px" } }, "Causal Descendants (", descendants.length, ")"), descendants.length === 0 ? /* @__PURE__ */ h("div", { style: { fontSize: "11.5px", opacity: 0.7, fontStyle: "italic" } }, "Leaf card (no downstream descendants spawned)") : /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } }, descendants.map((desc) => /* @__PURE__ */ h(
          "button",
          {
            key: desc.id,
            type: "button",
            onClick: () => onSelectTask(desc.id),
            style: {
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "5px 8px",
              paddingLeft: `${8 + Math.max(0, (desc.depth || 1) - 1) * 14}px`,
              borderRadius: "5px",
              border: "1px solid rgba(148,163,184,0.18)",
              background: "rgba(148,163,184,0.05)",
              color: "inherit",
              cursor: "pointer",
              textAlign: "left"
            }
          },
          /* @__PURE__ */ h("span", { style: { width: "7px", height: "7px", borderRadius: "999px", backgroundColor: toneFor(desc.status), flexShrink: 0 } }),
          /* @__PURE__ */ h("span", { style: { flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, desc.title),
          /* @__PURE__ */ h(RelationChip, { relation: desc.relation }),
          /* @__PURE__ */ h("span", { style: { fontFamily: "monospace", fontSize: "10.5px", opacity: 0.65 } }, shortId(desc.id))
        )))), /* @__PURE__ */ h("div", { style: { borderTop: "1px solid rgba(148,163,184,0.16)", paddingTop: "10px" } }, /* @__PURE__ */ h("div", { style: { fontSize: "10.5px", fontWeight: 700, textTransform: "uppercase", color: "var(--text-tertiary, #94a3b8)", marginBottom: "6px" } }, "Execution Gates (Native task_links)"), /* @__PURE__ */ h("div", { style: { fontSize: "11.5px", marginBottom: "4px", color: "var(--text-secondary, #cbd5e1)" } }, /* @__PURE__ */ h("strong", null, "Prerequisites (", execParents.length, "):"), " ", execParents.length === 0 ? "None" : execParents.map((p, idx) => /* @__PURE__ */ h(Fragment, { key: p.id }, idx > 0 ? ", " : "", /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            onClick: () => onSelectTask(p.id),
            style: { border: "none", background: "transparent", color: "#818cf8", cursor: "pointer", padding: 0, textDecoration: "underline" }
          },
          p.title || p.id
        )))), /* @__PURE__ */ h("div", { style: { fontSize: "11.5px", color: "var(--text-secondary, #cbd5e1)" } }, /* @__PURE__ */ h("strong", null, "Unblocks (", execChildren.length, "):"), " ", execChildren.length === 0 ? "None" : execChildren.map((c, idx) => /* @__PURE__ */ h(Fragment, { key: c.id }, idx > 0 ? ", " : "", /* @__PURE__ */ h(
          "button",
          {
            type: "button",
            onClick: () => onSelectTask(c.id),
            style: { border: "none", background: "transparent", color: "#818cf8", cursor: "pointer", padding: 0, textDecoration: "underline" }
          },
          c.title || c.id
        ))))), task?.latest_summary || task?.result ? /* @__PURE__ */ h("div", { style: { borderTop: "1px solid rgba(148,163,184,0.16)", paddingTop: "10px" } }, /* @__PURE__ */ h("div", { style: { fontSize: "10.5px", fontWeight: 700, textTransform: "uppercase", color: "var(--text-tertiary, #94a3b8)", marginBottom: "4px" } }, "Latest Outcome / Summary"), /* @__PURE__ */ h("div", { style: { whiteSpace: "pre-wrap", fontSize: "12px", padding: "8px", borderRadius: "6px", backgroundColor: "rgba(148,163,184,0.07)" } }, task.result || task.latest_summary)) : null) : null,
        tab === "description" ? /* @__PURE__ */ h(
          "pre",
          {
            style: {
              margin: 0,
              padding: "10px",
              borderRadius: "6px",
              backgroundColor: "rgba(148,163,184,0.07)",
              fontSize: "11.5px",
              lineHeight: 1.45,
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              fontFamily: "inherit"
            }
          },
          task?.body || "No description recorded."
        ) : null,
        tab === "runs" ? /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } }, (task?.runs || []).length === 0 ? /* @__PURE__ */ h("div", { style: { fontSize: "12px", opacity: 0.7 } }, "No execution runs recorded yet.") : (task.runs || []).map((r, idx) => /* @__PURE__ */ h(
          "div",
          {
            key: r.id || idx,
            style: {
              padding: "8px",
              borderRadius: "6px",
              border: "1px solid rgba(148,163,184,0.2)",
              fontSize: "11.5px",
              display: "flex",
              flexDirection: "column",
              gap: "4px"
            }
          },
          /* @__PURE__ */ h("div", { style: { display: "flex", justifyContent: "space-between", gap: "6px" } }, /* @__PURE__ */ h("strong", null, r.outcome || r.status || "run"), /* @__PURE__ */ h("span", { style: { opacity: 0.7 } }, r.profile || "", " · ", formatStamp(r.started_at))),
          r.summary ? /* @__PURE__ */ h("div", { style: { whiteSpace: "pre-wrap" } }, r.summary) : null,
          r.error ? /* @__PURE__ */ h("div", { style: { color: "#fca5a5", whiteSpace: "pre-wrap" } }, r.error) : null
        ))) : null,
        tab === "comments" ? /* @__PURE__ */ h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } }, (task?.comments || []).length === 0 ? /* @__PURE__ */ h("div", { style: { fontSize: "12px", opacity: 0.7 } }, "No comments recorded.") : (task.comments || []).map((c, idx) => /* @__PURE__ */ h(
          "div",
          {
            key: c.id || idx,
            style: {
              padding: "8px",
              borderRadius: "6px",
              border: "1px solid rgba(148,163,184,0.2)",
              fontSize: "11.5px"
            }
          },
          /* @__PURE__ */ h("div", { style: { display: "flex", justifyContent: "space-between", opacity: 0.75, marginBottom: "4px", fontSize: "10.5px" } }, /* @__PURE__ */ h("strong", null, c.author || "agent"), /* @__PURE__ */ h("span", null, formatStamp(c.created_at))),
          /* @__PURE__ */ h("div", { style: { whiteSpace: "pre-wrap", wordBreak: "break-word" } }, c.body || "")
        ))) : null,
        /* @__PURE__ */ h(
          "div",
          {
            style: {
              marginTop: "auto",
              paddingTop: "10px",
              borderTop: "1px solid rgba(148,163,184,0.16)",
              display: "flex",
              alignItems: "center",
              gap: "6px"
            }
          },
          /* @__PURE__ */ h(
            "code",
            {
              style: {
                flex: 1,
                fontSize: "11px",
                padding: "4px 6px",
                borderRadius: "4px",
                backgroundColor: "rgba(148,163,184,0.1)",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap"
              }
            },
            cliCmd
          ),
          /* @__PURE__ */ h(
            "button",
            {
              type: "button",
              onClick: () => {
                if (navigator?.clipboard) {
                  void navigator.clipboard.writeText(cliCmd);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                }
              },
              style: {
                padding: "4px 8px",
                fontSize: "11px",
                borderRadius: "4px",
                border: "1px solid rgba(148,163,184,0.3)",
                background: "transparent",
                color: "inherit",
                cursor: "pointer"
              }
            },
            copied ? "Copied" : "Copy CLI"
          )
        )
      );
    }, KanbanGanttWebPage = function() {
      const [boards, setBoards] = useState([]);
      const [board, setBoard] = useState(() => readStorage("board", ""));
      const [snapshot, setSnapshot] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState(null);
      const [viewMode, setViewMode] = useState(() => {
        const saved = readStorage(VIEW_STORAGE_KEY, "");
        return VIEW_IDS.includes(saved) ? saved : "";
      });
      const [edgeMode, setEdgeMode] = useState(() => {
        return readStorage("edgeMode", "lineage") === "gates" ? "gates" : "lineage";
      });
      const [scope, setScope] = useState(() => {
        const saved = readStorage("webScope", "open");
        return saved === "all" || saved === "running" || saved === "blocked" ? saved : "open";
      });
      const [includeLineage, setIncludeLineage] = useState(true);
      const [labelFilter, setLabelFilter] = useState("");
      const [assigneeFilter, setAssigneeFilter] = useState("");
      const [showArchived, setShowArchived] = useState(false);
      const [search, setSearch] = useState("");
      const [selectedTaskId, setSelectedTaskId] = useState(null);
      const [fold, setFold] = useState(() => /* @__PURE__ */ new Map());
      const loadBoards = useCallback(async () => {
        try {
          const data = await apiGet("/boards");
          const list = data.boards || [];
          setBoards(list);
          setBoard((prev) => {
            if (prev === "all") return "all";
            if (prev && list.some((b) => b.slug === prev)) return prev;
            const chosen = data.current || list[0]?.slug || "";
            if (chosen) writeStorage("board", chosen);
            return chosen;
          });
        } catch (e) {
          setError(String(e?.message || e));
        }
      }, []);
      const loadSnapshot = useCallback(async (targetBoard) => {
        setLoading(true);
        setError(null);
        try {
          const q = targetBoard ? `?board=${encodeURIComponent(targetBoard)}` : "";
          const data = await apiGet(`/gantt${q}`);
          setSnapshot(data);
        } catch (e) {
          setError(String(e?.message || e));
        } finally {
          setLoading(false);
        }
      }, []);
      useEffect(() => {
        void loadBoards();
      }, [loadBoards]);
      useEffect(() => {
        void loadSnapshot(board);
        const timer = setInterval(() => void loadSnapshot(board), 3e4);
        return () => clearInterval(timer);
      }, [board, loadSnapshot]);
      const handleSelectBoard = (next) => {
        setBoard(next);
        writeStorage("board", next);
        setSelectedTaskId(null);
      };
      const handleViewMode = (next) => {
        if (!VIEW_IDS.includes(next)) return;
        setViewMode(next);
        writeStorage(VIEW_STORAGE_KEY, next);
      };
      const groups = Array.isArray(snapshot?.groups) ? snapshot.groups : [];
      const hasGroups = Array.isArray(snapshot?.groups);
      const fallbackView = (() => {
        const wanted = snapshot?.default_view;
        if (wanted === "groups") return hasGroups ? "groups" : "initiatives";
        return VIEW_IDS.includes(wanted) ? wanted : "initiatives";
      })();
      const activeView = !viewMode || viewMode === "groups" && !hasGroups ? fallbackView : viewMode;
      const groupedCount = groups.reduce((sum, g) => sum + (g && g.task_ids || []).length, 0);
      const handleEdgeMode = (next) => {
        const m = next === "gates" ? "gates" : "lineage";
        setEdgeMode(m);
        writeStorage("edgeMode", m);
      };
      const derived = useMemo(() => {
        const rawTasks = snapshot?.tasks || [];
        const projected = projectTaskEdges(rawTasks, edgeMode);
        const tasksById = new Map(projected.map((t) => [t.id, t]));
        let visible = projected.filter((t) => showArchived ? true : !t.archived);
        if (labelFilter) {
          visible = visible.filter((t) => (t.initiative || t.label || "") === labelFilter);
        }
        if (assigneeFilter) {
          visible = visible.filter((t) => (t.assignee || "") === assigneeFilter);
        }
        if (search.trim()) {
          const q = search.trim().toLowerCase();
          visible = visible.filter(
            (t) => matchesSearch(t, q) || String(t.initiative || "").toLowerCase().includes(q) || String(t.origin_id || "").toLowerCase().includes(q) || String(t.purpose || "").toLowerCase().includes(q) || String(t.problem || "").toLowerCase().includes(q)
          );
        }
        if (scope !== "all") {
          const matchScope = (t) => {
            if (scope === "running") return t.status === "running";
            if (scope === "blocked") return t.status === "blocked";
            return t.status !== "done" && t.status !== "archived";
          };
          const seedIds = new Set(visible.filter(matchScope).map((t) => t.id));
          if (includeLineage && seedIds.size > 0) {
            const stack = [...seedIds];
            while (stack.length) {
              const curId = stack.pop();
              const cur = tasksById.get(curId);
              if (!cur) continue;
              for (const neighbor of [...cur.parents || [], ...cur.children || []]) {
                if (!seedIds.has(neighbor) && tasksById.has(neighbor)) {
                  const nt = tasksById.get(neighbor);
                  if (showArchived || !nt.archived) {
                    seedIds.add(neighbor);
                    stack.push(neighbor);
                  }
                }
              }
            }
          }
          visible = projected.filter((t) => seedIds.has(t.id));
        }
        visible = sortTasksActiveFirst(visible);
        const rows = treeRows(visible, {
          fold,
          search,
          selected: selectedTaskId ? /* @__PURE__ */ new Set([selectedTaskId]) : /* @__PURE__ */ new Set()
        });
        const assignees = Array.from(new Set(rawTasks.map((t) => t.assignee).filter(Boolean))).sort();
        const labels = Array.from(
          new Set(rawTasks.map((t) => t.initiative || t.label).filter(Boolean))
        ).sort();
        const kpis = {
          initiatives: (snapshot?.initiatives || []).filter((i) => i.open_cards > 0).length,
          running: rawTasks.filter((t) => t.status === "running").length,
          blocked: rawTasks.filter((t) => t.status === "blocked").length,
          triage: rawTasks.filter((t) => t.status === "triage").length,
          open: rawTasks.filter((t) => t.status !== "done" && t.status !== "archived").length
        };
        return { projected, tasksById, visible, rows, assignees, labels, kpis };
      }, [snapshot, edgeMode, showArchived, labelFilter, assigneeFilter, search, scope, includeLineage, fold, selectedTaskId]);
      const now = Math.floor(Date.now() / 1e3);
      const matchGroupedTask = (t) => {
        if (labelFilter && (t.initiative || t.label || "") !== labelFilter) return false;
        if (assigneeFilter && (t.assignee || "") !== assigneeFilter) return false;
        if (scope === "running" && t.status !== "running") return false;
        if (scope === "blocked" && t.status !== "blocked") return false;
        const q = search.trim().toLowerCase();
        if (!q) return true;
        return matchesSearch(t, q) || String(t.group_note || "").toLowerCase().includes(q) || String(t.initiative || "").toLowerCase().includes(q);
      };
      return /* @__PURE__ */ h("div", { className: cn("flex flex-col gap-3 p-4"), style: { minHeight: "100%" } }, /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "10px" } }, /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } }, /* @__PURE__ */ h("h1", { style: { margin: 0, fontSize: "18px", fontWeight: 700 } }, "Kanban Initiatives & Lineage"), /* @__PURE__ */ h(
        "select",
        {
          "aria-label": "Select Kanban board",
          value: board,
          onChange: (e) => handleSelectBoard(e.target.value),
          style: {
            padding: "5px 10px",
            borderRadius: "6px",
            border: "1px solid rgba(148,163,184,0.3)",
            backgroundColor: "var(--bg-elevated, #0f172a)",
            color: "inherit",
            fontSize: "12.5px",
            fontWeight: 600
          }
        },
        boards.map((b) => /* @__PURE__ */ h("option", { key: b.slug, value: b.slug }, b.label || b.slug)),
        boards.length > 1 ? /* @__PURE__ */ h("option", { value: "all" }, "All boards") : null
      ), snapshot?.read_only ? /* @__PURE__ */ h(
        "span",
        {
          style: {
            padding: "2px 8px",
            borderRadius: "999px",
            fontSize: "11px",
            fontWeight: 600,
            backgroundColor: "rgba(148,163,184,0.15)",
            border: "1px solid rgba(148,163,184,0.3)",
            color: "var(--text-secondary, #cbd5e1)"
          },
          title: "KANBAN_GANTT_READ_ONLY=1 is active on this dashboard"
        },
        "Read-only"
      ) : null), /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, /* @__PURE__ */ h(
        Segmented,
        {
          ariaLabel: "Edge semantics",
          value: edgeMode,
          onChange: handleEdgeMode,
          options: [
            {
              id: "lineage",
              label: "Origin Lineage (Spark → Descendants)",
              hint: "Show true causal hierarchy from originating triage Spark through planners, epics, specialists, and splits"
            },
            {
              id: "gates",
              label: "Execution Gates (Prerequisites)",
              hint: "Show raw task_links execution prerequisites (what must finish before a card can dispatch)"
            }
          ]
        }
      ), /* @__PURE__ */ h(
        "button",
        {
          type: "button",
          onClick: () => void loadSnapshot(board),
          style: {
            padding: "5px 10px",
            borderRadius: "6px",
            border: "1px solid rgba(148,163,184,0.3)",
            background: "transparent",
            color: "inherit",
            fontSize: "12px",
            cursor: "pointer"
          }
        },
        "Refresh"
      ))), /* @__PURE__ */ h(
        "div",
        {
          style: {
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(145px, 1fr))",
            gap: "8px"
          }
        },
        [
          { label: "Active Initiatives", value: derived.kpis.initiatives, tone: "#818cf8" },
          { label: "Running Now", value: derived.kpis.running, tone: "#34d399" },
          { label: "Blocked (Needs Attention)", value: derived.kpis.blocked, tone: "#f59e0b" },
          { label: "Triage Sparks", value: derived.kpis.triage, tone: "#94a3b8" },
          { label: "Total Open Cards", value: derived.kpis.open, tone: "#60a5fa" }
        ].map((item) => /* @__PURE__ */ h(
          "div",
          {
            key: item.label,
            style: {
              padding: "8px 12px",
              borderRadius: "7px",
              border: "1px solid rgba(148,163,184,0.2)",
              backgroundColor: "var(--bg-card, rgba(15, 23, 42, 0.45))",
              display: "flex",
              flexDirection: "column",
              gap: "2px"
            }
          },
          /* @__PURE__ */ h("span", { style: { fontSize: "11px", color: "var(--text-tertiary, #94a3b8)" } }, item.label),
          /* @__PURE__ */ h("span", { style: { fontSize: "18px", fontWeight: 700, color: item.tone, fontVariantNumeric: "tabular-nums" } }, item.value)
        ))
      ), /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "8px" } }, /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, /* @__PURE__ */ h(
        Segmented,
        {
          ariaLabel: "Primary view",
          value: activeView,
          onChange: handleViewMode,
          options: [
            ...hasGroups ? [{ id: "groups", label: String(snapshot?.groups_label || "Groups"), badge: groupedCount }] : [],
            { id: "initiatives", label: "Initiatives", badge: (snapshot?.initiatives || []).filter((i) => scope === "open" ? i.open_cards > 0 : true).length },
            { id: "timeline", label: "Gantt Timeline", badge: derived.visible.length },
            { id: "graph", label: "Graph", badge: derived.visible.length },
            { id: "list", label: "List" }
          ]
        }
      ), /* @__PURE__ */ h(
        Segmented,
        {
          ariaLabel: "Status scope",
          value: scope,
          onChange: (v) => {
            const next = v;
            setScope(next);
            writeStorage("webScope", next);
          },
          options: [
            { id: "open", label: "Open", badge: derived.kpis.open },
            { id: "running", label: "Running", badge: derived.kpis.running },
            { id: "blocked", label: "Blocked", badge: derived.kpis.blocked },
            { id: "all", label: "All" }
          ]
        }
      ), scope !== "all" ? /* @__PURE__ */ h("label", { style: { display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "12px", cursor: "pointer" } }, /* @__PURE__ */ h(
        "input",
        {
          type: "checkbox",
          checked: includeLineage,
          onChange: (e) => setIncludeLineage(e.target.checked)
        }
      ), "+ Lineage") : null), /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } }, /* @__PURE__ */ h(
        "select",
        {
          "aria-label": "Filter by initiative",
          value: labelFilter,
          onChange: (e) => setLabelFilter(e.target.value),
          style: {
            padding: "4px 8px",
            borderRadius: "6px",
            border: "1px solid rgba(148,163,184,0.3)",
            backgroundColor: "var(--bg-elevated, #0f172a)",
            color: "inherit",
            fontSize: "12px",
            maxWidth: "180px"
          }
        },
        /* @__PURE__ */ h("option", { value: "" }, "All initiatives"),
        derived.labels.map((lbl) => /* @__PURE__ */ h("option", { key: lbl, value: lbl }, lbl))
      ), /* @__PURE__ */ h(
        "select",
        {
          "aria-label": "Filter by assignee",
          value: assigneeFilter,
          onChange: (e) => setAssigneeFilter(e.target.value),
          style: {
            padding: "4px 8px",
            borderRadius: "6px",
            border: "1px solid rgba(148,163,184,0.3)",
            backgroundColor: "var(--bg-elevated, #0f172a)",
            color: "inherit",
            fontSize: "12px",
            maxWidth: "160px"
          }
        },
        /* @__PURE__ */ h("option", { value: "" }, "All assignees"),
        derived.assignees.map((a) => /* @__PURE__ */ h("option", { key: a, value: a }, a))
      ), /* @__PURE__ */ h("label", { style: { display: "inline-flex", alignItems: "center", gap: "5px", fontSize: "12px", cursor: "pointer" } }, /* @__PURE__ */ h(
        "input",
        {
          type: "checkbox",
          checked: showArchived,
          onChange: (e) => setShowArchived(e.target.checked)
        }
      ), "Show archived"), /* @__PURE__ */ h(
        "input",
        {
          type: "search",
          value: search,
          onChange: (e) => setSearch(e.target.value),
          placeholder: "Search title, Spark ID, intent…",
          style: {
            padding: "4px 10px",
            borderRadius: "6px",
            border: "1px solid rgba(148,163,184,0.3)",
            backgroundColor: "var(--bg-elevated, #0f172a)",
            color: "inherit",
            fontSize: "12px",
            width: "210px"
          }
        }
      ))), error ? /* @__PURE__ */ h("div", { style: { padding: "16px", borderRadius: "8px", backgroundColor: "rgba(239,68,68,0.12)", border: "1px solid rgba(239,68,68,0.35)", color: "#fca5a5" } }, "Failed to load board snapshot: ", error) : loading && !snapshot ? /* @__PURE__ */ h("div", { style: { padding: "32px", textAlign: "center", color: "var(--text-secondary, #94a3b8)" } }, "Loading Kanban lineage snapshot…") : /* @__PURE__ */ h("div", { style: { display: "flex", alignItems: "flex-start", gap: "12px" } }, /* @__PURE__ */ h("div", { style: { flex: 1, minWidth: 0 } }, activeView === "groups" ? /* @__PURE__ */ h(
        GroupsView,
        {
          groups,
          tasksById: derived.tasksById,
          now,
          selectedTaskId,
          onOpenTask: (id) => setSelectedTaskId(id),
          matchTask: matchGroupedTask
        }
      ) : activeView === "initiatives" ? /* @__PURE__ */ h(
        InitiativesView,
        {
          initiatives: snapshot?.initiatives || [],
          tasksById: derived.tasksById,
          now,
          selectedTaskId,
          onOpenTask: (id) => setSelectedTaskId(id),
          showArchived,
          scope,
          search
        }
      ) : activeView === "graph" ? /* @__PURE__ */ h(
        WebGraphView,
        {
          tasks: derived.visible,
          selectedId: selectedTaskId,
          onOpenTask: (id) => setSelectedTaskId(id)
        }
      ) : /* @__PURE__ */ h(
        WebTimelineAndListView,
        {
          rows: derived.rows,
          tasks: derived.visible,
          fold,
          search,
          now,
          listMode: activeView === "list",
          selectedId: selectedTaskId,
          onOpenTask: (id) => setSelectedTaskId(id),
          onToggleFold: (id, collapsed) => {
            setFold((prev) => {
              const next = new Map(prev);
              next.set(id, collapsed);
              return next;
            });
          }
        }
      )), selectedTaskId ? /* @__PURE__ */ h(
        TaskDetailDrawer,
        {
          taskId: selectedTaskId,
          board,
          tasksById: derived.tasksById,
          onSelectTask: (id) => setSelectedTaskId(id),
          onClose: () => setSelectedTaskId(null)
        }
      ) : null));
    };
    const React = SDK.React;
    const h = React.createElement;
    const Fragment = React.Fragment;
    const hooks = SDK.hooks || React;
    const { useState, useEffect, useCallback, useMemo } = hooks;
    const ui = SDK.components || {};
    const cn = SDK.utils?.cn || ((...parts) => parts.filter(Boolean).join(" "));
    const API_ROOT = "/api/plugins/kanban-gantt";
    const STORAGE_PREFIX = "hermes-kanban-gantt:";
    const VIEW_STORAGE_KEY = "webViewMode.v2";
    const VIEW_IDS = ["groups", "initiatives", "graph", "timeline", "list"];
    const STATUS_LABELS = {
      triage: "Triage",
      todo: "Todo",
      scheduled: "Scheduled",
      ready: "Ready",
      running: "Running",
      blocked: "Blocked",
      review: "Review",
      done: "Done",
      archived: "Archived"
    };
    const STATUS_DOT = {
      triage: "#38bdf8",
      todo: "#94a3b8",
      scheduled: "#a78bfa",
      ready: "#60a5fa",
      running: "#34d399",
      blocked: "#f59e0b",
      review: "#f472b6",
      done: "#22c55e",
      archived: "#64748b"
    };
    const STATUS_PRIORITY_RANK = {
      running: 0,
      review: 1,
      blocked: 2,
      triage: 3,
      ready: 4,
      scheduled: 5,
      todo: 6,
      done: 7,
      archived: 8
    };
    const RELATION_LABELS = {
      triage_exit: "triage → plan",
      specialist_of: "specialist",
      split_of: "timeout split",
      filter_of: "review filter",
      origin_card: "spark origin",
      goal_root: "goal root",
      created: "spawned",
      key_ref: "key ref",
      source_ref: "source ref",
      workflow_parent: "workflow",
      task_link: "task link"
    };
    async function apiGet(path) {
      const url = `${API_ROOT}${path}`;
      if (typeof SDK?.fetchJSON === "function") {
        return SDK.fetchJSON(url);
      }
      const fetcher = typeof SDK?.authedFetch === "function" ? SDK.authedFetch : fetch;
      const res = await fetcher(url, {
        headers: { Accept: "application/json" },
        credentials: "same-origin"
      });
      if (!res.ok) {
        let detail = `HTTP ${res.status}`;
        try {
          const body = await res.json();
          if (body && typeof body.detail === "string") detail = body.detail;
        } catch {
        }
        throw new Error(detail);
      }
      return res.json();
    }
    const FINISHED_STATUSES = /* @__PURE__ */ new Set(["done", "archived"]);
    const AGE_UNITS = { now: "now", m: "m", h: "h", d: "d", w: "w", mo: "mo", y: "y" };
    PLUGINS.register("kanban-gantt", KanbanGanttWebPage);
  }
})();
