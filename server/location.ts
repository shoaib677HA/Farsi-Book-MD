import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import {
    BACKUP_DIR,
    CONFIG_HOME,
    DATA_ROOT,
    DEFAULT_DATA_ROOT,
    DEFAULT_LIBRARY_DIR,
    LOCATION_FILE,
    STORAGE_DIR,
    getLibraryDir,
    isLibraryConfigured,
    setLibraryConfigured,
    setRuntimeLibraryDir
} from './config.js';
import { invalidateAllCachedBooks } from './library-index.js';
import { resetSearchIndex } from './search-index.js';

const execFileAsync = promisify(execFile);

export interface DataLocationInfo {
    root: string;
    defaultRoot: string;
    libraryDir: string;
    defaultLibraryDir: string;
    storageDir: string;
    backupDir: string;
    configFile: string;
    configured: boolean;
}

export interface LibraryInspectInfo {
    path: string;
    exists: boolean;
    booksCount: number;
    foldersCount: number;
}

export interface BrowseFolderResult {
    supported: boolean;
    cancelled: boolean;
    path: string | null;
    reason?: string;
    inspect?: LibraryInspectInfo;
}

export interface DirListingItem {
    name: string;
    path: string;
}

export interface DirListingPayload {
    path: string;
    parent: string | null;
    isRoot: boolean;
    roots: DirListingItem[];
    dirs: DirListingItem[];
    booksCount: number;
    foldersCount: number;
}

export interface RelocateResult {
    root: string;
    moved: string[];
    untouched: boolean;
    requiresRestart: true;
}

export interface SwitchLibraryResult {
    success: true;
    libraryDir: string;
    configured: true;
    booksCount: number;
    foldersCount: number;
    moved: boolean;
    requiresRestart: false;
}

export function currentDataLocation(): DataLocationInfo {
    return {
        root: DATA_ROOT,
        defaultRoot: DEFAULT_DATA_ROOT,
        libraryDir: getLibraryDir(),
        defaultLibraryDir: DEFAULT_LIBRARY_DIR,
        storageDir: STORAGE_DIR,
        backupDir: BACKUP_DIR,
        configFile: LOCATION_FILE,
        configured: isLibraryConfigured()
    };
}

function isInside(parent: string, child: string): boolean {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function cleanInputPath(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim().replace(/^"(.*)"$/, '$1').trim();
    if (!trimmed || trimmed.length > 400 || !path.isAbsolute(trimmed)) return null;
    return path.resolve(trimmed);
}

/** Accepts an absolute folder path and rejects the current data folders. */
export function validateTargetRoot(raw: unknown): string | null {
    const resolved = cleanInputPath(raw);
    if (!resolved) return null;
    const libraryDir = getLibraryDir();
    if (resolved === path.parse(resolved).root) return null;
    if (resolved === DATA_ROOT || resolved === libraryDir) return null;
    if (isInside(libraryDir, resolved)) return null;
    if (isInside(STORAGE_DIR, resolved) || isInside(BACKUP_DIR, resolved)) return null;
    return resolved;
}

/** Accepts an absolute folder path for the active Markdown library folder. */
export function validateTargetLibraryDir(raw: unknown): string | null {
    const resolved = cleanInputPath(raw);
    if (!resolved) return null;
    if (resolved === path.parse(resolved).root) return null;
    if (isInside(STORAGE_DIR, resolved) || isInside(BACKUP_DIR, resolved)) return null;
    return resolved;
}

async function statOrNull(target: string): Promise<fs.Stats | null> {
    try {
        return await fs.promises.stat(target);
    } catch {
        return null;
    }
}

export async function inspectLibraryDirectory(dirPath: string): Promise<LibraryInspectInfo> {
    const resolved = path.resolve(dirPath);
    const stat = await statOrNull(resolved);
    if (!stat || !stat.isDirectory()) {
        return { path: resolved, exists: false, booksCount: 0, foldersCount: 0 };
    }

    let booksCount = 0;
    let foldersCount = 0;
    let visited = 0;
    const MAX_VISITED = 4000;
    const MAX_DEPTH = 8;

    const walk = async (dir: string, depth: number): Promise<void> => {
        if (depth > MAX_DEPTH || visited >= MAX_VISITED) return;
        let entries: fs.Dirent[];
        try {
            entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            if (visited >= MAX_VISITED) break;
            visited += 1;
            if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                foldersCount += 1;
                await walk(full, depth + 1);
            } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
                booksCount += 1;
            }
        }
    };

    await walk(resolved, 0);
    return { path: resolved, exists: true, booksCount, foldersCount };
}

