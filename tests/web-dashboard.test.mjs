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
