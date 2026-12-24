import { faNumber } from '../../lib/format';
import { Icon } from '../icons';

interface HeroProps {
    total: number;
    sections: number;
    favorites: number;
    read: number;
    loading: boolean;
}

export function Hero({
    total,
    sections,
    favorites,
    read,
    loading
}: HeroProps) {
    return (
        <section className="hero" id="library-top">
            <span className="orb orb--1" aria-hidden="true" />
            <span className="orb orb--2" aria-hidden="true" />
            <div className="hero__grid">
                <div className="hero__copy">
                    <span className="hero__badge">
                        <Icon name="sparkles" size={14} />
                        پناهگاهی برای دانایی
                    </span>
                    <h1 className="hero__title">
                        هر کتاب، دریچه‌ای تازه به
                        <span> جهان اندیشه</span>
                    </h1>
                    <p className="hero__description">
                        در میان کتاب‌ها بگردید، موضوع دلخواه‌تان را پیدا کنید و مطالعه را از همان‌جایی که دوست دارید
                        آغاز کنید. جست‌وجوی متن، پاورقی‌ها، گزارش و ابزارهای حرفه‌ای — همه در یک جا.
                    </p>

                    <div className="hero__stats">
                        <div className="hero-stat">
                            <span className="hero-stat__value">{loading ? '—' : faNumber(total)}</span>
                            <span className="hero-stat__label">کتاب در کتابخانه</span>
                        </div>
                        <div className="hero-stat">
                            <span className="hero-stat__value">{loading ? '—' : faNumber(sections)}</span>
                            <span className="hero-stat__label">موضوع برای کاوش</span>
                        </div>
                        <div className="hero-stat">
                            <span className="hero-stat__value">{loading ? '—' : faNumber(favorites)}</span>
                            <span className="hero-stat__label">کتاب محبوب</span>
                        </div>
                        <div className="hero-stat">
                            <span className="hero-stat__value">{loading ? '—' : faNumber(read)}</span>
                            <span className="hero-stat__label">خوانده‌شده</span>
                        </div>
                    </div>
                </div>

                <div className="hero__art">
                    <div className="hero-showcase">
                        <span className="hero-showcase__aurora" aria-hidden="true" />

                        <div className="hero-showcase__visual" aria-hidden="true">
                            <span className="hero-spark hero-spark--1" />
                            <span className="hero-spark hero-spark--2" />
                            <div className="shelf">
                                <span className="shelf__book shelf__book--1" />
                                <span className="shelf__book shelf__book--2" />
                                <span className="shelf__book shelf__book--3" />
                                <span className="shelf__book shelf__book--4" />
                                <span className="shelf__line" />
                                <span className="shelf__glow" />
                            </div>
                            <div className="float-chip float-chip--1">
                                <Icon name="bolt" size={12} />
                                <span>جست‌وجوی سریع</span>
                            </div>
                            <div className="float-chip float-chip--3">
                                <Icon name="wifiOff" size={12} />
                                <span>کامل آفلاین</span>
                            </div>
                        </div>

                        <div className="hero-showcase__info">
                            <span className="hero-showcase__kicker">
                                <span className="hero-showcase__dot" aria-hidden="true" />
                                دانلود و به‌روزرسانی
                            </span>
                            <p className="hero-showcase__text">
                                دانلود برنامه و کتاب‌ها از طریق کانال تلگرامی و گیت‌هاب از لینک‌های زیر
                            </p>
                            <div className="hero__links" aria-label="پیوندهای دانلود کتابخانه">
                                <a
                                    className="hero-link hero-link--telegram"
                                    href="https://t.me/shamelafarsi"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="کانال تلگرام کتابخانه"
                                >
                                    <Icon name="send" size={14} />
                                    <span>کانال تلگرام</span>
                                </a>
                                <a
                                    className="hero-link hero-link--github"
                                    href="https://github.com/shoaib677HA/Farsi-Book-MD/"
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="مخزن گیت‌هاب پروژه"
                                >
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                                        <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2z" />
                                    </svg>
                                    <span>گیت‌هاب</span>
                                </a>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
}

