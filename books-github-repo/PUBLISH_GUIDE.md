# راهنمای انتشار کتاب‌ها در یک مخزن جداگانهٔ گیت‌هاب

این پوشه (`books-github-repo`) برای ساخت یک **مخزن مستقل در گیت‌هاب** (جدا از کد برنامهٔ اصلی) طراحی شده است تا کتاب‌های حجیم پوشهٔ `data` را به‌صورت فایل‌های ZIP دسته‌بندی‌شده در **GitHub Releases** منتشر کنید.

---

## مرحلهٔ ۱: ساخت مخزن جدید در گیت‌هاب

۱. وارد حساب گیت‌هاب خود شوید (`https://github.com/new`).
۲. یک مخزن جدید و خالی بسازید؛ مثلاً با نام:
   - `farsi-md-books` (یا هر نام دلخواه دیگر، مثل `shamela-md-library`)
۳. نیازی به ساخت README یا gitignore هنگام ایجاد مخزن نیست.

---

## مرحلهٔ ۲: بسته‌بندی خودکار کتاب‌ها از پوشهٔ `data`

روی کامپیوتر خود، ترمینال یا PowerShell را داخل پوشهٔ `books-github-repo` باز کنید و دستور زیر را با مسیر پوشهٔ `data` و نام مخزن جدیدتان اجرا کنید:

```bash
node scripts/prepare-release.mjs --source "مسیر/پوشه/data" --repo "shoaib677HA/farsi-md-books" --tag "v1.0.0"
```

مثال در ویندوز:
```powershell
node scripts\prepare-release.mjs --source "D:\Ketabkhane\data" --repo "shoaib677HA/farsi-md-books" --tag "v1.0.0"
```

این اسکریپت به‌صورت خودکار کارهای زیر را انجام می‌دهد:
1. هر پوشهٔ دسته داخل `data` را به یک فایل `.zip` با نام لاتین استاندارد تبدیل می‌کند (در پوشهٔ `release-assets/`).
2. اگر حجم یک دسته بیش از ۱٫۸ گیگابایت باشد، آن را خودکار به چند بخش (`-part1.zip`, `-part2.zip`) تقسیم می‌کند تا در محدودیت ۲ گیگابایت گیت‌هاب به خطا نخورد.
3. کد امنیتی **SHA-256** هر فایل ZIP را محاسبه و در `SHA256SUMS.txt` ذخیره می‌کند.
4. فایل‌های `README.md`، `CATALOG.md` و `docs/catalog.json` را با آمار واقعی کتاب‌ها، حجم‌ها و لینک‌های مستقیم دانلود پر می‌کند.

---

## مرحلهٔ ۳: ارسال صفحه و مستندات به مخزن جدید گیت‌هاب

فایل‌های `.zip` در گیت کامیت نمی‌شوند (توسط `.gitignore` نادیده گرفته شده‌اند). فقط صفحهٔ مخزن و کاتالوگ را Push کنید:

```bash
cd books-github-repo
git init
git add .
git commit -m "docs: initial books library release v1.0.0"
git branch -M main
git remote add origin https://github.com/shoaib677HA/farsi-md-books.git
git push -u origin main
```

---

## مرحلهٔ ۴: بارگذاری فایل‌های ZIP در GitHub Releases

### روش اول: از طریق سایت گیت‌هاب (ساده و گرافیکی)
1. در صفحهٔ مخزن جدید، روی **Releases** ← **Create a new release** کلیک کنید.
2. در بخش **Tag** مقدار `v1.0.0` را بنویسید.
3. فایل‌های `.zip` داخل پوشهٔ `release-assets/` و فایل `SHA256SUMS.txt` را به بخش **Attach binaries** بکشید و رها کنید.
4. روی **Publish release** کلیک کنید.

### روش دوم: با ابزار خط فرمان GitHub CLI (`gh`)
```bash
gh release create v1.0.0 release-assets/*.zip SHA256SUMS.txt --title "نسخه v1.0.0" --notes "انتشار اولیهٔ کتاب‌های کتابخانه فارسی MD"
```

---

## اختیاری: فعال‌سازی صفحهٔ وب کاتالوگ (GitHub Pages)

این مخزن دارای یک صفحهٔ وب جست‌وجوپذیر در `docs/index.html` نیز هست:
1. در مخزن جدید گیت‌هاب به **Settings → Pages** بروید.
2. در بخش **Source** گزینهٔ `Deploy from a branch` و شاخهٔ `main` و پوشهٔ `/docs` را انتخاب کنید.
3. پس از چند لحظه صفحهٔ اختصاصی دانلود کتاب‌ها روی آدرس `https://shoaib677HA.github.io/farsi-md-books/` فعال می‌شود.
