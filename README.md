# Luit Club

Official online website for **Luit Club** — Dibrugarh’s Sunday 5K community running collective.

- **Website**: <https://luitclub.github.io/>
- **Sunday 5K Registration**: <https://luitclub.github.io/register>
- **Sitemap**: <https://luitclub.github.io/sitemap.xml>

## Tags

`running-club` · `community-run` · `dibrugarh` · `assam` · `5k-run` · `liquid-glass` · `scroll-animations` · `cloudflare-workers` · `cloudflare-d1` · `github-pages` · `html5` · `css3` · `vanilla-javascript`

## Live Screenshots

Captured directly from <https://luitclub.github.io/> and <https://luitclub.github.io/register>:

### Hero & Club Overview

| Desktop Hero & Club Stats | Mobile Hero & Floating Bar | The Club (Compact Header) |
| :---: | :---: | :---: |
| ![Luit Club desktop hero and stats overview](screenshots/desktop-hero.jpg) | ![Luit Club mobile hero with Liquid Glass header and dock](screenshots/mobile-hero.jpg) | ![The Club section with compact scrolled logo header and 5K stats](screenshots/the-club.jpg) |

### Club Photos & Community Stories

| Sunday 5K Morning Photo | The Crew Section (`@luitclub`) | Crew Story Liquid Glass Modal |
| :---: | :---: | :---: |
| ![The Sunday 5K club runners photo in Dibrugarh](screenshots/sunday-5k-photo.jpg) | ![The Crew community story photo on luitclub.github.io](screenshots/crew-posts.jpg) | ![The Crew Showed Up photo open inside the Liquid Glass reader modal](screenshots/crew-photo-modal.jpg) |

### Registration Experience

| Liquid Glass Registration Popup | Dedicated Registration Page (`/register`) |
| :---: | :---: |
| ![Apple-style Liquid Glass registration popup modal over homepage](screenshots/registration-popup.jpg) | ![Dedicated /register page for Sunday 5K signups](screenshots/register-page.jpg) |

---

## Deploying via Cloudflare Pages & Custom Domain (Full Security Headers)

GitHub Pages does not process [`public/_headers`](public/_headers). The static site already carries interim `<meta http-equiv="Content-Security-Policy">` tags, and full HTTP headers (`Content-Security-Policy` with `frame-ancestors`, `X-Frame-Options`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `Cache-Control: no-store` on `/admin*`) activate automatically on Cloudflare:

### 1. Cloudflare Pages Setup
1. Log in to **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git** and select `Luitclub/luitclub.github.io` (`main` branch).
2. Set build settings:
   - **Framework preset**: `None`
   - **Build command**: *(leave blank)*
   - **Build output directory**: `public`
3. Deploy. Cloudflare Pages reads [`public/_headers`](public/_headers) automatically on every push.

### 2. Custom Domain & DNS Steps
1. Register or transfer your domain (e.g., `luitclub.in`) to Cloudflare DNS (or point your registrar's nameservers to the two Cloudflare nameservers assigned in your zone).
2. In **Cloudflare Pages → Custom domains**, add `luitclub.in` (and optionally `www.luitclub.in`); Cloudflare automatically creates the proxied `CNAME` record (orange cloud **Proxied**) and provisions an edge TLS certificate.
3. In **SSL/TLS → Overview**, set encryption mode to **Full (strict)**, and under **Edge Certificates** enable **Always Use HTTPS**, **Automatic HTTPS Rewrites**, and **HSTS** (`max-age=31536000; includeSubDomains`).
4. In **Workers & Pages → `luit-club` → Settings → Triggers / Routes**, bind `api.luitclub.in/*` (or route `/api/*`, `/uploads/*` on `luitclub.in/*`) to the Worker, then update `ALLOWED_ORIGIN` in `worker.js` + `API_BASE` in `public/*.js` to match the custom domain (`sitemap.xml` & `<link rel="canonical">` updated at switch time).
5. Enable **2FA / Passkeys** on both the **GitHub account** and **Cloudflare account** dashboards.


## Organiser sign-in

Sign in at /admin with the password. Within five minutes, select **Add fingerprint / passkey** and complete the device prompt. Sign in on the same hostname next time. The device may offer a fingerprint, face scan or PIN. Changing the password revokes all passkeys and sessions.

The browser bundle uses [ez-fingerprint](https://github.com/nittinbhagaaat/ez-fingerprint). The Worker implements its API with SimpleWebAuthn and creates the D1 tables automatically. GitHub Pages serves the checked-in bundle. Use Node 24 and pnpm 12 to rebuild and test.

```sh
pnpm install --frozen-lockfile
pnpm run build:fingerprint
node tests/passkey.test.mjs
node tests/security.test.mjs
```
