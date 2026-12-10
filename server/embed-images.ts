import fs from 'node:fs';
import path from 'node:path';
import { mapLimit } from './concurrency.js';
import { frontmatterEndOffset, listMarkdownFiles, resolveBookPath } from './library.js';
import { invalidateCachedBook } from './library-index.js';

const FETCH_TIMEOUT_MS = 15_000;
const FETCH_CONCURRENCY = 4;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_BOOK_EMBED_BYTES = 45 * 1024 * 1024;
const MAX_PROBE_PLAIN_LINKS = 30;

const BROWSER_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const NON_IMAGE_EXTENSIONS = new Set([
    '.html',
    '.htm',
    '.xhtml',
    '.php',
    '.asp',
    '.aspx',
    '.jsp',
    '.pdf',
    '.doc',
    '.docx',
    '.xls',
    '.xlsx',
    '.ppt',
    '.pptx',
    '.zip',
    '.rar',
    '.7z',
    '.tar',
    '.gz',
    '.mp3',
    '.wav',
    '.ogg',
    '.mp4',
    '.webm',
    '.mkv',
    '.avi',
    '.epub',
    '.mobi',
    '.txt',
    '.md',
    '.json',
    '.xml',
    '.csv'
]);

const IMAGE_EXTENSIONS = new Set([
    '.png',
    '.jpg',
    '.jpeg',
    '.gif',
    '.webp',
    '.svg',
    '.avif',
    '.bmp',
    '.ico',
    '.jfif'
]);

const ALLOWED_IMAGE_MIMES = new Set([
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/gif',
    'image/webp',
    'image/svg+xml',
    'image/avif',
    'image/bmp',
    'image/x-icon',
    'image/vnd.microsoft.icon'
]);

export interface EmbedImagesResult {
    content: string;
    changed: boolean;
    embeddedCount: number;
    failedCount: number;
    skippedCount: number;
    failedUrls: string[];
}

export interface EmbedLibraryResult {
    totalBooks: number;
    updatedBooks: number;
    embeddedImages: number;
    failedImages: number;
    updatedFiles: string[];
}

interface ImageCandidate {
    kind: 'md-image' | 'md-link' | 'html-img' | 'ref-def';
    start: number;
    end: number;
    url: string;
    alt: string;
    title: string;
    standalone: boolean;
    srcStart?: number;
    srcEnd?: number;
}

type FetchImageResult =
    | { status: 'ok'; mime: string; base64: string; bytes: number }
    | { status: 'not-image' }
    | { status: 'error' };

function isHttpUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

function urlExtension(rawUrl: string): string {
    try {
        const pathname = new URL(rawUrl).pathname;
        return path.posix.extname(pathname).toLowerCase();
    } catch {
        return '';
    }
}

function isLikelyImageLink(rawUrl: string): boolean {
    const ext = urlExtension(rawUrl);
    if (IMAGE_EXTENSIONS.has(ext)) return true;
    if (NON_IMAGE_EXTENSIONS.has(ext)) return false;

    try {
        const parsed = new URL(rawUrl);
        const host = parsed.hostname.toLowerCase();
        const full = `${host}${parsed.pathname}${parsed.search}`.toLowerCase();
        if (
            host === 'images.openai.com' ||
            host.includes('oaidalleapi') ||
            host === 'i.imgur.com' ||
            host === 'pbs.twimg.com' ||
            host === 'i.redd.it' ||
            host === 'images.unsplash.com' ||
            host === 'upload.wikimedia.org' ||
            host.includes('googleusercontent.com')
        ) {
            return true;
        }
        if (/purpose=inline|\/static-rsc|\/images?\/|\/media\/|(?:format|fm|ext)=(?:png|jpe?g|webp|gif|avif|svg)/i.test(full)) {
            return true;
        }
    } catch {
        return false;
    }
    return false;
}

function normalizeMime(contentType: string): string {
    const base = contentType.split(';')[0].trim().toLowerCase();
    if (base === 'image/jpg') return 'image/jpeg';
    return base;
}

