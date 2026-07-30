# Running ArchSpace Fully Offline

By default this app loaded a few things from the internet on every page
load: Tailwind CSS (the styling engine — this is why the UI looked bare
without internet), Google Fonts, Chart.js (dashboard charts), and Quill
(the rich-text editor in Settings → Policies & Specifications).

The app now loads all of these from local files instead — you just need to
download them **once**, from any device with internet access, and drop them
into this project folder. After that, the app works completely offline,
forever (no more silent CDN dependency).

## 1. Tailwind CSS (required — this is what fixes the "very simple UI")

Download this single file:
- https://cdn.tailwindcss.com

Save it as:
```
static/js/tailwind.js
```

## 2. Chart.js (dashboard charts)

Download:
- https://cdn.jsdelivr.net/npm/chart.js@4.4.0/dist/chart.umd.min.js

Save it as:
```
static/js/chart.umd.min.js
```

## 3. Quill (rich-text editor for Terms & Conditions)

Download both:
- https://cdn.jsdelivr.net/npm/quill@2.0.2/dist/quill.js
- https://cdn.jsdelivr.net/npm/quill@2.0.2/dist/quill.snow.css

Save them as:
```
static/js/quill.js
static/css/quill.snow.css
```

## 4. Fonts (optional — the app looks fine without this, just uses your OS's default font instead)

If you want the exact Montserrat / Open Sans / Work Sans look:

1. Go to https://fonts.google.com, search for each of **Montserrat**,
   **Open Sans**, and **Work Sans**, and download each family.
2. Convert the weights below to `.woff2` (Google's download gives you
   `.ttf` — an online converter like https://cloudconvert.com/ttf-to-woff2
   works fine, or use the `fonttools` Python package if you have it).
3. Save the converted files into `static/fonts/` with these **exact**
   filenames (the CSS already references these names):

```
static/fonts/Montserrat-Medium.woff2      (weight 500)
static/fonts/Montserrat-SemiBold.woff2    (weight 600)
static/fonts/Montserrat-Bold.woff2        (weight 700)
static/fonts/Montserrat-ExtraBold.woff2   (weight 800)
static/fonts/OpenSans-Regular.woff2       (weight 400)
static/fonts/OpenSans-Medium.woff2        (weight 500)
static/fonts/OpenSans-SemiBold.woff2      (weight 600)
static/fonts/OpenSans-Bold.woff2          (weight 700)
static/fonts/WorkSans-Medium.woff2        (weight 500)
static/fonts/WorkSans-SemiBold.woff2      (weight 600)
static/fonts/WorkSans-Bold.woff2          (weight 700)
static/fonts/WorkSans-ExtraBold.woff2     (weight 800)
```

If you skip this step, nothing breaks — text just renders in your
operating system's default UI font (Segoe UI on Windows, San Francisco on
Mac, etc.), which still looks clean.

## That's it

Once steps 1–3 are done (step 4 is cosmetic only), restart the app and
everything — styling, fonts (or the fallback), charts, and the rich-text
editor — will work with zero internet connection, indefinitely.

### Quick checklist
- [ ] `static/js/tailwind.js` *(fixes the plain/unstyled look)*
- [ ] `static/js/chart.umd.min.js` *(dashboard charts)*
- [ ] `static/js/quill.js` + `static/css/quill.snow.css` *(Terms & Conditions editor)*
- [ ] `static/fonts/*.woff2` *(optional, cosmetic)*
