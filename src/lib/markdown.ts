import { marked } from 'marked';

marked.setOptions({ gfm: true, breaks: false });

function findHighlightStart(source: string): number | undefined {
    let index = 0;
    let codeDelimiter = '';
    while (index < source.length) {
        if (source[index] === '\\') {
            index += 2;
            continue;
        }
        if (source.charCodeAt(index) === 96) {
            let end = index + 1;
            while (end < source.length && source.charCodeAt(end) === 96) end += 1;
            const delimiter = source.slice(index, end);
            if (!codeDelimiter) {
                let closing = source.indexOf(delimiter, end);
                while (
                    closing >= 0 &&
                    (source.charCodeAt(closing - 1) === 96 || source.charCodeAt(closing + delimiter.length) === 96)
                ) {
                    closing = source.indexOf(delimiter, closing + delimiter.length);
                }
                if (closing >= 0) codeDelimiter = delimiter;
            } else if (delimiter === codeDelimiter) {
                codeDelimiter = '';
            }
            index = end;
            continue;
        }
        if (!codeDelimiter && source.charCodeAt(index) === 61 && source.charCodeAt(index + 1) === 61) return index;
        index += 1;
    }
    return undefined;
}

marked.use({
    extensions: [
        {
            name: 'highlight',
            level: 'inline',
            start: findHighlightStart,
            tokenizer(source) {
                const match = source.match(/^==([^=\n]+)==/);
                if (!match) return;
                return { type: 'highlight', raw: match[0], text: match[1] };
            },
            renderer(token) {
                return `<mark class="book-highlight">${escapeHtml(token.text || '')}</mark>`;
            }
        }
    ]
});

export interface BookFootnote {
    id?: string;
    num?: number;
    label?: string;
    text: string;
}

export interface BookPage {
    index: number;
    marker: string;
    html: string;
    footnotes: BookFootnote[];
}

const PAGE_MARKER = /^\s*(?:بخش\s*:\s*[\d\u06F0-\u06F9\u0660-\u0669]+(?:\s*-\s*صفحه\s*:\s*[\d\u06F0-\u06F9\u0660-\u0669]+)?|الجزء\s*:.*|صفحه\s*:.*|\*\*قسمت\s+[\d\u06F0-\u06F9\u0660-\u0669].*(?:صفحه|ص\.)\s*[\d\u06F0-\u06F9\u0660-\u0669]+.*\*\*)$/;
const FOOTNOTE_START = /^(?:¬\s*_+|>\s*پاورقی.*|\*{3,})$/;
const FOOTNOTE_LINE = /^\(?¬?\s*([\d\u06F0-\u06F9]+)\)?\s*(.*)$/;

export function normalizeDigits(value: string): string {
    return String(value).replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0));
}

