/**
 * Hermes Kanban Gantt — Full Web Dashboard UI (`dashboard/dist/index.js`).
 *
 * Consumes `window.__HERMES_PLUGIN_SDK__` and registers `"kanban-gantt"` on
 * `window.__HERMES_PLUGINS__`, sharing the pure layout & timeline cores
 * (`src/core/gantt-core.ts` and `src/core/graph-core.ts`) with the desktop
 * renderer while surfacing Spark-to-Descendant Initiative Lineage and the
 * `Origin Lineage` vs `Execution Gates` projection toggle.
 */
import {
  DAY,
  TREE_INSET,
  computeDomain,
  lastActivity,
  matchesSearch,
  nowLineX,
  relativeAge,
  shortId,
  statusTone,
  taskBars,
  tickUnit,
  ticks,
  titleParts,
  treeMarks,
  treeRows
} from './core/gantt-core.ts'
import {
  NODE_H,
  NODE_W,
  graphEdges,
  graphNodes,
  layoutGraph,
  lineage as computeLineage
} from './core/graph-core.ts'

declare global {
  interface Window {
    __HERMES_PLUGIN_SDK__?: any
    __HERMES_PLUGINS__?: {
      register: (id: string, component: any) => void
    }
  }
}

const SDK = typeof window !== 'undefined' ? window.__HERMES_PLUGIN_SDK__ : null
const PLUGINS = typeof window !== 'undefined' ? window.__HERMES_PLUGINS__ : null

