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
    triage: '#94a3b8',
    todo: '#64748b',
    scheduled: '#a78bfa',
    ready: '#60a5fa',
    running: '#34d399',
    blocked: '#f59e0b',
    review: '#f472b6',
    done: '#22c55e',
    archived: '#475569'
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
    const res = await fetch(`${API_ROOT}${path}`, {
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
    return STATUS_DOT[status] || statusTone(status) || '#94a3b8'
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
    search
  }: {
    initiatives: any[]
    tasksById: Map<string, any>
    now: number
    selectedTaskId: string | null
    onOpenTask: (id: string) => void
    showArchived: boolean
    search: string
  }) {
    const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})

    const filtered = useMemo(() => {
      const q = (search || '').trim().toLowerCase()
      return (initiatives || []).filter(init => {
        if (!showArchived && init.open_cards === 0 && init.status === 'archived') {
          return false
        }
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
    }, [initiatives, showArchived, search, tasksById])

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
            No matching initiatives on this board
          </div>
          <div style={{ fontSize: '12.5px', opacity: 0.8 }}>
            Enable &ldquo;Show archived&rdquo; to inspect completed Spark trees, or switch to List / Timeline to view standalone tasks.
          </div>
        </div>
      )
    }

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {filtered.map(init => {
          const isOpen = expandedIds[init.id] ?? (init.open_cards > 0 || filtered.length <= 5)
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

    const { layout, nodesById, activeSet } = useMemo(() => {
      const nodes = graphNodes(tasks)
      const edges = graphEdges(tasks)
      const cardW = NODE_W + 36
      const cardH = NODE_H + 18
      const computed = layoutGraph(nodes, edges, {
        arrangement,
        sortBy: 'status',
        nodeW: cardW,
        nodeH: cardH
      })
      const map = new Map(tasks.map(t => [t.id, t]))
      let highlighted: Set<string> | null = null
      if (selectedId && map.has(selectedId)) {
        const lin = computeLineage(nodes, edges, selectedId)
        highlighted = new Set([selectedId, ...lin.upstream, ...lin.downstream])
      }
      return { layout: computed, nodesById: map, activeSet: highlighted }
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
    now,
    listMode,
    selectedId,
    onOpenTask,
    onToggleFold
  }: {
    rows: any[]
    tasks: any[]
    now: number
    listMode: boolean
    selectedId: string | null
    onOpenTask: (id: string) => void
    onToggleFold: (id: string, collapsed: boolean) => void
  }) {
    const [windowSec, setWindowSec] = useState<number>(3 * DAY)
    const domain = useMemo(() => {
      if (!windowSec) return computeDomain(tasks)
      return { min: now - windowSec, max: Math.max(now + 1800, now) }
    }, [tasks, now, windowSec])

    const timelineW = 920
    const span = Math.max(3600, domain.max - domain.min)
    const pxPerSec = timelineW / span
    const unit = tickUnit(span)
    const rulerTicks = useMemo(() => ticks(domain.min, domain.max, unit), [domain.min, domain.max, unit])
    const nowX = nowLineX(now, domain.min, domain.max, pxPerSec, 0)

    if (!rows.length) {
      return (
        <div style={{ padding: '36px', textAlign: 'center', color: 'var(--text-secondary, #94a3b8)' }}>
          No tasks match the current filter.
        </div>
      )
    }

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
              gap: '8px',
              flexWrap: 'wrap'
            }}
          >
            <span style={{ fontSize: '12px', color: 'var(--text-secondary, #94a3b8)' }}>
              Timeline window
            </span>
            <Segmented
              ariaLabel="Timeline span"
              value={String(windowSec)}
              onChange={v => setWindowSec(Number(v))}
              options={[
                { id: String(6 * 3600), label: '6h' },
                { id: String(24 * 3600), label: '24h' },
                { id: String(3 * DAY), label: '3d' },
                { id: String(7 * DAY), label: '7d' },
                { id: '0', label: 'Full Span' }
              ]}
            />
          </div>
        ) : null}

        <div style={{ overflowX: 'auto' }}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: listMode
                ? 'minmax(300px, 2.2fr) 130px 110px 110px 75px minmax(180px, 1.5fr)'
                : `380px ${timelineW}px`,
              borderBottom: '1px solid rgba(148,163,184,0.2)',
              fontSize: '11px',
              fontWeight: 600,
              textTransform: 'uppercase',
              color: 'var(--text-tertiary, #94a3b8)',
              backgroundColor: 'rgba(15, 23, 42, 0.75)'
            }}
          >
            <div style={{ padding: '8px 12px' }}>Task & Lineage</div>
            {listMode ? (
              <Fragment>
                <div style={{ padding: '8px' }}>Spark Origin</div>
                <div style={{ padding: '8px' }}>Assignee</div>
                <div style={{ padding: '8px' }}>Status</div>
                <div style={{ padding: '8px', textAlign: 'right' }}>Updated</div>
                <div style={{ padding: '8px 12px' }}>Latest Summary / Intent</div>
              </Fragment>
            ) : (
              <div style={{ position: 'relative', height: '28px', overflow: 'hidden' }}>
                {rulerTicks.map((t: number) => {
                  const left = Math.round((t - domain.min) * pxPerSec)
                  if (left < 0 || left > timelineW) return null
                  const d = new Date(t * 1000)
                  const lbl =
                    unit === 'month'
                      ? d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' })
                      : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
                  return (
                    <div
                      key={t}
                      style={{
                        position: 'absolute',
                        left: `${left}px`,
                        top: 0,
                        bottom: 0,
                        borderLeft: '1px solid rgba(148,163,184,0.2)',
                        paddingLeft: '4px',
                        paddingTop: '6px',
                        fontSize: '10px',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      {lbl}
                    </div>
                  )
                })}
              </div>
            )}
          </div>

          {rows.map((row: any, idx: number) => {
            const t = row.task
            const marks = treeMarks(row.depth, row.continuation, row.lastSibling)
            const shown = titleParts(t.title, true)
            const bars = listMode ? [] : taskBars(t, now)
            const isSelected = selectedId === t.id

            return (
              <div
                key={row.secondary ? `${t.id}@${row.parentId}` : t.id}
                data-web-row-id={t.id}
                onClick={() => onOpenTask(t.id)}
                style={{
                  display: 'grid',
                  gridTemplateColumns: listMode
                    ? 'minmax(300px, 2.2fr) 130px 110px 110px 75px minmax(180px, 1.5fr)'
                    : `380px ${timelineW}px`,
                  alignItems: 'center',
                  minHeight: '32px',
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
                    minWidth: 0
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
                  <div style={{ position: 'relative', height: '30px', overflow: 'hidden' }}>
                    {nowX != null && nowX >= 0 && nowX <= timelineW ? (
                      <div
                        style={{
                          position: 'absolute',
                          left: `${nowX}px`,
                          top: 0,
                          bottom: 0,
                          width: '1px',
                          backgroundColor: 'rgba(217, 70, 239, 0.55)',
                          pointerEvents: 'none'
                        }}
                      />
                    ) : null}
                    {bars.map((b: any, bIdx: number) => {
                      const rawLeft = Math.round((b.t0 - domain.min) * pxPerSec)
                      const rawRight = Math.round(((b.t1 ?? b.t0 + 3600) - domain.min) * pxPerSec)
                      if (rawRight < 0 || rawLeft > timelineW) return null
                      const left = Math.max(0, rawLeft)
                      const width = Math.max(4, Math.min(timelineW - left, rawRight - left))
                      const tone = b.tone || toneFor(t.status)
                      return (
                        <div
                          key={b.runId || bIdx}
                          title={`${t.title} (${t.status})`}
                          style={{
                            position: 'absolute',
                            left: `${left}px`,
                            top: '8px',
                            height: '14px',
                            width: `${width}px`,
                            borderRadius: '3px',
                            backgroundColor: b.kind === 'todo' || b.kind === 'blocked-wait' ? `${tone}22` : tone,
                            border: b.kind === 'todo' || b.kind === 'blocked-wait' ? `1px dashed ${tone}` : 'none',
                            opacity: b.kind === 'done-instant' ? 0.65 : 0.9
                          }}
                        />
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

    const [viewMode, setViewMode] = useState<'initiatives' | 'graph' | 'timeline' | 'list'>(() => {
      const saved = readStorage('webViewMode', 'initiatives')
      return saved === 'graph' || saved === 'timeline' || saved === 'list' ? saved : 'initiatives'
    })
    const [edgeMode, setEdgeMode] = useState<'lineage' | 'gates'>(() => {
      return readStorage('edgeMode', 'lineage') === 'gates' ? 'gates' : 'lineage'
    })
    const [scope, setScope] = useState<'all' | 'open' | 'running' | 'blocked'>('all')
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
      const m = next as 'initiatives' | 'graph' | 'timeline' | 'list'
      setViewMode(m)
      writeStorage('webViewMode', m)
    }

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
              value={viewMode}
              onChange={handleViewMode}
              options={[
                { id: 'initiatives', label: 'Initiatives', badge: (snapshot?.initiatives || []).length },
                { id: 'graph', label: 'Graph', badge: derived.visible.length },
                { id: 'timeline', label: 'Timeline' },
                { id: 'list', label: 'List' }
              ]}
            />

            <Segmented
              ariaLabel="Status scope"
              value={scope}
              onChange={v => setScope(v as any)}
              options={[
                { id: 'all', label: 'All' },
                { id: 'open', label: 'Open' },
                { id: 'running', label: 'Running' },
                { id: 'blocked', label: 'Blocked' }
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
              {viewMode === 'initiatives' ? (
                <InitiativesView
                  initiatives={snapshot?.initiatives || []}
                  tasksById={derived.tasksById}
                  now={now}
                  selectedTaskId={selectedTaskId}
                  onOpenTask={id => setSelectedTaskId(id)}
                  showArchived={showArchived}
                  search={search}
                />
              ) : viewMode === 'graph' ? (
                <WebGraphView
                  tasks={derived.visible}
                  selectedId={selectedTaskId}
                  onOpenTask={id => setSelectedTaskId(id)}
                />
              ) : (
                <WebTimelineAndListView
                  rows={derived.rows}
                  tasks={derived.visible}
                  now={now}
                  listMode={viewMode === 'list'}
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
