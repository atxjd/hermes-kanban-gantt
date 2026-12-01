import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const __dirname = dirname(fileURLToPath(import.meta.url))
const BUNDLE_PATH = join(__dirname, '..', 'dashboard', 'dist', 'index.js')

test('web dashboard bundle registers kanban-gantt and renders Initiatives, Graph, Timeline, and List views', () => {
  const code = readFileSync(BUNDLE_PATH, 'utf8')
  let registeredId = null
  let PageComponent = null
  let viewState = 'initiatives'

  const snapshot = {
    board: 'demo',
    read_only: true,
    tasks: [
      {
        id: 't_10000001',
        title: '[Core Auth] Fix token refresh',
        status: 'archived',
        archived: true,
        assignee: 'planner',
        created_at: 1_700_000_000,
        origin_id: 't_10000001',
        initiative: 'Core Auth',
        purpose: 'Keep OAuth refresh unattended.',
        problem: 'Refresh token expired.',
        parents: [],
        children: ['t_10000002'],
        lineage_parents: [],
        lineage_children: ['t_10000002'],
        lineage_relation: ''
      },
      {
        id: 't_10000002',
        title: '[Core Auth] Ship token rotation worker',
        status: 'running',
        archived: false,
        assignee: 'worker',
        created_at: 1_700_000_600,
        started_at: 1_700_000_700,
        origin_id: 't_10000001',
        initiative: 'Core Auth',
        parents: ['t_10000001'],
        children: [],
        lineage_parents: ['t_10000001'],
        lineage_children: [],
        lineage_relation: 'created'
      }
    ],
    initiatives: [
      {
        id: 'label:core auth',
        initiative: 'Core Auth',
        origin_id: 't_10000001',
        title: '[Core Auth] Fix token refresh',
        status: 'archived',
        purpose: 'Keep OAuth refresh unattended.',
        problem: 'Refresh token expired.',
        counts: { archived: 1, running: 1 },
        total_cards: 2,
        open_cards: 1,
        descendant_count: 1,
        task_ids: ['t_10000001', 't_10000002']
      }
    ]
  }

  function invokeTree(node) {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node
    }
    if (Array.isArray(node)) return node.map(invokeTree)
    if (typeof node.type === 'function') {
      return invokeTree(node.type({ ...(node.props || {}), children: node.children }))
    }
    return {
      type: node.type,
      props: node.props || {},
      children: (node.children || []).map(invokeTree)
    }
  }

  let stateIdx = 0
  const ReactStub = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: init => {
      const idx = stateIdx++
      const val = typeof init === 'function' ? init() : init
      if (idx === 2) return [snapshot, () => {}]
      if (idx === 3) return [false, () => {}]
      if (idx === 5) return [viewState, () => {}]
      return [val, () => {}]
    },
    useEffect: () => {},
    useCallback: fn => fn,
    useMemo: fn => fn()
  }

  const sandbox = {
    console,
    Date,
    Math,
    Set,
    Map,
    URLSearchParams,
    encodeURIComponent,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({ boards: [], current: 'demo' }) }),
    window: {
      __HERMES_PLUGIN_SDK__: {
        React: ReactStub,
        hooks: ReactStub,
        components: {},
        utils: { cn: (...xs) => xs.filter(Boolean).join(' ') }
      },
      __HERMES_PLUGINS__: {
        register: (id, comp) => {
          registeredId = id
          PageComponent = comp
        }
      }
    }
  }

  vm.runInNewContext(code, sandbox)
  assert.equal(registeredId, 'kanban-gantt')
  assert.equal(typeof PageComponent, 'function')

  for (const mode of ['initiatives', 'graph', 'timeline', 'list']) {
    viewState = mode
    stateIdx = 0
    const rendered = JSON.stringify(invokeTree(PageComponent()))
    assert.ok(rendered.includes('Origin Lineage'), `${mode}: renders Origin Lineage toggle`)
    assert.ok(rendered.includes('Read-only'), `${mode}: renders Read-only indicator`)
    assert.ok(rendered.includes('Ship token rotation worker'), `${mode}: renders task title`)
    if (mode === 'timeline') {
      assert.ok(rendered.includes('"data-gantt-bar":"t_10000002"'), 'timeline renders visible gantt bar')
      assert.ok(!rendered.includes('var(--ui-text-'), 'timeline bars never emit desktop-only --ui-text-* CSS vars')
    }
  }
})

// ---------------------------------------------------------------------------
// Grouped view: an enricher's `snapshot.groups` rendered as columns.
// ---------------------------------------------------------------------------

function renderPage(snapshot, viewState) {
  const code = readFileSync(BUNDLE_PATH, 'utf8')
  let PageComponent = null
  let stateIdx = 0
  // Function components are invoked directly, so hooks run in render order.
  const ReactStub = {
    Fragment: 'Fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState: init => {
      const idx = stateIdx++
      const val = typeof init === 'function' ? init() : init
      if (idx === 2) return [snapshot, () => {}]
      if (idx === 3) return [false, () => {}]
      if (idx === 5 && viewState !== undefined) return [viewState, () => {}]
      return [val, () => {}]
    },
    useEffect: () => {},
    useCallback: fn => fn,
    useMemo: fn => fn()
  }
  function invokeTree(node) {
    if (node == null || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
      return node
    }
    if (Array.isArray(node)) return node.map(invokeTree)
    if (typeof node.type === 'function') {
      return invokeTree(node.type({ ...(node.props || {}), children: node.children }))
    }
    return { type: node.type, props: node.props || {}, children: (node.children || []).map(invokeTree) }
  }
  const sandbox = {
    console, Date, Math, Set, Map, URLSearchParams, encodeURIComponent,
    setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1,
    localStorage: { getItem: () => null, setItem: () => {} },
    fetch: async () => ({ ok: true, json: async () => ({ boards: [], current: 'demo' }) }),
    window: {
      __HERMES_PLUGIN_SDK__: {
        React: ReactStub,
        hooks: ReactStub,
        components: {},
        utils: { cn: (...xs) => xs.filter(Boolean).join(' ') }
      },
      __HERMES_PLUGINS__: { register: (_id, comp) => { PageComponent = comp } }
    }
  }
  vm.runInNewContext(code, sandbox)
  stateIdx = 0
  return JSON.stringify(invokeTree(PageComponent()))
}