async function resolvePickerStartDir(rawInitial?: unknown): Promise<string> {
    const candidates: string[] = [];
    if (typeof rawInitial === 'string' && path.isAbsolute(rawInitial.trim())) {
        candidates.push(path.resolve(rawInitial.trim()));
    }
    candidates.push(getLibraryDir(), DEFAULT_LIBRARY_DIR, os.homedir(), CONFIG_HOME);
    for (const candidate of candidates) {
        if (!candidate) continue;
        const st = await statOrNull(candidate);
        if (st && st.isDirectory()) return candidate;
    }
    return path.parse(process.cwd()).root;
}

async function resolveDynamicElectron(): Promise<{
    dialog?: {
        showOpenDialog: (
            winOrOpts: unknown,
            maybeOpts?: unknown
        ) => Promise<{ canceled: boolean; filePaths: string[] }>;
    };
    BrowserWindow?: {
        getFocusedWindow: () => unknown;
        getAllWindows: () => unknown[];
    };
    shell?: {
        openPath: (target: string) => Promise<string>;
    };
} | null> {
    if (!process.versions.electron) return null;
    try {
        // Indirect dynamic import keeps esbuild/Node builds clean outside Electron.
        const dynamicImport = new Function('m', 'return import(m)') as (m: string) => Promise<unknown>;
        const mod = (await dynamicImport('electron')) as Record<string, unknown>;
        return mod as {
            dialog?: {
                showOpenDialog: (
                    winOrOpts: unknown,
                    maybeOpts?: unknown
                ) => Promise<{ canceled: boolean; filePaths: string[] }>;
            };
            BrowserWindow?: {
                getFocusedWindow: () => unknown;
                getAllWindows: () => unknown[];
            };
            shell?: {
                openPath: (target: string) => Promise<string>;
            };
        };
    } catch {
        return null;
    }
}