export function escapeHtml(value: string): string {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function stripFrontmatter(content: string): string {
    const text = String(content || '');
    const match = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
    return match ? text.slice(match[0].length) : text.replace(/^\uFEFF/, '');
}

const NEEDS_SANITIZE = /<(?:script|iframe|object|embed)\b|\bon[a-z]+\s*=|javascript:/i;
const HAS_TABLE = /<table\b/i;

export function renderMarkdown(markdown: string): string {
    const html = marked.parse(markdown, { async: false }) as string;
    return postprocessHtml(html);
}

/**
 * Single-pass sanitization and table-wrapping. Most book pages contain pure
 * text/headings/lists/footnotes, so checking cheaply first skips creating and
 * re-serializing an entire DOM <template> fragment on every page.
 */
function postprocessHtml(html: string): string {
    if (typeof window === 'undefined') return html;
    const needsSanitize = NEEDS_SANITIZE.test(html);
    const hasTable = HAS_TABLE.test(html);
    if (!needsSanitize && !hasTable) return html;

    const template = document.createElement('template');
    template.innerHTML = html;

    if (needsSanitize) {
        template.content.querySelectorAll('script, iframe, object, embed').forEach((node) => node.remove());
        template.content.querySelectorAll('*').forEach((element) => {
            const attrs = element.attributes;
            for (let i = attrs.length - 1; i >= 0; i -= 1) {
                const attr = attrs[i];
                const name = attr.name.toLowerCase();
                if (name.startsWith('on')) {
                    element.removeAttribute(attr.name);
                    continue;
                }
                if ((name === 'href' || name === 'src') && attr.value.trim().toLowerCase().startsWith('javascript:')) {
                    element.removeAttribute(attr.name);
                }
            }
        });
    }

    if (hasTable) {
        template.content.querySelectorAll('table').forEach((table) => {
            if (table.parentElement?.classList.contains('book-table-scroll')) return;
            const wrapper = document.createElement('div');
            wrapper.className = 'book-table-scroll';
            table.replaceWith(wrapper);
            wrapper.appendChild(table);
        });
    }

    return template.innerHTML;
}

function footnoteKey(value: string): string {
    return encodeURIComponent(value).replace(/%/g, '_');
}

function formatFootnoteHtml(text: string): string {
    const escaped = escapeHtml(text);
    return escaped
        .replace(/&lt;span class=&quot;(bi-orig|bi-trans)&quot;&gt;/g, '<span class="$1">')
        .replace(/&lt;\/span&gt;/g, '</span>')
        .replace(/&lt;br\s*\/?&gt;/gi, '<br>');
}

function renderFootnotes(pageIndex: number, footnotes: BookFootnote[]): string {
    if (!footnotes.length) return '';
    const items = footnotes
        .map((footnote) => {
            const noteId = footnote.id == null ? String(footnote.num) : footnoteKey(footnote.id);
            const label = footnote.label == null ? String(footnote.num) : footnote.label;
            return `<li class="book-footnote" id="fn-p${pageIndex}-${noteId}"><span class="book-footnote-num">${escapeHtml(label)}</span><div class="book-footnote-text">${formatFootnoteHtml(footnote.text)}</div><a class="book-footnote-back" href="#ref-p${pageIndex}-${noteId}" title="بازگشت به متن">↩</a></li>`;
        })
        .join('');
    return `<div class="book-footnotes"><div class="book-footnotes-title">پاورقی‌ها</div><ol class="book-footnotes-list">${items}</ol></div>`;
}

export interface RawBookPage {
    index: number;
    marker: string;
    body: string;
    footnotes: BookFootnote[];
    usesStandardFootnotes: boolean;
    wordCount: number;
    estimatedHeight: number;
}

const rawPageHtmlCache = new WeakMap<RawBookPage, string>();

/** Zero-allocation word counter over raw markdown text (much faster than stripping HTML). */
export function countWordsFast(text: string): number {
    let count = 0;
    let inWord = false;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        const isSpace =
            code === 32 ||
            code === 10 ||
            code === 13 ||
            code === 9 ||
            code === 160 ||
            code === 12 ||
            code === 11;
        if (isSpace) {
            inWord = false;
        } else if (!inWord) {
            inWord = true;
            count += 1;
        }
    }
    return count;
}

function estimatePageHeight(body: string, footnoteCount: number): number {
    const lines = Math.max(1, body.split('\n').length);
    const charRows = Math.ceil(body.length / 78);
    return Math.max(320, Math.min(2600, Math.round(140 + Math.max(lines, charRows) * 24 + footnoteCount * 42)));
}

function splitRawSections(raw: string): RawBookPage[] {
    const sections = raw.split(/\n\s*---\s*\n/);
    const pages: RawBookPage[] = [];

    for (let s = 0; s < sections.length; s += 1) {
        const trimmed = sections[s].trim();
        if (!trimmed) continue;

        const lines = trimmed.split('\n');
        let marker = '';
        const contentLines: string[] = [];
        const footnoteLines: string[] = [];
        let inFootnotes = false;

        for (let i = 0; i < lines.length; i += 1) {
            const line = lines[i];
            const lineText = line.trim();
            if (PAGE_MARKER.test(lineText)) {
                marker = lineText;
                continue;
            }
            if (FOOTNOTE_START.test(lineText)) {
                inFootnotes = true;
                continue;
            }
            if (inFootnotes) footnoteLines.push(line);
            else contentLines.push(line);
        }

        const footnotes: BookFootnote[] = [];
        let current: BookFootnote | null = null;
        for (let i = 0; i < footnoteLines.length; i += 1) {
            const text = footnoteLines[i].trim();
            if (!text) continue;
            const match = text.match(FOOTNOTE_LINE);
            if (match) {
                if (current) footnotes.push(current);
                current = {
                    num: Number(normalizeDigits(match[1])) || footnotes.length + 1,
                    text: match[2] || ''
                };
            } else if (current) {
                current.text += ` ${text}`;
            } else if (!text.startsWith('>')) {
                footnotes.push({ num: footnotes.length + 1, text });
            }
        }
        if (current) footnotes.push(current);

        const body = contentLines.join('\n');
        const wordCount = countWordsFast(body);
        pages.push({
            index: pages.length,
            marker,
            body,
            footnotes,
            usesStandardFootnotes: false,
            wordCount,
            estimatedHeight: estimatePageHeight(body, footnotes.length)
        });
    }

    return pages;
}

