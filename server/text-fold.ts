/**
 * Persian/Arabic text folding for the content index. It mirrors the folding the
 * client search uses (`src/lib/search.ts`), so a book skipped by the index can
 * never contain a query term that the client would have found.
 */

const LETTER_FOLD: Record<string, string> = {
    'ي': 'ی',
    'ى': 'ی',
    'ئ': 'ی',
    'ے': 'ی',
    'ې': 'ی',
    'ێ': 'ی',
    'ۍ': 'ی',
    'ۑ': 'ی',
    'ؠ': 'ی',
    'ك': 'ک',
    'ڪ': 'ک',
    'ګ': 'ک',
    'ڭ': 'ک',
    'ڬ': 'ک',
    'ڰ': 'ک',
    'ة': 'ه',
    'ۀ': 'ه',
    'ە': 'ه',
    'ہ': 'ه',
    'ھ': 'ه',
    'ۃ': 'ه',
    'ۂ': 'ه',
    'أ': 'ا',
    'إ': 'ا',
    'آ': 'ا',
    'ٱ': 'ا',
    'ٲ': 'ا',
    'ٳ': 'ا',
    'ٵ': 'ا',
    'ؤ': 'و',
    'ۆ': 'و',
    'ۇ': 'و',
    'ۉ': 'و',
    'ء': '',
    'ﺀ': ''
};

const REMOVABLE = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const MAPPED_LETTERS = /[يكڪګڭڬڰةۀەہھۃۂأإآٱٲٳٵؤۆۇۉءﺀيىئېێۍۑےؠ]/g;
const PRESENTATION_FORMS = /[\uFB50-\uFDFF\uFE70-\uFEFC]/;
const DIGITS = /[\u06F0-\u06F9\u0660-\u0669]/g;
const JOINERS = /[\u200C\u200D\u00A0]/g;
const SPACES = /\s+/g;
const TA_MARBUTA = /[ةۃ]/;
const TA_MARBUTA_ALL = /[ةۃ]/g;

function normalizePresentation(value: string): string {
    return PRESENTATION_FORMS.test(value) ? value.normalize('NFKC') : value;
}

function foldDigit(digit: string): string {
    const code = digit.charCodeAt(0);
    return code >= 0x06f0 ? String(code - 0x06f0) : String(code - 0x0660);
}

/** True when a string contains Arabic ta marbuta (ة or ۃ). */
export function hasTaMarbuta(value: string): boolean {
    return TA_MARBUTA.test(value);
}

/**
 * Lowercased, letter-folded text with collapsed whitespace.
 *
 * Native string passes instead of a per-character loop: this runs over every
 * byte of a multi-gigabyte library and is the hottest part of indexing.
 */
export function foldText(value: string): string {
    return normalizePresentation(String(value || ''))
        .replace(REMOVABLE, '')
        .replace(DIGITS, foldDigit)
        .replace(MAPPED_LETTERS, (letter) => LETTER_FOLD[letter] ?? letter)
        .replace(JOINERS, ' ')
        .replace(SPACES, ' ')
        .trim()
        .toLowerCase();
}

/**
 * Variant of `foldText` that maps Arabic ta marbuta (ة/ۃ) to Persian `ت`
 * instead of `ه`, so Persian spellings like «حقیقت» or «سنت» match Arabic
 * «حقيقة» and «سنة» without changing the source books.
 */
export function foldTextTaMarbuta(value: string): string {
    return normalizePresentation(String(value || ''))
        .replace(REMOVABLE, '')
        .replace(TA_MARBUTA_ALL, 'ت')
        .replace(DIGITS, foldDigit)
        .replace(MAPPED_LETTERS, (letter) => LETTER_FOLD[letter] ?? letter)
        .replace(JOINERS, ' ')
        .replace(SPACES, ' ')
        .trim()
        .toLowerCase();
}

const WORD_PATTERN = /[\p{L}\p{N}]+/gu;

export function tokenizeFolded(folded: string): string[] {
    const tokens: string[] = [];
    WORD_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WORD_PATTERN.exec(folded))) {
        // One-letter tokens are too common to be a useful skip signal; queries
        // that consist only of such tokens bypass the index.
        if (match[0].length >= 2) tokens.push(match[0]);
        if (tokens.length > 500000) break;
    }
    return tokens;
}

/** Folds a single word (not a whole document). */
export function foldToken(token: string): string {
    return normalizePresentation(token)
        .replace(REMOVABLE, '')
        .replace(DIGITS, foldDigit)
        .replace(MAPPED_LETTERS, (letter) => LETTER_FOLD[letter] ?? letter)
        .toLowerCase();
}

/**
 * Distinct indexable words of a document.
 *
 * Splitting the original text and folding only the distinct words is several
 * times faster than folding every character of a multi-gigabyte library, and
 * it yields exactly the same tokens a folded document would. Arabic words
 * ending in ta marbuta (ة/ۃ) are additionally indexed with a trailing `ت` so
 * Persian queries such as «حقیقت» or «سنت» never get skipped by the index.
 */
export function distinctTokens(value: string): Set<string> {
    const seen = new Set<string>();
    // Include Unicode combining marks (\p{M}) and tatweel (\u0640) so vocalized
    // Arabic words stay intact instead of splitting at every harakat/diacritic.
    const parts = String(value || '').split(/[^\p{L}\p{N}\p{M}\u0640]+/u);
    for (const part of parts) {
        if (part.length < 2) continue;
        const normalized = normalizePresentation(part);
        const token = normalized
            .replace(REMOVABLE, '')
            .replace(DIGITS, foldDigit)
            .replace(MAPPED_LETTERS, (letter) => LETTER_FOLD[letter] ?? letter)
            .toLowerCase();
        if (token.length < 2) continue;
        seen.add(token);
        if (TA_MARBUTA.test(normalized)) {
            const stripped = normalized.replace(REMOVABLE, '');
            const lastChar = stripped.charAt(stripped.length - 1);
            if ((lastChar === 'ة' || lastChar === 'ۃ') && token.endsWith('ه')) {
                seen.add(`${token.slice(0, -1)}ت`);
            }
        }
    }
    return seen;
}

export function stripFrontmatterOffset(content: string): number {
    const match = content.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/);
    return match ? match[0].length : content.charCodeAt(0) === 0xfeff ? 1 : 0;
}
