import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const bundledAtRoot =
    fs.existsSync(path.join(moduleDir, 'server.mjs')) ||
    fs.existsSync(path.join(moduleDir, 'package.json'));

export const APP_ROOT = bundledAtRoot ? moduleDir : path.resolve(moduleDir, '..');
export const DIST_DIR = path.join(APP_ROOT, 'dist');

const defaultStorageDir = process.env.APP_STORAGE_DIR
    ? path.resolve(process.env.APP_STORAGE_DIR)
    : path.join(APP_ROOT, 'storage');
const defaultBackupDir = process.env.APP_BACKUP_DIR
    ? path.resolve(process.env.APP_BACKUP_DIR)
    : path.join(APP_ROOT, 'backups');
const localLibrary = path.join(APP_ROOT, 'data');
const siblingLibrary = path.resolve(APP_ROOT, '..', 'data');
export const DEFAULT_LIBRARY_DIR = process.env.LIBRARY_DIR
    ? path.resolve(process.env.LIBRARY_DIR)
    : fs.existsSync(localLibrary)
        ? localLibrary
        : fs.existsSync(siblingLibrary)
            ? siblingLibrary
            : localLibrary;

/**
 * Home of the data-location pointer. It always lives next to the current
 * storage folder (the app folder, or Electron's userData) so it stays put
 * even when the data folders themselves are moved elsewhere.
 */
export const CONFIG_HOME = path.dirname(defaultStorageDir);
export const LOCATION_FILE = path.join(CONFIG_HOME, 'data-location.json');

interface LocationPointer {
    root: string | null;
    libraryDir: string | null;
    configured: boolean;
}

function readSavedLocation(): LocationPointer {
    try {
        const parsed = JSON.parse(fs.readFileSync(LOCATION_FILE, 'utf8')) as {
            root?: unknown;
            libraryDir?: unknown;
            configured?: unknown;
        };
        if (!parsed || typeof parsed !== 'object') {
            return { root: null, libraryDir: null, configured: false };
        }
        let root: string | null = null;
        if (typeof parsed.root === 'string' && path.isAbsolute(parsed.root)) {
            const resolved = path.resolve(parsed.root);
            if (fs.existsSync(resolved)) root = resolved;
        }
        let libraryDir: string | null = null;
        if (typeof parsed.libraryDir === 'string' && path.isAbsolute(parsed.libraryDir)) {
            const resolved = path.resolve(parsed.libraryDir);
            if (fs.existsSync(resolved)) libraryDir = resolved;
        }
        const configured = parsed.configured === true || Boolean(root) || Boolean(libraryDir);
        return { root, libraryDir, configured };
    } catch {
        return { root: null, libraryDir: null, configured: false };
    }
}

const savedLocation = readSavedLocation();

/** Folder that currently holds `data`, `storage` and `backups`. */
export const DATA_ROOT = savedLocation.root ?? CONFIG_HOME;
/** Folder the app uses when no custom data folder was chosen. */
export const DEFAULT_DATA_ROOT = CONFIG_HOME;

let currentLibraryDir =
    savedLocation.libraryDir ??
    (savedLocation.root ? path.join(savedLocation.root, 'data') : DEFAULT_LIBRARY_DIR);
let currentConfigured = savedLocation.configured;

export let LIBRARY_DIR = currentLibraryDir;
export const STORAGE_DIR = savedLocation.root ? path.join(savedLocation.root, 'storage') : defaultStorageDir;
export const BACKUP_DIR = savedLocation.root ? path.join(savedLocation.root, 'backups') : defaultBackupDir;
export const DEFAULT_AUDIO_DIR = process.env.AUDIO_DIR
    ? path.resolve(process.env.AUDIO_DIR)
    : path.join(DATA_ROOT, 'audiobooks');
let currentAudioDir = DEFAULT_AUDIO_DIR;
export const AUDIO_COVERS_DIR = path.join(STORAGE_DIR, 'audio-covers');
export const AUDIO_INDEX_FILE = path.join(STORAGE_DIR, 'audiobooks.json');
export const SETTINGS_FILE = path.join(STORAGE_DIR, 'settings.json');
export const BACKUP_INDEX_FILE = path.join(BACKUP_DIR, 'index.json');

export function getLibraryDir(): string {
    return currentLibraryDir;
}

export function getAudioDir(): string {
    return currentAudioDir;
}

export function setRuntimeAudioDir(nextDir: string): string {
    const resolved = path.resolve(nextDir);
    currentAudioDir = resolved;
    return resolved;
}

export function setRuntimeLibraryDir(nextDir: string): string {
    const resolved = path.resolve(nextDir);
    currentLibraryDir = resolved;
    LIBRARY_DIR = resolved;
    currentConfigured = true;
    return resolved;
}

export function isLibraryConfigured(): boolean {
    return currentConfigured;
}

export function setLibraryConfigured(configured: boolean): void {
    currentConfigured = configured;
}

export const PORT = Number(process.env.PORT) || 3000;
export const MAX_BACKUPS = 50;
export const CRITICAL_FIELDS = ['نام کتاب', 'نویسنده'] as const;
export const PANEL_IDS = ['filter', 'search', 'settings', 'report', 'batch', 'backups', 'assistant'] as const;
export type PanelId = (typeof PANEL_IDS)[number];
