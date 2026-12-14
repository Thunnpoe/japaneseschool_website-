# Hikari Academy Website — Admin & Deployment Guide

This website is a **pure static information-sharing site** designed for **low security risk**, fast loading, and easy maintenance by an administrator when you publish it on your own domain.

---

## 1. File Structure

- `index.html` — Page layout and strict Content Security Policy (CSP).
- `css/styles.css` — Colors (matched to `images/logo.jpg`), responsive layout, Japanese/Myanmar typography.
- `data/content.js` — **Main admin file**: edit all Japanese (`ja`) & Myanmar (`my`) text, courses, teachers, gallery captions, and contact/Facebook links here.
- `js/app.js` — Safe DOM rendering, language switcher, and photo lightbox.
- `images/` — School logo (`images/logo.jpg`), hero classroom photo (`images/hero-classroom.jpg`), textbook photos (`images/books/`), and gallery photos (`images/gallery/`).
- `_headers` — Production HTTP security headers (automatically applied on Cloudflare Pages and Netlify).
- `robots.txt` — Search engine crawling policy.

---

## 2. How to Preview Locally

- **Quick preview:** Double-click `index.html` in File Explorer to open it directly in Chrome, Edge, or Firefox.
- **Local web server (optional):**
  ```powershell
  python -m http.server 8000
  ```
  Then open `http://localhost:8000` in your browser.

---

## 3. How to Update Content (`data/content.js`)

Open `data/content.js` in any text editor (VS Code, Notepad++, etc.). Every visible text item has both Japanese (`ja`) and Myanmar Unicode (`my`):

```js
title: {
  ja: '日本語のタイトル',
  my: 'မြန်မာဘာသာ ခေါင်းစဉ်'
}
```

### Checklist Before Going Live
1. **Replace Sample Contact Details** in the `contact` object inside `data/content.js`:
   - `email` — Your real school email address
   - `phone` & `viber` — Your real phone/Viber number
   - `facebookUrl`, `facebookHandle`, `messengerUrl` — Your real Facebook Page & Messenger URLs (`https://...`)
   - `address` & `mapUrl` — Your real campus address & Google Maps share link
2. **Update Intake Badge**:
   - In `meta.intakeBadge`, update the enrollment badge text (and remove the sample note) once real photos and contact details are in place.
3. **Update Courses, Textbook Photos & Instructors**:
   - In `courses`, update `level`, `title`, `duration`, `format` (In-person / Online), `fee`, `summary` (shown on the short card), `description` (shown in the popup), `highlights`, and `books` (multiple textbook photos per course: `{ image: 'images/books/...', title: { ja, my }, note: { ja, my } }`).
   - Save textbook cover photos into `images/books/`.
   - In `about.instructors`, update instructor `gender` (`'female'` or `'male'` for the avatar icon), names, roles, credentials, and bios.
4. **Replace Sample Photos**:
   - Save your real classroom photos into `images/` or `images/gallery/` (`.jpg`, `.png`, or `.webp`).
   - Update `src` in the `gallery` array in `data/content.js` (keep paths relative under `images/`, e.g. `'images/gallery/my-class.jpg'`).
   - To replace the logo, overwrite `images/logo.jpg` (or update the path in `index.html`).

> **Important:** Always type Myanmar text in **Unicode** (never Zawgyi) so it renders clearly across all phones and computers.

---

## 4. Recommended Low-Risk Domain Deployment

Because there is **no database, no login endpoint, and no server-side form handler**, there is no server software or database to hack or patch.

1. **Register your domain** (e.g., via Cloudflare Registrar, Namecheap, etc.).
2. **Host for free with automatic HTTPS** on **Cloudflare Pages** or **Netlify**:
   - Upload the entire `Hikari` folder (or connect a private GitHub repository).
   - Point your custom domain to the host and enable **Always Use HTTPS**.
   - Both Cloudflare Pages and Netlify automatically apply the `_headers` file (`Content-Security-Policy`, `X-Frame-Options: DENY`, `HSTS`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`).

---

## 5. Admin Security Checklist

- Enable **Two-Factor Authentication (2FA)** on your domain registrar, DNS/hosting account (Cloudflare/Netlify), GitHub, and school email/Facebook accounts.
- **Never store private student records** (IDs, phone numbers, exam scores, private documents) inside `data/content.js` or anywhere in this public folder.
- Always use `https://` for external links (`facebookUrl`, `messengerUrl`, `mapUrl`).
- After editing `data/content.js`, verify there are no syntax typos before uploading:
  ```powershell
  node --check data/content.js
  ```

---

## 6. Web Admin Panel (`/admin`) Setup Guide (Vercel & Netlify)

You can edit all Japanese/Myanmar text and upload photos directly at `https://your-site/admin` without touching code or GitHub. Changes are saved in **one atomic GitHub commit** so Netlify only runs **1 deploy** per publish.

### Step A: Create a Fine-Grained GitHub Token
1. Go to **GitHub → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
2. Set **Repository access** to **Only select repositories** and choose `Thunnpoe/japaneseschool_website-`.
3. Under **Repository permissions**, set **Contents** to **Read and write** (leave all other permissions off).
4. Copy the generated token (`github_pat_...`).

### Step B: Environment Variables (Same on Both Vercel and Netlify)
Add these 5 environment variables in your hosting dashboard:

| Variable | Example Value | Notes |
| :--- | :--- | :--- |
| `ADMIN_PASSWORD` | `YourStrongAdminPassword!` | Password used on `/admin` login screen |
| `SESSION_SECRET` | *(32+ random characters)* | Signs the `HttpOnly` login cookie (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) |
| `GITHUB_TOKEN` | `github_pat_...` | Fine-grained token from Step A |
| `GITHUB_REPO` | `Thunnpoe/japaneseschool_website-` | `owner/repo` format |
| `GITHUB_BRANCH` | `admin-test` *(Vercel test)* or `main` *(live)* | Branch that `/admin` commits to (defaults to `main`) |

### Step C: Testing Safely on Vercel First (0 Netlify Credits Used)
If Netlify is already connected to `main`, avoid triggering Netlify builds while testing on Vercel:
1. On GitHub, create a branch named `admin-test` from `main`.
2. In **Vercel → Project Settings → Environment Variables**, set `GITHUB_BRANCH` to `admin-test` (and add the other 4 variables), then redeploy Vercel.
   *(Alternatively, pause builds in Netlify under **Site configuration → Build & deploy → Stop builds** while testing.)*
3. Open `https://your-vercel-url.vercel.app/admin`, log in, edit text/photos, and click **Publish Changes**.
4. Verify the single commit appears on `admin-test` on GitHub and your Vercel preview updates.

### Step D: Switching to Netlify
1. In **Netlify → Site configuration → Environment variables**, add the exact same 5 variables (`GITHUB_BRANCH=main`).
2. Re-enable Netlify builds (if paused) and trigger a deploy.
3. Visit `https://your-site.netlify.app/admin` — `/api/*` automatically routes to Netlify Functions (`netlify/functions/*`) via `netlify.toml`.