function detectImageMimeFromBytes(buffer: Buffer, contentType: string, rawUrl: string): string | null {
    if (!buffer.length) return null;

    if (
        buffer.length >= 8 &&
        buffer[0] === 0x89 &&
        buffer[1] === 0x50 &&
        buffer[2] === 0x4e &&
        buffer[3] === 0x47 &&
        buffer[4] === 0x0d &&
        buffer[5] === 0x0a &&
        buffer[6] === 0x1a &&
        buffer[7] === 0x0a
    ) {
        return 'image/png';
    }
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
        return 'image/jpeg';
    }
    if (
        buffer.length >= 6 &&
        buffer.subarray(0, 4).toString('ascii') === 'GIF8' &&
        (buffer[4] === 0x37 || buffer[4] === 0x39) &&
        buffer[5] === 0x61
    ) {
        return 'image/gif';
    }
    if (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'image/webp';
    }
    if (buffer.length >= 2 && buffer[0] === 0x42 && buffer[1] === 0x4d) {
        return 'image/bmp';
    }
    if (
        buffer.length >= 4 &&
        buffer[0] === 0x00 &&
        buffer[1] === 0x00 &&
        (buffer[2] === 0x01 || buffer[2] === 0x02) &&
        buffer[3] === 0x00
    ) {
        return 'image/x-icon';
    }
    if (buffer.length >= 12 && buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
        const brand = buffer.subarray(8, 12).toString('ascii');
        if (brand === 'avif' || brand === 'avis') return 'image/avif';
    }

    const head = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart();
    if (/^(?:<\?xml\b[^>]*>\s*)?(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg\b/i.test(head)) {
        return 'image/svg+xml';
    }

    const normalized = normalizeMime(contentType);
    if (ALLOWED_IMAGE_MIMES.has(normalized) && normalized !== 'image/svg+xml') {
        // Guard against HTML/JSON error pages served with a wrong header
        if (/^(?:<!doctype\s+html|<html\b|\{[\s\S]*"error")/i.test(head)) return null;
        return normalized;
    }

    const ext = urlExtension(rawUrl);
    if (normalized === 'application/octet-stream' && IMAGE_EXTENSIONS.has(ext)) {
        if (ext === '.png') return 'image/png';
        if (ext === '.jpg' || ext === '.jpeg' || ext === '.jfif') return 'image/jpeg';
        if (ext === '.gif') return 'image/gif';
        if (ext === '.webp') return 'image/webp';
        if (ext === '.avif') return 'image/avif';
        if (ext === '.bmp') return 'image/bmp';
        if (ext === '.ico') return 'image/x-icon';
    }

    return null;
}

async function fetchImageAsBase64(url: string): Promise<FetchImageResult> {
    if (!isHttpUrl(url)) return { status: 'error' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    try {
        const response = await fetch(url, {
            method: 'GET',
            redirect: 'follow',
            signal: controller.signal,
            headers: {
                'User-Agent': BROWSER_USER_AGENT,
                Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
            }
        });

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            return { status: 'error' };
        }

        const contentType = response.headers.get('content-type') || '';
        const normalized = normalizeMime(contentType);
        if (
            normalized &&
            !normalized.startsWith('image/') &&
            normalized !== 'application/octet-stream' &&
            normalized !== 'binary/octet-stream'
        ) {
            await response.body?.cancel().catch(() => {});
            return { status: 'not-image' };
        }

        const declaredLen = Number(response.headers.get('content-length') || 0);
        if (Number.isFinite(declaredLen) && declaredLen > MAX_IMAGE_BYTES) {
            await response.body?.cancel().catch(() => {});
            return { status: 'error' };
        }

        if (!response.body) return { status: 'error' };
        const reader = response.body.getReader();
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            totalBytes += value.byteLength;
            if (totalBytes > MAX_IMAGE_BYTES) {
                await reader.cancel().catch(() => {});
                return { status: 'error' };
            }
            chunks.push(Buffer.from(value));
        }

        const buffer = Buffer.concat(chunks, totalBytes);
        const mime = detectImageMimeFromBytes(buffer, contentType, url);
        if (!mime) return { status: 'not-image' };

        return {
            status: 'ok',
            mime,
            base64: buffer.toString('base64'),
            bytes: buffer.length
        };
    } catch {
        return { status: 'error' };
    } finally {
        clearTimeout(timer);
    }
}

