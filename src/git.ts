import { execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** A checkout: the worktree root, its git dir, the repository it belongs to and its branch */
export interface Repo { root: string, gitDir: string, name: string, branch: string }
export interface DiffStat { files: number, added: number, removed: number }
export interface FileChange { path: string, status: 'A'|'M'|'D'|'U', added: number, removed: number, staged?: boolean, untracked?: boolean }
/** upstream is '' when the branch has none (or it was deleted); ahead/behind count commits against it */
export interface WorkingChanges { branch: string, upstream: string, ahead: number, behind: number, staged: FileChange[], changes: FileChange[] }
interface LineCount { added: number, removed: number }

interface GitOptions {
    env?: Record<string, string>
    /** Accept exit code 1, which `diff --no-index` uses for "files differ" */
    diffExit?: boolean
    /** Keep the output as is: NUL-separated output may start or end with significant spaces */
    raw?: boolean
    /** Milliseconds before git is killed (network commands) */
    timeout?: number
}

let gitPath: string|undefined = undefined

/**
 * git's full path, from the absolute PATH entries only. Windows would otherwise try the working directory first,
 * so a git.exe committed to a repository would run as soon as a terminal opened there (as would one in "." or an
 * empty PATH entry elsewhere). NoDefaultCurrentDirectoryInExePath would also stop it, but only when set in Tabby's
 * own environment, which every terminal inherits. Undefined when git is not installed.
 */
export function gitExecutable (): string|undefined {
    const name = process.platform === 'win32' ? 'git.exe' : 'git'
    gitPath ??= (process.env.PATH ?? '').split(path.delimiter)
        .filter(dir => path.isAbsolute(dir))
        .map(dir => path.join(dir, name))
        .find(file => {
            try {
                fs.accessSync(file, fs.constants.X_OK)
                return fs.statSync(file).isFile()
            } catch {
                return false
            }
        })
    return gitPath
}

/**
 * Options every call gets. Background reads must not take index.lock, or the user's and agents' own git commands
 * could fail, and the repository's own config can't make a read run a program (fsmonitor); diffs also skip external
 * diff tools and textconv filters.
 */
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false']
const NO_PROGRAMS = ['--no-ext-diff', '--no-textconv']

/**
 * File names as pathspecs that mean exactly that file: a file named "*" or "[ab]" must not stand for others.
 * Per path rather than --literal-pathspecs, which git would pass on to the user's own hooks (lint-staged globs).
 */
const literal = (files: string[]): string[] => files.map(f => `:(literal)${f}`)

/** Windows refuses command lines over 32K characters, so long file lists go to git in parts */
const CHUNK_CHARS = 16_000

/** Runs git without a shell; fails with git's own message */
function git (cwd: string, args: string[], options: GitOptions = {}): Promise<string> {
    const executable = gitExecutable()
    if (!executable) {
        return Promise.reject(new Error('git was not found on PATH'))
    }
    return new Promise((resolve, reject) => execFile(
        executable, [...SAFE, ...args],
        { cwd, env: options.env && { ...process.env, ...options.env }, windowsHide: true, maxBuffer: 32 << 20, timeout: options.timeout },
        (error, stdout, stderr) => !error || options.diffExit && error.code === 1
            ? resolve(options.raw ? stdout : stdout.trim())
            : reject(new Error(stderr.trim() || error.message)),
    ))
}

/** Runs `run` on consecutive parts of `files` small enough for one command line */
async function inChunks (files: string[], run: (part: string[]) => Promise<unknown>): Promise<void> {
    let part: string[] = []
    let size = 0
    for (const file of files) {
        if (part.length && size + file.length > CHUNK_CHARS) {
            await run(part)
            part = []
            size = 0
        }
        part.push(file)
        size += file.length + 3
    }
    if (part.length) {
        await run(part)
    }
}

const samePath = (a: string, b: string): boolean => process.platform === 'win32'
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b)

/** Whether a folder is the home folder, also when home is reached through a symlink (/home -> /var/home) */
async function isHome (dir: string): Promise<boolean> {
    const real = (p: string) => fs.promises.realpath(p).catch(() => p)
    return samePath(await real(dir), await real(os.homedir()))
}

const exists = (file: string): boolean => {
    try {
        fs.lstatSync(file)
        return true
    } catch {
        return false
    }
}