const NOW = Math.floor(Date.now() / 1000)

function groupedSnapshot(extra = {}) {
  return {
    board: 'demo',
    read_only: true,
    groups_label: 'Open work',
    default_view: 'groups',
    tasks: [
      { id: 't_00000001', title: 'Finished prerequisite one', status: 'done', parents: [], children: ['t_00000003'] },
      { id: 't_00000002', title: 'Running prerequisite', status: 'running', parents: [], children: ['t_00000003'] },
      {
        id: 't_00000003', title: 'Join waits on the running card', status: 'todo', assignee: 'worker',
        parents: ['t_00000001', 't_00000002'], children: [],
        group: 'waiting', group_note: 'Waiting on 1 open prerequisite', waiting_on: ['t_00000002']
      },
      {
        id: 't_12345678', title: 'Owner must choose a plan', status: 'blocked', assignee: 'owner-agent',
        parents: [], children: [], group: 'decision', group_note: 'Owner: choose between two plans', waiting_on: []
      },
      {
        id: 't_abc12345', title: 'Retries after the window', status: 'blocked', assignee: 'worker',
        parents: [], children: [], group: 'waiting', group_note: 'Wakes after the window', waiting_on: [],
        wake_at: NOW + 3 * 3600
      },
      {
        id: 't_deadbeef', title: 'Deliberately held work', status: 'scheduled', assignee: 'worker',
        parents: ['t_00000002'], children: [], group: 'paused', group_note: 'Paused until replanned', waiting_on: []
      }
    ],
    initiatives: [],
    groups: [
      { id: 'ready', label: 'Ready', description: 'Can run now.', tone: '#34d399', task_ids: ['t_00000002'] },
      { id: 'waiting', label: 'Waiting', description: 'Held by another card or a time.', tone: '#60a5fa', task_ids: ['t_00000003', 't_abc12345'] },
      { id: 'decision', label: 'Needs decision', description: 'Someone must act.', tone: '#f59e0b', task_ids: ['t_12345678'] },
      { id: 'paused', label: 'Paused', description: 'Deliberately held.', tone: '#94a3b8', task_ids: ['t_deadbeef'] }
    ],
    ...extra
  }
}

test('grouped view renders enricher groups in order with notes, waits, wake times and collapsed finished prerequisites', () => {
  const rendered = renderPage(groupedSnapshot(), 'groups')
  assert.ok(rendered.includes('"data-groups-view":"true"'), 'renders the grouped view')
  const order = ['"data-group-id":"ready"', '"data-group-id":"waiting"', '"data-group-id":"decision"', '"data-group-id":"paused"']
    .map(marker => rendered.indexOf(marker))
  assert.ok(order.every(i => i >= 0), 'renders every group')
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'keeps the enricher order')
  assert.ok(rendered.includes('Open work'), 'uses the snapshot label for the view tab')
  assert.ok(rendered.includes('Owner: choose between two plans'), 'renders the reason line')
  assert.ok(rendered.includes('Waiting on'), 'renders what a card waits on')
  assert.ok(rendered.includes('Running prerequisite'), 'names the card it waits on')
  assert.ok(rendered.includes('"data-finished-prerequisites":"t_00000003"'), 'offers the finished prerequisites')
  assert.ok(rendered.includes('1 finished prerequisite'), 'counts finished prerequisites')
  assert.ok(!rendered.includes('Finished prerequisite one'), 'finished prerequisites start collapsed')
  assert.ok(rendered.includes('wakes in 2h') || rendered.includes('wakes in 3h'), 'shows the wake time')
  assert.ok(!rendered.includes('"data-group-task":"t_00000001"'), 'a finished card is never a row of its own')
})

test('grouped view is the landing view when the snapshot asks for it and no view was saved', () => {
  const rendered = renderPage(groupedSnapshot(), '')
  assert.ok(rendered.includes('"data-groups-view":"true"'))
})

test('without groups the dashboard falls back to the initiatives view and hides the groups tab', () => {
  const snapshot = groupedSnapshot()
  delete snapshot.groups
  delete snapshot.groups_label
  for (const saved of ['', 'groups']) {
    const rendered = renderPage(snapshot, saved)
    assert.ok(!rendered.includes('"data-groups-view":"true"'), `saved=${saved}: no grouped view`)
    assert.ok(rendered.includes('No matching initiatives'), `saved=${saved}: initiatives view instead`)
  }
})

test('an explicitly chosen view still wins over the snapshot default', () => {
  const rendered = renderPage(groupedSnapshot(), 'list')
  assert.ok(!rendered.includes('"data-groups-view":"true"'))
})
