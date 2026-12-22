import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { after, before, describe, it } from 'node:test'
import * as git from '../src/git.ts'

let dir = ''
let repo: git.Repo
const write = (file: string, text: string|Buffer) => fs.writeFileSync(path.join(dir, file), text)
const exists = (file: string) => fs.existsSync(path.join(dir, file))
const run = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' })

before(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-agents-safety-')))
    run('init', '-q', '-b', 'main')
    run('config', 'user.name', 'test')
    run('config', 'user.email', 'test@example.invalid')
    run('config', 'core.autocrlf', 'false')
    write('app.ts', 'one\n')
    run('add', '-A')
    run('commit', '-q', '-m', 'init')
    repo = (await git.findRepo(dir))!
})

after(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('git safety', () => {
    it('never runs a git.exe from the repository instead of git (Windows)', { skip: process.platform !== 'win32' }, async () => {
        const fake = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-agents-hijack-')), 'repo')
        fs.mkdirSync(fake)
        execFileSync('git', ['init', '-q'], { cwd: fake })
        fs.copyFileSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'whoami.exe'), path.join(fake, 'git.exe'))
        const previous = process.env.NoDefaultCurrentDirectoryInExePath
        // Tabby's environment does not have it, and the plugin must not set it: every terminal would inherit it
        delete process.env.NoDefaultCurrentDirectoryInExePath
        try {
            assert.ok(await git.findRepo(fake), 'the repository\'s git.exe ran instead of git')
            assert.equal(process.env.NoDefaultCurrentDirectoryInExePath, undefined)
        } finally {
            process.env.NoDefaultCurrentDirectoryInExePath = previous
            fs.rmSync(path.dirname(fake), { recursive: true, force: true })
        }
    })

    it('treats file names literally: discarding "[ab]" leaves "a" and "b" alone', async () => {
        for (const f of ['[ab]', 'a', 'b']) {
            write(f, f)
        }
        await git.stage(repo, ['[ab]'])
        assert.deepEqual((await git.workingChanges(repo)).staged.map(f => f.path), ['[ab]'])
        await git.unstage(repo, ['[ab]'])
        await git.discard(repo, [{ path: '[ab]', status: 'A', added: 0, removed: 0, untracked: true }])
        assert.deepEqual(['[ab]', 'a', 'b'].map(exists), [false, true, true])
        fs.rmSync(path.join(dir, 'a'))
        fs.rmSync(path.join(dir, 'b'))
    })

    it('leaves the user\'s own git hooks to read pathspecs as usual', async () => {
        const hook = path.join(dir, '.git', 'hooks', 'pre-commit')
        fs.writeFileSync(hook, '#!/bin/sh\necho "literal=$GIT_LITERAL_PATHSPECS" > hook-env.txt\n', { mode: 0o755 })
        try {
            write('hooked.ts', 'h\n')
            await git.commit(repo, 'hooked', true)
            assert.equal(fs.readFileSync(path.join(dir, 'hook-env.txt'), 'utf8').trim(), 'literal=')
        } finally {
            fs.rmSync(hook)
            fs.rmSync(path.join(dir, 'hook-env.txt'), { force: true })
        }
    })

    it('stages and discards more files than fit on one command line', async () => {
        const files = Array.from({ length: 3000 }, (_, i) => `many-file-with-a-long-name-${String(i).padStart(5, '0')}.txt`)
        files.forEach(f => write(f, 'x'))
        await git.stage(repo, files)
        assert.equal((await git.workingChanges(repo)).staged.length, files.length)
        await git.unstage(repo, files)
        await git.discard(repo, files.map(f => ({ path: f, status: 'A' as const, added: 0, removed: 0, untracked: true })))
        assert.equal(files.filter(exists).length, 0)
    })

    it('runs no programs named by the repository\'s config while reading it', async () => {
        const marker = (name: string) => `echo ran > ${name}`
        run('config', 'core.fsmonitor', marker('fsmonitor-ran'))
        run('config', 'diff.external', marker('external-ran'))
        run('config', 'diff.evil.textconv', `${marker('textconv-ran')} && cat`)
        write('.gitattributes', '*.ts diff=evil\n')
        write('app.ts', 'two\n')
        try {
            const status = await git.workingChanges(repo)
            const changed = status.changes.find(f => f.path === 'app.ts')!
            await git.workingPatch(repo, changed)
            const tree = await git.snapshot(repo)
            await git.fileChanges(repo, 'HEAD', tree)
            await git.filePatch(repo, 'HEAD', tree, 'app.ts')
            assert.deepEqual(['fsmonitor-ran', 'external-ran', 'textconv-ran'].filter(exists), [])
        } finally {
            run('config', '--unset', 'core.fsmonitor')
            run('config', '--unset', 'diff.external')
            run('config', '--remove-section', 'diff.evil')
            fs.rmSync(path.join(dir, '.gitattributes'))
            run('checkout', '--', 'app.ts')
            for (const f of ['fsmonitor-ran', 'external-ran', 'textconv-ran']) {
                fs.rmSync(path.join(dir, f), { force: true })
            }
        }
    })

    it('leaves large untracked files out of a turn\'s snapshot', async () => {
        const before = await git.snapshot(repo)
        write('small.ts', 'small\n')
        write('big.bin', Buffer.alloc(git.MAX_SNAPSHOT_FILE + 1))
        const after = await git.snapshot(repo)
        assert.deepEqual((await git.fileChanges(repo, before, after)).map(f => f.path), ['small.ts'])
        fs.rmSync(path.join(dir, 'small.ts'))
        fs.rmSync(path.join(dir, 'big.bin'))
    })

    it('keeps measuring an untracked file that grew past the limit during the turn', async () => {
        write('grow.log', 'small\n')
        const before = await git.snapshot(repo)
        write('grow.log', Buffer.alloc(git.MAX_SNAPSHOT_FILE + 1))
        const after = await git.snapshot(repo, before)
        assert.deepEqual((await git.fileChanges(repo, before, after)).map(f => [f.path, f.status]), [['grow.log', 'M']])
        fs.rmSync(path.join(dir, 'grow.log'))
    })

    it('snapshots an untracked symlink as a link, even a dangling one', { skip: process.platform === 'win32' }, async () => {
        const before = await git.snapshot(repo)
        fs.symlinkSync('nowhere', path.join(dir, 'dangling'))
        const after = await git.snapshot(repo)
        assert.deepEqual((await git.fileChanges(repo, before, after)).map(f => f.path), ['dangling'])
        fs.rmSync(path.join(dir, 'dangling'))
    })

    it('never snapshots a repository at the home folder', async () => {
        await assert.rejects(git.snapshot({ ...repo, root: os.homedir() }), /home folder/)
    })

    it('publishes the branch it shows, even if HEAD moved since', async () => {
        const remote = `${dir}-remote.git`
        execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote])
        try {
            run('remote', 'add', 'origin', remote)
            run('checkout', '-q', '-b', 'feature')
            write('feature.ts', 'f\n')
            run('add', 'feature.ts')
            run('commit', '-q', '-m', 'feature')
            const feature = run('rev-parse', 'HEAD').trim()
            const shown = { ...repo, branch: 'feature' }
            // An agent switches branch after the panel read the status
            run('checkout', '-q', 'main')
            await git.push(shown, 'origin')
            assert.equal(execFileSync('git', ['rev-parse', 'refs/heads/feature'], { cwd: remote, encoding: 'utf8' }).trim(), feature)
            assert.equal(run('rev-parse', '--abbrev-ref', 'feature@{upstream}').trim(), 'origin/feature')
        } finally {
            run('checkout', '-q', 'main')
            fs.rmSync(remote, { recursive: true, force: true })
        }
    })
})
