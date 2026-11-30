import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const MAX_PART_BYTES = 1800 * 1024 * 1024; // ~1.8 GB (under GitHub's 2 GB Release Asset limit)

function parseArgs(argv) {
    const options = {
        source: path.resolve(REPO_ROOT, '..', 'data'),
        repo: 'shoaib677HA/farsi-md-books',
        tag: 'v1.0.0',
        outDir: path.join(REPO_ROOT, 'release-assets')
    };

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        const next = argv[i + 1];
        if (arg === '--source' && next) {
            options.source = path.resolve(next);
            i += 1;
        } else if (arg === '--repo' && next) {
            options.repo = next.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/g, '');
            i += 1;
        } else if (arg === '--tag' && next) {
            options.tag = next.trim();
            i += 1;
        } else if (arg === '--out' && next) {
            options.outDir = path.resolve(next);
            i += 1;
        } else if (arg === '--help' || arg === '-h') {
            console.log(`
استفاده:
  node scripts/prepare-release.mjs --source <مسیر-پوشه-data> --repo <owner/repo> --tag <v1.0.0>

گزینه‌ها:
  --source   مسیر پوشهٔ کتاب‌های Markdown (پیش‌فرض: ../data)
  --repo     نام مخزن گیت‌هاب کتاب‌ها (پیش‌فرض: shoaib677HA/farsi-md-books)
  --tag      تگ نسخهٔ Release در گیت‌هاب (پیش‌فرض: v1.0.0)
  --out      مسیر خروجی فایل‌های ZIP (پیش‌فرض: ./release-assets)
`);
            process.exit(0);
        }
    }
    return options;
}

const KNOWN_SLUGS = new Map([
    ['عمومی', 'general'],
    ['تفسیر', 'tafsir'],
    ['قرآن', 'quran'],
    ['علوم قرآن', 'ulum-al-quran'],
    ['حدیث', 'hadith'],
    ['احادیث', 'ahadith'],
    ['شرح احادیث', 'sharh-ahadith'],
    ['فقه', 'fiqh'],
    ['اصول فقه', 'usul-al-fiqh'],
    ['عقیده', 'aqidah'],
    ['عقاید', 'aqayed'],
    ['کلام', 'kalam'],
    ['تاریخ', 'tarikh'],
    ['سیره', 'sirah'],
    ['زندگی‌نامه', 'zendeginameh'],
    ['زندگینامه', 'zendeginameh'],
    ['تراجم', 'tarajim'],
    ['اخلاق', 'akhlaq'],
    ['عرفان', 'erfan'],
    ['ادبیات', 'adabiyat'],
    ['لغت', 'loghat'],
    ['نحو و صرف', 'nahw-va-sarf'],
    ['مقالات و مجموعه‌ها', 'maqalat-va-majmoo-ha'],
    ['مقالات', 'maqalat'],
    ['فلسفه', 'falsafeh'],
    ['منطق', 'manteq']
]);

const CHAR_MAP = {
    ا: 'a', آ: 'a', أ: 'a', إ: 'e', ٱ: 'a',
    ب: 'b', پ: 'p', ت: 't', ث: 'th', ج: 'j', چ: 'ch',
    ح: 'h', خ: 'kh', د: 'd', ذ: 'dh', ر: 'r', ز: 'z', ژ: 'zh',
    س: 's', ش: 'sh', ص: 's', ض: 'z', ط: 't', ظ: 'z',
    ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ک: 'k', ك: 'k', گ: 'g',
    ل: 'l', م: 'm', ن: 'n', و: 'o', ه: 'h', ة: 'h',
    ی: 'i', ي: 'i', ئ: 'y', ؤ: 'o', ء: '',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9'
};

function toSlug(name, usedSlugs) {
    const trimmed = name.trim();
    let base = KNOWN_SLUGS.get(trimmed);
    if (!base) {
        const mapped = [...trimmed.normalize('NFKC')]
            .filter((ch) => !/[\u064B-\u065F\u0670\u200C\u200D]/.test(ch))
            .map((ch) => (ch in CHAR_MAP ? CHAR_MAP[ch] : ch))
            .join('');
        base = mapped
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }
    if (!base) base = 'category';

    let candidate = base;
    let index = 2;
    while (usedSlugs.has(candidate)) {
        candidate = `${base}-${index}`;
        index += 1;
    }
    usedSlugs.add(candidate);
    return candidate;
}