function findStandardFootnotesStart(lines: string[]): number {
    for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*#{1,6}\s+پاورقی‌ها\s*$/i.test(lines[i])) return i;
    }
    for (let i = 0; i < lines.length; i += 1) {
        if (/^\s*\[\^[^\]\n]+:/.test(lines[i])) return i;
    }
    return -1;
}

function splitStandardPages(contentLines: string[]): string[] {
    const pages: string[] = [];
    let pageLines: string[] = [];
    let pageLength = 0;
    const maxLength = 9000;

    const flush = () => {
        const markdown = pageLines.join('\n').trim();
        if (markdown) pages.push(markdown);
        pageLines = [];
        pageLength = 0;
    };

    const lastIndex = contentLines.length - 1;
    for (let index = 0; index <= lastIndex; index += 1) {
        const line = contentLines[index];
        if (pageLength > maxLength * 0.35 && /^\s*#{1,6}\s+/.test(line)) flush();
        pageLines.push(line);
        pageLength += line.length + 1;
        if (!line.trim() && pageLength >= maxLength) flush();
        if (index === lastIndex) flush();
    }

    return pages;
}

function splitRawStandardFootnotes(raw: string): RawBookPage[] {
    const lines = raw.split('\n');
    const footnotesStart = findStandardFootnotesStart(lines);
    const contentLines = footnotesStart < 0 ? lines : lines.slice(0, footnotesStart);
    const noteLines = footnotesStart < 0 ? [] : lines.slice(footnotesStart + 1);

    const notes = new Map<string, BookFootnote>();
    let current: BookFootnote | null = null;
    for (let i = 0; i < noteLines.length; i += 1) {
        const line = noteLines[i];
        const match = line.match(/^\s*\[\^([^\]\n]+)\]:\s*(.*)$/);
        if (match) {
            current = { id: match[1].trim(), label: match[1].trim(), text: match[2].trim() };
            notes.set(current.id!, current);
        } else if (current && line.trim()) {
            current.text += ` ${line.trim()}`;
        }
    }

    const rawPages = splitStandardPages(contentLines);
    const pages: RawBookPage[] = [];
    const refPattern = /\[\^([^\]\n]+)\]/g;
    for (let p = 0; p < rawPages.length; p += 1) {
        const markdown = rawPages[p];
        const used = new Set<string>();
        refPattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = refPattern.exec(markdown))) {
            const id = match[1].trim();
            if (notes.has(id)) used.add(id);
        }
        const footnotes = [...used].map((id) => notes.get(id)!).filter(Boolean);
        pages.push({
            index: pages.length,
            marker: '',
            body: markdown,
            footnotes,
            usesStandardFootnotes: true,
            wordCount: countWordsFast(markdown),
            estimatedHeight: estimatePageHeight(markdown, footnotes.length)
        });
    }

    return pages.length
        ? pages
        : [{ index: 0, marker: '', body: '', footnotes: [], usesStandardFootnotes: true, wordCount: 0, estimatedHeight: 320 }];
}

/**
 * Splits a book into lightweight page descriptors without invoking `marked`
 * or creating DOM nodes. Combined with `renderRawPageHtml`, even multi-thousand-page
 * books open instantaneously on low-end computers.
 */
export function splitRawBookPages(content: string): RawBookPage[] {
    const raw = stripFrontmatter(content).replace(/\r\n/g, '\n');
    if (!raw.trim()) return [];
    const pages = /^\s*\[\^[^\]\n]+\]:/m.test(raw) ? splitRawStandardFootnotes(raw) : splitRawSections(raw);
    return pages.length
        ? pages
        : [
              {
                  index: 0,
                  marker: '',
                  body: raw,
                  footnotes: [],
                  usesStandardFootnotes: false,
                  wordCount: countWordsFast(raw),
                  estimatedHeight: estimatePageHeight(raw, 0)
              }
          ];
}