export async function pickOsFolder(rawInitial?: unknown, rawTitle?: unknown): Promise<BrowseFolderResult> {
    const startDir = await resolvePickerStartDir(rawInitial);
    const title =
        typeof rawTitle === 'string' && rawTitle.trim()
            ? rawTitle.trim().slice(0, 120)
            : 'انتخاب پوشهٔ کتابخانه';

    // 1. Electron native dialog
    const electronMod = await resolveDynamicElectron();
    if (electronMod?.dialog) {
        const opts = {
            title,
            defaultPath: startDir,
            properties: ['openDirectory', 'createDirectory']
        };
        const win =
            electronMod.BrowserWindow?.getFocusedWindow?.() ||
            electronMod.BrowserWindow?.getAllWindows?.()?.[0];
        const result = win
            ? await electronMod.dialog.showOpenDialog(win, opts)
            : await electronMod.dialog.showOpenDialog(opts);
        if (result.canceled || !result.filePaths?.length) {
            return { supported: true, cancelled: true, path: null };
        }
        const chosen = path.resolve(result.filePaths[0]);
        return {
            supported: true,
            cancelled: false,
            path: chosen,
            inspect: await inspectLibraryDirectory(chosen)
        };
    }

    // 2. Windows PowerShell FolderBrowserDialog (no user-string interpolation)
    if (process.platform === 'win32') {
        const psScript = [
            '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
            'Add-Type -AssemblyName System.Windows.Forms',
            '$owner = New-Object System.Windows.Forms.Form',
            '$owner.TopMost = $true',
            '$owner.ShowInTaskbar = $false',
            '$owner.StartPosition = "Manual"',
            '$owner.Location = New-Object System.Drawing.Point(-32000, -32000)',
            '$owner.Size = New-Object System.Drawing.Size(1, 1)',
            '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
            '$dlg.Description = $env:PICKER_TITLE',
            '$dlg.UseDescriptionForTitle = $true',
            '$dlg.ShowNewFolderButton = $true',
            'if ($env:PICKER_INIT_DIR -and (Test-Path -LiteralPath $env:PICKER_INIT_DIR)) { $dlg.SelectedPath = $env:PICKER_INIT_DIR }',
            '$res = $dlg.ShowDialog($owner)',
            '$owner.Dispose()',
            'if ($res -eq [System.Windows.Forms.DialogResult]::OK -and $dlg.SelectedPath) { [Console]::Out.Write($dlg.SelectedPath) }'
        ].join('; ');
        try {
            const { stdout } = await execFileAsync(
                'powershell.exe',
                ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
                {
                    env: { ...process.env, PICKER_TITLE: title, PICKER_INIT_DIR: startDir },
                    timeout: 180_000,
                    windowsHide: false
                }
            );
            const chosen = stdout.trim();
            if (!chosen) return { supported: true, cancelled: true, path: null };
            const resolved = path.resolve(chosen);
            return {
                supported: true,
                cancelled: false,
                path: resolved,
                inspect: await inspectLibraryDirectory(resolved)
            };
        } catch {
            return { supported: false, cancelled: false, path: null, reason: 'no-gui' };
        }
    }

    // 3. macOS AppleScript choose folder
    if (process.platform === 'darwin') {
        try {
            const { stdout } = await execFileAsync(
                'osascript',
                [
                    '-e',
                    'on run argv',
                    '-e',
                    'set chosen to choose folder with prompt (item 1 of argv) default location (POSIX file (item 2 of argv))',
                    '-e',
                    'return POSIX path of chosen',
                    '-e',
                    'end run',
                    title,
                    startDir
                ],
                { timeout: 180_000 }
            );
            const chosen = stdout.trim();
            if (!chosen) return { supported: true, cancelled: true, path: null };
            const resolved = path.resolve(chosen);
            return {
                supported: true,
                cancelled: false,
                path: resolved,
                inspect: await inspectLibraryDirectory(resolved)
            };
        } catch (error) {
            const stderr = String((error as { stderr?: string }).stderr || '');
            if (stderr.includes('-128')) {
                return { supported: true, cancelled: true, path: null };
            }
            return { supported: false, cancelled: false, path: null, reason: 'no-gui' };
        }
    }

    // 4. Linux desktop GUI (requires active X11/Wayland session)
    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
        return { supported: false, cancelled: false, path: null, reason: 'no-gui' };
    }

    try {
        const { stdout } = await execFileAsync(
            'zenity',
            ['--file-selection', '--directory', `--title=${title}`, `--filename=${startDir}/`],
            { timeout: 180_000 }
        );
        const chosen = stdout.trim();
        if (!chosen) return { supported: true, cancelled: true, path: null };
        const resolved = path.resolve(chosen);
        return {
            supported: true,
            cancelled: false,
            path: resolved,
            inspect: await inspectLibraryDirectory(resolved)
        };
    } catch (error) {
        const err = error as { code?: unknown; status?: unknown };
        if (Number(err.code ?? err.status) === 1) {
            return { supported: true, cancelled: true, path: null };
        }
    }

    try {
        const { stdout } = await execFileAsync('kdialog', ['--getexistingdirectory', startDir], {
            timeout: 180_000
        });
        const chosen = stdout.trim();
        if (!chosen) return { supported: true, cancelled: true, path: null };
        const resolved = path.resolve(chosen);
        return {
            supported: true,
            cancelled: false,
            path: resolved,
            inspect: await inspectLibraryDirectory(resolved)
        };
    } catch (error) {
        const err = error as { code?: unknown; status?: unknown };
        if (Number(err.code ?? err.status) === 1) {
            return { supported: true, cancelled: true, path: null };
        }
        return { supported: false, cancelled: false, path: null, reason: 'no-gui' };
    }
}

export async function openInOsFileManager(
    rawPath?: unknown
): Promise<{ supported: boolean; opened: boolean; path: string; reason?: string }> {
    const candidate =
        typeof rawPath === 'string' && path.isAbsolute(rawPath.trim())
            ? path.resolve(rawPath.trim())
            : getLibraryDir();
    await fs.promises.mkdir(candidate, { recursive: true }).catch(() => {});
    const st = await statOrNull(candidate);
    const target = st && st.isDirectory() ? candidate : getLibraryDir();

    const electronMod = await resolveDynamicElectron();
    if (electronMod?.shell) {
        const err = await electronMod.shell.openPath(target);
        return { supported: true, opened: !err, path: target, ...(err ? { reason: err } : {}) };
    }

    if (process.platform === 'win32') {
        const child = spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' });
        child.unref();
        return { supported: true, opened: true, path: target };
    }

    if (process.platform === 'darwin') {
        const child = spawn('open', [target], { detached: true, stdio: 'ignore' });
        child.unref();
        return { supported: true, opened: true, path: target };
    }

    if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
        return { supported: false, opened: false, path: target, reason: 'no-gui' };
    }

    const child = spawn('xdg-open', [target], { detached: true, stdio: 'ignore' });
    child.unref();
    return { supported: true, opened: true, path: target };
}