function isEscaped(text: string, index: number): boolean {
    let slashes = 0;
    for (let i = index - 1; i >= 0 && text[i] === '\\'; i -= 1) {
        slashes += 1;
    }
    return slashes % 2 === 1;
}

function isStandaloneSpan(text: string, start: number, end: number): boolean {
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const rawLineEnd = text.indexOf('\n', end);
    const lineEnd = rawLineEnd === -1 ? text.length : rawLineEnd;
    const before = text.slice(lineStart, start).trim();
    const after = text.slice(end, lineEnd).trim();
    return before === '' && after === '';
}

function buildCodeRanges(text: string, startOffset: number): Array<[number, number]> {
    const ranges: Array<[number, number]> = [];
    let i = startOffset;

    while (i < text.length) {
        // Fenced code blocks at start of line
        if (i === 0 || text[i - 1] === '\n') {
            const lineMatch = text.slice(i).match(/^ {0,3}(`{3,}|~{3,})([^\n]*)/);
            if (lineMatch) {
                const fenceChar = lineMatch[1][0];
                const fenceLen = lineMatch[1].length;
                if (fenceChar !== '`' || !lineMatch[2].includes('`')) {
                    const blockStart = i;
                    let cursor = i + lineMatch[0].length;
                    let closed = false;
                    while (cursor < text.length) {
                        const nextNl = text.indexOf('\n', cursor);
                        const lineEnd = nextNl === -1 ? text.length : nextNl;
                        const line = text.slice(cursor, lineEnd);
                        const closeMatch = line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/);
                        if (closeMatch && closeMatch[1][0] === fenceChar && closeMatch[1].length >= fenceLen) {
                            ranges.push([blockStart, lineEnd]);
                            i = lineEnd;
                            closed = true;
                            break;
                        }
                        if (nextNl === -1) break;
                        cursor = nextNl + 1;
                    }
                    if (!closed) {
                        ranges.push([blockStart, text.length]);
                        break;
                    }
                    continue;
                }
            }
        }

        // Inline code spans
        if (text[i] === '`' && !isEscaped(text, i)) {
            let ticks = 0;
            while (i + ticks < text.length && text[i + ticks] === '`') ticks += 1;
            let searchFrom = i + ticks;
            let foundClose = -1;
            while (searchFrom < text.length) {
                const nextTick = text.indexOf('`', searchFrom);
                if (nextTick < 0) break;
                let closeTicks = 0;
                while (nextTick + closeTicks < text.length && text[nextTick + closeTicks] === '`') {
                    closeTicks += 1;
                }
                if (closeTicks === ticks) {
                    foundClose = nextTick + closeTicks;
                    break;
                }
                searchFrom = nextTick + closeTicks;
            }
            if (foundClose !== -1) {
                ranges.push([i, foundClose]);
                i = foundClose;
                continue;
            }
            i += ticks;
            continue;
        }

        // HTML comments
        if (text.startsWith('<!--', i)) {
            const close = text.indexOf('-->', i + 4);
            if (close !== -1) {
                ranges.push([i, close + 3]);
                i = close + 3;
                continue;
            }
        }

        i += 1;
    }

    return ranges;
}

function parseMarkdownLinkDestination(
    text: string,
    openParenIndex: number
): { url: string; title: string; closeParenIndex: number } | null {
    let i = openParenIndex + 1;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) {
        i += 1;
    }
    if (i >= text.length) return null;

    let url = '';
    if (text[i] === '<') {
        i += 1;
        const urlStart = i;
        while (i < text.length && text[i] !== '>' && text[i] !== '\n') {
            if (text[i] === '\\' && i + 1 < text.length) i += 2;
            else i += 1;
        }
        if (i >= text.length || text[i] !== '>') return null;
        url = text.slice(urlStart, i).trim();
        i += 1;
    } else {
        const urlStart = i;
        let parenDepth = 0;
        while (i < text.length) {
            const ch = text[i];
            if (ch === '\\' && i + 1 < text.length) {
                i += 2;
                continue;
            }
            if (ch === '(') {
                parenDepth += 1;
                i += 1;
                continue;
            }
            if (ch === ')') {
                if (parenDepth === 0) break;
                parenDepth -= 1;
                i += 1;
                continue;
            }
            if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') break;
            i += 1;
        }
        url = text.slice(urlStart, i).trim();
    }

    if (!url) return null;

    while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) {
        i += 1;
    }

    let title = '';
    if (i < text.length && text[i] !== ')') {
        const quote = text[i];
        if (quote === '"' || quote === "'" || quote === '(') {
            const endQuote = quote === '(' ? ')' : quote;
            i += 1;
            const titleStart = i;
            while (i < text.length && text[i] !== endQuote) {
                if (text[i] === '\\' && i + 1 < text.length) i += 2;
                else i += 1;
            }
            if (i >= text.length || text[i] !== endQuote) return null;
            title = text.slice(titleStart, i);
            i += 1;
            while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) {
                i += 1;
            }
        } else {
            return null;
        }
    }

    if (i >= text.length || text[i] !== ')') return null;
    return { url, title, closeParenIndex: i };
}

