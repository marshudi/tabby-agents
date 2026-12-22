import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'
import './harness.ts'

describe('tab icon setting', () => {
    let sync: any
    let restore: any
    const store = (showLogos: boolean, showTabProfileIcon: boolean, tabIconsEnabled = false): any => ({ store: { agents: { showLogos, tabIconsEnabled }, terminal: { showTabProfileIcon } } })

    before(async () => {
        ({ syncTabIcons: sync, restoreTabIcons: restore } = await import('../src/settings.ts'))
    })

    it('is never changed while logos are off', () => {
        for (const c of [store(false, false), store(false, true), store(false, true, true)]) {
            const was = c.store.terminal.showTabProfileIcon
            sync(c)
            assert.equal(c.store.terminal.showTabProfileIcon, was)
        }
    })

    it('comes on with logos and goes back when the user turns them off, unless it was on before', () => {
        const c = store(true, false)
        sync(c)
        assert.equal(c.store.terminal.showTabProfileIcon, true)
        restore(c)
        assert.equal(c.store.terminal.showTabProfileIcon, false)
        const own = store(true, true)
        sync(own)
        restore(own)
        assert.equal(own.store.terminal.showTabProfileIcon, true)
    })
})

describe('Claude Code hooks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-agents-hooks-'))
    const file = path.join(dir, 'settings.json')
    const previous = process.env.CLAUDE_CONFIG_DIR
    const own = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }
    let hooks: any

    before(async () => {
        process.env.CLAUDE_CONFIG_DIR = dir
        fs.writeFileSync(file, JSON.stringify(own))
        hooks = await import('../src/hooks.ts')
    })

    after(() => {
        if (previous === undefined) {
            delete process.env.CLAUDE_CONFIG_DIR
        } else {
            process.env.CLAUDE_CONFIG_DIR = previous
        }
        fs.rmSync(dir, { recursive: true })
    })

    it('installs next to the user\'s hooks and removes only its own', async () => {
        assert.equal(hooks.claudeHooksState(), 'missing')
        await hooks.installClaudeHooks()
        assert.equal(hooks.claudeHooksState(), 'installed')
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.Stop.length, 2)
        hooks.removeClaudeHooks()
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), own)
    })

    it('offers an update for hooks of an older version, another folder or the old CLI name, without doubling them', async () => {
        const old = { hooks: [{ type: 'command', command: 'node "/old/bin/tabby-agent.js" hook claude' }] }
        fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [old], SessionStart: [old] } }))
        assert.equal(hooks.claudeHooksState(), 'outdated')
        await hooks.installClaudeHooks()
        assert.equal(hooks.claudeHooksState(), 'installed')
        assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).hooks.Stop.length, 1)
    })

    it('keeps the settings from before the first install as the backup', async () => {
        fs.writeFileSync(file, JSON.stringify(own))
        fs.rmSync(`${file}.tabby-agents.bak`, { force: true })
        await hooks.installClaudeHooks()
        await hooks.installClaudeHooks()
        hooks.removeClaudeHooks()
        assert.deepEqual(JSON.parse(fs.readFileSync(`${file}.tabby-agents.bak`, 'utf8')), own)
        assert.deepEqual(fs.readdirSync(dir).sort(), ['settings.json', 'settings.json.tabby-agents.bak'])
    })

    it('runs quietly when the plugin was uninstalled without removing its hooks', () => {
        const missing = path.join(dir, 'gone', 'bin', 'tabby-agents.js').replace(/\\/g, '/')
        const out = execSync(`${hooks.hookCommand(missing)} 2>&1`, { input: '{"hook_event_name":"Stop"}', encoding: 'utf8' })
        assert.equal(out, '')
    })

    it('refuses to install when node is not on PATH, leaving the settings alone', async () => {
        fs.writeFileSync(file, JSON.stringify(own))
        const path_ = process.env.PATH
        const Path = process.env.Path
        const shell = process.env.SHELL
        process.env.PATH = ''
        process.env.Path = ''
        // Nor through a login shell, where nvm or Homebrew would put it
        process.env.SHELL = '/nonexistent/sh'
        try {
            await assert.rejects(hooks.installClaudeHooks(), /Node\.js/)
        } finally {
            process.env.PATH = path_
            process.env.SHELL = shell
            if (shell === undefined) {
                delete process.env.SHELL
            }
            if (Path !== undefined) {
                process.env.Path = Path
            }
        }
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), own)
    })

    it('lets Claude Code continue past a failing hook when it supports saying so', () => {
        assert.equal(hooks.hookEntry('2.1.295 (Claude Code)').hooks[0].onFailure, 'continue')
        assert.equal('onFailure' in hooks.hookEntry('2.1.286 (Claude Code)').hooks[0], false)
        assert.equal('onFailure' in hooks.hookEntry('').hooks[0], false)
    })

    it('writes through a symlinked settings file and keeps its permissions', async t => {
        const real = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-agents-dotfiles-'))
        const linked = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-agents-linked-'))
        const target = path.join(real, 'settings.json')
        fs.writeFileSync(target, JSON.stringify(own), { mode: 0o600 })
        try {
            fs.symlinkSync(target, path.join(linked, 'settings.json'))
        } catch {
            t.skip('symlinks need Developer Mode on Windows')
            return
        }
        process.env.CLAUDE_CONFIG_DIR = linked
        try {
            await hooks.installClaudeHooks()
            assert.ok(fs.lstatSync(path.join(linked, 'settings.json')).isSymbolicLink())
            // Backups stay next to the link, out of the dotfiles repository it points into
            assert.deepEqual(fs.readdirSync(real), ['settings.json'])
            assert.ok(fs.existsSync(path.join(linked, 'settings.json.tabby-agents.bak')))
            assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).hooks.Stop.length, 2)
            if (process.platform !== 'win32') {
                assert.equal(fs.statSync(target).mode & 0o777, 0o600)
                for (const f of fs.readdirSync(real)) {
                    assert.equal(fs.statSync(path.join(real, f)).mode & 0o077, 0, f)
                }
            }
        } finally {
            process.env.CLAUDE_CONFIG_DIR = dir
            fs.rmSync(real, { recursive: true, force: true })
            fs.rmSync(linked, { recursive: true, force: true })
        }
    })

    it('removes only its own hooks, not others that merely mention a similar name', async () => {
        const theirs = { hooks: [{ type: 'command', command: 'node /opt/tools/tabby-agents.json-check.js' }] }
        fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: [theirs] } }))
        await hooks.installClaudeHooks()
        hooks.removeClaudeHooks()
        assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).hooks, { Stop: [theirs] })
    })

    it('compares versions', () => {
        assert.ok(hooks.versionAtLeast('2.1.355 (Claude Code)', [2, 1, 335]))
        assert.ok(hooks.versionAtLeast('2.1.335', [2, 1, 335]))
        assert.ok(hooks.versionAtLeast('3.0.0', [2, 1, 335]))
        assert.ok(!hooks.versionAtLeast('2.1.334', [2, 1, 335]))
        assert.ok(!hooks.versionAtLeast('', [2, 1, 335]))
    })
})