function toPersianDigits(value) {
    return String(value).replace(/\d/g, (digit) => '۰۱۲۳۴۵۶۷۸۹'[Number(digit)]);
}

function formatCountFa(value) {
    return toPersianDigits(Number(value).toLocaleString('en-US').replace(/,/g, '٬'));
}

function formatSizeFa(bytes) {
    if (bytes >= 1024 * 1024 * 1024) {
        const gb = (bytes / (1024 * 1024 * 1024)).toFixed(2).replace('.', '٫');
        return `${toPersianDigits(gb)} گیگابایت`;
    }
    const mb = Math.max(1, Math.round(bytes / (1024 * 1024)));
    return `${formatCountFa(mb)} مگابایت`;
}

function parseFrontmatterQuick(filePath) {
    try {
        const fd = fs.openSync(filePath, 'r');
        const buf = Buffer.allocUnsafe(8192);
        const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
        fs.closeSync(fd);
        const text = buf.subarray(0, bytesRead).toString('utf8');
        const match = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
        if (!match) return {};
        const meta = {};
        for (const rawLine of match[1].split(/\r?\n/)) {
            const idx = rawLine.indexOf(':');
            if (idx === -1) continue;
            const key = rawLine.slice(0, idx).trim();
            const val = rawLine.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
            if (key && val) meta[key] = val;
        }
        return meta;
    } catch {
        return {};
    }
}