function collectCandidates(text: string, startOffset: number): ImageCandidate[] {
    const codeRanges = buildCodeRanges(text, startOffset);
    let rangeIdx = 0;
    const advanceRange = (pos: number) => {
        while (rangeIdx < codeRanges.length && codeRanges[rangeIdx][1] <= pos) {
            rangeIdx += 1;
        }
        return rangeIdx < codeRanges.length && pos >= codeRanges[rangeIdx][0] && pos < codeRanges[rangeIdx][1]
            ? codeRanges[rangeIdx]
            : null;
    };

    const candidates: ImageCandidate[] = [];
    const referencedImageDefs = new Set<string>();
    const refDefCandidates: Array<{ id: string; candidate: ImageCandidate }> = [];

    // First collect reference-style image usages `![alt][id]`
    let i = startOffset;
    while (i < text.length) {
        const inCode = advanceRange(i);
        if (inCode) {
            i = inCode[1];
            continue;
        }

        // Reference definition at start of line: `[id]: https://...`
        if (i === 0 || text[i - 1] === '\n') {
            const rest = text.slice(i);
            const defMatch = rest.match(/^ {0,3}\[([^\]\n]+)\]:[ \t]+<?(https?:\/\/[^\s>\n]+)>?([ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?[ \t]*(?=\r?\n|$)/i);
            if (defMatch) {
                const fullMatch = defMatch[0];
                const id = defMatch[1].trim().toLowerCase();
                const url = defMatch[2].trim();
                const urlOffset = fullMatch.indexOf(defMatch[2]);
                if (urlOffset >= 0 && isHttpUrl(url)) {
                    refDefCandidates.push({
                        id,
                        candidate: {
                            kind: 'ref-def',
                            start: i + urlOffset,
                            end: i + urlOffset + defMatch[2].length,
                            srcStart: i + urlOffset,
                            srcEnd: i + urlOffset + defMatch[2].length,
                            url,
                            alt: id,
                            title: '',
                            standalone: false
                        }
                    });
                }
                i += fullMatch.length;
                continue;
            }
        }

        // HTML <img ... src="https://...">
        if (text[i] === '<' && /^<img\b/i.test(text.slice(i, i + 6))) {
            const tagEnd = text.indexOf('>', i + 4);
            if (tagEnd !== -1) {
                const tag = text.slice(i, tagEnd + 1);
                const srcMatch = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
                if (srcMatch) {
                    const url = (srcMatch[1] ?? srcMatch[2] ?? '').trim();
                    if (isHttpUrl(url)) {
                        const attrVal = srcMatch[1] ?? srcMatch[2] ?? '';
                        const valOffset = tag.indexOf(attrVal, srcMatch.index);
                        if (valOffset >= 0) {
                            candidates.push({
                                kind: 'html-img',
                                start: i,
                                end: tagEnd + 1,
                                srcStart: i + valOffset,
                                srcEnd: i + valOffset + attrVal.length,
                                url,
                                alt: '',
                                title: '',
                                standalone: isStandaloneSpan(text, i, tagEnd + 1)
                            });
                        }
                    }
                }
                i = tagEnd + 1;
                continue;
            }
        }

        // Markdown `![alt](url)` or `[alt](url)`
        if (text[i] === '[' && !isEscaped(text, i)) {
            const hasBang = i > startOffset && text[i - 1] === '!' && !isEscaped(text, i - 1);
            const fullStart = hasBang ? i - 1 : i;
            let cursor = i + 1;
            let bracketDepth = 1;
            let hitBlankLine = false;

            while (cursor < text.length && bracketDepth > 0) {
                if (text[cursor] === '\\' && cursor + 1 < text.length) {
                    cursor += 2;
                    continue;
                }
                if (text[cursor] === '\n' && /^\s*\n/.test(text.slice(cursor + 1))) {
                    hitBlankLine = true;
                    break;
                }
                if (text[cursor] === '[') bracketDepth += 1;
                else if (text[cursor] === ']') bracketDepth -= 1;
                cursor += 1;
            }

            if (!hitBlankLine && bracketDepth === 0) {
                const closeBracket = cursor - 1;
                const alt = text.slice(i + 1, closeBracket);

                // Check `![alt][ref]`
                if (hasBang && text[cursor] === '[') {
                    const refEnd = text.indexOf(']', cursor + 1);
                    if (refEnd !== -1 && refEnd - cursor <= 120) {
                        const refId = (text.slice(cursor + 1, refEnd).trim() || alt.trim()).toLowerCase();
                        referencedImageDefs.add(refId);
                        i = refEnd + 1;
                        continue;
                    }
                }

                // Check `(url)`
                if (text[cursor] === '(') {
                    const dest = parseMarkdownLinkDestination(text, cursor);
                    if (dest) {
                        const fullEnd = dest.closeParenIndex + 1;
                        const nestedMedia = !hasBang && (alt.includes('![') || /<img\b/i.test(alt));
                        if (!nestedMedia && isHttpUrl(dest.url)) {
                            const ext = urlExtension(dest.url);
                            const skipPlain = !hasBang && NON_IMAGE_EXTENSIONS.has(ext);
                            if (!skipPlain) {
                                candidates.push({
                                    kind: hasBang ? 'md-image' : 'md-link',
                                    start: fullStart,
                                    end: fullEnd,
                                    url: dest.url,
                                    alt,
                                    title: dest.title,
                                    standalone: isStandaloneSpan(text, fullStart, fullEnd)
                                });
                                i = fullEnd;
                                continue;
                            }
                        }
                    }
                }
            }
        }

        i += 1;
    }

    for (const def of refDefCandidates) {
        if (referencedImageDefs.has(def.id)) {
            candidates.push(def.candidate);
        }
    }

    return candidates.sort((a, b) => a.start - b.start);
}

export async function embedImagesInMarkdown(
    markdown: string,
    options: { skipFrontmatter?: boolean } = {}
): Promise<EmbedImagesResult> {
    const source = String(markdown || '');
    if (!source) {
        return { content: source, changed: false, embeddedCount: 0, failedCount: 0, skippedCount: 0, failedUrls: [] };
    }

    const startOffset = options.skipFrontmatter !== false ? frontmatterEndOffset(source) : 0;
    const allCandidates = collectCandidates(source, startOffset);
    if (!allCandidates.length) {
        return { content: source, changed: false, embeddedCount: 0, failedCount: 0, skippedCount: 0, failedUrls: [] };
    }

    const plainLinks = allCandidates.filter((c) => c.kind === 'md-link');
    const probeAllPlain = plainLinks.length <= MAX_PROBE_PLAIN_LINKS;

    const toFetch = allCandidates.filter((candidate) => {
        if (candidate.kind !== 'md-link') return true;
        return candidate.standalone || isLikelyImageLink(candidate.url) || probeAllPlain;
    });

    if (!toFetch.length) {
        return {
            content: source,
            changed: false,
            embeddedCount: 0,
            failedCount: 0,
            skippedCount: allCandidates.length,
            failedUrls: []
        };
    }

    const uniqueUrls = [...new Set(toFetch.map((c) => c.url))];
    const cache = new Map<string, FetchImageResult>();
    await mapLimit(uniqueUrls, FETCH_CONCURRENCY, async (url) => {
        cache.set(url, await fetchImageAsBase64(url));
    });

    let totalEmbeddedBytes = 0;
    let embeddedCount = 0;
    let failedCount = 0;
    let skippedCount = allCandidates.length - toFetch.length;
    const failedUrls: string[] = [];

    const replacements: Array<{ start: number; end: number; text: string }> = [];

    for (const candidate of toFetch) {
        const fetched = cache.get(candidate.url) ?? { status: 'error' as const };
        if (fetched.status !== 'ok') {
            if (
                candidate.kind === 'md-link' &&
                (fetched.status === 'not-image' || (!candidate.standalone && !isLikelyImageLink(candidate.url)))
            ) {
                skippedCount += 1;
            } else {
                failedCount += 1;
                if (!failedUrls.includes(candidate.url)) failedUrls.push(candidate.url);
            }
            continue;
        }
        const image = fetched;

        if (totalEmbeddedBytes + image.bytes > MAX_BOOK_EMBED_BYTES) {
            skippedCount += 1;
            continue;
        }
        totalEmbeddedBytes += image.bytes;

        const dataUri = `data:${image.mime};base64,${image.base64}`;
        if (candidate.kind === 'html-img' || candidate.kind === 'ref-def') {
            if (candidate.srcStart != null && candidate.srcEnd != null) {
                replacements.push({
                    start: candidate.srcStart,
                    end: candidate.srcEnd,
                    text: dataUri
                });
                embeddedCount += 1;
            }
        } else {
            const titlePart = candidate.title ? ` "${candidate.title.replace(/"/g, '\\"')}"` : '';
            replacements.push({
                start: candidate.start,
                end: candidate.end,
                text: `![${candidate.alt}](${dataUri}${titlePart})`
            });
            embeddedCount += 1;
        }
    }

    if (!replacements.length) {
        return {
            content: source,
            changed: false,
            embeddedCount: 0,
            failedCount,
            skippedCount,
            failedUrls
        };
    }

    replacements.sort((a, b) => a.start - b.start);
    let output = '';
    let cursor = 0;
    for (const rep of replacements) {
        if (rep.start < cursor) continue;
        output += source.slice(cursor, rep.start) + rep.text;
        cursor = rep.end;
    }
    output += source.slice(cursor);

    return {
        content: output,
        changed: output !== source,
        embeddedCount,
        failedCount,
        skippedCount,
        failedUrls
    };
}

export async function embedLibraryBookImages(filenames?: string[]): Promise<EmbedLibraryResult> {
    const targets = filenames?.length ? filenames : await listMarkdownFiles();
    let updatedBooks = 0;
    let embeddedImages = 0;
    let failedImages = 0;
    const updatedFiles: string[] = [];

    for (const filename of targets) {
        const filePath = resolveBookPath(filename);
        if (!filePath) continue;
        try {
            const raw = await fs.promises.readFile(filePath, 'utf8');
            const result = await embedImagesInMarkdown(raw, { skipFrontmatter: true });
            failedImages += result.failedCount;
            if (!result.changed) continue;

            const tempPath = path.join(
                path.dirname(filePath),
                `.${path.basename(filePath)}.embed-${Date.now()}-${Math.random().toString(16).slice(2)}.tmp`
            );
            try {
                await fs.promises.writeFile(tempPath, result.content, { encoding: 'utf8', flag: 'wx' });
                await fs.promises.rename(tempPath, filePath);
            } catch (error) {
                await fs.promises.rm(tempPath, { force: true }).catch(() => {});
                throw error;
            }

            invalidateCachedBook(filename);
            updatedBooks += 1;
            embeddedImages += result.embeddedCount;
            updatedFiles.push(filename);
        } catch {
            // Skip unreadable/invalid book files without aborting the batch
        }
    }

    return {
        totalBooks: targets.length,
        updatedBooks,
        embeddedImages,
        failedImages,
        updatedFiles
    };
}