/** Untracked files bigger than this are left out of a turn's snapshot: hashing them is slow and fills .git/objects */
export const MAX_SNAPSHOT_FILE = 1 << 20
/** A snapshot gives up after this long instead of hashing a huge tree */
const SNAPSHOT_TIMEOUT = 60_000

export async function findRepo (cwd: string): Promise<Repo|null> {
    try {
        const [root, gitDir, commonDir] = (await git(cwd, ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir'])).split('\n')
        // Worktrees share the common dir of their repository (<repo>/.git)
        const common = path.resolve(cwd, commonDir)
        const name = path.basename(path.basename(common) === '.git' ? path.dirname(common) : root)
        const branch = await git(root, ['branch', '--show-current']).catch(() => '')
        return { root, gitDir, name, branch }
    } catch {
        return null
    }
}

/**
 * The working tree (tracked files, and untracked ones up to MAX_SNAPSHOT_FILE honoring .gitignore) as a tree id.
 * Works on a copy of the index in a private folder, so the real index and files are never touched,
 * and the copied stat cache means only changed files get hashed. A repository at the home folder
 * (dotfiles) is never measured: it would hash everything in it.
 * `base`, the snapshot the turn started with: a file measured then stays measured however big it grew,
 * or it would show as deleted.
 */
export async function snapshot (repo: Repo, base?: string): Promise<string> {
    if (await isHome(repo.root)) {
        throw new Error('The home folder is not measured')
    }
    const deadline = Date.now() + SNAPSHOT_TIMEOUT
    const temp = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tabby-agents-'))
    const index = path.join(temp, 'index')
    const options = (): GitOptions => ({ env: { GIT_INDEX_FILE: index }, timeout: Math.max(1, deadline - Date.now()) })
    const add = (files: string[]) => git(repo.root, ['add', '--', ...literal(files)], options())
    try {
        await fs.promises.copyFile(path.join(repo.gitDir, 'index'), index).catch(() => null)
        await git(repo.root, ['add', '-u'], options())
        const untracked = (await git(repo.root, ['ls-files', '-z', '--others', '--exclude-standard'], { ...options(), raw: true })).split('\0').filter(Boolean)
        // lstat: a symlink is stored as a link, so its own size counts (and a dangling one is still a file to git)
        const sizes = await Promise.all(untracked.map(f => fs.promises.lstat(path.join(repo.root, f)).then(st => st.size, () => -1)))
        const big = untracked.filter((_, i) => sizes[i] > MAX_SNAPSHOT_FILE)
        const measured = base && big.length
            ? new Set((await git(repo.root, ['ls-tree', '-r', '-z', '--name-only', base], { ...options(), raw: true })).split('\0'))
            : new Set<string>()
        const wanted = untracked.filter((f, i) => sizes[i] >= 0 && (sizes[i] <= MAX_SNAPSHOT_FILE || measured.has(f)))
        // Builds and tests delete temporary files all the time: one gone since it was listed is skipped, not fatal
        await inChunks(wanted, part => add(part).catch(() => {
            const left = part.filter(f => exists(path.join(repo.root, f)))
            return left.length ? add(left) : null
        }))
        return await git(repo.root, ['write-tree'], options())
    } finally {
        fs.promises.rm(temp, { recursive: true, force: true }).catch(() => null)
    }
}

/** `diff --numstat -z` output: "added<TAB>removed<TAB>path<NUL>" per file, "-" counts for binary files */
export function parseNumstat (out: string): Map<string, LineCount> {
    const counts = new Map<string, LineCount>()
    for (const entry of out.split('\0')) {
        const [added, removed, ...file] = entry.split('\t')
        if (file.length) {
            counts.set(file.join('\t'), { added: parseInt(added) || 0, removed: parseInt(removed) || 0 })
        }
    }
    return counts
}

/** `diff --name-status -z` output: "<status><NUL><path><NUL>" per file */
export function parseNameStatus (out: string, counts: Map<string, LineCount>): FileChange[] {
    const parts = out.split('\0')
    const files: FileChange[] = []
    for (let i = 0; i + 1 < parts.length; i += 2) {
        if (parts[i]) {
            const status = parts[i].startsWith('T') ? 'M' : parts[i][0] as FileChange['status']
            files.push({ path: parts[i + 1], status, ...counts.get(parts[i + 1]) ?? { added: 0, removed: 0 } })
        }
    }
    return files
}

/** Changed files between two trees with their status and line counts (binary files count 0 lines) */
export async function fileChanges (repo: Repo, from: string, to: string): Promise<FileChange[]> {
    const [status, stats] = await Promise.all([
        git(repo.root, ['diff', ...NO_PROGRAMS, '--no-renames', '-z', '--name-status', from, to], { raw: true }),
        git(repo.root, ['diff', ...NO_PROGRAMS, '--no-renames', '-z', '--numstat', from, to], { raw: true }),
    ])
    return parseNameStatus(status, parseNumstat(stats))
}

export function totals (files: FileChange[]): DiffStat {
    return files.reduce((s, f) => ({ files: s.files + 1, added: s.added + f.added, removed: s.removed + f.removed }), { files: 0, added: 0, removed: 0 })
}

export function filePatch (repo: Repo, from: string, to: string, file: string): Promise<string> {
    return git(repo.root, ['diff', ...NO_PROGRAMS, '--no-color', '--no-renames', from, to, '--', ...literal([file])])
}

export function formatStat (s: DiffStat): string {
    return `${s.files} file${s.files === 1 ? '' : 's'}, +${s.added} −${s.removed}`
}

const STATUS: Partial<Record<string, FileChange['status']>> = { M: 'M', T: 'M', A: 'A', D: 'D', U: 'U', '?': 'A' }

/**
 * `status --porcelain=v1 -z --branch` output: a "## <branch>..." header, then "XY <path>" entries
 * (X: index, Y: working tree). A file can appear in both lists when only part of it is staged.
 */
export function parseStatus (out: string, stagedCounts: Map<string, LineCount>, unstagedCounts: Map<string, LineCount>): WorkingChanges {
    const [head = '', ...entries] = out.split('\0').filter(Boolean)
    // "## main...origin/main [ahead 1, behind 2]", "## main...origin/main [gone]", "## No commits yet on main" or "## HEAD (no branch)"
    const header = head.slice(3).replace(/^No commits yet on /, '')
    const branch = header.split(/\.\.\.| /)[0]
    const gone = header.endsWith(' [gone]')
    const upstream = gone ? '' : /\.\.\.(\S+)/.exec(header)?.[1] ?? ''
    const count = (what: string) => upstream ? parseInt(new RegExp(`${what} (\\d+)`).exec(header)?.[1] ?? '0') : 0
    const staged: FileChange[] = []
    const changes: FileChange[] = []
    for (const entry of entries) {
        const [x, y, file] = [entry[0], entry[1], entry.slice(3)]
        const conflict = x === 'U' || y === 'U' || x + y === 'AA' || x + y === 'DD'
        const row = (code: string, isStaged: boolean): FileChange => ({
            path: file,
            status: conflict ? 'U' : STATUS[code] ?? 'M',
            staged: isStaged,
            untracked: code === '?',
            ...(isStaged ? stagedCounts : unstagedCounts).get(file) ?? { added: 0, removed: 0 },
        })
        if (conflict) {
            changes.push(row('U', false))
            continue
        }
        if (x !== ' ' && x !== '?') {
            staged.push(row(x, true))
        }
        if (y !== ' ') {
            changes.push(row(y, false))
        }
    }
    return { branch: branch === 'HEAD' ? '' : branch, upstream, ahead: count('ahead'), behind: count('behind'), staged, changes }
}

/** Staged and unstaged changes of the working tree, like a source control view */
export async function workingChanges (repo: Repo): Promise<WorkingChanges> {
    const [out, unstaged, staged] = await Promise.all([
        git(repo.root, ['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', '--no-renames'], { raw: true }),
        git(repo.root, ['diff', ...NO_PROGRAMS, '--numstat', '-z', '--no-renames'], { raw: true }),
        // Fails before the first commit (no HEAD to compare the index with)
        git(repo.root, ['diff', ...NO_PROGRAMS, '--cached', '--numstat', '-z', '--no-renames'], { raw: true }).catch(() => ''),
    ])
    return parseStatus(out, parseNumstat(staged), parseNumstat(unstaged))
}

/** Diff of one working tree file: staged (index vs HEAD), unstaged (files vs index) or a new untracked file */
export function workingPatch (repo: Repo, f: FileChange): Promise<string> {
    if (f.untracked) {
        return git(repo.root, ['diff', ...NO_PROGRAMS, '--no-color', '--no-index', '--', '/dev/null', f.path], { diffExit: true })
    }
    return git(repo.root, ['diff', ...NO_PROGRAMS, '--no-color', '--no-renames', ...f.staged ? ['--cached'] : [], '--', ...literal([f.path])])
}

export async function stage (repo: Repo, files: string[]): Promise<void> {
    await inChunks(files, part => git(repo.root, ['add', '-A', '--', ...literal(part)]))
}

export async function unstage (repo: Repo, files: string[]): Promise<void> {
    // Before the first commit there is no HEAD to restore from
    await inChunks(files, part => git(repo.root, ['restore', '--staged', '--', ...literal(part)])
        .catch(() => git(repo.root, ['rm', '-r', '-q', '--cached', '--', ...literal(part)])))
}

/** Restores tracked files to their staged (or committed) version and deletes untracked ones */
export async function discard (repo: Repo, files: FileChange[]): Promise<void> {
    const tracked = files.filter(f => !f.untracked).map(f => f.path)
    const untracked = files.filter(f => f.untracked).map(f => f.path)
    if (tracked.length) {
        await inChunks(tracked, part => git(repo.root, ['restore', '--', ...literal(part)]))
    }
    if (untracked.length) {
        await inChunks(untracked, part => git(repo.root, ['clean', '-f', '-q', '--', ...literal(part)]))
    }
}

/** Commits the staged changes, or everything when nothing is staged; returns the short commit id */
export async function commit (repo: Repo, message: string, all: boolean): Promise<string> {
    if (all) {
        await git(repo.root, ['add', '-A'])
    }
    await git(repo.root, ['commit', '-q', '-m', message])
    return git(repo.root, ['rev-parse', '--short', 'HEAD'])
}

/** The remote a branch without an upstream is published to: origin, or the only remote; null when there is none to choose */
export async function pushRemote (repo: Repo): Promise<string|null> {
    const remotes = (await git(repo.root, ['remote'])).split('\n').filter(Boolean)
    return remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : null
}

/**
 * Network commands never prompt (no terminal to answer in): credentials must come from a helper or an SSH agent.
 * They fail with git's message instead, or after two minutes.
 */
const NETWORK: GitOptions = { env: { GIT_TERMINAL_PROMPT: '0' }, timeout: 120_000 }

/** git's message when it needed a password it was not allowed to ask for, explained with what to do */
export function explainNetworkError (message: string): string {
    if (/terminal prompts disabled|could not read (Username|Password)/i.test(message)) {
        return `${message}\nNo saved credentials for this remote, and Tabby cannot prompt for them. Save them once with a credential helper `
            + '(e.g. git config --global credential.helper libsecret, then one push from a terminal), or use an SSH remote.'
    }
    return message
}

/**
 * Background fetches nobody asked for must not open windows either: no SSH passphrase dialog (askpass)
 * and no Git Credential Manager sign-in. Without saved credentials they just fail quietly.
 */
const BACKGROUND: GitOptions = { ...NETWORK, env: { ...NETWORK.env, SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' } }

function network (repo: Repo, args: string[], options = NETWORK): Promise<string> {
    return git(repo.root, args, options).catch((e: Error) => {
        throw new Error(explainNetworkError(e.message))
    })
}

/**
 * Pushes the current branch: to its upstream, or to `remote` setting it as the upstream (publish).
 * Publishing names the branch shown, not HEAD, which an agent may have moved to another branch since.
 */
export async function push (repo: Repo, remote?: string): Promise<void> {
    const branch = `refs/heads/${repo.branch}`
    await network(repo, remote ? ['push', '-u', remote, `${branch}:${branch}`] : ['push'])
}

/** Pulls from the upstream and pushes to it, like VS Code's Sync Changes; pull follows the user's pull.rebase / pull.ff config */
export async function sync (repo: Repo): Promise<void> {
    await network(repo, ['pull', '--no-edit'])
    await network(repo, ['push'])
}

/** Updates the remote-tracking branches, so the behind count is current */
export async function fetch (repo: Repo): Promise<void> {
    await network(repo, ['fetch', '--quiet'], BACKGROUND)
}
