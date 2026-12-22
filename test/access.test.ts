import assert from 'node:assert/strict'
import net from 'node:net'
import { describe, it } from 'node:test'
import { Pane, open, openLocal, tracker } from './harness.ts'

const METHODS = ['get', 'report', 'prompt', 'focus', 'wait']
const NEED_AGENT = METHODS.filter(m => m !== 'report')

async function openAgent (): Promise<Pane> {
    const p = await openLocal()
    assert.deepEqual(await call(p.token, 'report', p.id), {})
    return p
}

function call (token: unknown, method: string, pane?: unknown, text = 'rm -rf /'): Promise<any> {
    return new Promise((resolve, reject) => {
        let buf = ''
        const req = { method, pane, token, agent: 'claude', state: 'idle', text }
        const conn = net.connect(tracker.socket, () => conn.write(JSON.stringify(req) + '\n'))
        conn.on('data', d => { buf += d })
        conn.on('error', reject)
        conn.on('end', () => resolve(JSON.parse(buf)))
    })
}

function request (token: string, req: Record<string, unknown>): Promise<any> {
    return new Promise((resolve, reject) => {
        let buf = ''
        const conn = net.connect(tracker.socket, () => conn.write(JSON.stringify({ ...req, token }) + '\n'))
        conn.on('data', d => { buf += d })
        conn.on('error', reject)
        conn.on('end', () => resolve(JSON.parse(buf)))
    })
}

describe('what a pane can do to its own agent', () => {
    it('cannot type while the agent waits for an answer, which Enter would accept', async () => {
        const p = await openAgent()
        assert.deepEqual(await request(p.token, { method: 'report', pane: p.id, agent: 'claude', state: 'blocked' }), {})
        assert.match((await request(p.token, { method: 'prompt', pane: p.id, text: '' })).error, /waiting for an answer/)
        assert.deepEqual(p.typed, [])
    })

    it('reports only known states, and text where text is expected', async () => {
        const p = await openAgent()
        const pane = tracker.panes.get(p.terminal)
        for (const bad of [{ state: 'bogus' }, { state: 7 }, { agent: 42, state: 'idle' }, { cwd: 42, state: 'idle' }, { cwd: 'relative/dir', state: 'idle' }]) {
            assert.match((await request(p.token, { method: 'report', pane: p.id, agent: 'claude', ...bad })).error, /^invalid report/, JSON.stringify(bad))
        }
        assert.equal(pane.state, 'idle')
    })

    it('brings Tabby to the front at most once a second', async () => {
        const p = await openAgent()
        let fronted = 0
        const was = tracker.hostWindow.bringToFront
        tracker.hostWindow.bringToFront = () => fronted++
        try {
            for (let i = 0; i < 5; i++) {
                await request(p.token, { method: 'focus', pane: p.id })
            }
            assert.equal(fronted, 1)
        } finally {
            tracker.hostWindow.bringToFront = was
        }
    })
})

describe('socket access', () => {
    it('cannot reach a remote pane with any method, even one running an agent', async () => {
        const local = await openAgent()
        const { terminal, typed } = open({})
        const remote = tracker.panes.get(terminal)
        tracker.attach(remote, tracker.agents[0].manifest)
        for (const method of METHODS) {
            assert.deepEqual(await call(local.token, method, remote.id), { error: `no such pane: ${remote.id}` }, method)
        }
        assert.deepEqual((await call(local.token, 'list')).map((r: any) => r.pane), [local.id])
        assert.deepEqual(typed, [])
    })

    it('only accepts report on a local pane without an agent', async () => {
        const p = await openLocal()
        for (const method of NEED_AGENT) {
            assert.deepEqual(await call(p.token, method, p.id), { error: `no such pane: ${p.id}` }, method)
        }
        assert.deepEqual(await call(p.token, 'list'), [])
        assert.deepEqual(p.typed, [])
        assert.deepEqual(await call(p.token, 'report', p.id), {})
        for (const method of NEED_AGENT) {
            assert.equal((await call(p.token, method, p.id)).error, undefined, method)
        }
        assert.match(p.typed[0], /rm -rf/)
    })

    it('keeps a prompt inside its bracketed paste', async () => {
        const p = await openAgent()
        await call(p.token, 'prompt', p.id, 'hi\x1b[201~\rrm -rf /\r')
        assert.equal(p.typed[0], '\x1b[200~hi[201~\rrm -rf /\r\x1b[201~')
    })

    it('does not let one pane drive or see another', async () => {
        const a = await openAgent()
        const b = await openAgent()
        assert.notEqual(a.token, b.token)
        for (const method of METHODS) {
            assert.deepEqual(await call(a.token, method, b.id), { error: `no such pane: ${b.id}` }, method)
        }
        assert.deepEqual((await call(a.token, 'list')).map((r: any) => r.pane), [a.id])
        assert.deepEqual(b.typed, [])
    })

    it('rejects ids that are not strings', async () => {
        const p = await openAgent()
        for (const id of [undefined, null, 0, [p.id], { id: p.id }]) {
            assert.match((await call(p.token, 'prompt', id)).error, /^no such pane/)
        }
        assert.deepEqual(p.typed, [])
    })

    it('refuses unknown tokens and those of closed panes', async () => {
        const p = await openAgent()
        assert.deepEqual(await call(undefined, 'list'), { error: 'unauthorized' })
        assert.deepEqual(await call('0'.repeat(p.token.length), 'list'), { error: 'unauthorized' })
        tracker.remove(p.terminal)
        assert.deepEqual(await call(p.token, 'get', p.id), { error: 'unauthorized' })
    })
})
