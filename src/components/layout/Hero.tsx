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

                <div className="hero__art" aria-hidden="true">
                    <div className="shelf">
                        <span className="shelf__book shelf__book--1" />
                        <span className="shelf__book shelf__book--2" />
                        <span className="shelf__book shelf__book--3" />
                        <span className="shelf__book shelf__book--4" />
                        <span className="shelf__line" />
                        <span className="shelf__glow" />
                    </div>
                    <div className="float-chip float-chip--1">
                        <Icon name="bolt" size={14} /> جست‌وجوی سریع
                    </div>
                    <div className="float-chip float-chip--3">
                        <Icon name="wifiOff" size={14} /> کامل آفلاین
                    </div>
                </div>
            </div>
        </section>
    );
}