/** Renders a single raw page to HTML on demand and caches the result. */
export function renderRawPageHtml(page: RawBookPage): string {
    const cached = rawPageHtmlCache.get(page);
    if (cached !== undefined) return cached;

    let body = page.body;
    if (page.usesStandardFootnotes) {
        if (page.footnotes.length) {
            const noteIds = new Set(page.footnotes.map((fn) => fn.id).filter(Boolean) as string[]);
            body = body.replace(/\[\^([^\]\n]+)\]/g, (match, rawId: string) => {
                const id = rawId.trim();
                if (!noteIds.has(id)) return match;
                return `<sup class="fn-ref" id="ref-p${page.index}-${footnoteKey(id)}"><a href="#fn-p${page.index}-${footnoteKey(id)}">[${escapeHtml(id)}]</a></sup>`;
            });
        }
    } else if (body.includes('(¬')) {
        body = body.replace(/\(¬\s*([\d\u06F0-\u06F9]+)\)/g, (_match, number: string) => {
            const numeric = Number(normalizeDigits(number));
            return `<sup class="fn-ref" id="ref-p${page.index}-${numeric}"><a href="#fn-p${page.index}-${numeric}">[${number}]</a></sup>`;
        });
    }

    const html = (body ? renderMarkdown(body) : '<p></p>') + renderFootnotes(page.index, page.footnotes);
    rawPageHtmlCache.set(page, html);
    return html;
}

export function parseBookPages(content: string): BookPage[] {
    return splitRawBookPages(content).map((page) => ({
        index: page.index,
        marker: page.marker,
        html: renderRawPageHtml(page),
        footnotes: page.footnotes
    }));
}

export interface BookSearchPage {
    index: number;
    marker: string;
    body: string;
    footnotes: string[];
}

/**
 * Splits a book into the exact same pages the reader renders, so a search hit can
 * always be mapped back to a real page and occurrence in the document.
 */
export function bookSearchPages(content: string): BookSearchPage[] {
    const raw = stripFrontmatter(content).replace(/\r\n/g, '\n');
    if (!raw.trim()) return [];

    if (/^\s*\[\^[^\]\n]+\]:/m.test(raw)) {
        const lines = raw.split('\n');
        const footnotesStart = findStandardFootnotesStart(lines);
        const contentLines = footnotesStart < 0 ? lines : lines.slice(0, footnotesStart);
        const noteLines = footnotesStart < 0 ? [] : lines.slice(footnotesStart + 1);
        const notes = new Map<string, string>();
        let current: string | null = null;
        for (const line of noteLines) {
            const match = line.match(/^\s*\[\^([^\]\n]+)\]:\s*(.*)$/);
            if (match) {
                current = match[1].trim();
                notes.set(current, match[2].trim());
            } else if (current && line.trim()) {
                notes.set(current, `${notes.get(current) || ''} ${line.trim()}`.trim());
            }
        }
        const reference = /\[\^([^\]\n]+)\]/g;
        return splitStandardPages(contentLines).map((body, index) => {
            // Only the notes this page actually references belong to it, exactly
            // like the reader renders them. Attaching the whole book's notes to
            // every page multiplied each footnote hit by the number of pages.
            const used = new Set<string>();
            for (const match of body.matchAll(reference)) {
                const id = match[1].trim();
                if (notes.has(id)) used.add(id);
            }
            return {
                index,
                marker: '',
                body,
                footnotes: [...used].map((id) => notes.get(id) as string)
            };
        });
    }

    return raw
        .split(/\n\s*---\s*\n/)
        .map((section) => section.trim())
        .filter(Boolean)
        .map((section, index) => {
            const lines = section.split('\n');
            let marker = '';
            const body: string[] = [];
            const footnotes: string[] = [];
            let inFootnotes = false;
            for (const line of lines) {
                const trimmed = line.trim();
                if (PAGE_MARKER.test(trimmed)) {
                    marker = trimmed;
                    continue;
                }
                if (FOOTNOTE_START.test(trimmed)) {
                    inFootnotes = true;
                    continue;
                }
                if (inFootnotes) footnotes.push(trimmed);
                else body.push(line);
            }
            return { index, marker, body: body.join('\n'), footnotes };
        });
}
