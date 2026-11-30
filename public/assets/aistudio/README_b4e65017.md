# کتابخانهٔ مارک‌داون شمله — Shamela MD Library

مجموعه‌ای از متن کامل کتاب‌های کتابخانهٔ شمله، تبدیل‌شده به فایل‌های **Markdown**.
هر کتاب یک پوشه است و هر جلد یک فایل `.md` جداگانه با نام:

```
<شماره کتاب> - <نام کتاب> - الجزء <شماره جلد>.md
```

به‌دلیل حجم بالا (بیش از ۱۰۰ مگابایت برای هر دسته)، فایل‌ها به‌جای مخزن گیت،
به‌صورت **Release Assets** منتشر شده‌اند و مستقیم قابل دانلود هستند.

## دسته‌ها

| دسته | کتاب | فایل Markdown | حجم | دانلود |
| --- | ---: | ---: | ---: | --- |
| مقالات و مجموعه‌ها | ۱۳۷ | ۴٬۶۴۹ | ۲۴۱ مگابایت | [دانلود](https://github.com/shoaib677HA/shamela-md-library/releases/download/v1.0.0/maqalat-va-majmoo-ha.zip) |
| تفسیر | ۲۷۴ | ۲٬۸۴۴ | ۴۳۵ مگابایت | [دانلود](https://github.com/shoaib677HA/shamela-md-library/releases/download/v1.0.0/tafsir.zip) |
| شرح احادیث | ۲۶۵ | ۳٬۲۳۶ | ۴۲۱ مگابایت | [دانلود](https://github.com/shoaib677HA/shamela-md-library/releases/download/v1.0.0/sharh-ahadith.zip) |
| احادیث | ۱٬۲۴۵ | ۲٬۴۳۸ | ۳۷۵ مگابایت | [دانلود](https://github.com/shoaib677HA/shamela-md-library/releases/download/v1.0.0/ahadith.zip) |
| زندگی‌نامه | ۵۷۹ | ۱٬۶۳۴ | ۳۵۱ مگابایت | [دانلود](https://github.com/shoaib677HA/shamela-md-library/releases/download/v1.0.0/zendeginameh.zip) |
| **مجموع** | **۲٬۵۰۰** | **۱۴٬۸۰۱** | **۱٬۸۲۳ مگابایت** | — |

## نحوهٔ استفاده

۱. فایل ZIP دستهٔ موردنظر را از بخش [Releases](../../releases) دانلود کنید.
۲. آن را در پوشهٔ دلخواه استخراج کنید:

```bash
unzip tafsir.zip -d books/
```

۳. فایل‌های `.md` با هر ویرایشگر مارک‌داون، Obsidian، یا ابزار جست‌وجوی متن باز می‌شوند.
   برای جست‌وجوی سریع در همهٔ کتاب‌ها:

```bash
grep -rn "عبارت مورد جست‌وجو" books/
```

## ساختار درون فایل ZIP

```
<دسته>/
└── <شماره> - <نام کتاب>/
    ├── <شماره> - <نام کتاب> - الجزء 1.md
    ├── <شماره> - <نام کتاب> - الجزء 2.md
    └── ...
```

## صحت فایل‌ها (SHA-256)

| فایل | SHA-256 |
| --- | --- |
| `maqalat-va-majmoo-ha.zip` | `3961a2833f81ff47b11af2e5376535c13265b8d6b3f990898003c02dcfa649cc` |
| `tafsir.zip` | `3f39e4c607c4cd8a589dc1a36f6d07c7b76b6f733d64028091ab253db6f2672b` |
| `sharh-ahadith.zip` | `fa361adedf8594355d10680399b7e64417033c4baa1177adf004752ad3f09d33` |
| `ahadith.zip` | `698f86c18bc6dedd2cdde966644668e9c50831413cbad7967ffcec0b20f09104` |
| `zendeginameh.zip` | `9821f020fc2525677205ee6a552316fdf68b223e003bb73ac03cf44c178b9541` |

بررسی پس از دانلود:

```bash
sha256sum -c SHA256SUMS.txt
```

## نکته‌ها

- نام فایل‌های Release به لاتین است تا لینک‌ها پایدار بمانند؛ محتوای درون فایل‌ها
  نام اصلی فارسی/عربی خود را دارد.
- متن‌ها از کتابخانهٔ شمله استخراج شده‌اند و برای مطالعهٔ شخصی و پژوهش ارائه شده‌اند.
