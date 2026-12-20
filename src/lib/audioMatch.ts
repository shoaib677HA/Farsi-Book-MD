import type { AudiobookSummary, BookSummary } from '../types';

export interface SmartAudioLinkSuggestion {
    audiobook: AudiobookSummary;
    book: BookSummary;
    score: number;
    reason: string;
}

const STOP_WORDS = new Set([
    'کتاب',
    'صوتی',
    'مجموعه',
    'جلد',
    'فصل',
    'بخش',
    'نسخه',
    'ترجمه',
    'اثر',
    'نوشته',
    'the',
    'a',
    'an',
    'of',
    'and',
    'book',
    'audiobook',
    'vol',
    'volume',
    'part'
]);

export function normalizeMatchText(value: string): string {
    return String(value || '')
        .toLocaleLowerCase('fa')
        .replace(/ي/g, 'ی')
        .replace(/ك/g, 'ک')
        .replace(/[\u200c\u200d\u200e\u200f]/g, ' ')
        .replace(/[\u064b-\u065f\u0670]/g, '')
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function tokenize(value: string): string[] {
    return normalizeMatchText(value)
        .split(' ')
        .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
}

function jaccardScore(aTokens: string[], bTokens: string[]): number {
    if (!aTokens.length || !bTokens.length) return 0;
    const setA = new Set(aTokens);
    const setB = new Set(bTokens);
    let intersection = 0;
    for (const token of setA) {
        if (setB.has(token)) intersection += 1;
    }
    const union = setA.size + setB.size - intersection;
    return union > 0 ? intersection / union : 0;
}

export function scoreAudioToBook(audio: AudiobookSummary, book: BookSummary): { score: number; reason: string } {
    const audioTitle = normalizeMatchText(audio.title);
    const bookTitle = normalizeMatchText(String(book.frontmatter['نام کتاب'] || book.filename.replace(/\.md$/i, '')));
    if (!audioTitle || !bookTitle) return { score: 0, reason: '' };

    const audioTitleTokens = tokenize(audio.title);
    const bookTitleTokens = tokenize(bookTitle);

    let titleScore = 0;
    if (audioTitle === bookTitle) {
        titleScore = 1;
    } else if (audioTitle.length >= 4 && bookTitle.length >= 4 && (audioTitle.includes(bookTitle) || bookTitle.includes(audioTitle))) {
        titleScore = 0.85;
    } else {
        titleScore = jaccardScore(audioTitleTokens, bookTitleTokens);
    }

    const audioAuthor = normalizeMatchText(audio.author || '');
    const bookAuthor = normalizeMatchText(String(book.frontmatter['نویسنده'] || ''));
    let authorScore = 0;
    if (audioAuthor && bookAuthor) {
        if (audioAuthor === bookAuthor || audioAuthor.includes(bookAuthor) || bookAuthor.includes(audioAuthor)) {
            authorScore = 1;
        } else {
            authorScore = jaccardScore(tokenize(audioAuthor), tokenize(bookAuthor));
        }
    }

    if (titleScore < 0.35 && authorScore < 0.8) {
        return { score: 0, reason: '' };
    }

    const combined = authorScore > 0 ? titleScore * 0.72 + authorScore * 0.28 : titleScore * 0.9;
    const score = Math.round(Math.min(100, combined * 100));

    let reason = '';
    if (titleScore >= 0.95 && authorScore >= 0.8) reason = 'تطابق کامل عنوان و نویسنده';
    else if (titleScore >= 0.85) reason = 'تطابق بسیار نزدیک عنوان';
    else if (authorScore >= 0.8 && titleScore >= 0.4) reason = 'تشابه عنوان و نویسنده';
    else reason = 'تشابه واژگان عنوان';

    return { score, reason };
}

export function findSmartAudioLinks(
    audiobooks: AudiobookSummary[],
    books: BookSummary[],
    minScore = 52
): SmartAudioLinkSuggestion[] {
    if (!audiobooks.length || !books.length) return [];
    const suggestions: SmartAudioLinkSuggestion[] = [];

    for (const audio of audiobooks) {
        if (audio.linkedBook) continue;
        let best: SmartAudioLinkSuggestion | null = null;
        for (const book of books) {
            const { score, reason } = scoreAudioToBook(audio, book);
            if (score >= minScore && (!best || score > best.score)) {
                best = { audiobook: audio, book, score, reason };
            }
        }
        if (best) suggestions.push(best);
    }

    return suggestions.sort((a, b) => b.score - a.score);
}

export function rankBooksForAudio(
    audio: AudiobookSummary,
    books: BookSummary[]
): { book: BookSummary; score: number; reason: string }[] {
    return books
        .map((book) => {
            const { score, reason } = scoreAudioToBook(audio, book);
            return { book, score, reason };
        })
        .filter((item) => item.score >= 35)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
}

export interface BookHeadingRef {
    index: number;
    level: number;
    text: string;
    pageIndex: number;
}

export function extractHeadingsFromMarkdown(markdown: string): BookHeadingRef[] {
    const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
    const pages = body.split(/\r?\n---(?:\r?\n|$)/);
    const headings: BookHeadingRef[] = [];
    let index = 0;

    pages.forEach((page, pageIndex) => {
        const lines = page.split(/\r?\n/);
        for (const rawLine of lines) {
            const match = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(rawLine.trim());
            if (!match) continue;
            const text = match[2]
                .replace(/<[^>]+>/g, '')
                .replace(/[*_`~]/g, '')
                .trim();
            if (!text) continue;
            headings.push({
                index,
                level: match[1].length,
                text,
                pageIndex
            });
            index += 1;
        }
    });

    return headings;
}

export function matchChapterToHeading(
    chapterTitle: string,
    chapterIndex: number,
    headings: BookHeadingRef[]
): BookHeadingRef | null {
    if (!headings.length) return null;
    const chNorm = normalizeMatchText(chapterTitle);
    const chTokens = tokenize(chapterTitle);

    let best: { heading: BookHeadingRef; score: number } | null = null;
    for (const h of headings) {
        const hNorm = normalizeMatchText(h.text);
        if (!hNorm) continue;
        let score = 0;
        if (chNorm === hNorm) score = 1;
        else if (chNorm.includes(hNorm) || hNorm.includes(chNorm)) score = 0.78;
        else score = jaccardScore(chTokens, tokenize(h.text));

        // Subtle positional bonus if chapter index aligns with heading number
        const chNum = /\b(\d+)\b/.exec(chNorm.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)));
        const hNum = /\b(\d+)\b/.exec(hNorm.replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0)));
        if (chNum && hNum && chNum[1] === hNum[1]) {
            score = Math.min(1, score + 0.42);
        } else if (Math.abs(h.index - chapterIndex) === 0 && score > 0.2) {
            score = Math.min(1, score + 0.12);
        }

        if (score >= 0.35 && (!best || score > best.score)) {
            best = { heading: h, score };
        }
    }

    return best ? best.heading : null;
}