async function getBrowseRoots(): Promise<DirListingItem[]> {
    const items: DirListingItem[] = [];
    const seen = new Set<string>();
    const add = async (name: string, target: string) => {
        const resolved = path.resolve(target);
        if (seen.has(resolved)) return;
        const st = await statOrNull(resolved);
        if (!st || !st.isDirectory()) return;
        seen.add(resolved);
        items.push({ name, path: resolved });
    };

    await add('کتابخانهٔ فعلی', getLibraryDir());
    await add('پوشهٔ پیش‌فرض', DEFAULT_LIBRARY_DIR);
    if (os.homedir()) await add('پوشهٔ کاربر', os.homedir());

    if (process.platform === 'win32') {
        for (let code = 67; code <= 90; code += 1) {
            const letter = String.fromCharCode(code);
            await add(`درایو ${letter}:`, `${letter}:\\`);
        }
    } else {
        await add('ریشه (/)', '/');
    }

    return items;
}

export async function listBrowseDirectories(rawPath?: unknown): Promise<DirListingPayload> {
    const roots = await getBrowseRoots();
    let target = await resolvePickerStartDir(rawPath);
    let stat = await statOrNull(target);
    if (!stat || !stat.isDirectory()) {
        target = roots[0]?.path || os.homedir() || '/';
        stat = await statOrNull(target);
    }

    const dirs: DirListingItem[] = [];
    if (stat && stat.isDirectory()) {
        try {
            const entries = await fs.promises.readdir(target, { withFileTypes: true });
            for (const entry of entries) {
                if (entry.name.startsWith('.')) continue;
                const full = path.join(target, entry.name);
                if (entry.isDirectory()) {
                    dirs.push({ name: entry.name, path: full });
                } else if (entry.isSymbolicLink()) {
                    const st = await statOrNull(full);
                    if (st && st.isDirectory()) dirs.push({ name: entry.name, path: full });
                }
            }
            dirs.sort((a, b) => a.name.localeCompare(b.name, 'fa'));
        } catch {
            /* directory unreadable; return empty list */
        }
    }

    const rootPath = path.parse(target).root;
    const isRoot = path.resolve(target) === path.resolve(rootPath);
    const parent = isRoot ? null : path.dirname(target);
    const inspect = await inspectLibraryDirectory(target);

    return {
        path: target,
        parent,
        isRoot,
        roots,
        dirs,
        booksCount: inspect.booksCount,
        foldersCount: inspect.foldersCount
    };
}

