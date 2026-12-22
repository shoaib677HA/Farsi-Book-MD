import { useMemo } from 'react';
import { faDuration, faNumber, hashString, initials } from '../../lib/format';
import type { AudiobookSummary, BookStudyRecord, BookSummary } from '../../types';
import { Icon } from '../icons';

const COVER_PAIRS: [string, string][] = [
    ['#6366f1', '#22d3ee'],
    ['#8b5cf6', '#ec4899'],
    ['#0ea5e9', '#6366f1'],
    ['#10b981', '#22d3ee'],
    ['#f59e0b', '#ef4444'],
    ['#14b8a6', '#8b5cf6']
];

type ContinueItem =
    | {
          kind: 'book';
          id: string;
          title: string;
          subtitle: string;
          progress: number;
          badge: string;
          updatedAt: number;
          book: BookSummary;
      }
    | {
          kind: 'audio';
          id: string;
          title: string;
          subtitle: string;
          progress: number;
          badge: string;
          updatedAt: number;
          audiobook: AudiobookSummary;
          coverUrl: string | null;
      };

interface ContinueShelfProps {
    books: BookSummary[];
    studyRecords: Record<string, BookStudyRecord>;
    audiobooks: AudiobookSummary[];
    activeAudioId?: string | null;
    audioPlaying?: boolean;
    onOpenBook: (book: BookSummary) => void;
    onPlayAudio: (audiobook: AudiobookSummary) => void;
}

export function ContinueShelf({
    books,
    studyRecords,
    audiobooks,
    activeAudioId,
    audioPlaying,
    onOpenBook,
    onPlayAudio
}: ContinueShelfProps) {
    const items = useMemo<ContinueItem[]>(() => {
        const list: ContinueItem[] = [];

        const bookMap = new Map(books.map((book) => [book.filename, book]));
        for (const [filename, rec] of Object.entries(studyRecords)) {
            const book = bookMap.get(filename);
            if (!book || !rec.position) continue;
            const prog = Math.round(rec.position.progress || 0);
            if (prog <= 0 || prog >= 100) continue;
            if (book.frontmatter['خوانده شده'] === true) continue;
            const updatedAt = Date.parse(rec.position.updatedAt || rec.updatedAt || '') || 0;
            list.push({
                kind: 'book',
                id: `book:${filename}`,
                title: String(book.frontmatter['نام کتاب'] || filename),
                subtitle: String(book.frontmatter['نویسنده'] || book.frontmatter['بخش'] || 'کتاب متنی'),
                progress: prog,
                badge: `${faNumber(prog)}٪`,
                updatedAt,
                book
            });
        }

        for (const ab of audiobooks) {
            if (ab.finished) continue;
            const trackIdx = ab.progress?.trackIndex ?? 0;
            const curr = ab.progress?.currentTime ?? 0;
            if (trackIdx === 0 && curr < 10) continue;
            let elapsed = curr;
            for (let i = 0; i < trackIdx && i < ab.tracks.length; i += 1) {
                elapsed += ab.tracks[i].duration || 0;
            }
            const total = ab.totalDuration || 1;
            const prog = Math.min(99, Math.max(1, Math.round((elapsed / total) * 100)));
            const remaining = Math.max(0, total - elapsed);
            const updatedAt = Date.parse(ab.progress?.updatedAt || '') || 0;
            list.push({
                kind: 'audio',
                id: `audio:${ab.id}`,
                title: ab.title,
                subtitle: ab.narrator ? `با صدای ${ab.narrator}` : ab.author || 'کتاب صوتی',
                progress: prog,
                badge: remaining > 60 ? `${faDuration(remaining)} مانده` : `${faNumber(prog)}٪`,
                updatedAt,
                audiobook: ab,
                coverUrl: ab.coverUrl
            });
        }

        return list.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 6);
    }, [books, studyRecords, audiobooks]);

    if (!items.length) return null;

    return (
        <section className="continue-shelf" aria-label="ادامه مطالعه و شنیدن">
            <div className="continue-shelf__head">
                <div className="continue-shelf__title-wrap">
                    <Icon name="clock" size={16} />
                    <h3>ادامهٔ مطالعه و شنیدن</h3>
                    <span className="continue-shelf__count">{faNumber(items.length)} مورد</span>
                </div>
            </div>
            <div className="continue-shelf__track">
                {items.map((item) => {
                    const pair = COVER_PAIRS[hashString(item.title) % COVER_PAIRS.length];
                    const isActiveAudio = item.kind === 'audio' && activeAudioId === item.audiobook.id;
                    return (
                        <button
                            key={item.id}
                            type="button"
                            className={`continue-card continue-card--${item.kind}${isActiveAudio ? ' is-playing' : ''}`}
                            onClick={() => (item.kind === 'book' ? onOpenBook(item.book) : onPlayAudio(item.audiobook))}
                        >
                            <span
                                className="continue-card__thumb"
                                style={{ ['--cover-a' as string]: pair[0], ['--cover-b' as string]: pair[1] }}
                            >
                                {item.kind === 'audio' && item.coverUrl ? (
                                    <img src={item.coverUrl} alt="" referrerPolicy="no-referrer" />
                                ) : (
                                    <span className="continue-card__initial">{initials(item.title)}</span>
                                )}
                                <span className="continue-card__kind" aria-hidden="true">
                                    <Icon
                                        name={
                                            item.kind === 'audio'
                                                ? isActiveAudio && audioPlaying
                                                    ? 'pause'
                                                    : 'play'
                                                : 'book'
                                        }
                                        size={12}
                                    />
                                </span>
                            </span>
                            <span className="continue-card__body">
                                <span className="continue-card__title" title={item.title}>
                                    {item.title}
                                </span>
                                <span className="continue-card__meta">
                                    <span>{item.subtitle}</span>
                                    <strong>{item.badge}</strong>
                                </span>
                                <span className="continue-card__bar" aria-hidden="true">
                                    <span style={{ width: `${item.progress}%` }} />
                                </span>
                            </span>
                        </button>
                    );
                })}
            </div>
        </section>
    );
}