function collectFilesRecursive(dir, baseRelative = '') {
    const results = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const fullPath = path.join(dir, entry.name);
        const relativePath = baseRelative ? `${baseRelative}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            results.push(...collectFilesRecursive(fullPath, relativePath));
        } else if (entry.isFile()) {
            const stat = fs.statSync(fullPath);
            results.push({ fullPath, relativePath, size: stat.size });
        }
    }
    return results;
}

function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);
        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
        stream.on('error', reject);
    });
}

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i += 1) {
        let c = i;
        for (let k = 0; k < 8; k += 1) {
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[i] = c >>> 0;
    }
    return table;
})();

function updateCrc32(crc, buf) {
    let c = crc ^ 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
}

function toDosTimeDate(date) {
    const d = date instanceof Date ? date : new Date();
    const dosTime = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() >> 1) & 0x1f);
    const year = Math.max(1980, d.getFullYear()) - 1980;
    const dosDate = ((year & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
    return { dosTime, dosDate };
}

function writeAll(fd, buf) {
    let offset = 0;
    while (offset < buf.length) {
        offset += fs.writeSync(fd, buf, offset, buf.length - offset);
    }
}

async function writeZipPureNode(items, targetZip) {
    fs.rmSync(targetZip, { force: true });
    const fd = fs.openSync(targetZip, 'w');
    const centralRecords = [];
    let offset = 0;

    try {
        for (const item of items) {
            const entryName = item.archiveRelative.replace(/\\/g, '/').replace(/^\/+/, '');
            const nameBuf = Buffer.from(entryName, 'utf8');
            const stat = fs.statSync(item.fullPath);
            const { dosTime, dosDate } = toDosTimeDate(stat.mtime);

            let crc = 0;
            let uncompressedSize = 0;
            let compressedSize = 0;

            // Reserve 30 + nameLen bytes for Local File Header, then seek back to fill sizes/crc
            const localHeaderOffset = offset;
            const localHeader = Buffer.alloc(30);
            localHeader.writeUInt32LE(0x04034b50, 0);
            localHeader.writeUInt16LE(20, 4);
            localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
            localHeader.writeUInt16LE(8, 8); // Deflate
            localHeader.writeUInt16LE(dosTime, 10);
            localHeader.writeUInt16LE(dosDate, 12);
            writeAll(fd, localHeader);
            writeAll(fd, nameBuf);
            offset += 30 + nameBuf.length;

            await new Promise((resolve, reject) => {
                const readStream = fs.createReadStream(item.fullPath);
                const deflater = zlib.createDeflateRaw({ level: 6 });

                readStream.on('data', (chunk) => {
                    uncompressedSize += chunk.length;
                    crc = updateCrc32(crc, chunk);
                });
                deflater.on('data', (chunk) => {
                    compressedSize += chunk.length;
                    writeAll(fd, chunk);
                    offset += chunk.length;
                });
                readStream.on('error', reject);
                deflater.on('error', reject);
                deflater.on('end', resolve);
                readStream.pipe(deflater);
            });

            // Patch CRC, compressed & uncompressed size in local header
            const patchBuf = Buffer.alloc(12);
            patchBuf.writeUInt32LE(crc >>> 0, 0);
            patchBuf.writeUInt32LE(compressedSize >>> 0, 4);
            patchBuf.writeUInt32LE(uncompressedSize >>> 0, 8);
            fs.writeSync(fd, patchBuf, 0, 12, localHeaderOffset + 14);

            const central = Buffer.alloc(46);
            central.writeUInt32LE(0x02014b50, 0);
            central.writeUInt16LE(20, 4);
            central.writeUInt16LE(20, 6);
            central.writeUInt16LE(0x0800, 8);
            central.writeUInt16LE(8, 10);
            central.writeUInt16LE(dosTime, 12);
            central.writeUInt16LE(dosDate, 14);
            central.writeUInt32LE(crc >>> 0, 16);
            central.writeUInt32LE(compressedSize >>> 0, 20);
            central.writeUInt32LE(uncompressedSize >>> 0, 24);
            central.writeUInt16LE(nameBuf.length, 28);
            central.writeUInt16LE(0, 30);
            central.writeUInt16LE(0, 32);
            central.writeUInt16LE(0, 34);
            central.writeUInt16LE(0, 36);
            central.writeUInt32LE(0, 38);
            central.writeUInt32LE(localHeaderOffset >>> 0, 42);
            centralRecords.push(central, nameBuf);
        }

        const centralOffset = offset;
        let centralSize = 0;
        for (const buf of centralRecords) {
            writeAll(fd, buf);
            centralSize += buf.length;
            offset += buf.length;
        }

        const eocd = Buffer.alloc(22);
        eocd.writeUInt32LE(0x06054b50, 0);
        eocd.writeUInt16LE(0, 4);
        eocd.writeUInt16LE(0, 6);
        eocd.writeUInt16LE(items.length, 8);
        eocd.writeUInt16LE(items.length, 10);
        eocd.writeUInt32LE(centralSize >>> 0, 12);
        eocd.writeUInt32LE(centralOffset >>> 0, 16);
        eocd.writeUInt16LE(0, 20);
        writeAll(fd, eocd);
    } finally {
        fs.closeSync(fd);
    }
}

function trySystemZip(stageDir, targetZip) {
    fs.rmSync(targetZip, { force: true });
    if (process.platform === 'win32') {
        try {
            execFileSync('tar.exe', ['-a', '-c', '-f', targetZip, '-C', stageDir, '.'], { stdio: 'inherit' });
            return true;
        } catch {
            try {
                execFileSync(
                    'powershell.exe',
                    [
                        '-NoProfile',
                        '-Command',
                        `Compress-Archive -Path "${path.join(stageDir, '*')}" -DestinationPath "${targetZip}" -Force`
                    ],
                    { stdio: 'inherit' }
                );
                return true;
            } catch {
                return false;
            }
        }
    }
    try {
        execFileSync('zip', ['-r', '-q', targetZip, '.'], { cwd: stageDir, stdio: 'inherit' });
        return true;
    } catch {
        try {
            execFileSync('7z', ['a', '-tzip', targetZip, '.'], { cwd: stageDir, stdio: 'inherit' });
            return true;
        } catch {
            return false;
        }
    }
}

async function buildZipForCategory(relativeFiles, zipPath) {
    const tempStage = fs.mkdtempSync(path.join(path.dirname(zipPath), '.stage-'));
    try {
        for (const item of relativeFiles) {
            const dest = path.join(tempStage, item.archiveRelative);
            fs.mkdirSync(path.dirname(dest), { recursive: true });
            fs.copyFileSync(item.fullPath, dest);
        }
        const ok = trySystemZip(tempStage, zipPath);
        if (!ok) {
            await writeZipPureNode(relativeFiles, zipPath);
        }
    } finally {
        fs.rmSync(tempStage, { recursive: true, force: true });
    }
}

function splitFilesIntoParts(files) {
    const total = files.reduce((sum, f) => sum + f.size, 0);
    if (total <= MAX_PART_BYTES) return [files];

    const parts = [];
    let current = [];
    let currentBytes = 0;

    for (const file of files) {
        if (current.length > 0 && currentBytes + file.size > MAX_PART_BYTES) {
            parts.push(current);
            current = [];
            currentBytes = 0;
        }
        current.push(file);
        currentBytes += file.size;
    }
    if (current.length > 0) parts.push(current);
    return parts;
}

function escapeMd(text) {
    return String(text || '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    if (!fs.existsSync(options.source) || !fs.statSync(options.source).isDirectory()) {
        console.error(`خطا: پوشهٔ منبع پیدا نشد: ${options.source}`);
        process.exit(1);
    }

    fs.mkdirSync(options.outDir, { recursive: true });
    const entries = fs.readdirSync(options.source, { withFileTypes: true });
    const usedSlugs = new Set();

    const categories = [];
    const rootFiles = [];

    for (const entry of entries) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(options.source, entry.name);
        if (entry.isDirectory()) {
            const rawFiles = collectFilesRecursive(full, entry.name);
            const mdFiles = rawFiles.filter((f) => f.relativePath.toLowerCase().endsWith('.md'));
            if (!rawFiles.length) continue;

            // Count distinct books: top-level .md files or immediate subfolders containing .md files
            const topBookKeys = new Set();
            const booksMeta = [];
            for (const f of mdFiles) {
                const subRel = f.relativePath.slice(entry.name.length + 1);
                const segments = subRel.split('/');
                const bookKey = segments[0];
                topBookKeys.add(bookKey);

                const meta = parseFrontmatterQuick(f.fullPath);
                booksMeta.push({
                    category: entry.name,
                    path: f.relativePath,
                    title: meta['نام کتاب'] || meta['عنوان کتاب'] || meta.title || path.basename(f.relativePath, '.md'),
                    author: meta['نویسنده'] || meta.author || '',
                    translator: meta['مترجم'] || meta.translator || '',
                    volume: meta['جلد'] || '',
                    size: f.size
                });
            }

            categories.push({
                name: entry.name,
                slug: toSlug(entry.name, usedSlugs),
                bookCount: topBookKeys.size,
                mdCount: mdFiles.length,
                rawBytes: rawFiles.reduce((s, f) => s + f.size, 0),
                files: rawFiles.map((f) => ({ ...f, archiveRelative: f.relativePath })),
                booksMeta
            });
        } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
            const stat = fs.statSync(full);
            rootFiles.push({
                fullPath: full,
                relativePath: entry.name,
                archiveRelative: `عمومی/${entry.name}`,
                size: stat.size
            });
        }
    }

    if (rootFiles.length > 0) {
        const booksMeta = rootFiles.map((f) => {
            const meta = parseFrontmatterQuick(f.fullPath);
            return {
                category: 'عمومی',
                path: f.relativePath,
                title: meta['نام کتاب'] || meta['عنوان کتاب'] || meta.title || path.basename(f.relativePath, '.md'),
                author: meta['نویسنده'] || meta.author || '',
                translator: meta['مترجم'] || meta.translator || '',
                volume: meta['جلد'] || '',
                size: f.size
            };
        });
        categories.unshift({
            name: 'عمومی',
            slug: toSlug('عمومی', usedSlugs),
            bookCount: rootFiles.length,
            mdCount: rootFiles.length,
            rawBytes: rootFiles.reduce((s, f) => s + f.size, 0),
            files: rootFiles,
            booksMeta
        });
    }

    if (!categories.length) {
        console.error(`هیچ فایل کتابی در مسیر زیر پیدا نشد: ${options.source}`);
        process.exit(1);
    }

    const releaseAssets = [];
    const categorySummaries = [];

    for (const cat of categories) {
        const parts = splitFilesIntoParts(cat.files);
        const catAssets = [];

        for (let idx = 0; idx < parts.length; idx += 1) {
            const suffix = parts.length > 1 ? `-part${idx + 1}` : '';
            const zipName = `${cat.slug}${suffix}.zip`;
            const zipPath = path.join(options.outDir, zipName);
            console.log(`در حال ساخت ${zipName} (${parts[idx].length} فایل)...`);
            await buildZipForCategory(parts[idx], zipPath);
            const stat = fs.statSync(zipPath);
            const sha256 = await sha256File(zipPath);
            const url = `https://github.com/${options.repo}/releases/download/${options.tag}/${zipName}`;

            const assetInfo = {
                fileName: zipName,
                categoryName: parts.length > 1 ? `${cat.name} (بخش ${toPersianDigits(idx + 1)})` : cat.name,
                sizeBytes: stat.size,
                sha256,
                url
            };
            releaseAssets.push(assetInfo);
            catAssets.push(assetInfo);
        }

        categorySummaries.push({
            name: cat.name,
            slug: cat.slug,
            bookCount: cat.bookCount,
            mdCount: cat.mdCount,
            zipBytes: catAssets.reduce((s, a) => s + a.sizeBytes, 0),
            assets: catAssets
        });
    }

    // Write SHA256SUMS.txt
    const shaLines = releaseAssets.map((a) => `${a.sha256}  ${a.fileName}`).join('\n') + '\n';
    fs.writeFileSync(path.join(REPO_ROOT, 'SHA256SUMS.txt'), shaLines, 'utf8');

    // Write README.md
    const totalBooks = categorySummaries.reduce((s, c) => s + c.bookCount, 0);
    const totalMd = categorySummaries.reduce((s, c) => s + c.mdCount, 0);
    const totalZipBytes = categorySummaries.reduce((s, c) => s + c.zipBytes, 0);

    const categoryRows = categorySummaries
        .map((c) => {
            const links =
                c.assets.length === 1
                    ? `[دانلود](${c.assets[0].url})`
                    : c.assets.map((a, i) => `[بخش ${toPersianDigits(i + 1)}](${a.url})`).join(' · ');
            return `| ${escapeMd(c.name)} | ${formatCountFa(c.bookCount)} | ${formatCountFa(c.mdCount)} | ${formatSizeFa(c.zipBytes)} | ${links} |`;
        })
        .join('\n');

    const shaRows = releaseAssets
        .map((a) => `| \`${a.fileName}\` | \`${a.sha256}\` |`)
        .join('\n');

    const readme = `# کتابخانهٔ کتاب‌های Markdown — Farsi MD Books

مجموعه‌ای از کتاب‌های **Markdown** سازگار با برنامهٔ **[کتابخانه فارسی MD](https://github.com/shoaib677HA/Farsi-Book-MD)** (دارای فرادادهٔ استاندارد YAML Frontmatter و صفحه‌بندی‌شده با جداکنندهٔ \`---\`).

به‌دلیل حجم بالای کتاب‌ها (بیش از محدودیت ۱۰۰ مگابایت گیت‌هاب برای هر فایل)، فایل‌های دسته‌بندی‌شده به‌جای مخزن گیت، به‌صورت **Release Assets** فشرده (\`.zip\`) منتشر شده‌اند تا مستقیم قابل دانلود باشند.

## دسته‌ها

| دسته | کتاب | فایل Markdown | حجم | دانلود |
| --- | ---: | ---: | ---: | --- |
${categoryRows}
| **مجموع** | **${formatCountFa(totalBooks)}** | **${formatCountFa(totalMd)}** | **${formatSizeFa(totalZipBytes)}** | — |

> فهرست کامل کتاب‌ها به‌همراه نام نویسنده و دسته در فایل [\`CATALOG.md\`](./CATALOG.md) و نمای وب در [صفحهٔ کاتالوگ](./docs/index.html) در دسترس است.

## نحوهٔ استفاده

### ۱. استفاده در برنامهٔ «کتابخانه فارسی MD»

۱. فایل ZIP دستهٔ موردنظر را از بخش [Releases](../../releases) دانلود کنید.
۲. آن را داخل پوشهٔ \`data\` برنامه استخراج کنید:
   - **نسخهٔ پرتیبل**: \`portable/data/\`
   - **نسخهٔ نصاب ویندوز (Electron)**: \`%APPDATA%\\کتابخانه فارسی MD\\data\\\`
۳. برنامه را باز کنید یا دکمهٔ **تازه‌سازی (\`R\`)** را بزنید.

### ۲. استفاده با ویرایشگرهای Markdown و ترمینال

\`\`\`bash
unzip ${categorySummaries[0]?.assets[0]?.fileName || 'category.zip'} -d data/
grep -rn "عبارت مورد جست‌وجو" data/
\`\`\`

## ساختار پوشه‌ها و قالب هر کتاب

\`\`\`text
<دسته>/
├── <نام کتاب>.md
└── <نام کتاب چندجلدی>/
    ├── جلد ۱.md
    └── ...
\`\`\`

## صحت فایل‌ها (SHA-256)

| فایل | SHA-256 |
| --- | --- |
${shaRows}

بررسی پس از دانلود:

\`\`\`bash
sha256sum -c SHA256SUMS.txt
\`\`\`

## نکته‌ها

- نام فایل‌های Release به لاتین است تا لینک‌ها پایدار بمانند؛ پوشه‌ها و فایل‌های داخل ZIP نام اصلی فارسی/عربی خود را دارند.
- نرم‌افزار کتابخوان، جست‌وجو و ترجمهٔ اختصاصی این کتاب‌ها: **[Farsi-Book-MD](https://github.com/shoaib677HA/Farsi-Book-MD)**.
`;

    fs.writeFileSync(path.join(REPO_ROOT, 'README.md'), readme, 'utf8');

    // Write CATALOG.md
    const allBooks = categories.flatMap((c) => c.booksMeta);
    const catalogRows = allBooks
        .map(
            (b, idx) =>
                `| ${formatCountFa(idx + 1)} | ${escapeMd(b.title)} | ${escapeMd(b.author || '—')} | ${escapeMd(b.category)} | ${escapeMd(b.volume || '—')} | \`${escapeMd(b.path)}\` |`
        )
        .join('\n');

    const catalogMd = `# فهرست کامل کتاب‌ها (${formatCountFa(allBooks.length)} فایل)

| # | نام کتاب | نویسنده | دسته | جلد | مسیر نسبی |
| ---: | --- | --- | --- | --- | --- |
${catalogRows}
`;
    fs.writeFileSync(path.join(REPO_ROOT, 'CATALOG.md'), catalogMd, 'utf8');

    // Write docs/catalog.json for GitHub Pages
    const docsDir = path.join(REPO_ROOT, 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(
        path.join(docsDir, 'catalog.json'),
        JSON.stringify(
            {
                generatedAt: new Date().toISOString(),
                repo: options.repo,
                tag: options.tag,
                totals: {
                    categories: categorySummaries.length,
                    books: totalBooks,
                    files: totalMd,
                    zipBytes: totalZipBytes
                },
                categories: categorySummaries,
                assets: releaseAssets,
                books: allBooks.map((b) => ({
                    title: b.title,
                    author: b.author,
                    translator: b.translator,
                    category: b.category,
                    volume: b.volume,
                    path: b.path,
                    size: b.size
                }))
            },
            null,
            2
        ) + '\n',
        'utf8'
    );

    console.log('\nآماده‌سازی با موفقیت انجام شد!');
    console.log(`- تعداد دسته‌ها: ${categorySummaries.length}`);
    console.log(`- تعداد کتاب‌ها: ${totalBooks} (${totalMd} فایل Markdown)`);
    console.log(`- فایل‌های ZIP در: ${options.outDir}`);
    console.log('\nگام بعدی برای انتشار:');
    console.log('1) git add . && git commit -m "docs: update books catalog" && git push');
    console.log(`2) gh release create ${options.tag} release-assets/*.zip SHA256SUMS.txt`);
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