export async function createBrowseDirectory(parentRaw: unknown, nameRaw: unknown): Promise<{ path: string; name: string }> {
    const parent = cleanInputPath(parentRaw);
    if (!parent) throw new Error('مسیر پوشهٔ والد معتبر نیست.');
    const parentStat = await statOrNull(parent);
    if (!parentStat || !parentStat.isDirectory()) throw new Error('پوشهٔ والد وجود ندارد.');

    const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
    if (
        !name ||
        name.length > 120 ||
        name === '.' ||
        name === '..' ||
        name.startsWith('.') ||
        /[\\/:*?"<>|\u0000-\u001f]/.test(name)
    ) {
        throw new Error('نام پوشه معتبر نیست.');
    }

    const target = path.join(parent, name);
    if (isInside(STORAGE_DIR, target) || isInside(BACKUP_DIR, target)) {
        throw new Error('ساخت پوشه در این مسیر مجاز نیست.');
    }

    await fs.promises.mkdir(target, { recursive: false });
    return { path: target, name };
}

async function copyDirectoryTree(source: string, destination: string): Promise<void> {
    await fs.promises.mkdir(destination, { recursive: true });
    const entries = await fs.promises.readdir(source, { withFileTypes: true });
    for (const entry of entries) {
        const from = path.join(source, entry.name);
        const to = path.join(destination, entry.name);
        if (entry.isDirectory()) await copyDirectoryTree(from, to);
        else if (entry.isFile()) await fs.promises.copyFile(from, to);
    }
}

async function assertMovable(from: string, to: string): Promise<void> {
    if (path.resolve(from) === path.resolve(to)) return;
    const source = await statOrNull(from);
    if (!source) return;
    if (!source.isDirectory()) throw new Error(`مسیر فعلی یک پوشه نیست: ${from}`);
    const target = await statOrNull(to);
    if (!target) return;
    if (!target.isDirectory()) throw new Error(`در مقصد فایلی هم‌نام وجود دارد: ${to}`);
    const entries = await fs.promises.readdir(to);
    if (entries.length) {
        throw new Error(
            `پوشهٔ مقصد از قبل پر است: ${to} — پوشهٔ خالی یا تازه انتخاب کنید تا داده‌ها روی هم نیفتند.`
        );
    }
}

async function moveDirectory(from: string, to: string): Promise<void> {
    if (path.resolve(from) === path.resolve(to)) return;
    const source = await statOrNull(from);
    if (!source || !source.isDirectory()) return;

    await fs.promises.mkdir(path.dirname(to), { recursive: true });
    const target = await statOrNull(to);
    if (target) await fs.promises.rm(to, { recursive: true, force: true });

    try {
        await fs.promises.rename(from, to);
        return;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    }

    // Different drive: copy everything first, then drop the old folder.
    await copyDirectoryTree(from, to);
    await fs.promises.rm(from, { recursive: true, force: true });
}

async function readPointerRaw(): Promise<{ root?: string; libraryDir?: string; configured?: boolean }> {
    try {
        const parsed = JSON.parse(await fs.promises.readFile(LOCATION_FILE, 'utf8'));
        if (parsed && typeof parsed === 'object') return parsed as { root?: string; libraryDir?: string; configured?: boolean };
    } catch {
        // ignore missing or malformed file
    }
    return {};
}

async function writeLocationPointer(patch: {
    root?: string | null;
    libraryDir?: string | null;
    configured?: boolean;
}): Promise<void> {
    await fs.promises.mkdir(CONFIG_HOME, { recursive: true });
    const prev = await readPointerRaw();
    const next: Record<string, unknown> = {
        ...prev,
        updatedAt: new Date().toISOString()
    };
    if ('root' in patch) {
        if (patch.root) next.root = patch.root;
        else delete next.root;
    }
    if ('libraryDir' in patch) {
        if (patch.libraryDir) next.libraryDir = patch.libraryDir;
        else delete next.libraryDir;
    }
    if (typeof patch.configured === 'boolean') {
        next.configured = patch.configured;
    }
    const temp = `${LOCATION_FILE}.${process.pid}.tmp`;
    await fs.promises.writeFile(temp, JSON.stringify(next, null, 2) + '\n', 'utf8');
    await fs.promises.rename(temp, LOCATION_FILE);
}

export async function relocateDataRoot(root: string, move: boolean): Promise<RelocateResult> {
    const libraryDir = getLibraryDir();
    const pairs: [string, string][] = [
        [libraryDir, path.join(root, 'data')],
        [STORAGE_DIR, path.join(root, 'storage')],
        [BACKUP_DIR, path.join(root, 'backups')]
    ];

    await fs.promises.mkdir(root, { recursive: true });

    if (move) {
        // Check every destination first so a conflict cannot leave data half moved.
        for (const [from, to] of pairs) await assertMovable(from, to);
        for (const [from, to] of pairs) await moveDirectory(from, to);
    }

    await fs.promises.mkdir(path.join(root, 'data'), { recursive: true });
    await writeLocationPointer({
        root,
        libraryDir: path.join(root, 'data'),
        configured: true
    });

    return {
        root,
        moved: move ? pairs.map(([, to]) => to) : [],
        untouched: !move,
        requiresRestart: true
    };
}

export async function switchLibraryFolder(
    targetDir: string,
    move = false
): Promise<SwitchLibraryResult> {
    const resolved = validateTargetLibraryDir(targetDir);
    if (!resolved) {
        throw new Error('مسیر انتخاب‌شده برای پوشهٔ کتابخانه معتبر نیست.');
    }

    const currentDir = path.resolve(getLibraryDir());
    let didMove = false;

    if (move && resolved !== currentDir) {
        if (isInside(currentDir, resolved) || isInside(resolved, currentDir)) {
            throw new Error('برای انتقال کتاب‌ها، پوشهٔ مقصد نباید داخل پوشهٔ فعلی باشد.');
        }
        await assertMovable(currentDir, resolved);
        await moveDirectory(currentDir, resolved);
        didMove = true;
    }

    await fs.promises.mkdir(resolved, { recursive: true });
    await writeLocationPointer({ libraryDir: resolved, configured: true });
    setRuntimeLibraryDir(resolved);
    invalidateAllCachedBooks();
    resetSearchIndex();

    const inspect = await inspectLibraryDirectory(resolved);
    return {
        success: true,
        libraryDir: resolved,
        configured: true,
        booksCount: inspect.booksCount,
        foldersCount: inspect.foldersCount,
        moved: didMove,
        requiresRestart: false
    };
}

export async function confirmDefaultLibrary(): Promise<{
    success: true;
    libraryDir: string;
    configured: true;
    booksCount: number;
    foldersCount: number;
}> {
    const libraryDir = getLibraryDir();
    await fs.promises.mkdir(libraryDir, { recursive: true });
    await writeLocationPointer({ libraryDir, configured: true });
    setLibraryConfigured(true);
    const inspect = await inspectLibraryDirectory(libraryDir);
    return {
        success: true,
        libraryDir,
        configured: true,
        booksCount: inspect.booksCount,
        foldersCount: inspect.foldersCount
    };
}