if (!SDK || !PLUGINS) {
  if (typeof console !== 'undefined') {
    console.warn('[kanban-gantt] dashboard SDK unavailable; page not registered')
  }
} else {
  const React = SDK.React
  const h = React.createElement
  const Fragment = React.Fragment
  const hooks = SDK.hooks || React
  const { useState, useEffect, useCallback, useMemo } = hooks
  const ui = SDK.components || {}
  const cn = SDK.utils?.cn || ((...parts: any[]) => parts.filter(Boolean).join(' '))

  const API_ROOT = '/api/plugins/kanban-gantt'
  const STORAGE_PREFIX = 'hermes-kanban-gantt:'
  const VIEW_STORAGE_KEY = 'webViewMode.v2'
  const VIEW_IDS = ['groups', 'initiatives', 'graph', 'timeline', 'list']

  const STATUS_LABELS: Record<string, string> = {
    triage: 'Triage',
    todo: 'Todo',
    scheduled: 'Scheduled',
    ready: 'Ready',
    running: 'Running',
    blocked: 'Blocked',
    review: 'Review',
    done: 'Done',
    archived: 'Archived'
  }

  const STATUS_DOT: Record<string, string> = {
    triage: '#38bdf8',
    todo: '#94a3b8',
    scheduled: '#a78bfa',
    ready: '#60a5fa',
    running: '#34d399',
    blocked: '#f59e0b',
    review: '#f472b6',
    done: '#22c55e',
    archived: '#64748b'
  }

  const STATUS_PRIORITY_RANK: Record<string, number> = {
    running: 0,
    review: 1,
    blocked: 2,
    triage: 3,
    ready: 4,
    scheduled: 5,
    todo: 6,
    done: 7,
    archived: 8
  }

  const RELATION_LABELS: Record<string, string> = {
    triage_exit: 'triage → plan',
    specialist_of: 'specialist',
    split_of: 'timeout split',
    filter_of: 'review filter',
    origin_card: 'spark origin',
    goal_root: 'goal root',
    created: 'spawned',
    key_ref: 'key ref',
    source_ref: 'source ref',
    workflow_parent: 'workflow',
    task_link: 'task link'
  }

  function readStorage(key: string, fallback: string): string {
    try {
      const val = localStorage.getItem(STORAGE_PREFIX + key)
      return val != null ? val : fallback
    } catch {
      return fallback
    }
  }

  function writeStorage(key: string, value: string): void {
    try {
      localStorage.setItem(STORAGE_PREFIX + key, value)
    } catch {
      /* ignore private-mode quota errors */
    }
  }

  async function apiGet(path: string): Promise<any> {
    const url = `${API_ROOT}${path}`
    if (typeof SDK?.fetchJSON === 'function') {
      return SDK.fetchJSON(url)
    }
    const fetcher = typeof SDK?.authedFetch === 'function' ? SDK.authedFetch : fetch
    const res = await fetcher(url, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin'
    })
    if (!res.ok) {
      let detail = `HTTP ${res.status}`
      try {
        const body = await res.json()
        if (body && typeof body.detail === 'string') detail = body.detail
      } catch {
        /* keep status */
      }
      throw new Error(detail)
    }
    return res.json()
  }

  function toneFor(status: string): string {
    return STATUS_DOT[status] || '#94a3b8'
  }

  function resolveWebBarTone(rawTone: string | undefined, status: string): string {
    if (rawTone && /^#[0-9a-fA-F]{6}$/.test(rawTone.trim())) {
      return rawTone.trim()
    }
    return toneFor(status)
  }

  function hexAlpha(hexColor: string, alphaHex: string): string {
    const clean = resolveWebBarTone(hexColor, 'todo')
    return `${clean}${alphaHex}`
  }

  function formatDurationShort(sec: number): string {
    const s = Math.max(0, Math.round(sec))
    if (s < 60) return `${s}s`
    if (s < 3600) return `${Math.round(s / 60)}m`
    if (s < DAY) {
      const hrs = Math.floor(s / 3600)
      const mins = Math.round((s % 3600) / 60)
      return mins > 0 && hrs < 6 ? `${hrs}h ${mins}m` : `${hrs}h`
    }
    const days = Math.floor(s / DAY)
    const remHrs = Math.round((s % DAY) / 3600)
    return remHrs > 0 && days < 7 ? `${days}d ${remHrs}h` : `${days}d`
  }

  function webTaskBars(task: any, now: number): any[] {
    const coreBars = taskBars(task, now) || []
    const isQueuedOpen =
      task.status === 'todo' ||
      task.status === 'ready' ||
      task.status === 'scheduled' ||
      task.status === 'triage'
    if (isQueuedOpen) {
      const created = task.created_at ?? now
      const hasRealRuns = Array.isArray(task.runs) && task.runs.some((r: any) => r && r.started_at != null)
      if (!hasRealRuns) {
        return [
          {
            t0: created,
            t1: Math.max(created + 1800, now),
            kind: 'queued-wait',
            tone: toneFor(task.status)
          }
        ]
      }
      const lastEnd = coreBars.reduce((mx: number, b: any) => Math.max(mx, b.t1 ?? b.t0 ?? 0), created)
      if (lastEnd < now) {
        return [
          ...coreBars,
          {
            t0: lastEnd,
            t1: Math.max(lastEnd + 1800, now),
            kind: 'queued-wait',
            tone: toneFor(task.status)
          }
        ]
      }
    }
    return coreBars
  }

  function sortTasksActiveFirst(tasks: any[]): any[] {
    return [...tasks].sort((a, b) => {
      const ra = STATUS_PRIORITY_RANK[a.status] ?? 7
      const rb = STATUS_PRIORITY_RANK[b.status] ?? 7
      if (ra !== rb) return ra - rb
      const la = lastActivity(a) ?? a.created_at ?? 0
      const lb = lastActivity(b) ?? b.created_at ?? 0
      if (lb !== la) return lb - la
      return String(a.id || '').localeCompare(String(b.id || ''))
    })
  }

  function formatRelation(rel?: string): string {
    if (!rel) return ''
    return RELATION_LABELS[rel] || rel.replace(/_/g, ' ')
  }

  function formatStamp(ts?: number | null): string {
    if (!ts || !Number.isFinite(ts)) return '—'
    try {
      return new Date(Number(ts) * 1000).toLocaleString()
    } catch {
      return '—'
    }
  }

  function projectTaskEdges(tasks: any[], edgeMode: 'lineage' | 'gates'): any[] {
    return (tasks || []).map(t => {
      if (edgeMode === 'lineage' && Array.isArray(t.lineage_parents)) {
        return {
          ...t,
          exec_parents: t.parents || [],
          exec_children: t.children || [],
          parents: t.lineage_parents,
          children: t.lineage_children || []
        }
      }
      return {
        ...t,
        exec_parents: t.parents || [],
        exec_children: t.children || [],
        parents: t.parents || [],
        children: t.children || []
      }
    })
  }

  function StatusPill({ status }: { status: string }) {
    const color = toneFor(status)
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '5px',
          padding: '2px 8px',
          borderRadius: '999px',
          fontSize: '11px',
          fontWeight: 600,
          border: `1px solid ${color}55`,
          backgroundColor: `${color}18`,
          color
        }}
      >
        <span
          style={{
            width: '6px',
            height: '6px',
            borderRadius: '999px',
            backgroundColor: color
          }}
        />
        {STATUS_LABELS[status] || status || 'unknown'}
      </span>
    )
  }

  function PrefixBadge({ label }: { label?: string | null }) {
    if (!label) return null
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          padding: '1px 6px',
          borderRadius: '4px',
          fontSize: '10.5px',
          fontWeight: 600,
          backgroundColor: 'rgba(99, 102, 241, 0.14)',
          border: '1px solid rgba(99, 102, 241, 0.35)',
          color: '#818cf8',
          whiteSpace: 'nowrap'
        }}
      >
        {label}
      </span>
    )
  }

  function RelationChip({ relation }: { relation?: string }) {
    const text = formatRelation(relation)
    if (!text || text === 'task link') return null
    return (
      <span
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          padding: '0 5px',
          borderRadius: '4px',
          fontSize: '10px',
          fontFamily: 'monospace',
          backgroundColor: 'rgba(148, 163, 184, 0.12)',
          border: '1px solid rgba(148, 163, 184, 0.25)',
          color: 'var(--text-tertiary, #94a3b8)',
          whiteSpace: 'nowrap'
        }}
      >
        {text}
      </span>
    )
  }

  function Segmented({
    options,
    value,
    onChange,
    ariaLabel
  }: {
    options: Array<{ id: string; label: string; badge?: number | null; hint?: string }>
    value: string
    onChange: (next: string) => void
    ariaLabel?: string
  }) {
    return (
      <div
        role="group"
        aria-label={ariaLabel}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '2px',
          padding: '2px',
          borderRadius: '6px',
          backgroundColor: 'rgba(148, 163, 184, 0.14)',
          border: '1px solid rgba(148, 163, 184, 0.2)'
        }}
      >
        {options.map(opt => {
          const active = opt.id === value
          return (
            <button
              key={opt.id}
              type="button"
              title={opt.hint || opt.label}
              aria-pressed={active}
              onClick={() => onChange(opt.id)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '5px',
                padding: '4px 10px',
                borderRadius: '4px',
                fontSize: '12px',
                fontWeight: active ? 600 : 500,
                border: 'none',
                cursor: 'pointer',
                backgroundColor: active ? 'var(--bg-elevated, rgba(30, 41, 59, 0.95))' : 'transparent',
                color: active ? 'var(--text-primary, #f8fafc)' : 'var(--text-secondary, #94a3b8)',
                boxShadow: active ? '0 1px 2px rgba(0,0,0,0.2)' : 'none'
              }}
            >
              <span>{opt.label}</span>
              {opt.badge != null ? (
                <span style={{ opacity: 0.75, fontSize: '11px', fontVariantNumeric: 'tabular-nums' }}>
                  · {opt.badge}
                </span>
              ) : null}
            </button>
          )
        })}
      </div>
    )
  }

  function InitiativesView({
    initiatives,
    tasksById,
    now,
    selectedTaskId,
    onOpenTask,
    showArchived,
    scope,
    search
  }: {
    initiatives: any[]
    tasksById: Map<string, any>
    now: number
    selectedTaskId: string | null
    onOpenTask: (id: string) => void
    showArchived: boolean
    scope: 'all' | 'open' | 'running' | 'blocked'
    search: string
  }) {
    const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})

    const filtered = useMemo(() => {
      const q = (search || '').trim().toLowerCase()
      return (initiatives || []).filter(init => {
        if (!showArchived && init.open_cards === 0 && init.status === 'archived') {
          return false
        }
        if (scope === 'open' && init.open_cards === 0) return false
        if (scope === 'running' && !(init.counts?.running > 0)) return false
        if (scope === 'blocked' && !(init.counts?.blocked > 0)) return false
        if (!q) return true
        if (
          String(init.initiative || '').toLowerCase().includes(q) ||
          String(init.title || '').toLowerCase().includes(q) ||
          String(init.origin_id || '').toLowerCase().includes(q) ||
          String(init.purpose || '').toLowerCase().includes(q) ||
          String(init.problem || '').toLowerCase().includes(q)
        ) {
          return true
        }
        return (init.task_ids || []).some((tid: string) => {
          const t = tasksById.get(tid)
          return t && matchesSearch(t, q)
        })
      })
    }, [initiatives, showArchived, scope, search, tasksById])

    if (!filtered.length) {
      return (
        <div
          style={{
            padding: '40px 24px',
            textAlign: 'center',
            border: '1px dashed rgba(148,163,184,0.28)',
            borderRadius: '8px',
            color: 'var(--text-secondary, #94a3b8)'
          }}
        >
          <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '6px' }}>
            No matching initiatives for the current filter
          </div>
          <div style={{ fontSize: '12.5px', opacity: 0.8 }}>
            Switch Scope to &ldquo;All&rdquo; or enable &ldquo;Show archived&rdquo; to inspect completed Spark trees.
          </div>
        </div>
      )
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {filtered.map((init, initIdx) => {
          const isOpen = expandedIds[init.id] ?? (initIdx < 5 && init.open_cards > 0)
          const memberTasks = (init.task_ids || [])
            .map((tid: string) => tasksById.get(tid))
            .filter(Boolean)
            .map((t: any) => ({
              ...t,
              parents: t.lineage_parents || t.parents || [],
              children: t.lineage_children || t.children || []
            }))
          const rows = isOpen ? treeRows(memberTasks, { search }) : []
          const doneCount = (init.counts?.done || 0) + (init.counts?.archived || 0)
          const pct = init.total_cards > 0 ? Math.round((doneCount / init.total_cards) * 100) : 0
          const shown = titleParts(init.title || init.origin_id, true)

          return (
            <div
              key={init.id}
              data-initiative-id={init.id}
              style={{
                border: '1px solid rgba(148, 163, 184, 0.24)',
                borderRadius: '8px',
                backgroundColor: 'var(--bg-card, rgba(15, 23, 42, 0.55))',
                overflow: 'hidden'
              }}
            >
              <div
                style={{
                  padding: '12px 14px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  borderBottom: isOpen ? '1px solid rgba(148, 163, 184, 0.16)' : 'none'
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: '1 1 320px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => setExpandedIds(prev => ({ ...prev, [init.id]: !isOpen }))}
                      style={{
                        width: '22px',
                        height: '22px',
                        borderRadius: '4px',
                        border: '1px solid rgba(148, 163, 184, 0.3)',
                        background: 'transparent',
                        color: 'inherit',
                        cursor: 'pointer',
                        fontWeight: 700,
                        fontSize: '12px'
                      }}
                      title={isOpen ? 'Collapse descendant tree' : 'Expand descendant tree'}
                    >
                      {isOpen ? '−' : '+'}
                    </button>
                    <PrefixBadge label={init.initiative} />
                    <button
                      type="button"
                      onClick={() => onOpenTask(init.origin_id)}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: 'var(--text-primary, #f8fafc)',
                        fontWeight: 600,
                        fontSize: '14px',
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                      title="Open originating Spark card"
                    >
                      {shown.text || init.title}
                    </button>
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontSize: '11px',
                        color: 'var(--text-tertiary, #94a3b8)',
                        padding: '1px 5px',
                        borderRadius: '4px',
                        backgroundColor: 'rgba(148,163,184,0.1)'
                      }}
                      title="Originating Spark card ID"
                    >
                      Spark {init.origin_id}
                    </span>
                    <StatusPill status={init.status} />
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '11.5px' }}>
                    {Object.entries(init.counts || {}).map(([st, cnt]) => (
                      <span
                        key={st}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '4px',
                          color: toneFor(st),
                          fontWeight: 600
                        }}
                      >
                        {STATUS_LABELS[st] || st}: {String(cnt)}
                      </span>
                    ))}
                    <span style={{ color: 'var(--text-tertiary, #94a3b8)' }}>
                      · {init.total_cards} card{init.total_cards === 1 ? '' : 's'} ({pct}% complete)
                    </span>
                    {init.last_activity_at ? (
                      <span style={{ color: 'var(--text-tertiary, #94a3b8)' }}>
                        · active {relativeAge(init.last_activity_at, now, { now: 'now', m: 'm', h: 'h', d: 'd', w: 'w', mo: 'mo', y: 'y' })} ago
                      </span>
                    ) : null}
                  </div>
                </div>

                {(init.problem || init.purpose) ? (
                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                      gap: '8px',
                      padding: '8px 10px',
                      borderRadius: '6px',
                      backgroundColor: 'rgba(148, 163, 184, 0.07)',
                      fontSize: '12px',
                      lineHeight: 1.45
                    }}
                  >
                    {init.problem ? (
                      <div>
                        <span style={{ fontWeight: 600, color: 'var(--text-secondary, #cbd5e1)' }}>Why Now / Problem: </span>
                        <span style={{ color: 'var(--text-secondary, #94a3b8)' }}>{init.problem}</span>
                      </div>
                    ) : null}
                    {init.purpose ? (
                      <div>
                        <span style={{ fontWeight: 600, color: 'var(--text-secondary, #cbd5e1)' }}>Scope / Intent: </span>
                        <span style={{ color: 'var(--text-secondary, #94a3b8)' }}>{init.purpose}</span>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {isOpen ? (
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {rows.map((row: any, idx: number) => {
                    const t = row.task
                    const tShown = titleParts(t.title, true)
                    const isSelected = selectedTaskId === t.id
                    const isSpark = t.id === init.origin_id
                    return (
                      <div
                        key={row.secondary ? `${t.id}@${row.parentId}` : t.id}
                        onClick={() => onOpenTask(t.id)}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'minmax(260px, 2fr) 120px 105px 72px minmax(160px, 1.4fr)',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '7px 14px',
                          cursor: 'pointer',
                          borderTop: idx === 0 ? 'none' : '1px solid rgba(148, 163, 184, 0.1)',
                          backgroundColor: isSelected
                            ? 'rgba(99, 102, 241, 0.16)'
                            : idx % 2 === 1
                              ? 'rgba(148, 163, 184, 0.03)'
                              : 'transparent'
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                            paddingLeft: `${row.depth * 18}px`,
                            minWidth: 0
                          }}
                        >
                          {row.depth > 0 ? (
                            <span style={{ color: 'rgba(148,163,184,0.55)', fontFamily: 'monospace', fontSize: '12px' }}>
                              {row.lastSibling ? '└─' : '├─'}
                            </span>
                          ) : null}
                          {isSpark ? (
                            <span
                              style={{
                                fontSize: '10px',
                                fontWeight: 700,
                                padding: '0 5px',
                                borderRadius: '3px',
                                backgroundColor: 'rgba(245, 158, 11, 0.18)',
                                color: '#fbbf24',
                                border: '1px solid rgba(245, 158, 11, 0.35)'
                              }}
                            >
                              SPARK
                            </span>
                          ) : (
                            <RelationChip relation={t.lineage_relation} />
                          )}
                          <span
                            style={{
                              fontSize: '12.5px',
                              fontWeight: isSpark || t.status === 'running' ? 600 : 400,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap'
                            }}
                            title={t.title}
                          >
                            {tShown.text || t.title}
                          </span>
                          <span style={{ fontFamily: 'monospace', fontSize: '10.5px', opacity: 0.6, flexShrink: 0 }}>
                            {shortId(t.id)}
                          </span>
                        </div>

                        <div style={{ fontSize: '11.5px', color: 'var(--text-secondary, #94a3b8)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {t.assignee || <span style={{ opacity: 0.5, fontStyle: 'italic' }}>unassigned</span>}
                        </div>

                        <div>
                          <StatusPill status={t.status} />
                        </div>

                        <div style={{ fontSize: '11px', color: 'var(--text-tertiary, #94a3b8)', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                          {relativeAge(lastActivity(t), now, { now: 'now', m: 'm', h: 'h', d: 'd', w: 'w', mo: 'mo', y: 'y' })}
                        </div>

                        <div
                          style={{
                            fontSize: '11.5px',
                            color: 'var(--text-tertiary, #94a3b8)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap'
                          }}
                          title={t.latest_summary || t.purpose || ''}
                        >
                          {t.latest_summary || t.purpose || '—'}
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : null}
            </div>
          )
        })}
      </div>
    )
  }

  const FINISHED_STATUSES = new Set(['done', 'archived'])
  const AGE_UNITS = { now: 'now', m: 'm', h: 'h', d: 'd', w: 'w', mo: 'mo', y: 'y' }

  /** When a card is next due to wake, as "wakes in 3h" or "wake 2h overdue". */
  function wakeLabel(wakeAt: unknown, now: number): string {
    const at = Number(wakeAt)
    if (!Number.isFinite(at) || at <= 0) return ''
    if (at >= now) {
      const until = relativeAge(now, at, AGE_UNITS)
      return until === AGE_UNITS.now ? 'wakes now' : `wakes in ${until}`
    }
    const late = relativeAge(at, now, AGE_UNITS)
    return late === AGE_UNITS.now ? 'wake due now' : `wake ${late} overdue`
  }

  /**
   * Cards this one waits on. An enricher's `waiting_on` list wins (an empty list
   * means "nothing on the board"); without one, the open execution prerequisites.
   */
  function waitingOnIds(task: any, tasksById: Map<string, any>): string[] {
    if (Array.isArray(task.waiting_on)) return task.waiting_on
    const parents: string[] = task.exec_parents || task.parents || []
    return parents.filter(id => {
      const parent = tasksById.get(id)
      return parent && !FINISHED_STATUSES.has(parent.status)
    })
  }

  /** Finished execution prerequisites: shown collapsed under the card that needed them. */
  function finishedPrerequisites(task: any, tasksById: Map<string, any>): any[] {
    const parents: string[] = task.exec_parents || task.parents || []
    return parents
      .map(id => tasksById.get(id))
      .filter((parent: any) => parent && FINISHED_STATUSES.has(parent.status))
  }

  function CardChip({ task, id, onOpenTask }: { task: any; id: string; onOpenTask: (id: string) => void }) {
    const title = task ? titleParts(task.title, true).text || task.title || id : id
    const status = task?.status || ''
    return (
      <button
        type="button"
        title={`${id}${status ? ` (${STATUS_LABELS[status] || status})` : ''}: ${title}`}
        onClick={(e: any) => {
          e.stopPropagation()
          onOpenTask(id)
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          maxWidth: '100%',
          padding: '1px 6px',
          borderRadius: '4px',
          border: `1px solid ${hexAlpha(toneFor(status), '55')}`,
          backgroundColor: hexAlpha(toneFor(status), '14'),
          color: 'var(--text-secondary, #cbd5e1)',
          fontSize: '10.5px',
          cursor: 'pointer'
        }}
      >
        <span style={{ width: '6px', height: '6px', borderRadius: '999px', backgroundColor: toneFor(status), flexShrink: 0 }} />
        <span style={{ fontFamily: 'monospace', flexShrink: 0 }}>{shortId(id)}</span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
      </button>
    )
  }

  /**
   * Open cards in the groups an enricher supplies (`snapshot.groups`): one column
   * per group, in the enricher's order. Each card shows its reason line
   * (`group_note`), the cards it waits on, its wake time, and its finished
   * prerequisites collapsed beneath it.
   */
  function GroupsView({
    groups,
    tasksById,
    now,
    selectedTaskId,
    onOpenTask,
    matchTask
  }: {
    groups: any[]
    tasksById: Map<string, any>
    now: number
    selectedTaskId: string | null
    onOpenTask: (id: string) => void
    matchTask: (task: any) => boolean
  }) {
    const [collapsed, setCollapsed] = useState<Record<string, boolean>>({})
    const [openPrereqs, setOpenPrereqs] = useState<Record<string, boolean>>({})

    return (
      <div
        data-groups-view="true"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '12px',
          alignItems: 'start'
        }}
      >
        {(groups || []).map(group => {
          const tone = resolveWebBarTone(group.tone, 'todo')
          const members = (group.task_ids || [])
            .map((id: string) => tasksById.get(id))
            .filter((task: any) => task && matchTask(task))
          const isCollapsed = Boolean(collapsed[group.id])
          return (
            <section
              key={group.id}
              data-group-id={group.id}
              style={{
                border: '1px solid rgba(148, 163, 184, 0.24)',
                borderTop: `3px solid ${tone}`,
                borderRadius: '8px',
                backgroundColor: 'var(--bg-card, rgba(15, 23, 42, 0.55))',
                overflow: 'hidden'
              }}
            >
              <button
                type="button"
                onClick={() => setCollapsed(prev => ({ ...prev, [group.id]: !isCollapsed }))}
                title={isCollapsed ? 'Show cards' : 'Hide cards'}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '3px',
                  width: '100%',
                  padding: '10px 12px',
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  textAlign: 'left',
                  cursor: 'pointer'
                }}
              >
                <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '13.5px', fontWeight: 700 }}>{group.label || group.id}</span>
                  <span style={{ fontSize: '13px', fontWeight: 700, color: tone, fontVariantNumeric: 'tabular-nums' }}>
                    {members.length}
                  </span>
                  <span style={{ marginLeft: 'auto', fontSize: '11px', opacity: 0.6 }}>{isCollapsed ? '+' : '−'}</span>
                </span>
                {group.description ? (
                  <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #94a3b8)', lineHeight: 1.35 }}>
                    {group.description}
                  </span>
                ) : null}
              </button>

              {isCollapsed ? null : (
                <div style={{ maxHeight: '72vh', overflowY: 'auto' }}>
                  {members.length === 0 ? (
                    <div style={{ padding: '10px 12px', fontSize: '11.5px', color: 'var(--text-tertiary, #94a3b8)' }}>
                      Nothing here.
                    </div>
                  ) : null}
                  {members.map((task: any) => {
                    const shown = titleParts(task.title, true)
                    const waits = waitingOnIds(task, tasksById)
                    const finished = finishedPrerequisites(task, tasksById)
                    const showFinished = Boolean(openPrereqs[`${group.id}:${task.id}`])
                    const wake = wakeLabel(task.wake_at, now)
                    return (
                      <div
                        key={task.id}
                        data-group-task={task.id}
                        onClick={() => onOpenTask(task.id)}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px',
                          padding: '8px 12px',
                          cursor: 'pointer',
                          borderTop: '1px solid rgba(148, 163, 184, 0.12)',
                          backgroundColor: selectedTaskId === task.id ? 'rgba(99, 102, 241, 0.16)' : 'transparent'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px' }}>
                          <StatusPill status={task.status} />
                          <span
                            title={task.title}
                            style={{ fontSize: '12.5px', fontWeight: 600, lineHeight: 1.35, minWidth: 0, overflowWrap: 'anywhere' }}
                          >
                            {shown.text || task.title}
                          </span>
                        </div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', fontSize: '11px', color: 'var(--text-tertiary, #94a3b8)' }}>
                          <span style={{ fontFamily: 'monospace' }}>{shortId(task.id)}</span>
                          <span>{task.assignee || 'unassigned'}</span>
                          <span>· {relativeAge(lastActivity(task), now, AGE_UNITS) || '—'}</span>
                          {wake ? <span style={{ color: tone }}>· {wake}</span> : null}
                        </div>
                        {task.group_note ? (
                          <div style={{ fontSize: '11.5px', lineHeight: 1.4, color: 'var(--text-secondary, #cbd5e1)', overflowWrap: 'anywhere' }}>
                            {task.group_note}
                          </div>
                        ) : null}
                        {waits.length > 0 ? (
                          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px' }}>
                            <span style={{ fontSize: '10.5px', color: 'var(--text-tertiary, #94a3b8)' }}>Waiting on</span>
                            {waits.map((id: string) => (
                              <CardChip key={id} id={id} task={tasksById.get(id)} onOpenTask={onOpenTask} />
                            ))}
                          </div>
                        ) : null}
                        {finished.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                            <button
                              type="button"
                              data-finished-prerequisites={task.id}
                              onClick={(e: any) => {
                                e.stopPropagation()
                                const key = `${group.id}:${task.id}`
                                setOpenPrereqs(prev => ({ ...prev, [key]: !showFinished }))
                              }}
                              style={{
                                alignSelf: 'flex-start',
                                padding: 0,
                                border: 'none',
                                background: 'transparent',
                                color: 'var(--text-tertiary, #94a3b8)',
                                fontSize: '10.5px',
                                cursor: 'pointer'
                              }}
                            >
                              {`${showFinished ? '▾' : '▸'} ${finished.length} finished prerequisite${finished.length === 1 ? '' : 's'}`}
                            </button>
                            {showFinished ? (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', paddingLeft: '12px' }}>
                                {finished.map((parent: any) => (
                                  <CardChip key={parent.id} id={parent.id} task={parent} onOpenTask={onOpenTask} />
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )
                  })}
                </div>
              )}
            </section>
          )
        })}
      </div>
    )
  }

  function WebGraphView({
    tasks,
    selectedId,
    onOpenTask
  }: {
    tasks: any[]
    selectedId: string | null
    onOpenTask: (id: string) => void
  }) {
    const [arrangement, setArrangement] = useState<string>(() => readStorage('graphArrange', 'down'))
    const [zoom, setZoom] = useState<number>(1)

    const changeArrange = (next: string) => {
      setArrangement(next)
      writeStorage('graphArrange', next)
    }

    const MAX_GRAPH_NODES = 240
    const { layout, nodesById, activeSet, truncatedFrom } = useMemo(() => {
      const capped = tasks.length > MAX_GRAPH_NODES ? sortTasksActiveFirst(tasks).slice(0, MAX_GRAPH_NODES) : tasks
      const nodes = graphNodes(capped)
      const edges = graphEdges(capped)
      const cardW = NODE_W + 36
      const cardH = NODE_H + 18
      const computed = layoutGraph(nodes, edges, {
        arrangement,
        sortBy: 'status',
        nodeW: cardW,
        nodeH: cardH
      })
      const map = new Map(capped.map(t => [t.id, t]))
      let highlighted: Set<string> | null = null
      if (selectedId && map.has(selectedId)) {
        const lin = computeLineage(nodes, edges, selectedId)
        highlighted = new Set([selectedId, ...lin.upstream, ...lin.downstream])
      }
      return {
        layout: computed,
        nodesById: map,
        activeSet: highlighted,
        truncatedFrom: tasks.length > MAX_GRAPH_NODES ? tasks.length : 0
      }
    }, [tasks, arrangement, selectedId])

    if (!tasks.length) {
      return (
        <div style={{ padding: '36px', textAlign: 'center', color: 'var(--text-secondary, #94a3b8)' }}>
          No tasks match the current filter.
        </div>
      )
    }

    const pad = 28
    const canvasW = Math.max(480, (layout.width || 480) + pad * 2)
    const canvasH = Math.max(320, (layout.height || 320) + pad * 2)

    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          border: '1px solid rgba(148,163,184,0.24)',
          borderRadius: '8px',
          backgroundColor: 'var(--bg-card, rgba(15, 23, 42, 0.5))',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '8px 12px',
            borderBottom: '1px solid rgba(148,163,184,0.16)',
            flexWrap: 'wrap',
            gap: '8px'
          }}
        >
          <Segmented
            ariaLabel="Graph arrangement"
            value={arrangement}
            onChange={changeArrange}
            options={[
              { id: 'down', label: 'Top → Down' },
              { id: 'flow', label: 'Left → Right' },
              { id: 'status', label: 'By Status' },
              { id: 'compact', label: 'Compact Grid' }
            ]}
          />
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' }}>
            <button
              type="button"
              onClick={() => setZoom(z => Math.max(0.4, Math.round((z - 0.15) * 100) / 100))}
              style={{ padding: '2px 8px', borderRadius: '4px', border: '1px solid rgba(148,163,184,0.3)', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
            >
              −
            </button>
            <span style={{ minWidth: '44px', textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}>
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom(z => Math.min(1.8, Math.round((z + 0.15) * 100) / 100))}
              style={{ padding: '2px 8px', borderRadius: '4px', border: '1px solid rgba(148,163,184,0.3)', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
            >
              +
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              style={{ padding: '2px 8px', borderRadius: '4px', border: '1px solid rgba(148,163,184,0.3)', background: 'transparent', color: 'inherit', cursor: 'pointer' }}
            >
              100%
            </button>
            <span style={{ marginLeft: '8px', color: 'var(--text-tertiary, #94a3b8)', fontSize: '11.5px' }}>
              {layout.nodes.length} nodes · {layout.edges.length} edges
              {layout.implied ? ` (${layout.implied} transitive hidden)` : ''}
              {truncatedFrom ? ` · capped from ${truncatedFrom} (narrow by Initiative or Search)` : ''}
            </span>
          </div>
        </div>

        <div style={{ overflow: 'auto', maxHeight: '72vh', position: 'relative' }}>
          <div
            style={{
              width: `${Math.round(canvasW * zoom)}px`,
              height: `${Math.round(canvasH * zoom)}px`,
              position: 'relative'
            }}
          >
            <div
              style={{
                width: `${canvasW}px`,
                height: `${canvasH}px`,
                transform: `scale(${zoom})`,
                transformOrigin: '0 0',
                position: 'relative'
              }}
            >
              <svg
                width={canvasW}
                height={canvasH}
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              >
                <defs>
                  <marker
                    id="kg-web-arrow"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
                  </marker>
                  <marker
                    id="kg-web-arrow-hi"
                    viewBox="0 0 10 10"
                    refX="8"
                    refY="5"
                    markerWidth="6"
                    markerHeight="6"
                    orient="auto-start-reverse"
                  >
                    <path d="M 0 1 L 10 5 L 0 9 z" fill="#818cf8" />
                  </marker>
                </defs>
                {(layout.edges || []).map((e: any, idx: number) => {
                  const x1 = e.x1 + pad
                  const y1 = e.y1 + pad
                  const x2 = e.x2 + pad
                  const y2 = e.y2 + pad
                  const hi = activeSet ? activeSet.has(e.from) && activeSet.has(e.to) : false
                  const dimmed = activeSet && !hi
                  const d =
                    arrangement === 'flow' || arrangement === 'status'
                      ? `M ${x1} ${y1} C ${(x1 + x2) / 2} ${y1}, ${(x1 + x2) / 2} ${y2}, ${x2} ${y2}`
                      : `M ${x1} ${y1} C ${x1} ${(y1 + y2) / 2}, ${x2} ${(y1 + y2) / 2}, ${x2} ${y2}`
                  return (
                    <path
                      key={`${e.from}->${e.to}:${idx}`}
                      d={d}
                      fill="none"
                      stroke={hi ? '#818cf8' : '#64748b'}
                      strokeWidth={hi ? 2 : 1.35}
                      strokeOpacity={dimmed ? 0.2 : 0.75}
                      markerEnd={hi ? 'url(#kg-web-arrow-hi)' : 'url(#kg-web-arrow)'}
                    />
                  )
                })}
              </svg>

              {(layout.columns || []).map((col: any) => (
                <div
                  key={`col:${col.status}`}
                  style={{
                    position: 'absolute',
                    left: `${col.x + pad}px`,
                    top: `${col.y + pad}px`,
                    width: `${col.w}px`,
                    height: `${col.h}px`,
                    borderRadius: '8px',
                    border: '1px solid rgba(148,163,184,0.18)',
                    backgroundColor: 'rgba(148,163,184,0.04)',
                    padding: '6px 8px',
                    fontSize: '11px',
                    fontWeight: 600,
                    color: toneFor(col.status)
                  }}
                >
                  {STATUS_LABELS[col.status] || col.status} · {col.count}
                </div>
              ))}

              {(layout.nodes || []).map((n: any) => {
                const raw = nodesById.get(n.id) || n
                const shown = titleParts(raw.title || n.id, true)
                const isSelected = selectedId === n.id
                const dimmed = activeSet && !activeSet.has(n.id)
                const tone = toneFor(raw.status)
                return (
                  <div
                    key={n.id}
                    data-web-graph-node={n.id}
                    onClick={() => onOpenTask(n.id)}
                    style={{
                      position: 'absolute',
                      left: `${n.x + pad}px`,
                      top: `${n.y + pad}px`,
                      width: `${n.w}px`,
                      height: `${n.h}px`,
                      borderRadius: '6px',
                      border: isSelected ? '2px solid #818cf8' : '1px solid rgba(148,163,184,0.28)',
                      borderLeft: `5px solid ${tone}`,
                      backgroundColor: 'var(--bg-elevated, #0f172a)',
                      padding: '6px 8px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      cursor: 'pointer',
                      opacity: dimmed ? 0.32 : 1,
                      boxShadow: isSelected ? '0 0 0 3px rgba(129,140,248,0.25)' : '0 1px 3px rgba(0,0,0,0.25)',
                      overflow: 'hidden'
                    }}
                    title={`${raw.title} (${n.id})`}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', minWidth: 0 }}>
                      {raw.initiative || shown.prefix ? (
                        <span
                          style={{
                            fontSize: '9.5px',
                            fontWeight: 600,
                            padding: '0 4px',
                            borderRadius: '3px',
                            backgroundColor: 'rgba(99,102,241,0.16)',
                            color: '#a5b4fc',
                            maxWidth: '92px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            flexShrink: 0
                          }}
                        >
                          {raw.initiative || shown.prefix}
                        </span>
                      ) : null}
                      <RelationChip relation={raw.lineage_relation} />
                    </div>

                    <div
                      style={{
                        fontSize: '11.5px',
                        fontWeight: 600,
                        lineHeight: 1.28,
                        color: 'var(--text-primary, #f8fafc)',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden'
                      }}
                    >
                      {shown.text || raw.title}
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '6px',
                        fontSize: '10px',
                        color: 'var(--text-tertiary, #94a3b8)'
                      }}
                    >
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {raw.assignee || STATUS_LABELS[raw.status] || raw.status}
                      </span>
                      <span style={{ fontFamily: 'monospace', flexShrink: 0 }}>{shortId(n.id)}</span>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      </div>
    )
  }

  function WebTimelineAndListView({
    rows,
    tasks,
    fold,
    search,
    now,
    listMode,
    selectedId,
    onOpenTask,
    onToggleFold
  }: {
    rows: any[]
    tasks: any[]
    fold: Map<string, boolean>
    search: string
    now: number
    listMode: boolean
    selectedId: string | null
    onOpenTask: (id: string) => void
    onToggleFold: (id: string, collapsed: boolean) => void
  }) {
    const [windowSec, setWindowSec] = useState<number>(() => {
      const saved = Number(readStorage('timelineWindowSec', String(7 * DAY)))
      return Number.isFinite(saved) && saved >= 0 ? saved : 7 * DAY
    })
    const [zoomFactor, setZoomFactor] = useState<number>(1)

    const handleWindowChange = (val: string) => {
      const next = Number(val)
      setWindowSec(next)
      writeStorage('timelineWindowSec', String(next))
    }

    const domain = useMemo(() => {
      if (!windowSec) return computeDomain(tasks)
      return { min: now - windowSec, max: now + Math.max(900, Math.round(windowSec * 0.02)) }
    }, [tasks, now, windowSec])

    const timelineRows = useMemo(() => {
      if (listMode || !windowSec) return rows
      const byId = new Map(tasks.map(t => [t.id, t]))
      const inWin = new Set<string>()
      for (const t of tasks) {
        const bs = webTaskBars(t, now)
        if (bs.some((b: any) => (b.t1 ?? b.t0) >= domain.min && b.t0 <= domain.max)) {
          inWin.add(t.id)
        }
      }
      // Pull in visible ancestors so parent->child tree indentation stays coherent
      const withAncestors = new Set(inWin)
      const stack = [...inWin]
      while (stack.length) {
        const cid = stack.pop()!
        const cur = byId.get(cid)
        if (!cur) continue
        for (const pid of cur.parents || []) {
          if (!withAncestors.has(pid) && byId.has(pid)) {
            withAncestors.add(pid)
            stack.push(pid)
          }
        }
      }
      const subset = sortTasksActiveFirst(tasks.filter(t => withAncestors.has(t.id)))
      return treeRows(subset, {
        fold,
        search,
        selected: selectedId ? new Set([selectedId]) : new Set()
      })
    }, [listMode, windowSec, rows, tasks, now, domain.min, domain.max, fold, search, selectedId])

    const span = Math.max(1800, domain.max - domain.min)
    const rulerMarks = useMemo(() => {
      if (span <= 12 * 3600) {
        const step = 3600
        const out: Array<{ ts: number; label: string; major: boolean }> = []
        let t = Math.ceil(domain.min / step) * step
        while (t <= domain.max) {
          const d = new Date(t * 1000)
          out.push({
            ts: t,
            label: d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
            major: d.getHours() % 3 === 0
          })
          t += step
        }
        return out
      }
      if (span <= 48 * 3600) {
        const step = 4 * 3600
        const out: Array<{ ts: number; label: string; major: boolean }> = []
        let t = Math.ceil(domain.min / step) * step
        while (t <= domain.max) {
          const d = new Date(t * 1000)
          const isMidnight = d.getHours() === 0
          out.push({
            ts: t,
            label: isMidnight
              ? d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
              : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
            major: isMidnight
          })
          t += step
        }
        return out
      }
      const unit = tickUnit(span)
      const raw = ticks(domain.min, domain.max, unit)
      return raw
        .filter((t: number) => t >= domain.min && t <= domain.max)
        .map((t: number) => {
          const d = new Date(t * 1000)
          const label =
            unit === 'month'
              ? d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' })
              : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
          return { ts: t, label, major: true }
        })
    }, [domain.min, domain.max, span])

    const nowPct = now >= domain.min && now <= domain.max ? ((now - domain.min) / span) * 100 : null
    const displayRows = listMode ? rows : timelineRows

    if (!displayRows.length) {
      return (
        <div
          style={{
            padding: '36px 24px',
            textAlign: 'center',
            border: '1px solid rgba(148,163,184,0.24)',
            borderRadius: '8px',
            backgroundColor: 'var(--bg-card, rgba(15, 23, 42, 0.5))',
            color: 'var(--text-secondary, #94a3b8)'
          }}
        >
          <div style={{ fontSize: '14px', fontWeight: 600, marginBottom: '8px' }}>
            {!listMode && windowSec && tasks.length > 0
              ? 'No task bars fall inside the selected time window.'
              : 'No tasks match the current filter.'}
          </div>
          {!listMode && windowSec && tasks.length > 0 ? (
            <button
              type="button"
              onClick={() => handleWindowChange('0')}
              style={{
                padding: '6px 12px',
                borderRadius: '6px',
                border: '1px solid rgba(129,140,248,0.45)',
                backgroundColor: 'rgba(99,102,241,0.18)',
                color: '#c7d2fe',
                fontSize: '12px',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Show Full Span ({tasks.length} tasks)
            </button>
          ) : null}
        </div>
      )
    }

    const ganttGridCols = listMode
      ? 'minmax(300px, 2.2fr) 130px 110px 110px 75px minmax(180px, 1.5fr)'
      : `380px minmax(${Math.round(680 * zoomFactor)}px, ${zoomFactor > 1 ? `${Math.round(1100 * zoomFactor)}px` : '1fr'})`

    return (
      <div
        style={{
          border: '1px solid rgba(148,163,184,0.24)',
          borderRadius: '8px',
          backgroundColor: 'var(--bg-card, rgba(15, 23, 42, 0.5))',
          overflow: 'hidden'
        }}
      >
        {!listMode ? (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '8px 12px',
              borderBottom: '1px solid rgba(148,163,184,0.16)',
              gap: '10px',
              flexWrap: 'wrap'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', fontSize: '11.5px', color: 'var(--text-secondary, #94a3b8)' }}>
              <span>
                Showing <strong>{displayRows.length}</strong> {displayRows.length === 1 ? 'row' : 'rows'}
                {windowSec && rows.length > displayRows.length ? ` in window (${rows.length} matching overall)` : ''}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '10px', opacity: 0.9 }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '10px', height: '8px', borderRadius: '2px', backgroundColor: '#34d399', display: 'inline-block' }} /> Running
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '10px', height: '8px', borderRadius: '2px', backgroundColor: '#5b8def', display: 'inline-block' }} /> Executed Run
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '10px', height: '8px', borderRadius: '2px', border: '1px dashed #f59e0b', backgroundColor: '#f59e0b33', display: 'inline-block' }} /> Blocked Wait
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '10px', height: '8px', borderRadius: '2px', border: '1px dashed #94a3b8', backgroundColor: '#94a3b829', display: 'inline-block' }} /> Queued
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '10px', height: '8px', borderRadius: '2px', backgroundColor: '#22c55e', display: 'inline-block' }} /> Done
                </span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  <span style={{ width: '10px', height: '8px', borderRadius: '2px', backgroundColor: '#ef5350', display: 'inline-block' }} /> Failed Run
                </span>
              </span>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <Segmented
                ariaLabel="Timeline zoom"
                value={String(zoomFactor)}
                onChange={v => setZoomFactor(Number(v))}
                options={[
                  { id: '1', label: 'Fit' },
                  { id: '1.6', label: '1.6×' },
                  { id: '2.5', label: '2.5×' }
                ]}
              />
              <Segmented
                ariaLabel="Timeline span"
                value={String(windowSec)}
                onChange={handleWindowChange}
                options={[
                  { id: String(6 * 3600), label: '6h' },
                  { id: String(24 * 3600), label: '24h' },
                  { id: String(3 * DAY), label: '3d' },
                  { id: String(7 * DAY), label: '7d' },
                  { id: String(30 * DAY), label: '30d' },
                  { id: '0', label: 'Full Span' }
                ]}
              />
            </div>
          </div>
        ) : null}

        <div style={{ overflowX: 'auto' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: ganttGridCols,
              borderBottom: '1px solid rgba(148,163,184,0.2)',
              fontSize: '11px',
              fontWeight: 600,
              textTransform: 'uppercase',
              color: 'var(--text-tertiary, #94a3b8)',
              backgroundColor: 'rgba(15, 23, 42, 0.75)'
            }}
          >
            <div style={{ padding: '8px 12px', borderRight: listMode ? 'none' : '1px solid rgba(148,163,184,0.18)' }}>
              Task & Lineage
            </div>
            {listMode ? (
              <Fragment>
                <div style={{ padding: '8px' }}>Spark Origin</div>
                <div style={{ padding: '8px' }}>Assignee</div>
                <div style={{ padding: '8px' }}>Status</div>
                <div style={{ padding: '8px', textAlign: 'right' }}>Updated</div>
                <div style={{ padding: '8px 12px' }}>Latest Summary / Intent</div>
              </Fragment>
            ) : (
              <div style={{ position: 'relative', height: '30px', overflow: 'hidden' }}>
                {rulerMarks.map(mark => {
                  const pct = ((mark.ts - domain.min) / span) * 100
                  if (pct < 0 || pct > 100) return null
                  return (
                    <div
                      key={mark.ts}
                      style={{
                        position: 'absolute',
                        left: `${pct.toFixed(3)}%`,
                        top: 0,
                        bottom: 0,
                        borderLeft: mark.major
                          ? '1px solid rgba(148,163,184,0.32)'
                          : '1px dashed rgba(148,163,184,0.16)',
                        paddingLeft: '5px',
                        paddingTop: '7px',
                        fontSize: '10px',
                        fontWeight: mark.major ? 600 : 400,
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {mark.label}
                    </div>
                  )
                })}
                {nowPct != null ? (
                  <div
                    style={{
                      position: 'absolute',
                      left: `${nowPct.toFixed(3)}%`,
                      top: '4px',
                      transform: 'translateX(-50%)',
                      padding: '1px 5px',
                      borderRadius: '3px',
                      backgroundColor: 'rgba(217, 70, 239, 0.25)',
                      border: '1px solid rgba(217, 70, 239, 0.6)',
                      color: '#f0abfc',
                      fontSize: '9px',
                      fontWeight: 700,
                      pointerEvents: 'none'
                    }}
                  >
                    NOW
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {displayRows.map((row: any, idx: number) => {
            const t = row.task
            const marks = treeMarks(row.depth, row.continuation, row.lastSibling)
            const shown = titleParts(t.title, true)
            const bars = listMode ? [] : webTaskBars(t, now)
            const isSelected = selectedId === t.id

            return (
              <div
                key={row.secondary ? `${t.id}@${row.parentId}` : t.id}
                data-web-row-id={t.id}
                onClick={() => onOpenTask(t.id)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: ganttGridCols,
                  alignItems: 'center',
                  minHeight: '34px',
                  borderBottom: '1px solid rgba(148,163,184,0.1)',
                  cursor: 'pointer',
                  backgroundColor: isSelected
                    ? 'rgba(99, 102, 241, 0.16)'
                    : row.descendantOfSelected
                      ? 'rgba(99, 102, 241, 0.07)'
                      : idx % 2 === 1
                        ? 'rgba(148,163,184,0.025)'
                        : 'transparent'
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '6px',
                    paddingLeft: `${marks.indent + TREE_INSET}px`,
                    paddingRight: '8px',
                    minWidth: 0,
                    borderRight: listMode ? 'none' : '1px solid rgba(148,163,184,0.14)',
                    height: '100%'
                  }}
                >
                  {row.hasChildren ? (
                    <button
                      type="button"
                      onClick={e => {
                        e.stopPropagation()
                        onToggleFold(t.id, !row.collapsed)
                      }}
                      style={{
                        width: '15px',
                        height: '15px',
                        borderRadius: '3px',
                        border: '1px solid rgba(148,163,184,0.38)',
                        background: 'transparent',
                        color: 'inherit',
                        fontSize: '10px',
                        lineHeight: 1,
                        cursor: 'pointer',
                        flexShrink: 0,
                        padding: 0
                      }}
                    >
                      {row.collapsed ? '+' : '−'}
                    </button>
                  ) : (
                    <span style={{ width: '15px', flexShrink: 0 }} />
                  )}
                  <span
                    style={{
                      width: '7px',
                      height: '7px',
                      borderRadius: '999px',
                      backgroundColor: toneFor(t.status),
                      flexShrink: 0
                    }}
                  />
                  <PrefixBadge label={t.initiative || shown.prefix} />
                  <RelationChip relation={t.lineage_relation} />
                  <span
                    style={{
                      fontSize: '12px',
                      fontWeight: t.status === 'running' || isSelected ? 600 : 400,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap'
                    }}
                    title={t.title}
                  >
                    {shown.text || t.title}
                  </span>
                </div>

                {listMode ? (
                  <Fragment>
                    <div style={{ padding: '4px 8px', fontFamily: 'monospace', fontSize: '11px', color: 'var(--text-tertiary, #94a3b8)' }}>
                      {t.origin_id ? (t.origin_id === t.id ? '★ Spark' : t.origin_id) : '—'}
                    </div>
                    <div style={{ padding: '4px 8px', fontSize: '11.5px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {t.assignee || '—'}
                    </div>
                    <div style={{ padding: '4px 8px' }}>
                      <StatusPill status={t.status} />
                    </div>
                    <div style={{ padding: '4px 8px', fontSize: '11px', textAlign: 'right', color: 'var(--text-tertiary, #94a3b8)', fontVariantNumeric: 'tabular-nums' }}>
                      {relativeAge(lastActivity(t), now, { now: 'now', m: 'm', h: 'h', d: 'd', w: 'w', mo: 'mo', y: 'y' })}
                    </div>
                    <div style={{ padding: '4px 12px', fontSize: '11.5px', color: 'var(--text-tertiary, #94a3b8)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {t.latest_summary || t.purpose || '—'}
                    </div>
                  </Fragment>
                ) : (
                  <div style={{ position: 'relative', height: '32px', overflow: 'hidden' }}>
                    {rulerMarks.map(mark => {
                      const pct = ((mark.ts - domain.min) / span) * 100
                      if (pct < 0 || pct > 100) return null
                      return (
                        <div
                          key={`grid:${mark.ts}`}
                          style={{
                            position: 'absolute',
                            left: `${pct.toFixed(3)}%`,
                            top: 0,
                            bottom: 0,
                            width: '1px',
                            backgroundColor: mark.major
                              ? 'rgba(148, 163, 184, 0.09)'
                              : 'rgba(148, 163, 184, 0.04)',
                            pointerEvents: 'none'
                          }}
                        />
                      )
                    })}
                    {nowPct != null ? (
                      <div
                        style={{
                          position: 'absolute',
                          left: `${nowPct.toFixed(3)}%`,
                          top: 0,
                          bottom: 0,
                          width: '1.5px',
                          backgroundColor: 'rgba(217, 70, 239, 0.65)',
                          pointerEvents: 'none',
                          zIndex: 2
                        }}
                      />
                    ) : null}
                    {bars.map((b: any, bIdx: number) => {
                      const bStart = b.t0
                      const bEnd = b.t1 ?? b.t0 + 1800
                      if (bEnd < domain.min || bStart > domain.max) return null
                      const clamped0 = Math.max(domain.min, bStart)
                      const clamped1 = Math.min(domain.max, Math.max(clamped0 + 60, bEnd))
                      const leftPct = Math.max(0, Math.min(99.4, ((clamped0 - domain.min) / span) * 100))
                      const widthPct = Math.max(0.6, Math.min(100 - leftPct, ((clamped1 - clamped0) / span) * 100))
                      const tone = resolveWebBarTone(b.tone, t.status)
                      const isDashedWait =
                        b.kind === 'todo' || b.kind === 'blocked-wait' || b.kind === 'queued-wait'
                      const durText = formatDurationShort(Math.max(0, bEnd - bStart))
                      const tip = `${t.title}\nStatus: ${STATUS_LABELS[t.status] || t.status}${b.outcome ? ` (${b.outcome})` : ''}\nStart: ${formatStamp(bStart)}\nEnd: ${b.isOngoing || isDashedWait ? 'now' : formatStamp(bEnd)} (${durText})`

                      return (
                        <div
                          key={b.runId || `${b.kind || 'bar'}:${bIdx}`}
                          data-gantt-bar={t.id}
                          title={tip}
                          style={{
                            position: 'absolute',
                            left: `${leftPct.toFixed(3)}%`,
                            width: `${widthPct.toFixed(3)}%`,
                            minWidth: '8px',
                            top: '7px',
                            height: '18px',
                            borderRadius: '4px',
                            backgroundColor: isDashedWait ? hexAlpha(tone, '2e') : hexAlpha(tone, 'db'),
                            border: isDashedWait
                              ? `1px dashed ${tone}`
                              : `1px solid ${tone}`,
                            boxShadow: t.status === 'running' ? `0 0 8px ${hexAlpha(tone, '66')}` : 'none',
                            display: 'flex',
                            alignItems: 'center',
                            padding: '0 5px',
                            overflow: 'hidden',
                            zIndex: 1
                          }}
                        >
                          {widthPct >= 6 ? (
                            <span
                              style={{
                                fontSize: '9.5px',
                                fontWeight: 600,
                                color: isDashedWait ? tone : '#0f172a',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis'
                              }}
                            >
                              {isDashedWait
                                ? `${STATUS_LABELS[t.status] || t.status} · ${durText}`
                                : `${b.outcome || STATUS_LABELS[t.status] || t.status} · ${durText}`}
                            </span>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  function TaskDetailDrawer({
    taskId,
    board,
    tasksById,
    onSelectTask,
    onClose
  }: {
    taskId: string
    board: string
    tasksById: Map<string, any>
    onSelectTask: (id: string) => void
    onClose: () => void
  }) {
    const [detail, setDetail] = useState<any | null>(null)
    const [loading, setLoading] = useState<boolean>(false)
    const [err, setErr] = useState<string | null>(null)
    const [tab, setTab] = useState<'lineage' | 'description' | 'runs' | 'comments'>('lineage')
    const [copied, setCopied] = useState<boolean>(false)

    useEffect(() => {
      let cancelled = false
      setLoading(true)
      setErr(null)
      apiGet(`/tasks/${encodeURIComponent(taskId)}${board ? `?board=${encodeURIComponent(board)}` : ''}`)
        .then(res => {
          if (!cancelled) {
            setDetail(res.task || null)
            setLoading(false)
          }
        })
        .catch(e => {
          if (!cancelled) {
            setErr(String(e?.message || e))
            setLoading(false)
          }
        })
      return () => {
        cancelled = true
      }
    }, [taskId, board])

    const summaryTask = tasksById.get(taskId) || {}
    const task = detail || summaryTask
    const ancestors = Array.isArray(task?.ancestors) ? [...task.ancestors].reverse() : []
    const descendants = Array.isArray(task?.descendants) ? task.descendants : []
    const execParents = (task?.parents || []).map((pid: string) => tasksById.get(pid) || { id: pid, title: pid, status: '' })
    const execChildren = (task?.children || []).map((cid: string) => tasksById.get(cid) || { id: cid, title: cid, status: '' })
    const cliCmd = `hermes kanban${board && board !== 'all' ? ` --board ${board}` : ''} show ${taskId}`

    return (
      <aside
        aria-label="Task detail and lineage drawer"
        style={{
          width: '440px',
          maxWidth: '100%',
          flexShrink: 0,
          border: '1px solid rgba(148,163,184,0.26)',
          borderRadius: '8px',
          backgroundColor: 'var(--bg-elevated, #0f172a)',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '12px',
          maxHeight: '82vh',
          overflowY: 'auto'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <StatusPill status={task?.status || 'todo'} />
            <PrefixBadge label={task?.initiative || task?.label} />
            <span style={{ fontFamily: 'monospace', fontSize: '11.5px', color: 'var(--text-tertiary, #94a3b8)' }}>
              {taskId}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{
              border: 'none',
              background: 'transparent',
              color: 'var(--text-secondary, #94a3b8)',
              fontSize: '15px',
              cursor: 'pointer'
            }}
            title="Close detail drawer"
          >
            ✕
          </button>
        </div>

        <div style={{ fontSize: '15px', fontWeight: 600, lineHeight: 1.35, color: 'var(--text-primary, #f8fafc)' }}>
          {task?.title || taskId}
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', fontSize: '11.5px', color: 'var(--text-secondary, #94a3b8)' }}>
          <span><strong>Assignee:</strong> {task?.assignee || 'unassigned'}</span>
          {task?.priority != null ? <span><strong>Priority:</strong> {String(task.priority)}</span> : null}
          <span><strong>Created:</strong> {formatStamp(task?.created_at)}</span>
        </div>

        {(task?.problem || task?.purpose || task?.origin_id) ? (
          <div
            style={{
              padding: '10px',
              borderRadius: '6px',
              backgroundColor: 'rgba(99, 102, 241, 0.08)',
              border: '1px solid rgba(99, 102, 241, 0.25)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
              fontSize: '12px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
              <span style={{ fontWeight: 700, fontSize: '11px', textTransform: 'uppercase', color: '#a5b4fc' }}>
                Originating Spark & Intent
              </span>
              {task?.origin_id && task.origin_id !== taskId ? (
                <button
                  type="button"
                  onClick={() => onSelectTask(task.origin_id)}
                  style={{
                    border: '1px solid rgba(129,140,248,0.4)',
                    borderRadius: '4px',
                    background: 'rgba(99,102,241,0.15)',
                    color: '#c7d2fe',
                    fontSize: '11px',
                    padding: '2px 6px',
                    cursor: 'pointer'
                  }}
                >
                  Jump to Spark {task.origin_id} →
                </button>
              ) : (
                <span style={{ fontSize: '10.5px', color: '#fbbf24', fontWeight: 600 }}>★ This card is the Spark</span>
              )}
            </div>
            {task?.origin_title && task?.origin_id !== taskId ? (
              <div style={{ fontSize: '12px', color: 'var(--text-primary, #e2e8f0)' }}>
                <strong>Spark:</strong> {task.origin_title}
              </div>
            ) : null}
            {task?.problem ? (
              <div>
                <strong>Why Now:</strong> {task.problem}
              </div>
            ) : null}
            {task?.purpose ? (
              <div>
                <strong>Scope:</strong> {task.purpose}
              </div>
            ) : null}
          </div>
        ) : null}

        <Segmented
          ariaLabel="Task detail sections"
          value={tab}
          onChange={v => setTab(v as any)}
          options={[
            { id: 'lineage', label: 'Lineage & Gates', badge: ancestors.length + descendants.length },
            { id: 'description', label: 'Brief' },
            { id: 'runs', label: 'Runs', badge: (task?.runs || []).length },
            { id: 'comments', label: 'Comments', badge: (task?.comments || []).length }
          ]}
        />

        {loading && !detail ? (
          <div style={{ padding: '16px', fontSize: '12px', color: 'var(--text-tertiary, #94a3b8)' }}>
            Loading task detail…
          </div>
        ) : err ? (
          <div style={{ padding: '12px', borderRadius: '6px', backgroundColor: 'rgba(239,68,68,0.12)', color: '#fca5a5', fontSize: '12px' }}>
            {err}
          </div>
        ) : null}

        {tab === 'lineage' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', fontSize: '12px' }}>
            <div>
              <div style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary, #94a3b8)', marginBottom: '6px' }}>
                Causal Ancestor Path (Spark → Current)
              </div>
              {ancestors.length === 0 ? (
                <div style={{ fontSize: '11.5px', opacity: 0.7, fontStyle: 'italic' }}>
                  Root Spark (no upstream causal ancestors)
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {ancestors.map((anc: any, i: number) => (
                    <button
                      key={anc.id}
                      type="button"
                      onClick={() => onSelectTask(anc.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '5px 8px',
                        paddingLeft: `${8 + i * 12}px`,
                        borderRadius: '5px',
                        border: '1px solid rgba(148,163,184,0.18)',
                        background: 'rgba(148,163,184,0.05)',
                        color: 'inherit',
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                    >
                      <span style={{ width: '7px', height: '7px', borderRadius: '999px', backgroundColor: toneFor(anc.status), flexShrink: 0 }} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{anc.title}</span>
                      <RelationChip relation={anc.relation} />
                      <span style={{ fontFamily: 'monospace', fontSize: '10.5px', opacity: 0.65 }}>{shortId(anc.id)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary, #94a3b8)', marginBottom: '6px' }}>
                Causal Descendants ({descendants.length})
              </div>
              {descendants.length === 0 ? (
                <div style={{ fontSize: '11.5px', opacity: 0.7, fontStyle: 'italic' }}>
                  Leaf card (no downstream descendants spawned)
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {descendants.map((desc: any) => (
                    <button
                      key={desc.id}
                      type="button"
                      onClick={() => onSelectTask(desc.id)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        padding: '5px 8px',
                        paddingLeft: `${8 + Math.max(0, (desc.depth || 1) - 1) * 14}px`,
                        borderRadius: '5px',
                        border: '1px solid rgba(148,163,184,0.18)',
                        background: 'rgba(148,163,184,0.05)',
                        color: 'inherit',
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                    >
                      <span style={{ width: '7px', height: '7px', borderRadius: '999px', backgroundColor: toneFor(desc.status), flexShrink: 0 }} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{desc.title}</span>
                      <RelationChip relation={desc.relation} />
                      <span style={{ fontFamily: 'monospace', fontSize: '10.5px', opacity: 0.65 }}>{shortId(desc.id)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ borderTop: '1px solid rgba(148,163,184,0.16)', paddingTop: '10px' }}>
              <div style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary, #94a3b8)', marginBottom: '6px' }}>
                Execution Gates (Native task_links)
              </div>
              <div style={{ fontSize: '11.5px', marginBottom: '4px', color: 'var(--text-secondary, #cbd5e1)' }}>
                <strong>Prerequisites ({execParents.length}):</strong>{' '}
                {execParents.length === 0
                  ? 'None'
                  : execParents.map((p: any, idx: number) => (
                      <Fragment key={p.id}>
                        {idx > 0 ? ', ' : ''}
                        <button
                          type="button"
                          onClick={() => onSelectTask(p.id)}
                          style={{ border: 'none', background: 'transparent', color: '#818cf8', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                        >
                          {p.title || p.id}
                        </button>
                      </Fragment>
                    ))}
              </div>
              <div style={{ fontSize: '11.5px', color: 'var(--text-secondary, #cbd5e1)' }}>
                <strong>Unblocks ({execChildren.length}):</strong>{' '}
                {execChildren.length === 0
                  ? 'None'
                  : execChildren.map((c: any, idx: number) => (
                      <Fragment key={c.id}>
                        {idx > 0 ? ', ' : ''}
                        <button
                          type="button"
                          onClick={() => onSelectTask(c.id)}
                          style={{ border: 'none', background: 'transparent', color: '#818cf8', cursor: 'pointer', padding: 0, textDecoration: 'underline' }}
                        >
                          {c.title || c.id}
                        </button>
                      </Fragment>
                    ))}
              </div>
            </div>

            {(task?.latest_summary || task?.result) ? (
              <div style={{ borderTop: '1px solid rgba(148,163,184,0.16)', paddingTop: '10px' }}>
                <div style={{ fontSize: '10.5px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-tertiary, #94a3b8)', marginBottom: '4px' }}>
                  Latest Outcome / Summary
                </div>
                <div style={{ whiteSpace: 'pre-wrap', fontSize: '12px', padding: '8px', borderRadius: '6px', backgroundColor: 'rgba(148,163,184,0.07)' }}>
                  {task.result || task.latest_summary}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === 'description' ? (
          <pre
            style={{
              margin: 0,
              padding: '10px',
              borderRadius: '6px',
              backgroundColor: 'rgba(148,163,184,0.07)',
              fontSize: '11.5px',
              lineHeight: 1.45,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'inherit'
            }}
          >
            {task?.body || 'No description recorded.'}
          </pre>
        ) : null}

        {tab === 'runs' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {(task?.runs || []).length === 0 ? (
              <div style={{ fontSize: '12px', opacity: 0.7 }}>No execution runs recorded yet.</div>
            ) : (
              (task.runs || []).map((r: any, idx: number) => (
                <div
                  key={r.id || idx}
                  style={{
                    padding: '8px',
                    borderRadius: '6px',
                    border: '1px solid rgba(148,163,184,0.2)',
                    fontSize: '11.5px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '4px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '6px' }}>
                    <strong>{r.outcome || r.status || 'run'}</strong>
                    <span style={{ opacity: 0.7 }}>{r.profile || ''} · {formatStamp(r.started_at)}</span>
                  </div>
                  {r.summary ? <div style={{ whiteSpace: 'pre-wrap' }}>{r.summary}</div> : null}
                  {r.error ? <div style={{ color: '#fca5a5', whiteSpace: 'pre-wrap' }}>{r.error}</div> : null}
                </div>
              ))
            )}
          </div>
        ) : null}

        {tab === 'comments' ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {(task?.comments || []).length === 0 ? (
              <div style={{ fontSize: '12px', opacity: 0.7 }}>No comments recorded.</div>
            ) : (
              (task.comments || []).map((c: any, idx: number) => (
                <div
                  key={c.id || idx}
                  style={{
                    padding: '8px',
                    borderRadius: '6px',
                    border: '1px solid rgba(148,163,184,0.2)',
                    fontSize: '11.5px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', opacity: 0.75, marginBottom: '4px', fontSize: '10.5px' }}>
                    <strong>{c.author || 'agent'}</strong>
                    <span>{formatStamp(c.created_at)}</span>
                  </div>
                  <div style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{c.body || ''}</div>
                </div>
              ))
            )}
          </div>
        ) : null}

        <div
          style={{
            marginTop: 'auto',
            paddingTop: '10px',
            borderTop: '1px solid rgba(148,163,184,0.16)',
            display: 'flex',
            alignItems: 'center',
            gap: '6px'
          }}
        >
          <code
            style={{
              flex: 1,
              fontSize: '11px',
              padding: '4px 6px',
              borderRadius: '4px',
              backgroundColor: 'rgba(148,163,184,0.1)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap'
            }}
          >
            {cliCmd}
          </code>
          <button
            type="button"
            onClick={() => {
              if (navigator?.clipboard) {
                void navigator.clipboard.writeText(cliCmd)
                setCopied(true)
                setTimeout(() => setCopied(false), 1800)
              }
            }}
            style={{
              padding: '4px 8px',
              fontSize: '11px',
              borderRadius: '4px',
              border: '1px solid rgba(148,163,184,0.3)',
              background: 'transparent',
              color: 'inherit',
              cursor: 'pointer'
            }}
          >
            {copied ? 'Copied' : 'Copy CLI'}
          </button>
        </div>
      </aside>
    )
  }

  function KanbanGanttWebPage() {
    const [boards, setBoards] = useState<any[]>([])
    const [board, setBoard] = useState<string>(() => readStorage('board', ''))
    const [snapshot, setSnapshot] = useState<any | null>(null)
    const [loading, setLoading] = useState<boolean>(true)
    const [error, setError] = useState<string | null>(null)

    // '' until the reader picks a view; the snapshot's `default_view` applies until then.
    // The key is versioned so a view saved before grouped views existed does not hide them.
    const [viewMode, setViewMode] = useState<string>(() => {
      const saved = readStorage(VIEW_STORAGE_KEY, '')
      return VIEW_IDS.includes(saved) ? saved : ''
    })
    const [edgeMode, setEdgeMode] = useState<'lineage' | 'gates'>(() => {
      return readStorage('edgeMode', 'lineage') === 'gates' ? 'gates' : 'lineage'
    })
    const [scope, setScope] = useState<'all' | 'open' | 'running' | 'blocked'>(() => {
      const saved = readStorage('webScope', 'open')
      return saved === 'all' || saved === 'running' || saved === 'blocked' ? saved : 'open'
    })
    const [includeLineage, setIncludeLineage] = useState<boolean>(true)
    const [labelFilter, setLabelFilter] = useState<string>('')
    const [assigneeFilter, setAssigneeFilter] = useState<string>('')
    const [showArchived, setShowArchived] = useState<boolean>(false)
    const [search, setSearch] = useState<string>('')
    const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)
    const [fold, setFold] = useState<Map<string, boolean>>(() => new Map())

    const loadBoards = useCallback(async () => {
      try {
        const data = await apiGet('/boards')
        const list = data.boards || []
        setBoards(list)
        setBoard(prev => {
          if (prev === 'all') return 'all'
          if (prev && list.some((b: any) => b.slug === prev)) return prev
          const chosen = data.current || list[0]?.slug || ''
          if (chosen) writeStorage('board', chosen)
          return chosen
        })
      } catch (e: any) {
        setError(String(e?.message || e))
      }
    }, [])

    const loadSnapshot = useCallback(async (targetBoard: string) => {
      setLoading(true)
      setError(null)
      try {
        const q = targetBoard ? `?board=${encodeURIComponent(targetBoard)}` : ''
        const data = await apiGet(`/gantt${q}`)
        setSnapshot(data)
      } catch (e: any) {
        setError(String(e?.message || e))
      } finally {
        setLoading(false)
      }
    }, [])

    useEffect(() => {
      void loadBoards()
    }, [loadBoards])

    useEffect(() => {
      void loadSnapshot(board)
      const timer = setInterval(() => void loadSnapshot(board), 30_000)
      return () => clearInterval(timer)
    }, [board, loadSnapshot])

    const handleSelectBoard = (next: string) => {
      setBoard(next)
      writeStorage('board', next)
      setSelectedTaskId(null)
    }

    const handleViewMode = (next: string) => {
      if (!VIEW_IDS.includes(next)) return
      setViewMode(next)
      writeStorage(VIEW_STORAGE_KEY, next)
    }

    // Grouped view: present only when the snapshot carries `groups` (an enricher supplies them).
    const groups: any[] = Array.isArray(snapshot?.groups) ? snapshot.groups : []
    const hasGroups = Array.isArray(snapshot?.groups)
    const fallbackView = (() => {
      const wanted = snapshot?.default_view
      if (wanted === 'groups') return hasGroups ? 'groups' : 'initiatives'
      return VIEW_IDS.includes(wanted) ? wanted : 'initiatives'
    })()
    const activeView = !viewMode || (viewMode === 'groups' && !hasGroups) ? fallbackView : viewMode
    const groupedCount = groups.reduce((sum: number, g: any) => sum + ((g && g.task_ids) || []).length, 0)

    const handleEdgeMode = (next: string) => {
      const m = next === 'gates' ? 'gates' : 'lineage'
      setEdgeMode(m)
      writeStorage('edgeMode', m)
    }

    const derived = useMemo(() => {
      const rawTasks: any[] = snapshot?.tasks || []
      const projected = projectTaskEdges(rawTasks, edgeMode)
      const tasksById = new Map(projected.map(t => [t.id, t]))

      let visible = projected.filter(t => (showArchived ? true : !t.archived))
      if (labelFilter) {
        visible = visible.filter(t => (t.initiative || t.label || '') === labelFilter)
      }
      if (assigneeFilter) {
        visible = visible.filter(t => (t.assignee || '') === assigneeFilter)
      }
      if (search.trim()) {
        const q = search.trim().toLowerCase()
        visible = visible.filter(
          t =>
            matchesSearch(t, q) ||
            String(t.initiative || '').toLowerCase().includes(q) ||
            String(t.origin_id || '').toLowerCase().includes(q) ||
            String(t.purpose || '').toLowerCase().includes(q) ||
            String(t.problem || '').toLowerCase().includes(q)
        )
      }

      if (scope !== 'all') {
        const matchScope = (t: any) => {
          if (scope === 'running') return t.status === 'running'
          if (scope === 'blocked') return t.status === 'blocked'
          return t.status !== 'done' && t.status !== 'archived'
        }
        const seedIds = new Set(visible.filter(matchScope).map(t => t.id))
        if (includeLineage && seedIds.size > 0) {
          const stack = [...seedIds]
          while (stack.length) {
            const curId = stack.pop()!
            const cur = tasksById.get(curId)
            if (!cur) continue
            for (const neighbor of [...(cur.parents || []), ...(cur.children || [])]) {
              if (!seedIds.has(neighbor) && tasksById.has(neighbor)) {
                const nt = tasksById.get(neighbor)!
                if (showArchived || !nt.archived) {
                  seedIds.add(neighbor)
                  stack.push(neighbor)
                }
              }
            }
          }
        }
        visible = projected.filter(t => seedIds.has(t.id))
      }

      visible = sortTasksActiveFirst(visible)

      const rows = treeRows(visible, {
        fold,
        search,
        selected: selectedTaskId ? new Set([selectedTaskId]) : new Set()
      })

      const assignees = Array.from(new Set(rawTasks.map(t => t.assignee).filter(Boolean))).sort()
      const labels = Array.from(
        new Set(rawTasks.map(t => t.initiative || t.label).filter(Boolean))
      ).sort()

      const kpis = {
        initiatives: (snapshot?.initiatives || []).filter((i: any) => i.open_cards > 0).length,
        running: rawTasks.filter(t => t.status === 'running').length,
        blocked: rawTasks.filter(t => t.status === 'blocked').length,
        triage: rawTasks.filter(t => t.status === 'triage').length,
        open: rawTasks.filter(t => t.status !== 'done' && t.status !== 'archived').length
      }

      return { projected, tasksById, visible, rows, assignees, labels, kpis }
    }, [snapshot, edgeMode, showArchived, labelFilter, assigneeFilter, search, scope, includeLineage, fold, selectedTaskId])

    const now = Math.floor(Date.now() / 1000)

    // The same filters the other views apply, for cards shown in a group.
    const matchGroupedTask = (t: any): boolean => {
      if (labelFilter && (t.initiative || t.label || '') !== labelFilter) return false
      if (assigneeFilter && (t.assignee || '') !== assigneeFilter) return false
      if (scope === 'running' && t.status !== 'running') return false
      if (scope === 'blocked' && t.status !== 'blocked') return false
      const q = search.trim().toLowerCase()
      if (!q) return true
      return (
        matchesSearch(t, q) ||
        String(t.group_note || '').toLowerCase().includes(q) ||
        String(t.initiative || '').toLowerCase().includes(q)
      )
    }

    return (
      <div className={cn('flex flex-col gap-3 p-4')} style={{ minHeight: '100%' }}>
        {/* Header Bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 700 }}>Kanban Initiatives & Lineage</h1>

            <select
              aria-label="Select Kanban board"
              value={board}
              onChange={e => handleSelectBoard(e.target.value)}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: '1px solid rgba(148,163,184,0.3)',
                backgroundColor: 'var(--bg-elevated, #0f172a)',
                color: 'inherit',
                fontSize: '12.5px',
                fontWeight: 600
              }}
            >
              {boards.map((b: any) => (
                <option key={b.slug} value={b.slug}>
                  {b.label || b.slug}
                </option>
              ))}
              {boards.length > 1 ? <option value="all">All boards</option> : null}
            </select>

            {snapshot?.read_only ? (
              <span
                style={{
                  padding: '2px 8px',
                  borderRadius: '999px',
                  fontSize: '11px',
                  fontWeight: 600,
                  backgroundColor: 'rgba(148,163,184,0.15)',
                  border: '1px solid rgba(148,163,184,0.3)',
                  color: 'var(--text-secondary, #cbd5e1)'
                }}
                title="KANBAN_GANTT_READ_ONLY=1 is active on this dashboard"
              >
                Read-only
              </span>
            ) : null}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Segmented
              ariaLabel="Edge semantics"
              value={edgeMode}
              onChange={handleEdgeMode}
              options={[
                {
                  id: 'lineage',
                  label: 'Origin Lineage (Spark → Descendants)',
                  hint: 'Show true causal hierarchy from originating triage Spark through planners, epics, specialists, and splits'
                },
                {
                  id: 'gates',
                  label: 'Execution Gates (Prerequisites)',
                  hint: 'Show raw task_links execution prerequisites (what must finish before a card can dispatch)'
                }
              ]}
            />
            <button
              type="button"
              onClick={() => void loadSnapshot(board)}
              style={{
                padding: '5px 10px',
                borderRadius: '6px',
                border: '1px solid rgba(148,163,184,0.3)',
                background: 'transparent',
                color: 'inherit',
                fontSize: '12px',
                cursor: 'pointer'
              }}
            >
              Refresh
            </button>
          </div>
        </div>

        {/* KPI Summary Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))',
            gap: '8px'
          }}
        >
          {[
            { label: 'Active Initiatives', value: derived.kpis.initiatives, tone: '#818cf8' },
            { label: 'Running Now', value: derived.kpis.running, tone: '#34d399' },
            { label: 'Blocked (Needs Attention)', value: derived.kpis.blocked, tone: '#f59e0b' },
            { label: 'Triage Sparks', value: derived.kpis.triage, tone: '#94a3b8' },
            { label: 'Total Open Cards', value: derived.kpis.open, tone: '#60a5fa' }
          ].map(item => (
            <div
              key={item.label}
              style={{
                padding: '8px 12px',
                borderRadius: '7px',
                border: '1px solid rgba(148,163,184,0.2)',
                backgroundColor: 'var(--bg-card, rgba(15, 23, 42, 0.45))',
                display: 'flex',
                flexDirection: 'column',
                gap: '2px'
              }}
            >
              <span style={{ fontSize: '11px', color: 'var(--text-tertiary, #94a3b8)' }}>{item.label}</span>
              <span style={{ fontSize: '18px', fontWeight: 700, color: item.tone, fontVariantNumeric: 'tabular-nums' }}>
                {item.value}
              </span>
            </div>
          ))}
        </div>

        {/* View Switcher & Filters */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <Segmented
              ariaLabel="Primary view"
              value={activeView}
              onChange={handleViewMode}
              options={[
                ...(hasGroups
                  ? [{ id: 'groups', label: String(snapshot?.groups_label || 'Groups'), badge: groupedCount }]
                  : []),
                { id: 'initiatives', label: 'Initiatives', badge: (snapshot?.initiatives || []).filter((i: any) => scope === 'open' ? i.open_cards > 0 : true).length },
                { id: 'timeline', label: 'Gantt Timeline', badge: derived.visible.length },
                { id: 'graph', label: 'Graph', badge: derived.visible.length },
                { id: 'list', label: 'List' }
              ]}
            />

            <Segmented
              ariaLabel="Status scope"
              value={scope}
              onChange={v => {
                const next = v as 'all' | 'open' | 'running' | 'blocked'
                setScope(next)
                writeStorage('webScope', next)
              }}
              options={[
                { id: 'open', label: 'Open', badge: derived.kpis.open },
                { id: 'running', label: 'Running', badge: derived.kpis.running },
                { id: 'blocked', label: 'Blocked', badge: derived.kpis.blocked },
                { id: 'all', label: 'All' }
              ]}
            />

            {scope !== 'all' ? (
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeLineage}
                  onChange={e => setIncludeLineage(e.target.checked)}
                />
                + Lineage
              </label>
            ) : null}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <select
              aria-label="Filter by initiative"
              value={labelFilter}
              onChange={e => setLabelFilter(e.target.value)}
              style={{
                padding: '4px 8px',
                borderRadius: '6px',
                border: '1px solid rgba(148,163,184,0.3)',
                backgroundColor: 'var(--bg-elevated, #0f172a)',
                color: 'inherit',
                fontSize: '12px',
                maxWidth: '180px'
              }}
            >
              <option value="">All initiatives</option>
              {derived.labels.map(lbl => (
                <option key={lbl} value={lbl}>
                  {lbl}
                </option>
              ))}
            </select>

            <select
              aria-label="Filter by assignee"
              value={assigneeFilter}
              onChange={e => setAssigneeFilter(e.target.value)}
              style={{
                padding: '4px 8px',
                borderRadius: '6px',
                border: '1px solid rgba(148,163,184,0.3)',
                backgroundColor: 'var(--bg-elevated, #0f172a)',
                color: 'inherit',
                fontSize: '12px',
                maxWidth: '160px'
              }}
            >
              <option value="">All assignees</option>
              {derived.assignees.map(a => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>

            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '12px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={showArchived}
                onChange={e => setShowArchived(e.target.checked)}
              />
              Show archived
            </label>

            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search title, Spark ID, intent…"
              style={{
                padding: '4px 10px',
                borderRadius: '6px',
                border: '1px solid rgba(148,163,184,0.3)',
                backgroundColor: 'var(--bg-elevated, #0f172a)',
                color: 'inherit',
                fontSize: '12px',
                width: '210px'
              }}
            />
          </div>
        </div>

        {/* Main Content + Docked Lineage Drawer */}
        {error ? (
          <div style={{ padding: '16px', borderRadius: '8px', backgroundColor: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.35)', color: '#fca5a5' }}>
            Failed to load board snapshot: {error}
          </div>
        ) : loading && !snapshot ? (
          <div style={{ padding: '32px', textAlign: 'center', color: 'var(--text-secondary, #94a3b8)' }}>
            Loading Kanban lineage snapshot…
          </div>
        ) : (
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              {activeView === 'groups' ? (
                <GroupsView
                  groups={groups}
                  tasksById={derived.tasksById}
                  now={now}
                  selectedTaskId={selectedTaskId}
                  onOpenTask={id => setSelectedTaskId(id)}
                  matchTask={matchGroupedTask}
                />
              ) : activeView === 'initiatives' ? (
                <InitiativesView
                  initiatives={snapshot?.initiatives || []}
                  tasksById={derived.tasksById}
                  now={now}
                  selectedTaskId={selectedTaskId}
                  onOpenTask={id => setSelectedTaskId(id)}
                  showArchived={showArchived}
                  scope={scope}
                  search={search}
                />
              ) : activeView === 'graph' ? (
                <WebGraphView
                  tasks={derived.visible}
                  selectedId={selectedTaskId}
                  onOpenTask={id => setSelectedTaskId(id)}
                />
              ) : (
                <WebTimelineAndListView
                  rows={derived.rows}
                  tasks={derived.visible}
                  fold={fold}
                  search={search}
                  now={now}
                  listMode={activeView === 'list'}
                  selectedId={selectedTaskId}
                  onOpenTask={id => setSelectedTaskId(id)}
                  onToggleFold={(id, collapsed) => {
                    setFold(prev => {
                      const next = new Map(prev)
                      next.set(id, collapsed)
                      return next
                    })
                  }}
                />
              )}
            </div>

            {selectedTaskId ? (
              <TaskDetailDrawer
                taskId={selectedTaskId}
                board={board}
                tasksById={derived.tasksById}
                onSelectTask={id => setSelectedTaskId(id)}
                onClose={() => setSelectedTaskId(null)}
              />
            ) : null}
          </div>
        )}
      </div>
    )
  }

  PLUGINS.register('kanban-gantt', KanbanGanttWebPage)
}
