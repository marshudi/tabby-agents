import { exec, execFile } from 'child_process'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const HOOK_SCRIPT = path.join(__dirname, '..', 'bin', 'tabby-agents.js').replace(/\\/g, '/')
const EVENTS = [
    'SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PostToolBatch', 'PermissionRequest', 'PermissionDenied',
    'Notification', 'Elicitation', 'ElicitationResult', 'SubagentStop', 'Stop', 'StopFailure', 'SessionEnd',
]
/** Claude Code warns about events it does not know at every start, so newer ones are only added when it has them */
const NEWER_EVENTS: Record<string, [number, number, number]> = { Interrupt: [2, 1, 335] }
/** Our hooks, including those of versions whose CLI was called tabby-agent */
const MARKER = /[\\/]bin[\\/]tabby-agents?\.js\b/
const ours = (value: unknown): boolean => MARKER.test(JSON.stringify(value))
/** First Claude Code version that knows `onFailure`; older ones may reject settings with keys they don't know */
const ON_FAILURE_SINCE: [number, number, number] = [2, 1, 295]
/**
 * Loads the script instead of running it, so a hook left behind by an uninstalled plugin exits quietly
 * instead of failing every Claude Code event. No quotes or $ in the code: it must survive sh, cmd and PowerShell.
 */
export const hookCommand = (script: string): string =>
    `node -e "let m;try{m=require(process.argv[1])}catch{process.exit()}m.main(process.argv.slice(2))" "${script}" hook claude`
const COMMAND = hookCommand(HOOK_SCRIPT)

const settingsFile = (): string => path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'settings.json')

/** The settings file itself: a symlinked one (dotfiles) is written where it points, so the link stays */
const realSettingsFile = (): string => fs.existsSync(settingsFile()) ? fs.realpathSync(settingsFile()) : settingsFile()

function read (): { raw: string, settings: any } {
    const raw = fs.existsSync(settingsFile()) ? fs.readFileSync(settingsFile(), 'utf8') : '{}'
    return { raw, settings: JSON.parse(raw) }
}

/**
 * Writes Claude Code settings, keeping the file from before the first install as settings.json.tabby-agents.bak.
 * Through a temporary file, so a crash never leaves half a settings file. The settings can hold API keys,
 * so the backup and the new file get the old file's permissions (owner-only for a new one), the backup stays
 * next to a symlink rather than in the dotfiles repository it points into, and a failed write leaves no copy.
 */
function write (raw: string, settings: any): void {
    const file = realSettingsFile()
    const mode = fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    try {
        fs.writeFileSync(`${settingsFile()}.tabby-agents.bak`, raw, { flag: 'wx', mode })
    } catch (e: any) {
        if (e.code !== 'EEXIST') {
            throw e
        }
    }
    const temp = `${file}.tabby-agents.tmp`
    try {
        fs.rmSync(temp, { force: true })
        fs.writeFileSync(temp, JSON.stringify(settings, null, 2), { mode })
        fs.renameSync(temp, file)
    } finally {
        fs.rmSync(temp, { force: true })
    }
}

/** Outdated: installed by a version that used fewer events, or from another folder */
export function claudeHooksState (): 'installed' | 'outdated' | 'missing' {
    try {
        const hooks = read().settings.hooks ?? {}
        if (!ours(hooks)) {
            return 'missing'
        }
        const current = (event: string) => hooks[event]?.some((e: any) => e.hooks?.some((h: any) => h.command === COMMAND))
        return EVENTS.every(current) ? 'installed' : 'outdated'
    } catch {
        return 'missing'
    }
}

/** Whether a `claude --version` output is at least the given version; false when it can't be read */
export function versionAtLeast (output: string, wanted: number[]): boolean {
    const found = /(\d+)\.(\d+)\.(\d+)/.exec(output)?.slice(1).map(Number)
    const i = found?.findIndex((n, k) => n !== wanted[k]) ?? 0
    return !!found && (i < 0 || found[i] > wanted[i])
}

/**
 * One event's hook. A hook that fails anyway (say node was uninstalled) must not stop Claude Code:
 * on Windows without Git Bash a failing PreToolUse hook would block the tool, so it says to continue.
 */
export function hookEntry (claudeVersion: string): { hooks: Record<string, unknown>[] } {
    const hook: Record<string, unknown> = { type: 'command', command: COMMAND, timeout: 5 }
    if (versionAtLeast(claudeVersion, ON_FAILURE_SINCE)) {
        hook.onFailure = 'continue'
    }
    return { hooks: [hook] }
}

/**
 * Runs a command through a shell (npm installs claude as a .cmd on Windows) from the home folder,
 * never Tabby's own working directory, and with cmd.exe told not to look for programs there first.
 * Resolves with its output, or '' when it failed.
 */
function run (command: string): Promise<string> {
    const env = { ...process.env, NoDefaultCurrentDirectoryInExePath: '1' }
    return new Promise(resolve => exec(command, { cwd: os.homedir(), env, timeout: 5000, windowsHide: true }, (error, stdout) => resolve(error ? '' : stdout)))
}

/**
 * Whether node runs where Claude Code runs: on Tabby's PATH, or (macOS and Linux) on a login shell's,
 * where nvm, fnm or Homebrew put it when Tabby itself was started from the Dock or a launcher.
 */
async function nodeAvailable (): Promise<boolean> {
    if ((await run('node --version')).trim()) {
        return true
    }
    const shell = process.env.SHELL
    if (process.platform === 'win32' || !shell || !path.isAbsolute(shell)) {
        return false
    }
    const found = await new Promise<string>(resolve => execFile(shell, ['-lc', 'node --version'], { cwd: os.homedir(), timeout: 5000 }, (error, stdout) => resolve(error ? '' : stdout)))
    return !!found.trim()
}

function withoutOurs (hooks: Record<string, any[]>): Record<string, any[]> {
    return Object.fromEntries(Object.entries(hooks)
        .map(([event, entries]) => [event, entries.filter(e => !ours(e))] as const)
        .filter(([, entries]) => entries.length))
}

export async function installClaudeHooks (): Promise<void> {
    // Without node every hook would fail at every event, so nothing is installed
    if (!(await nodeAvailable())) {
        throw new Error('Node.js was not found on PATH, and the hooks run node. Install Node.js, restart Tabby, then try again.')
    }
    const version = await run('claude --version')
    const { raw, settings } = read()
    settings.hooks = withoutOurs(settings.hooks ?? {})
    for (const event of [...EVENTS, ...Object.keys(NEWER_EVENTS).filter(e => versionAtLeast(version, NEWER_EVENTS[e]))]) {
        (settings.hooks[event] ??= []).push(hookEntry(version))
    }
    write(raw, settings)
}

export function removeClaudeHooks (): void {
    const { raw, settings } = read()
    settings.hooks = withoutOurs(settings.hooks ?? {})
    write(raw, settings)
}
