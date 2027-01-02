// src/utils/site-render.ts — turn a site definition into the pages a visitor gets.
// docs/website-assistant-plan.md §5.2. PURE: definition in, strings out. tests/site-render.test.ts.
//
// What every page this renders is guaranteed to have, because the definition gate
// (site-definition.ts) allows nothing else and this file adds nothing else:
//   · exactly one <h1>, a title, a search description, a canonical address and share tags;
//   · structured data saying what the business is (and FAQPage for its questions) — the things the
//     Mystery Shopper checks for, so a site we build starts by passing those checks;
//   · a mobile viewport and its own small stylesheet — NO JavaScript at all (the only <script> is
//     JSON-LD data), so there is nothing on a customer's site to break or to be exploited;
//   · every piece of text escaped; links are only what the gate allowed;
//   · a "Report this site" link in the footer — we host it, so anyone must be able to report abuse;
//   · on a draft preview, noindex and a robots.txt that disallows everything.
//   · forms (contact, sign-up — step 3b) are plain HTML that POST to the site's own /_form: they work
//     with no script at all. In the editor's preview they are drawn but switched off.

import { directionsUrl, openingHoursSpecification, openStatus, upcomingClosures, weekRows, whatsappUrl } from './business-hours';
import { formatDate } from './booking-time';
import type { SiteRenderReview, SiteRenderReviews } from './reviews';
import type { SiteRenderSocialFeed, SiteRenderSocialPost } from './site-social-feed';
import type { SiteBlogCard, SiteBlogIndex, SiteBlogPost, SiteRenderBlog } from './site-blog';
import type { SessionView } from './class-sessions';
import { LISTING_PATH, listingLd, listingsFor, type SiteRenderListing, type SiteRenderListings } from './site-listings';
import { productHomePage, productPagePath, productSections } from './site-product-page';
import { allOptionsSoldOut, optionPence, type ProductOptions } from './shop-options';
import { formatMoney } from './product-price';
import { BASKET_PATH, basketTotal, checkoutBlocker, WAITLIST_ACTION, type PricedLine } from './shop-basket';
import { EMAIL_FIELD, EMAIL_HINT, newsBoxLabel } from './shop-buyer-audience';
import { dietaryKey, dietaryMarks, dietaryWords } from './product-dietary';
import { STAY_PATH, staysFor, type SiteRenderStay, type SiteRenderStays, type StayPageView } from './site-stays';
import { describeCancellation } from './stay-quote';
import { STAY_AMENITIES } from './stay-clean';
import type { WeeklyHours } from './booking-availability';
import { BOLD, BULLET, INLINE_LINK, ITALIC, NUMBERED, SUBHEADING } from './site-rich-text';
import { contrastRatio, readableInkOn } from './brand-kit';
import { moneyVariants, type FieldMoney } from './form-currency';
import { BLOG_MENU_ID, BLOG_PATH, blogOn, buttonInk, inkOnMain, cleanHref, menuOf, socialSiteOf, switchOf, type SwitchProps, type TapCardsProps, type TapResultsProps, type Link, type Section, type SiteDefinition, type SitePageDef, type SiteTheme } from './site-definition';

/** What a sign-up section needs to draw one Form Builder form (form-definition.ts publicDefinition). */
export interface SiteSignupForm {
    content: { headline: string; intro: string; buttonLabel: string };
    fields: Array<{ id: string; type: string; label: string; placeholder: string; help: string; required: boolean; options: Array<{ value: string; label: string }>; money?: FieldMoney; fold?: true }>;
    /** What its folded optional questions sit under (form-definition.ts foldLabel). */
    foldLabel?: string;
    consent: { text: string; requireCheckbox: boolean };
    /** A two-step form (form-definition.ts secondStep): the page asks for the email; these come after. */
    secondStep?: { heading: string; intro: string; buttonLabel: string };
    /** Step two says to look for the confirmation email (double opt-in). */
    confirmByEmail?: boolean;
}

/** Where forms post, on the site's own origin (sites-host forwards it to site-serve.ts). */
export const FORM_ACTION = '/_form';
/** A product as drawn: from Business Information, never typed into the site (site-shop.ts SiteProduct). */
export interface SiteRenderProduct { id: number; name: string; description: string | null; price: string | null; buyPence: number | null; currency?: string; imageAssetId: number | null; durationMinutes?: number | null; dietary?: unknown; allergens?: string | null; stock?: number | null; options?: ProductOptions | null; }

/** "45 min", "1 hr", "1 hr 30 min". */
export function formatDuration(minutes: number): string {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return [h ? `${h} hr` : '', m ? `${m} min` : ''].filter(Boolean).join(' ');
}

/** A booking section's first step needs only this: the services (with duration) and the largest party. */
/** Business Information's hours and location, as the site needs them (bookings.ts businessSummary). */
export interface SiteRenderBusiness { timezone: string; weeklyHours: WeeklyHours; closures: Array<{ date: string; note?: string | null }>; visitAddress: string | null; whatsapp: string | null; }

export interface SiteRenderBooking { ready: boolean; services: Array<{ id: number; name: string; price: string | null; durationMinutes: number; deposit?: string | null }>; maxPartySize: number;
    /** Upcoming bookable class sessions (class-sessions.ts), for a 'class' booking section; absent = none loaded. */
    sessions?: SessionView[]; }

/** Where every booking step lives (booking-render.ts, served by site-serve.ts). */
export const BOOK_PATH = '/_book';
/** The booking link of its own (site-booking-page.ts): works even before the site is published. */
export const BOOKING_PAGE_PATH = '/book';

/** A customer's review page (site-review.ts): the link in a review request email. Its form posts to FORM_ACTION. */
export const REVIEW_PATH = '/_review';
/** "Post your event" — a visitor's form for a listings section (site-listing-post.ts); posts to /_form. */
export const LISTING_POST_PATH = '/_post';

// ── Classes and events (site-classes.ts) — drawn here so the page section and /_book share it. ──
/** /_book link to one session of this section (also used in the waitlist email). */
export const sessionLink = (sectionId: string, sessionId: number) => `${BOOK_PATH}?s=${encodeURIComponent(sectionId)}&sess=${sessionId}`;

/** "4 places left", "1 place left", "Full". */
export const placesText = (left: number) => (left <= 0 ? 'Full' : `${left} place${left === 1 ? '' : 's'} left`);

/** The timetable, grouped by day — what the page section and the /_book page both draw. */
export function timetableHtml(sessions: SessionView[], sectionId: string, opts: { preview?: boolean } = {}): string {
    const byDay = new Map<string, SessionView[]>();
    for (const s of sessions) byDay.set(s.dateText, [...(byDay.get(s.dateText) ?? []), s]);
    return [...byDay].map(([day, list]) => `<h3>${esc(day)}</h3><ul class="menu tt">${list.map((s) => {
        const action = opts.preview
            ? `<span class="fine">${esc(placesText(s.left))}</span>`
            : s.left > 0
                ? `<a class="btn s" href="${esc(sessionLink(sectionId, s.id))}">Book</a>`
                : `<a href="${esc(sessionLink(sectionId, s.id))}">Join the waitlist</a>`;
        return `<li><div class="mi"><span class="mn">${esc(s.timeText)} · ${esc(s.title)}${s.resourceName ? ` <span class="mt">with ${esc(s.resourceName)}</span>` : ''}${s.online ? ' <span class="mt">· online</span>' : ''}</span><span class="ml" aria-hidden="true"></span>${s.price ? `<span class="mp">${esc(s.price)}</span>` : ''}</div>
<p class="md">${opts.preview ? '' : `${esc(placesText(s.left))} · `}${action}</p></li>`;
    }).join('')}</ul>`).join('');
}

/** Where a Buy button posts (step 3c) — site-serve.ts starts a Stripe Checkout and redirects. */
export const BUY_ACTION = '/_buy';
/** The Delivery & returns page every selling site has (shop-settings.ts draws it; site-serve.ts serves it). */
export const SHOP_TERMS_PATH = '/delivery-returns';

/** Pence → "£12.50" ("£12" when whole). Sites sell in pounds sterling. */
export function formatPrice(pence: number): string {
    const pounds = pence / 100;
    return `£${Number.isInteger(pounds) ? pounds.toLocaleString('en-GB') : pounds.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** The page a form lands on afterwards — drawn by site-serve.ts in the site's own look. */
export const FORM_SENT_PATH = '/_sent';

export interface RenderContext {
    /** The site's own origin, e.g. https://willowbrook.bemoreswan.site — canonical URLs start here. */
    origin: string;
    /** A draft preview: noindex, and a banner saying it is not live. */
    preview: boolean;
    /** Where "Report this site" goes (our abuse form, carrying the site's id). */
    reportUrl: string;
    /** "Made with Be More Swan" link target; null leaves the credit out. */
    creditUrl: string | null;
    /** For the copyright line; defaults to now. */
    year?: number;
    /**
     * Where an internal link ('/', '/contact') really points. The live site leaves them as they are;
     * the editor's preview maps them onto its own preview address, so clicking around the preview
     * stays inside it instead of landing on the app.
     */
    pagePath?: (path: string) => string;
    /** Sign-up forms by audience_forms id, already checked to be this workspace's and active. */
    forms?: Record<number, SiteSignupForm>;
    /** When this page was drawn (ms) — a form posted back faster than a person could is a bot. */
    renderedAt?: number;
    /** The workspace's Stripe account can take payments — Buy buttons are drawn (live site only). */
    canSell?: boolean;
    /** Business Information products the products sections name (site-shop.ts loadSiteProducts). */
    products?: Record<number, SiteRenderProduct>;
    /** What a booking section can offer (bookings.ts loadBookingSetup, summarised); null = not set up. */
    booking?: SiteRenderBooking | null;
    /** Opening hours and where to find the business (Business Information) — the hours section and search data. */
    business?: SiteRenderBusiness | null;
    /** Audience ▸ Reviews (reviews.ts loadSiteReviews); null = no reviews section. */
    reviews?: SiteRenderReviews | null;
    /** Posts published through Be More Swan (site-social-feed.ts loadSiteSocialFeed); null = no social section. */
    socialFeed?: SiteRenderSocialFeed | null;
    /** The Blog Assistant's newest posts (site-blog.ts loadSiteBlogLatest); null = no blog_posts section on. */
    blog?: SiteRenderBlog | null;
    /** The workspace's published listings (site-listings.ts loadSiteListings); null = no listings section. */
    listings?: SiteRenderListings | null;
    /** Holiday lets and B&B rooms (site-stays.ts loadSiteStays); null = no stays section. */
    stays?: SiteRenderStays | null;
    /** The page's query string (without '?') on the live site — a listings section's ?category= filter. */
    query?: string;
    /** The basket (shop-basket.ts): on for a Shopkeeper workspace; id/count when this address carries ?b=. */
    basket?: { on: boolean; id: string | null; count: number } | null;
    /** "Tell me when it's back" can be offered (db/z-shop-waitlist.sql is on this database; shop-waitlist.ts). */
    waitlist?: boolean;
    /** "Now", for the Open-now badge (tests pass a fixed time). */
    now?: Date;
    /**
     * The public address of a library picture (signed, permanent — newsletterMediaUrl). Without it a
     * library picture is not drawn (it has no web address of its own).
     */
    assetUrl?: (assetId: number) => string | null;
}

export interface RenderedPage { status: 200 | 404; html: string; }

export function esc(v: unknown): string {
    return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
}

/** JSON for a <script type="application/ld+json"> block — `<` escaped so text can never close it. */
export function jsonLd(value: unknown): string {
    return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

const SYSTEM_SANS = 'system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';
const SYSTEM_SERIF = 'Georgia, Cambria, "Times New Roman", Times, serif';
/**
 * Lettering: a heading face and a body face. The device-font four draw exactly as before; the
 * pairings use open-licence fonts we host ourselves at /site-fonts (the app serves them for the
 * preview, sites-host/public for live sites) — never Google's servers, so no visitor's address
 * goes to a third party. `faces` are the files to load; variable fonts, one file each.
 */
export interface FontPair { label: string; heading: string; body: string; weight: number; upper?: boolean; tracking?: string; faces: string[]; }
const face = (name: string, fallback: string) => `"${name}", ${fallback}`;
export const FONT_PAIRS: Record<SiteTheme['font'], FontPair> = {
    sans: { label: 'Clean (sans-serif)', heading: SYSTEM_SANS, body: SYSTEM_SANS, weight: 700, faces: [] },
    system: { label: 'Device default', heading: SYSTEM_SANS, body: SYSTEM_SANS, weight: 700, faces: [] },
    serif: { label: 'Classic (serif)', heading: SYSTEM_SERIF, body: SYSTEM_SERIF, weight: 700, faces: [] },
    rounded: { label: 'Friendly (rounded)', heading: 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", sans-serif', body: 'ui-rounded, "SF Pro Rounded", system-ui, -apple-system, "Segoe UI", sans-serif', weight: 700, faces: [] },
    editorial: { label: 'Editorial — Fraunces & Inter', heading: face('Fraunces', SYSTEM_SERIF), body: face('Inter', SYSTEM_SANS), weight: 600, tracking: '-0.01em', faces: ['fraunces', 'inter'] },
    classic: { label: 'Timeless — Playfair Display & Lora', heading: face('Playfair Display', SYSTEM_SERIF), body: face('Lora', SYSTEM_SERIF), weight: 600, faces: ['playfair-display', 'lora'] },
    elegant: { label: 'Elegant — Cormorant Garamond & Work Sans', heading: face('Cormorant Garamond', SYSTEM_SERIF), body: face('Work Sans', SYSTEM_SANS), weight: 500, tracking: '0.005em', faces: ['cormorant-garamond', 'work-sans'] },
    modern: { label: 'Modern — Manrope', heading: face('Manrope', SYSTEM_SANS), body: face('Manrope', SYSTEM_SANS), weight: 800, tracking: '-0.02em', faces: ['manrope'] },
    bold: { label: 'Bold — Oswald & Inter', heading: face('Oswald', SYSTEM_SANS), body: face('Inter', SYSTEM_SANS), weight: 600, upper: true, tracking: '0.02em', faces: ['oswald', 'inter'] },
    friendly: { label: 'Warm & friendly — Nunito', heading: face('Nunito', SYSTEM_SANS), body: face('Nunito', SYSTEM_SANS), weight: 800, faces: ['nunito'] },
    tech: { label: 'Crisp — Space Grotesk & Inter', heading: face('Space Grotesk', SYSTEM_SANS), body: face('Inter', SYSTEM_SANS), weight: 600, tracking: '-0.02em', faces: ['space-grotesk', 'inter'] },
    warm: { label: 'Boutique — DM Serif Display & Work Sans', heading: face('DM Serif Display', SYSTEM_SERIF), body: face('Work Sans', SYSTEM_SANS), weight: 400, faces: ['dm-serif-display', 'work-sans'] },
    expressive: { label: 'Expressive — Unbounded & Onest', heading: face('Unbounded', SYSTEM_SANS), body: face('Onest', SYSTEM_SANS), weight: 800, tracking: '-0.02em', faces: ['unbounded', 'onest'] },
    characterful: { label: 'Characterful — Bricolage Grotesque & Onest', heading: face('Bricolage Grotesque', SYSTEM_SANS), body: face('Onest', SYSTEM_SANS), weight: 700, tracking: '-0.02em', faces: ['bricolage-grotesque', 'onest'] },
    geometric: { label: 'Geometric — Outfit', heading: face('Outfit', SYSTEM_SANS), body: face('Outfit', SYSTEM_SANS), weight: 700, tracking: '-0.01em', faces: ['outfit'] },
    startup: { label: 'Fresh — Plus Jakarta Sans', heading: face('Plus Jakarta Sans', SYSTEM_SANS), body: face('Plus Jakarta Sans', SYSTEM_SANS), weight: 800, tracking: '-0.02em', faces: ['plus-jakarta-sans'] },
    arty: { label: 'Arty — Syne & Inter', heading: face('Syne', SYSTEM_SANS), body: face('Inter', SYSTEM_SANS), weight: 800, faces: ['syne', 'inter'] },
    poster: { label: 'Confident — Montserrat', heading: face('Montserrat', SYSTEM_SANS), body: face('Montserrat', SYSTEM_SANS), weight: 800, tracking: '-0.01em', faces: ['montserrat'] },
    soft: { label: 'Soft modern — Sora & Inter', heading: face('Sora', SYSTEM_SANS), body: face('Inter', SYSTEM_SANS), weight: 700, tracking: '-0.02em', faces: ['sora', 'inter'] },
};
const FACE_NAMES: Record<string, { family: string; weights: string }> = {
    fraunces: { family: 'Fraunces', weights: '100 900' }, inter: { family: 'Inter', weights: '100 900' },
    'playfair-display': { family: 'Playfair Display', weights: '400 900' }, lora: { family: 'Lora', weights: '400 700' },
    'cormorant-garamond': { family: 'Cormorant Garamond', weights: '300 700' }, 'work-sans': { family: 'Work Sans', weights: '100 900' },
    manrope: { family: 'Manrope', weights: '200 800' }, oswald: { family: 'Oswald', weights: '200 700' },
    nunito: { family: 'Nunito', weights: '200 1000' }, 'space-grotesk': { family: 'Space Grotesk', weights: '300 700' },
    'dm-serif-display': { family: 'DM Serif Display', weights: '400' },
    unbounded: { family: 'Unbounded', weights: '200 900' }, onest: { family: 'Onest', weights: '100 900' },
    'bricolage-grotesque': { family: 'Bricolage Grotesque', weights: '200 800' }, outfit: { family: 'Outfit', weights: '100 900' },
    'plus-jakarta-sans': { family: 'Plus Jakarta Sans', weights: '200 800' }, syne: { family: 'Syne', weights: '400 800' },
    montserrat: { family: 'Montserrat', weights: '100 900' }, sora: { family: 'Sora', weights: '100 800' },
};
/** Where the font files are: the same path on the app (preview) and on every site's own address. */
export const SITE_FONTS_PATH = '/site-fonts';
const SPACING: Record<NonNullable<SiteTheme['spacing']>, string> = { compact: '44px', regular: '64px', airy: '104px' };
/** a blended with b: t = 0 is a, 1 is b. Hex in, hex out. */
function mixHex(a: string, b: string, t: number): string {
    const n = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const [x, y] = [n(a), n(b)];
    return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
}
const RADIUS: Record<SiteTheme['radius'], string> = { none: '0', small: '4px', medium: '10px', large: '18px' };

/** The stylesheet: tokens from the theme, nothing else. Hex colours only (the gate made sure). */
export function themeCss(theme: SiteTheme): string {
    const ink = buttonInk(theme);
    const pair = FONT_PAIRS[theme.font] || FONT_PAIRS.sans;
    const faces = pair.faces.map((f) => `@font-face{font-family:"${FACE_NAMES[f].family}";src:url(${SITE_FONTS_PATH}/${f}.woff2) format("woff2");font-weight:${FACE_NAMES[f].weights};font-style:normal;font-display:swap}`).join('');
    const tint = theme.accentColor ? mixHex(theme.backgroundColor, theme.accentColor, 0.14) : null;
    // The second colour paints the call-to-action button only where it can be told apart from the band.
    const second = theme.secondaryColor && contrastRatio(theme.secondaryColor, theme.primaryColor) >= 1.6 ? theme.secondaryColor : null;
    const secondCss = second ? `.cta .btn{background:${second};color:${readableInkOn(second)}}` : '';
    // The 2026-11-08 design settings — each only when set, so older sites draw exactly as before.
    const headInk = !theme.headerColor ? '' : theme.headerColor === theme.primaryColor ? ink : readableInkOn(theme.headerColor);
    const extra = [
        // A soft wash from the main colour into the second (or the tint), always light enough for the text.
        `.grad{background:linear-gradient(135deg,${mixHex(theme.backgroundColor, theme.primaryColor, 0.16)},${mixHex(theme.backgroundColor, theme.secondaryColor || theme.accentColor || theme.primaryColor, 0.22)})}`,
        `.card>.ci{display:block;width:calc(100% + 2*var(--cp));max-width:none;margin:calc(-1*var(--cp)) calc(-1*var(--cp)) 16px;aspect-ratio:3/2;object-fit:cover;border-radius:var(--r) var(--r) 0 0}`,
        // Outlined on the page's own background only: on a coloured band (CTA, brand band, banner or
        // cover hero) the outline would be the band's colour, so the solid button stays there.
        theme.buttonStyle === 'outline' ? ':where(section:not(.band):not(.inv):not(.cta):not(.banner):not(.cover)) .btn:not(.s){background:transparent;color:var(--p);border:2px solid var(--p)}' : '',
        theme.buttonStyle === 'pill' ? '.btn{border-radius:999px}' : '',
        theme.cardStyle === 'shadow' ? '.card{border-color:transparent;box-shadow:0 1px 2px rgba(0,0,0,.06),0 10px 28px rgba(0,0,0,.09)}' : '',
        theme.cardStyle === 'flat' ? '.card{border:0;background:transparent;--cp:0px}.card>.ci{border-radius:var(--r)}' : '',
        theme.headingColor ? `h1,h2,h3{color:${theme.headingColor}}.band h1,.band h2,.band h3,.hero.banner h1,.hero.cover h1,.cta h2{color:inherit}` : '',
        theme.headerColor ? `.hd{background:${theme.headerColor};color:${headInk};border-bottom-color:transparent}.hd .brand,.hd .nav>li>a,.hd .nav a[aria-current=page]{color:${headInk}}.hd .nav .sub a{color:var(--t)}@media(max-width:720px){.hd .nav .sub a{color:${headInk}}}` : '',
        theme.footerColor ? `.ft{background:${theme.footerColor};color:${readableInkOn(theme.footerColor)};opacity:1;border-top-color:transparent}` : '',
    ].join('');
    return `${faces}:root{--p:${theme.primaryColor};--t:${theme.textColor};--b:${theme.backgroundColor};--ink:${ink};--r:${RADIUS[theme.radius]};--f:${pair.body};--hf:${pair.heading};--hw:${pair.weight};--sp:${SPACING[theme.spacing ?? 'regular']}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{margin:0;font-family:var(--f);color:var(--t);background:var(--b);line-height:1.6;font-size:17px}
img{max-width:100%;height:auto;display:block}a{color:var(--p)}h1,h2,h3{line-height:1.2;margin:0 0 .5em;font-family:var(--hf);font-weight:var(--hw)${pair.upper ? ';text-transform:uppercase' : ''}${pair.tracking ? `;letter-spacing:${pair.tracking}` : ''}}.brand{font-family:var(--hf)}h1{font-size:clamp(2rem,5vw,3.2rem)}h2{font-size:clamp(1.5rem,3.5vw,2.2rem)}h3{font-size:1.15rem}
p{margin:0 0 1em}.rt{margin:0 0 1em;padding-left:1.4em}.rt li{margin:.25em 0}.w{max-width:1080px;margin:0 auto;padding:0 20px}.n{max-width:760px}
.hd{border-bottom:1px solid rgba(0,0,0,.08)}.hd .w{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding-top:14px;padding-bottom:14px}
.brand{font-weight:800;font-size:1.15rem;text-decoration:none;color:var(--t)}.brand img{max-height:40px;width:auto}
.nav{display:flex;flex-wrap:wrap;gap:4px 18px;margin:0;padding:0;list-style:none}.nav a{text-decoration:none;color:var(--t);font-weight:600;font-size:.95rem}.nav a[aria-current=page]{color:var(--p)}
.hd{position:relative;z-index:30}.nav li{position:relative}.nav .sub{list-style:none;margin:0;padding:6px 0;display:none;position:absolute;left:-14px;top:100%;width:max-content;min-width:200px;max-width:320px;background:var(--b);border:1px solid rgba(0,0,0,.1);border-radius:var(--r);box-shadow:0 10px 28px rgba(0,0,0,.1)}.nav .sub a{display:block;padding:7px 14px;font-weight:500}.nav .has-sub>a::after{content:"▾";font-size:.7em;margin-left:5px}.nav .has-sub:hover>.sub,.nav .has-sub:focus-within>.sub{display:block}
@media(max-width:720px){.nav .has-sub{flex-basis:100%}.nav .sub{display:block;position:static;min-width:0;border:0;box-shadow:none;background:none;padding:2px 0 4px 12px}.nav .sub a{padding:2px 0;font-size:.9rem}.nav .has-sub>a::after{content:none}}
section{padding:var(--sp) 0}.alt{background:${tint ?? 'rgba(0,0,0,.035)'}}
.hd.ctr .w{flex-direction:column;justify-content:center;gap:10px;padding-top:22px}.hd.ctr .brand{font-size:1.5rem}.hd.ctr .nav{justify-content:center}
.btn{display:inline-block;padding:12px 22px;border-radius:var(--r);background:var(--p);color:var(--ink);font-weight:700;text-decoration:none;margin:4px 8px 4px 0}.btn.s{background:transparent;color:var(--p);border:2px solid var(--p)}
.hero{text-align:center}.hero .eb{text-transform:uppercase;letter-spacing:.08em;font-weight:700;font-size:.8rem;color:var(--p);margin-bottom:.8em}.hero .sub{font-size:1.2rem;max-width:680px;margin:0 auto 1.4em;opacity:.85}
.hero.split .w{display:grid;gap:32px;align-items:center;text-align:left}@media(min-width:800px){.hero.split .w{grid-template-columns:1.1fr 1fr}}.hero.split .sub{margin-left:0}
.hero.banner{background:var(--p);color:var(--ink)}.hero.banner .eb,.hero.banner a.btn.s{color:var(--ink);border-color:var(--ink)}.hero.banner .btn:not(.s){background:var(--ink);color:var(--p)}
.hero img{border-radius:var(--r);margin:24px auto 0}.hero.split img{margin:0}
.hero.cover{position:relative;overflow:hidden;color:#fff;background:#1a1a1a;min-height:min(78vh,720px);display:flex;align-items:center;padding:calc(var(--sp) + 40px) 0}
.hero.cover .bg{position:absolute;inset:0;width:100%;height:100%;max-width:none;object-fit:cover;margin:0;border-radius:0}
.hero.cover::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,rgba(0,0,0,.28),rgba(0,0,0,.58))}
.hero.cover .w{position:relative;z-index:1;width:100%}.hero.cover h1{font-size:clamp(2.4rem,6.2vw,4.6rem);color:#fff}.hero.cover .eb{color:#fff;opacity:.9}.hero.cover .sub{opacity:.95}
.hero.cover a.btn.s{color:#fff;border-color:#fff}.hero.cover video.bg{background:transparent}
.grid{display:grid;gap:24px;margin-top:28px}@media(min-width:700px){.grid{grid-template-columns:repeat(auto-fit,minmax(240px,1fr))}}
.card{--cp:22px;border:1px solid rgba(0,0,0,.08);border-radius:var(--r);padding:var(--cp);background:var(--b);overflow:hidden}.card>.more{display:inline-block;margin-top:6px;font-weight:700}.num{display:inline-flex;width:34px;height:34px;border-radius:50%;background:var(--p);color:var(--ink);align-items:center;justify-content:center;font-weight:800;margin-bottom:10px}
.intro{max-width:680px;opacity:.85}details{border:1px solid rgba(0,0,0,.1);border-radius:var(--r);padding:14px 18px;margin:10px 0;background:var(--b)}summary{cursor:pointer;font-weight:700}.fo>div{display:grid;gap:14px;margin-top:14px}.fo:has(:user-invalid)::details-content{content-visibility:visible;height:auto}details p{margin:.6em 0 0}
.cta{text-align:center}.cta .box{background:var(--p);color:var(--ink);border-radius:var(--r);padding:44px 24px}.cta .btn{background:var(--ink);color:var(--p)}${secondCss}${extra}
.ft{border-top:1px solid rgba(0,0,0,.08);padding:28px 0;font-size:.85rem;opacity:.85}.ft .w{display:flex;flex-wrap:wrap;gap:8px 20px;justify-content:space-between}.ft a{color:inherit}
.pv{background:#111;color:#fff;text-align:center;font-size:.85rem;padding:8px}
.stars{color:#f59e0b;letter-spacing:1px}.stars .off{color:rgba(0,0,0,.15)}.rv{margin:0}.rv blockquote{margin:8px 0}.rv figcaption{font-size:.95rem}.rsum{margin:8px 0 0}
.sp{margin:0;padding:0;overflow:hidden;display:flex;flex-direction:column}.sp img,.sp video{width:100%;aspect-ratio:1/1;object-fit:cover;margin:0;border-radius:0}.sp .spb{padding:18px 20px 20px;display:flex;flex-direction:column;gap:8px;flex:1}.sp .spt{margin:0;white-space:normal}.sp .spt p{margin:0 0 .5em}.sp .spl{margin-top:auto;font-size:.9rem;display:flex;flex-wrap:wrap;gap:4px 12px}
.bp{margin:0;padding:0;overflow:hidden;display:flex;flex-direction:column}.bp img{width:100%;aspect-ratio:16/9;object-fit:cover;margin:0;border-radius:0}.bp .bpb{padding:18px 20px 20px;display:flex;flex-direction:column;gap:6px;flex:1}.bp h2,.bp h3{margin:0;font-size:1.2rem}.bp h2 a,.bp h3 a{color:var(--t);text-decoration:none}.bp h2 a:hover,.bp h3 a:hover{color:var(--p)}.bp p{margin:0}.bp .more{margin-top:auto;font-weight:700}
.art{max-width:760px}.art .meta{opacity:.75;font-size:.9rem}.art .hero-img{border-radius:var(--r);margin:20px 0 28px}.art .body img{border-radius:var(--r);margin:1em 0}.art .body h2{margin-top:1.4em}.art .body h3{margin-top:1.2em}.art .body blockquote{border-left:4px solid var(--p);margin:1em 0;padding:.2em 0 .2em 1em;opacity:.9}.art .body pre{overflow:auto;padding:12px;background:rgba(0,0,0,.05);border-radius:var(--r)}.art .body table{border-collapse:collapse;width:100%;display:block;overflow-x:auto}.art .body td,.art .body th{border:1px solid rgba(0,0,0,.12);padding:6px 10px}.art .tags{display:flex;flex-wrap:wrap;gap:6px;list-style:none;padding:0;margin:24px 0 0}.art .tags li{background:rgba(0,0,0,.05);border-radius:999px;padding:4px 12px;font-size:.85rem}.pager{display:flex;justify-content:space-between;gap:12px;margin-top:32px}
.gal{gap:12px}@media(max-width:699px){.gal{grid-template-columns:repeat(2,minmax(0,1fr))}}@media(min-width:700px){.gal{grid-template-columns:repeat(auto-fill,minmax(220px,1fr))}}.gi{margin:0}.gi a{display:block}.gi img{display:block;width:100%;border-radius:var(--r)}.gal.sq img{aspect-ratio:1/1;object-fit:cover}.gal.nat{align-items:start}.gi figcaption{font-size:.85rem;margin-top:6px;opacity:.8}
.dm{font-size:.75rem;font-weight:700;letter-spacing:.02em;opacity:.75;white-space:nowrap}.al{font-style:italic}
.menu{list-style:none;padding:0;margin:8px 0 0}.menu li{padding:10px 0;border-bottom:1px solid rgba(0,0,0,.08)}.mi{display:flex;align-items:baseline;gap:8px}.mn{font-weight:600}.mt{font-weight:400;font-size:.85rem;opacity:.7;white-space:nowrap}.ml{flex:1;min-width:16px;border-bottom:1px dotted currentColor;opacity:.35}.mp{font-weight:700;white-space:nowrap}.md{margin:4px 0 0;font-size:.92rem;opacity:.8}.mnote{margin-top:20px}.tt+h3{margin-top:24px}
.badge{display:inline-block;padding:6px 12px;border-radius:999px;font-size:.9rem}.badge.on{background:#dcfce7;color:#14532d}.badge.off{background:#f3f4f6;color:#1f2937}
.hrs{border-collapse:collapse;margin:8px 0 12px;min-width:min(100%,360px)}.hrs th{text-align:left;font-weight:600;padding:6px 24px 6px 0}.hrs td{padding:6px 0}.hrs tr.today{font-weight:800}.hrs tr+tr{border-top:1px solid rgba(0,0,0,.08)}
address{font-style:normal;margin:0 0 12px}
html{scroll-behavior:smooth}section[id]{scroll-margin-top:12px}
.band{background:var(--p);color:var(--ink)}.band a:not(.btn){color:var(--ink)}.band .card,.band details{color:var(--t)}.band .btn{background:var(--ink);color:var(--p)}
@media(min-width:700px){.grid.c2{grid-template-columns:repeat(2,minmax(0,1fr))}.grid.c3{grid-template-columns:repeat(3,minmax(0,1fr))}}
.ha-c{text-align:center}.ha-r{text-align:right}:is(.ha-c,.ha-r)>:is(ul,ol){list-style-position:inside;padding-left:0}.tx{display:grid;gap:28px;align-items:center}.tx img{border-radius:var(--r)}@media(min-width:800px){.tx{grid-template-columns:1fr 1fr}.tx.left img{order:0}.tx.right img{order:2}}
video{display:block;width:100%;height:auto;max-width:100%;border-radius:var(--r);background:#000}.hero video{margin:24px auto 0}.hero.split video{margin:0}.gal.sq video{aspect-ratio:1/1;object-fit:cover}@media(min-width:800px){.tx.left video{order:0}.tx.right video{order:2}}
.fm{display:grid;gap:14px;margin-top:20px;max-width:560px}.fm label{display:grid;gap:4px;font-weight:600;font-size:.95rem}.fm .opt{display:flex;gap:8px;align-items:flex-start;font-weight:400}
.fm input:not([type=checkbox]):not([type=radio]),.fm textarea,.fm select{font:inherit;color:var(--t);background:var(--b);border:1px solid rgba(0,0,0,.25);border-radius:var(--r);padding:10px 12px;width:100%}
.fm fieldset{border:0;padding:0;margin:0;display:grid;gap:6px}.fm legend{font-weight:600;font-size:.95rem;margin-bottom:4px}.fm .help,.fm .fine{font-size:.85rem;opacity:.8;font-weight:400;margin:0}
.lf{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 0}.lf a{border:1px solid rgba(0,0,0,.18);border-radius:999px;padding:6px 14px;text-decoration:none;color:var(--t);font-size:.92rem}.lf a[aria-current]{background:var(--p);color:var(--ink);border-color:var(--p)}.lcat{text-transform:uppercase;letter-spacing:.06em;font-weight:700}.when{font-weight:700}
.ls{list-style:none;padding:0;margin:24px 0 0;display:grid;gap:14px}.lr{display:flex;gap:16px;align-items:flex-start;border-bottom:1px solid rgba(0,0,0,.08);padding-bottom:14px}.lr img{width:112px;aspect-ratio:4/3;object-fit:cover;border-radius:var(--r);flex-shrink:0}.lr h2,.lr h3{margin:0;font-size:1.15rem}.lr p{margin:4px 0 0}.lr h2 a,.lr h3 a{color:var(--t)}
.li .facts{display:grid;gap:6px;margin:16px 0 20px;padding:16px 18px;border-radius:var(--r);background:rgba(0,0,0,.04)}.li .facts p{margin:0}
.pr .opts{list-style:none;padding:0;margin:12px 0 20px;display:grid;gap:10px}.pr .opts li{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px;border-radius:var(--r);background:rgba(0,0,0,.04)}.pr .opts form{margin:0}.pr .basket li{align-items:flex-start}.pr .waitlist{display:grid;gap:8px;max-width:420px;margin:0 0 16px}.pr .waitlist label{display:grid;gap:6px;font-weight:600}.pr .waitlist input[type=email]{font:inherit;font-weight:400;padding:10px 12px;border:1px solid rgba(0,0,0,.3);border-radius:var(--r)}.pr .waitlist .btn{justify-self:start}.pr [data-basket-news]{margin:0 0 16px}.pr [data-basket-news-email]{display:grid;gap:6px;margin-top:10px;max-width:420px}.pr [data-basket-news-email] input{font:inherit;padding:10px 12px;border:1px solid rgba(0,0,0,.3);border-radius:var(--r)}.pr [data-basket-news]:not(:has(input[type=checkbox]:checked)) [data-basket-news-email]{display:none}.pr .basket .qty select{margin:0 6px}.basket-link{margin-top:16px}
.fm button{border:0;cursor:pointer;font:inherit;justify-self:start}.fm button[disabled]{opacity:.6;cursor:not-allowed}.hp{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}
.st .facts{display:flex;flex-wrap:wrap;gap:6px 18px;margin:12px 0 18px;padding:14px 18px;border-radius:var(--r);background:rgba(0,0,0,.04)}.st .facts span{white-space:nowrap}.st .price{font-weight:700;font-size:1.1rem}
.st .pics{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:20px 0}.st .pics img{border-radius:var(--r);width:100%;aspect-ratio:3/2;object-fit:cover}.st .pics img:first-child{grid-column:1/-1}@media(min-width:700px){.st .pics{grid-template-columns:2fr 1fr 1fr}.st .pics img:first-child{grid-column:auto;grid-row:span 2;height:100%}}.st .fm{margin-bottom:36px}.st h2{margin-top:1.6em}
.st .am{columns:2 180px;padding-left:1.1em;margin:8px 0 20px}.cals{display:grid;gap:24px;margin:14px 0}@media(min-width:700px){.cals{grid-template-columns:1fr 1fr}}
.cal{width:100%;border-collapse:collapse;table-layout:fixed;font-size:.92rem}.cal caption{font-weight:700;text-align:left;padding-bottom:6px}.cal th{font-weight:600;font-size:.8rem;opacity:.7;padding:4px 0}.cal td{text-align:center;padding:2px}
.cal td span,.cal td a{display:block;padding:7px 0;border-radius:var(--r)}.cal td a{background:rgba(0,0,0,.05);color:var(--t);text-decoration:none;font-weight:600}.cal td a:hover{background:var(--p);color:var(--ink)}.cal .gone{opacity:.35;text-decoration:line-through}.cal .past{opacity:.3}
.calnav{display:flex;justify-content:space-between;gap:12px}.qt{width:100%;border-collapse:collapse;margin:12px 0}.qt td{padding:7px 0;border-bottom:1px solid rgba(0,0,0,.08)}.qt td:last-child{text-align:right;white-space:nowrap}.qt tr.tot td{font-weight:700;border-bottom:0}`;
}

/**
 * Words in, paragraphs out — escaped, with the marks site-rich-text.ts allows: [words](address)
 * links, through the same gate as buttons (an address that isn't safe, or a page that doesn't exist,
 * draws the words alone), "### " subheading lines, **bold**, *italics*, and bullet ("- ") and numbered
 * ("1. ") list lines. `rich: false` (other people's words: reviews, social captions) keeps links and
 * paragraphs only, so a "*" someone typed is never read as formatting.
 */
const emphasis = (html: string) => html.replace(BOLD, '<strong>$1</strong>').replace(ITALIC, '<em>$1</em>');
const inline = (text: string, rich = true) => {
    const plain = (t: string) => (rich ? emphasis(esc(t)) : esc(t)).replace(/\n/g, '<br>');
    let out = '';
    let last = 0;
    for (const m of text.matchAll(INLINE_LINK)) {
        out += plain(text.slice(last, m.index));
        const to = cleanHref(m[2]);
        const ok = to && (!to.startsWith('/') || pagePaths.has(to.split(/[?#]/)[0]));
        out += ok ? `<a href="${esc(href(to!))}">${plain(m[1])}</a>` : plain(m[1]);
        last = (m.index ?? 0) + m[0].length;
    }
    return out + plain(text.slice(last));
};
/** One paragraph's lines: runs of list lines become <ul>/<ol>, the lines between them a <p>. */
const block = (p: string) => {
    let out = '';
    let words: string[] = [];
    let list: { tag: 'ul' | 'ol'; start: number; items: string[] } | null = null;
    const endWords = () => { if (words.length) out += `<p>${inline(words.join('\n'))}</p>`; words = []; };
    const endList = () => {
        if (list) out += `<${list.tag} class="rt"${list.tag === 'ol' && list.start !== 1 ? ` start="${list.start}"` : ''}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`;
        list = null;
    };
    for (const line of p.split('\n')) {
        const b = line.match(BULLET);
        const n = b ? null : line.match(NUMBERED);
        const tag = b ? 'ul' : n ? 'ol' : null;
        if (!tag) { endList(); words.push(line); continue; }
        endWords();
        if (!list || list.tag !== tag) { endList(); list = { tag, start: n ? Number(n[1]) : 1, items: [] }; }
        list.items.push(line.slice((b ?? n)![0].length));
    }
    endWords();
    endList();
    return out;
};
const paragraphs = (text: string, rich = true) => text.split(/\n{2,}/).map((p) => {
    const sub = p.match(SUBHEADING);
    if (sub) return `<h3>${rich ? emphasis(esc(sub[1])) : esc(sub[1])}</h3>`;
    return rich ? block(p) : `<p>${inline(p, false)}</p>`;
}).join('');
/** Set per render call — the site's own page addresses, so an inline link to a missing page draws as words. */
let pagePaths = new Set<string>(['/']);
const setPagePaths = (def: SiteDefinition) => {
    pagePaths = new Set(def.pages.map((p) => (p.slug ? `/${p.slug}` : '/')));
    if (blogOn(def)) pagePaths.add(BLOG_PATH);
};

/** Set per render call (renderSitePage) — internal links go through the context's pagePath. */
let mapPath: (path: string) => string = (p) => p;
/** Set per render call — library pictures (assetId) resolve through the context's assetUrl. */
let assetUrlOf: (id: number) => string | null = () => null;
/** Where a picture loads from: its library link, else its web address; '' when it has neither. */
export function imageSrc(img: { url: string; assetId?: number | null } | null | undefined): string {
    if (!img) return '';
    if (img.assetId) return assetUrlOf(img.assetId) || '';
    return img.url || '';
}
/**
 * A library picture, or a library video (Image.video, set from the asset by markVideos): silent and
 * looping, as a picture would sit there, but with the browser's own controls so a visitor can pause
 * it — moving content that can't be stopped fails WCAG 2.2.2, and the site runs no script of its own.
 */
function mediaHtml(img: { alt: string; video?: boolean }, src: string, loading: 'eager' | 'lazy', cls = ''): string {
    const c = cls ? ` class="${cls}"` : '';
    if (img.video) return `<video${c} src="${esc(src)}" autoplay muted loop playsinline controls controlslist="nodownload noplaybackrate" disablepictureinpicture preload="${loading === 'eager' ? 'auto' : 'metadata'}" aria-label="${esc(img.alt)}" title="${esc(img.alt)}"></video>`;
    return `<img${c} src="${esc(src)}" alt="${esc(img.alt)}" loading="${loading}">`;
}
function logoSrc(theme: SiteTheme): string {
    return theme.logoAssetId ? (assetUrlOf(theme.logoAssetId) || theme.logoUrl || '') : (theme.logoUrl || '');
}
/** Set per render call — forms are drawn live, or switched off in the preview. */
let reviewsData: SiteRenderReviews | null = null;
/** Set per render call — the social posts a social_feed section may show. */
let socialFeedData: SiteRenderSocialFeed | null = null;
/** Set per render call — the listings a listings section may show, and the category picked in its filter. */
let listingsData: SiteRenderListings | null = null;
let listingPicked: string | null = null;
let staysData: SiteRenderStays | null = null;
/** Set per render call — the blog posts a blog_posts section may show, and whether the blog is on. */
let blogData: { latest: SiteRenderBlog | null; on: boolean } = { latest: null, on: false };
/** Which posts a social_feed section shows: those that went to one of its platforms (none ticked = all), newest first. */
export function feedPostsFor(feed: SiteRenderSocialFeed | null | undefined, platforms: string[], count: number): SiteRenderSocialPost[] {
    const all = feed?.posts ?? [];
    const wanted = platforms.length ? all
        .filter((p) => p.links.some((l) => platforms.includes(l.platform)))
        .map((p) => ({ ...p, links: p.links.filter((l) => platforms.includes(l.platform)) })) : all;
    return wanted.slice(0, Math.max(1, Math.min(12, count)));
}
const shortDate = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
const stars = (n: number) => `<span class="stars" role="img" aria-label="${n} out of 5 stars">${'★'.repeat(n)}<span class="off">${'★'.repeat(5 - n)}</span></span>`;
const monthYear = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
let business: { info: SiteRenderBusiness | null; now: Date; settings: SiteDefinition['settings'] | null } = { info: null, now: new Date(0), settings: null };
let formState: { preview: boolean; forms: Record<number, SiteSignupForm>; renderedAt: number; path: string; canSell: boolean; products: Record<number, SiteRenderProduct>; booking: SiteRenderBooking | null } = { preview: true, forms: {}, renderedAt: 0, path: '/', canSell: false, products: {}, booking: null };

function formOpen(sectionId: string, kind: 'contact' | 'signup'): string {
    return `<form class="fm" method="post" action="${FORM_ACTION}">
<input type="hidden" name="_s" value="${esc(sectionId)}"><input type="hidden" name="_k" value="${kind}"><input type="hidden" name="_t" value="${formState.renderedAt}"><input type="hidden" name="_p" value="${esc(formState.path)}">
<div class="hp" aria-hidden="true"><label>Leave this empty <input name="website" tabindex="-1" autocomplete="off"></label></div>`;
}
function formButton(label: string): string {
    return formState.preview
        ? `<button class="btn" type="submit" disabled>${esc(label)}</button><p class="fine">Forms work on your live site, not in this preview.</p>`
        : `<button class="btn" type="submit">${esc(label)}</button>`;
}

type SignupField = SiteSignupForm['fields'][number];
/** What a question already has for an answer, by input name: a choice button's pick, or what they sent before. */
type Given = (name: string, f: SignupField) => string[];
const nothingGiven: Given = () => [];

/**
 * The form's question that a choice button answers: the first choice question offering the same words. Matched
 * against the form's own options, so whatever an address says, only an answer the form offers is ever used.
 */
export function pickedAnswer(fields: SignupField[], pick: string | null): { id: string; value: string; question: string; label: string } | null {
    const want = (pick ?? '').trim().toLowerCase();
    if (!want) return null;
    for (const f of fields) {
        if ((f.type !== 'select' && f.type !== 'radio' && f.type !== 'checkbox') || f.options.length < 2) continue;
        const o = f.options.find((x) => x.label.toLowerCase() === want || x.value.toLowerCase() === want);
        if (o) return { id: f.id, value: o.value, question: f.label, label: o.label };
    }
    return null;
}

/** The questions of one step. One that follows a country (form-currency.ts) is drawn once per currency; currencyCss shows one. */
function questionsHtml(fields: SignupField[], given: Given = nothingGiven, foldLabel?: string): string {
    const folded = fields.filter((f) => f.fold);
    if (folded.length) {
        // All of them in one place, where the first one sits. Open when one is answered already, so nothing they said is hidden.
        const at = fields.indexOf(folded[0]);
        const bare = folded.map(({ fold: _f, ...f }) => f);
        const answered = bare.some((f) => [`a_${f.id}`, ...(f.money ? moneyVariants(f).map((v) => v.name) : [])].some((n) => given(n, f).some((x) => x.trim())));
        const rest = (list: SignupField[]) => questionsHtml(list.filter((f) => !f.fold), given);
        return [rest(fields.slice(0, at)), `<details class="fo"${answered ? ' open' : ''}><summary>${esc(foldLabel || 'Tell us more (optional)')}</summary><div>${questionsHtml(bare, given)}</div></details>`, rest(fields.slice(at))].filter(Boolean).join('\n');
    }
    return fields.map((f) => {
        const sets = f.money ? moneyVariants(f) : [];
        if (!sets.length) return signupFieldHtml(f, given);
        // Never `required` here: a browser won't send a form whose hidden twin is required and empty. The server asks.
        const one = (x: SignupField, name: string) => signupFieldHtml({ ...x, required: false }, given, name);
        return `<div class="m0-${f.id}">${one(f, `a_${f.id}`)}</div>${sets.map((v, i) => `<div class="m m-${f.id}-${i + 1}">${one(v.field, v.name)}</div>`).join('')}`;
    }).join('\n');
}
/** Which currency shows, by the country picked. By position, so no answer's words ever reach the stylesheet. */
function currencyCss(fields: SignupField[]): string {
    const out: string[] = [];
    for (const f of fields) {
        const from = f.money && fields.find((x) => x.id === f.money!.from);
        if (!from) continue;
        moneyVariants(f).forEach((v, i) => {
            const at = v.values.map((x) => from.options.findIndex((o) => o.value === x) + 1).filter((n) => n > 0);
            const on = `.fm:has(${at.map((n) => (from.type === 'select' ? `.q-${from.id} option:nth-of-type(${n + 1}):checked` : `.q-${from.id} label:nth-of-type(${n}) input:checked`)).join(',')})`;
            out.push(`${on} .m0-${f.id}{display:none}${on} .m-${f.id}-${i + 1}{display:block}`);
        });
    }
    return out.length ? `.m{display:none}@supports not selector(:has(a)){.m{display:block}}${out.join('')}` : '';
}

function signupFieldHtml(f: SignupField, given: Given = nothingGiven, name = `a_${f.id}`): string {
    const has = given(name, f);
    const req = f.required ? ' required' : '';
    const help = f.help ? `<span class="help">${esc(f.help)}</span>` : '';
    const ph = f.placeholder ? ` placeholder="${esc(f.placeholder)}"` : '';
    if (f.type === 'radio' || f.type === 'checkbox') {
        const kind = f.type === 'radio' ? 'radio' : 'checkbox';
        // One tick box whose choice repeats the question ("I'm 18 or over"): one line, and the browser asks for it when required.
        const only = f.type === 'checkbox' && f.options.length <= 1 && (f.options[0]?.label ?? f.label) === f.label;
        if (!f.options.length || only) return `<label class="opt"><input type="checkbox" name="${esc(name)}" value="${esc(f.options[0]?.value ?? 'yes')}"${req}${has.length ? ' checked' : ''}> ${esc(f.label)}</label>${help}`;
        return `<fieldset class="q-${esc(f.id)}"><legend>${esc(f.label)}</legend>${help}${f.options.map((o) => `<label class="opt"><input type="${kind}" name="${esc(name)}" value="${esc(o.value)}"${f.type === 'radio' ? req : ''}${has.includes(o.value) ? ' checked' : ''}> ${esc(o.label)}</label>`).join('')}</fieldset>`;
    }
    if (f.type === 'select') {
        return `<label>${esc(f.label)}${help}<select class="q-${esc(f.id)}" name="${esc(name)}"${req}><option value="">Choose…</option>${f.options.map((o) => `<option value="${esc(o.value)}"${has.includes(o.value) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
    }
    if (f.type === 'textarea') return `<label>${esc(f.label)}${help}<textarea name="${esc(name)}" rows="4" maxlength="2000"${ph}${req}>${esc(has[0] ?? '')}</textarea></label>`;
    const val = has[0] ? ` value="${esc(has[0])}"` : '';
    if (f.type === 'number') {
        // A calculator's number question (FR#43 Phase 2). The limits are a hint here; the server enforces them.
        const r = (f as { range?: { min: number | null; max: number | null } }).range;
        const lim = `${r?.min != null && Number.isFinite(r.min) ? ` min="${r.min}"` : ''}${r?.max != null && Number.isFinite(r.max) ? ` max="${r.max}"` : ''}`;
        return `<label>${esc(f.label)}${help}<input type="number" name="${esc(name)}" step="any" inputmode="decimal"${lim}${ph}${req}${val}></label>`;
    }
    const type = f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'text';
    const auto = f.type === 'email' ? ' autocomplete="email"' : f.type === 'phone' ? ' autocomplete="tel"' : '';
    return `<label>${esc(f.label)}${help}<input type="${type}" name="${esc(name)}" maxlength="300"${auto}${ph}${req}${val}></label>`;
}
const href = (h: string) => (h.startsWith('/') ? mapPath(h) : h);

function linkHtml(l: Link, secondary = false): string {
    return `<a class="btn${secondary ? ' s' : ''}" href="${esc(href(l.href))}">${esc(l.label)}</a>`;
}

/** One post as a card — the blog_posts section and the /blog list. */
function blogCardHtml(post: SiteBlogCard, tag: 'h2' | 'h3' = 'h3'): string {
    const link = href(`${BLOG_PATH}/${encodeURIComponent(post.slug)}`);
    const img = post.imageUrl ? `<a href="${esc(link)}" tabindex="-1" aria-hidden="true"><img src="${esc(post.imageUrl)}" alt="" loading="lazy"></a>` : '';
    return `<article class="card bp">${img}<div class="bpb">${post.publishedAt ? `<p class="fine">${esc(shortDate(post.publishedAt))}</p>` : ''}<${tag}><a href="${esc(link)}">${esc(post.title)}</a></${tag}>${post.excerpt ? `<p>${esc(post.excerpt)}</p>` : ''}<a class="more" href="${esc(link)}" aria-label="Read ${esc(post.title)}">Read more</a></div></article>`;
}

/** One listing as a card (layout cards) or a row (layout list) — each links to its own page. */
function listingCardHtml(l: SiteRenderListing, tag: 'h2' | 'h3', layout: 'cards' | 'list'): string {
    const link = href(`${LISTING_PATH}/${encodeURIComponent(l.slug)}`);
    const src = l.imageAssetId ? assetUrlOf(l.imageAssetId) || '' : '';
    const meta = [l.when ? `<span class="when">${esc(l.when)}</span>` : '', l.location ? `<span>${esc(l.location)}</span>` : ''].filter(Boolean).join(' · ');
    const inner = `${l.category ? `<p class="fine lcat">${esc(l.category)}</p>` : ''}<${tag}><a href="${esc(link)}">${esc(l.title)}</a></${tag}>${meta ? `<p class="fine">${meta}</p>` : ''}${l.summary ? `<p>${esc(l.summary)}</p>` : ''}`;
    if (layout === 'list') return `<li class="lr">${src ? `<a href="${esc(link)}" tabindex="-1" aria-hidden="true"><img src="${esc(src)}" alt="" loading="lazy"></a>` : ''}<div>${inner}</div></li>`;
    return `<article class="card bp">${src ? `<a href="${esc(link)}" tabindex="-1" aria-hidden="true"><img src="${esc(src)}" alt="" loading="lazy"></a>` : ''}<div class="bpb">${inner}<a class="more" href="${esc(link)}" aria-label="More about ${esc(l.title)}">More</a></div></article>`;
}

/** "Sleeps 4 · 2 bedrooms · 1 bathroom" — the facts a guest compares first. */
function stayFacts(x: SiteRenderStay): string[] {
    return [
        `Sleeps ${x.maxGuests}${x.stayType === 'room' ? ' per room' : ''}`,
        x.bedrooms !== null ? `${x.bedrooms} bedroom${x.bedrooms === 1 ? '' : 's'}` : '',
        x.bathrooms !== null ? `${x.bathrooms} bathroom${x.bathrooms === 1 ? '' : 's'}` : '',
        x.beds || '',
        x.breakfast === 'included' ? 'Breakfast included' : x.breakfast === 'optional' ? 'Breakfast available' : '',
    ].filter(Boolean);
}

function stayCardHtml(x: SiteRenderStay, tag: 'h2' | 'h3', button: string): string {
    const link = href(`${STAY_PATH}/${x.slug}`);
    const img = x.images[0];
    const src = img ? assetUrlOf(img.assetId) || '' : '';
    return `<article class="card bp">${src ? `<a href="${esc(link)}" tabindex="-1" aria-hidden="true"><img src="${esc(src)}" alt="" loading="lazy"></a>` : ''}<div class="bpb"><${tag}><a href="${esc(link)}">${esc(x.name)}</a></${tag}><p class="fine">${esc(stayFacts(x).slice(0, 3).join(' · '))}</p>${x.summary ? `<p>${esc(x.summary)}</p>` : ''}${x.fromPrice ? `<p><strong>${esc(x.fromPrice)}</strong></p>` : ''}<a class="btn s" href="${esc(link)}">${esc(button)}</a></div></article>`;
}

// ── The switch and the tappable examples (owner, 2026-12-31) — radio buttons, tick boxes and CSS only ──

/** Which switch choice is picked when the page opens: ?for=<id>, else the first. Set per render call. */
let audiencePicked: string | null = null;
/** The choice button the address says was pressed (?pick=): one of this page's own, else null. */
let choicePicked: string | null = null;
let pickPage: SitePageDef | null = null;

/** Where a set of choice buttons leads: the page's first sign-up form each visitor is shown. */
function pickTargets(s: Section): Array<{ who: string | null; sectionId: string }> {
    const page = pickPage;
    if (!page) return [];
    const first = (who: string | null) => page.sections.find((x) => x.type === 'signup' && x.props.formId && formState.forms[x.props.formId] && (!who || !x.look?.audiences || x.look.audiences.includes(who)))?.id;
    const whos = switchOf(page)?.props.options.map((o) => o.id).filter((o) => !s.look?.audiences || s.look.audiences.includes(o)) ?? [null];
    return whos.flatMap((who) => { const sectionId = first(who); return sectionId ? [{ who, sectionId }] : []; });
}

/** A choice in a tappable example: a real tick box (so a keyboard and a screen reader can use it), drawn as a button. */
const tapTick = (input: string, label: string, cls: string) => `<label class="tb ${cls}"><input type="checkbox" class="${input}" autocomplete="off"><span>${esc(label)}</span></label>`;
/** Its form never sends: the disabled default button stops Enter submitting it, and "reset" starts it again. */
const tapForm = (label: string, inner: string, caption: string | null) => `<form class="tap" autocomplete="off" aria-label="${esc(label)}"><button type="submit" disabled hidden></button><div class="tp" aria-live="polite">${inner}</div>${caption ? `<p class="tcap">${esc(caption)}</p>` : ''}</form>`;

function switchHtml(p: SwitchProps): string {
    const picked = p.options.some((o) => o.id === audiencePicked) ? audiencePicked : p.options[0].id;
    return `<fieldset class="swf"><legend>${esc(p.label)}</legend>${p.options.map((o) => `<label><input type="radio" name="for" value="${esc(o.id)}" id="for-${esc(o.id)}"${o.id === picked ? ' checked' : ''}><span>${esc(o.label)}</span></label>`).join('')}</fieldset>`;
}

function tapCardsHtml(p: TapCardsProps): string {
    const say = (title: string, body: string | null, rest: string) => `<p class="th">${esc(title)}</p>${body ? `<p>${esc(body)}</p>` : ''}${rest}`;
    const cards = p.items.map((it, i) => {
        // The last card's button starts the examples again; the others go on to the next card.
        const next = i === p.items.length - 1 ? `<button type="reset" class="tb go">${esc(p.nextLabel)}</button>` : tapTick('ix', p.nextLabel, 'go');
        const src = imageSrc(it.image);
        const pic = it.image && src ? mediaHtml({ alt: it.image.alt }, src, 'eager', 'ti') : '';
        const why = p.reasons.length ? `<div class="tw">${p.reasons.map((r, j) => tapTick(`ir ir${j}`, r.label, 'n')).join('')}</div>` : next;
        return `<div class="tc"><div class="ta">${pic}${say(it.title, it.body || null, `<div class="tk">${tapTick('in', p.noLabel, 'n')}${tapTick('iy', p.yesLabel, 'y')}</div>`)}</div>
<div class="ty">${say(p.yesTitle, p.yesBody, next)}</div><div class="tn">${say(p.noTitle, p.noBody, why)}</div>${p.reasons.map((r, j) => `<div class="tr r${j}">${say(p.replyTitle, r.reply || null, next)}</div>`).join('')}</div>`;
    }).join('\n');
    return tapForm(p.heading || 'Examples to try', cards, p.caption);
}

function tapResultsHtml(p: TapResultsProps): string {
    const max = Math.max(1, ...p.items.flatMap((b) => [b.before, b.after]));
    const view = (cls: string, count: number, value: (b: TapResultsProps['items'][number]) => number, tip: string, action: string) => `<div class="${cls}"><p class="tcount"><strong>${count}</strong> <span>${esc(p.countLabel)}</span></p>
${p.items.length ? `<ul class="tbars">${p.items.map((b, i) => `<li><span>${esc(b.label)}</span><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect${i === 0 ? ' class="f"' : ''} width="${Math.max(1, Math.round((value(b) / max) * 100))}" height="10"/></svg><b>${value(b)}</b></li>`).join('')}</ul>` : ''}
${tip || action ? `<div class="ttip">${tip ? `<p>${esc(tip)}</p>` : ''}${action}</div>` : ''}</div>`;
    const before = view('v0', p.count, (b) => b.before, p.tip, p.buttonLabel ? tapTick('iv', p.buttonLabel, 'y') : '');
    const after = p.buttonLabel ? view('v1', p.countAfter, (b) => b.after, p.tipAfter, `<button type="reset" class="tb y">${esc(p.buttonAfterLabel)}</button>`) : '';
    return tapForm(p.heading || 'Example results', `<div class="tc tres">${before}${after}</div>`, p.caption);
}

const isTap = (s: Section): s is Extract<Section, { type: 'tap_cards' | 'tap_results' }> => s.type === 'tap_cards' || s.type === 'tap_results';
const tapHtml = (s: Extract<Section, { type: 'tap_cards' | 'tap_results' }>) => (s.type === 'tap_cards' ? tapCardsHtml(s.props) : tapResultsHtml(s.props));
const dataFor = (ids: string[] | undefined | null) => (ids?.length ? ` data-for="${esc(ids.join(' '))}"` : '');

/** Repaint the main colour for one switch choice; `on` is the selector it applies under. */
function choiceColours(t: SiteTheme, color: string, on: string): string {
    const ink = inkOnMain(t, color);
    const second = t.secondaryColor && contrastRatio(t.secondaryColor, color) >= 1.6 ? t.secondaryColor : ink;
    // A header in the site's main colour follows the choice's colour with the rest of the page.
    const header = t.headerColor && t.headerColor === t.primaryColor
        ? `${on} .hd{background:${color};color:${ink}}${on} :is(.hd .brand,.hd .nav>li>a,.hd .nav a[aria-current=page]){color:${ink}}` : '';
    return `${on}{--p:${color};--ink:${ink};--tp:${t.secondaryColor && t.secondaryColor !== color ? t.secondaryColor : t.primaryColor}}${on} .cta .btn{background:${second};color:${second === ink ? color : readableInkOn(second)}}${header}`;
}

/**
 * The rules a page with a switch or a tappable example needs — added to that page only, so every other
 * page's stylesheet stays as it was. A browser too old for :has() shows every audience's sections, and
 * the first example card without its answers: nothing is lost, only the switching.
 */
function widgetCss(def: SiteDefinition, page: SitePageDef): string {
    const t = def.theme;
    const sw = switchOf(page);
    const taps = page.sections.some(isTap);
    const out: string[] = [];
    if (page.sections.some((s) => s.type === 'hero' && s.look?.background === 'brand')) {
        out.push('.hero.band .eb{color:inherit}.hero.band h1,.hero.band h2{color:inherit}.hero.band a.btn.s{background:transparent;color:var(--ink);border-color:var(--ink)}');
    }
    const soft = t.accentColor ?? mixHex(t.backgroundColor, t.primaryColor, 0.22);
    if (page.sections.some((s) => s.look?.background === 'dark')) {
        out.push('.inv{background:var(--t);color:var(--b)}.inv a:not(.btn),.inv h1,.inv h2,.inv h3,.hero.inv .eb{color:inherit}.inv .card,.inv details{color:var(--t)}.inv:not(.cta) .btn{background:var(--b);color:var(--t)}.inv:not(.cta) a.btn.s{background:transparent;color:var(--b);border-color:var(--b)}');
    }
    if (page.sections.some((s) => s.type === 'comparison')) {
        const softOnDark = contrastRatio(soft, t.textColor) >= 3 ? `.inv .hx{color:${soft}}` : '';
        const mainOnPage = contrastRatio(t.primaryColor, t.backgroundColor) >= 3 ? 'section:not(.inv):not(.band) .hx{color:var(--p)}' : '';
        out.push(`${mainOnPage}${softOnDark}.cmp{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;margin-top:28px;text-align:left}.cmp :is(th,td){padding:18px 20px;vertical-align:top;border-top:1px solid rgba(128,128,128,.4);overflow-wrap:break-word}.cmp th{font-size:1.05rem;border-top:0}.cmp :is(th,td):last-child{background:${soft};color:${readableInkOn(soft, t.textColor)};font-weight:600}.cmp td:last-child{border-top-color:rgba(0,0,0,.14)}.cmp th:last-child{font-weight:800;border-radius:18px 18px 0 0}.cmp tr:last-child td:last-child{border-radius:0 0 18px 18px}@media(max-width:560px){.cmp :is(th,td){padding:12px;font-size:.95rem}}`);
    }
    if (page.sections.some((s) => s.type === 'choice_buttons')) {
        const line = contrastRatio(soft, t.textColor) >= 4.5 ? `.inv .cbs :is(a,span){border-color:${soft};color:${soft}}.inv .cbs a:is(:hover,[aria-current]){background:${soft};color:${readableInkOn(soft, t.textColor)}}` : '';
        out.push(`.cbs{display:flex;flex-wrap:wrap;gap:12px;margin-top:24px}.cbs :is(a,span){display:inline-flex;align-items:center;min-height:48px;padding:8px 22px;border:2px solid currentColor;border-radius:99px;color:inherit;font-weight:700;text-decoration:none}.cbs a:is(:hover,[aria-current]){background:var(--t);color:var(--b)}.band .cbs a:is(:hover,[aria-current]){background:var(--ink);color:var(--p)}${line ? '' : '.inv .cbs a:is(:hover,[aria-current]){background:var(--b);color:var(--t)}'}${line}`);
    }
    if (sw) {
        out.push(`.sw{padding:24px 0}.swf{display:inline-flex;flex-wrap:wrap;gap:4px;max-width:100%;margin:0;padding:5px;border:0;border-radius:32px;background:${t.textColor}}.swf legend{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}.swf label{position:relative;display:block;cursor:pointer}.swf input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.swf span{display:block;padding:10px 20px;border-radius:99px;font-weight:700;color:${t.backgroundColor}}.swf input:checked+span{background:${t.backgroundColor};color:${t.textColor}}.swf input:focus-visible+span{outline:3px solid ${t.backgroundColor};outline-offset:-5px}.swf input:checked:focus-visible+span{outline-color:${t.textColor}}@media(max-width:480px){.swf{display:flex}.swf label{flex:1 1 auto;text-align:center}.swf span{padding:10px 12px;font-size:.95rem}}`);
        for (const o of sw.props.options) {
            const on = `body:has(#for-${o.id}:checked)`;
            out.push(`${on} [data-for]:not([data-for~="${o.id}"]){display:none}`);
            if (!o.color) continue;
            out.push(choiceColours(t, o.color, on));
        }
    }
    if (taps) {
        const strong = t.secondaryColor ?? t.primaryColor;
        const reasons = Math.max(0, ...page.sections.map((s) => (s.type === 'tap_cards' ? s.props.reasons.length : 0)));
        out.push(`.tap{--ts:${soft};max-width:440px;width:100%;margin:28px auto 0;color:var(--t)}.hero .tap{margin:16px auto}.tp{position:relative;z-index:0}.tp::before,.tp::after{content:"";position:absolute;z-index:-1;inset:0;border-radius:28px;background:var(--ts);transform:rotate(5deg)}.tp::before{background:var(--tp,${strong});transform:rotate(-5deg)}
.tc{background:var(--b);color:var(--t);border-radius:28px;padding:16px;text-align:left}.tc p{margin:0 6px .5em}.tc .th{font-family:var(--hf);font-weight:var(--hw);font-size:1.7rem;line-height:1.15;margin:14px 6px 6px}.tc .ti{width:100%;height:auto;aspect-ratio:8/5;object-fit:cover;border-radius:18px;margin:0}
.tb{position:relative;display:flex;align-items:center;justify-content:center;min-height:52px;padding:10px 18px;border:0;border-radius:18px;font:inherit;font-weight:700;text-align:center;cursor:pointer}.tb input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}.tb:has(:focus-visible),button.tb:focus-visible{outline:3px solid var(--t);outline-offset:3px}.tb.n{background:var(--ts);color:${readableInkOn(soft)}}.tb.y{background:${strong};color:${readableInkOn(strong)}}.tb.go{width:100%;margin-top:16px;background:var(--t);color:var(--b)}
.tk{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:16px}.tk .tb{min-height:64px;font-size:1.25rem}.tw{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 6px}.tw .tb{min-height:44px;border-radius:99px}.tcap{text-align:center;font-size:.85rem;margin:34px 0 0;color:var(--t)}:is(.band,.hero.banner) .tcap{color:var(--ink)}.inv .tcap{color:inherit}
:is(.ty,.tn,.tr,.v1),.tc+.tc,.tc:has(:is(.iy,.in):checked)>.ta,.tc.tc:has(.ir:checked)>.tn,.tres:has(.iv:checked)>.v0,.tc.tc.tc:has(.ix:checked){display:none}
.tc:has(.iy:checked)>.ty,.tc:has(.in:checked)>.tn,.tres:has(.iv:checked)>.v1,.tc:has(.ix:checked)+.tc{display:block}${Array.from({ length: reasons }, (_, j) => `.tc:has(.ir${j}:checked)>.r${j}{display:block}`).join('')}
.tcount{display:flex;align-items:flex-end;gap:14px}.tcount strong{font-family:var(--hf);font-weight:var(--hw);font-size:5rem;line-height:.9;color:${contrastRatio(strong, t.backgroundColor) >= 3 ? strong : t.textColor}}.tcount span{font-weight:700;font-size:1.15rem;line-height:1.2}.tbars{list-style:none;margin:16px 6px;padding:0}.tbars li{display:grid;grid-template-columns:7.5em 1fr 2em;gap:10px;align-items:center;padding:5px 0;font-size:.95rem}.tbars svg{display:block;width:100%;height:20px}.tbars rect{fill:var(--t);opacity:.75}.tbars .f{fill:var(--p);opacity:1}.ttip{background:var(--ts);color:${readableInkOn(soft)};border-radius:18px;padding:16px}.ttip .tb{margin-top:10px}
@media(prefers-reduced-motion:no-preference){.ty,.tn,.tr,.tc+.tc,.v1{animation:tin .25s ease-out}@keyframes tin{from{opacity:0;transform:translateY(8px)}}}`);
    }
    return out.join('\n');
}

/** One section. `h1` is true for the single section that carries the page's main heading. */
/** The background a section is drawn on: none, the soft tint, or the brand colour (look.background). */
type SectionBg = '' | 'alt' | 'band' | 'grad' | 'inv';

function sectionHtml(s: Section, h1: boolean, bg: SectionBg, beside = ''): string {
    const H = h1 ? 'h1' : 'h2';
    const cls = bg ? ` class="${bg}"` : '';
    switch (s.type) {
        case 'hero': {
            const p = s.props;
            const buttons = [p.primaryCta && linkHtml(p.primaryCta), p.secondaryCta && linkHtml(p.secondaryCta, true)].filter(Boolean).join('');
            const copy = `${p.eyebrow ? `<p class="eb">${esc(p.eyebrow)}</p>` : ''}<${H}>${esc(p.headline)}</${H}>${p.subheadline ? `<p class="sub">${esc(p.subheadline)}</p>` : ''}${buttons ? `<p>${buttons}</p>` : ''}`;
            const src = imageSrc(p.image);
            // A cover hero puts the picture behind the words; without a picture it is a coloured banner.
            if (p.layout === 'cover') {
                if (!(p.image && src)) return `<section class="hero banner" id="${esc(s.id)}"><div class="w">${copy}</div></section>`;
                return `<section class="hero cover" id="${esc(s.id)}">${mediaHtml(p.image, src, 'eager', 'bg')}<div class="w">${copy}</div></section>`;
            }
            // `beside`: a tappable example standing where the picture would (besideHero).
            const img = p.image && src ? mediaHtml(p.image, src, 'eager') : beside;
            return `<section class="hero ${p.layout}${(bg === 'band' || bg === 'inv') && p.layout !== 'banner' ? ` ${bg}` : ''}" id="${esc(s.id)}"><div class="w">${p.layout === 'split' ? `<div>${copy}</div>${img}` : `${copy}${img}`}</div></section>`;
        }
        case 'features':
        case 'steps': {
            const p = s.props;
            // A card's own link ("Read more", "Course details") sits under its words.
            const more = (it: typeof p.items[number]) => (it.link ? `<a class="more" href="${esc(href(it.link.href))}">${esc(it.link.label)}</a>` : '');
            // A card's own picture, across its top (2026-11-08).
            const pic = (it: typeof p.items[number]) => { const src = imageSrc(it.image); return it.image && src ? mediaHtml({ alt: it.image.alt }, src, 'lazy', 'ci') : ''; };
            const cards = p.items.map((it, i) => `<div class="card">${pic(it)}${s.type === 'steps' ? `<span class="num">${i + 1}</span>` : ''}<h3>${esc(it.title)}</h3>${it.body ? paragraphs(it.body) : ''}${more(it)}</div>`).join('');
            const list = s.type === 'steps' ? `<ol class="grid" style="list-style:none;padding:0">${p.items.map((it, i) => `<li class="card">${pic(it)}<span class="num">${i + 1}</span><h3>${esc(it.title)}</h3>${it.body ? paragraphs(it.body) : ''}${more(it)}</li>`).join('')}</ol>` : `<div class="grid">${cards}</div>`;
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}${list}</div></section>`;
        }
        case 'text': {
            const p = s.props;
            // Heading alignment (FR#8): a class, never an inline style (the CSP).
            const ha = p.headingAlign === 'center' ? ' class="ha-c"' : p.headingAlign === 'right' ? ' class="ha-r"' : '';
            // Body text alignment (FR#11): the same classes on a wrapper round the body, lists' bullets kept beside their lines.
            const ta = p.textAlign === 'center' ? 'ha-c' : p.textAlign === 'right' ? 'ha-r' : '';
            const words = `${p.heading ? `<${H}${ha}>${esc(p.heading)}</${H}>` : ''}${ta ? `<div class="${ta}">${paragraphs(p.body)}</div>` : paragraphs(p.body)}`;
            const src = imageSrc(p.image);
            if (p.image && src) {
                // Beside the words on a wide screen (left or right), above them on a phone.
                return `<section${cls} id="${esc(s.id)}"><div class="w tx ${p.imageSide}">${mediaHtml(p.image, src, 'lazy')}<div>${words}</div></div></section>`;
            }
            return `<section${cls} id="${esc(s.id)}"><div class="w n">${words}</div></section>`;
        }
        case 'faq': {
            const p = s.props;
            return `<section${cls} id="${esc(s.id)}"><div class="w n">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.items.map((it) => `<details><summary>${esc(it.q)}</summary>${paragraphs(it.a)}</details>`).join('')}</div></section>`;
        }
        case 'testimonials': {
            const p = s.props;
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}<div class="grid">${p.items.map((it) => `<figure class="card testimonial" style="margin:0"><blockquote style="margin:0">${paragraphs(it.quote)}</blockquote><figcaption><strong>${esc(it.name)}</strong>${it.detail ? `, ${esc(it.detail)}` : ''}</figcaption></figure>`).join('')}</div></div></section>`;
        }
        case 'cta': {
            const p = s.props;
            return `<section class="cta" id="${esc(s.id)}"><div class="w"><div class="box"><${H}>${esc(p.heading)}</${H}>${p.body ? paragraphs(p.body) : ''}<p>${linkHtml(p.button)}</p></div></div></section>`;
        }
        case 'contact': {
            const p = s.props;
            return `<section${cls} id="${esc(s.id)}"><div class="w n">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? paragraphs(p.intro) : ''}
${formOpen(s.id, 'contact')}
<label>Your name<input name="name" required maxlength="120" autocomplete="name"></label>
<label>Email<input type="email" name="email" required maxlength="254" autocomplete="email"></label>
${p.askPhone ? '<label>Phone <span class="help">(optional)</span><input type="tel" name="phone" maxlength="30" autocomplete="tel"></label>' : ''}
<label>Message<textarea name="message" rows="5" required maxlength="4000"></textarea></label>
${p.offerUpdates ? '<label class="opt"><input type="checkbox" name="_updates" value="yes"> Send me news and offers by email. I can unsubscribe at any time.</label>' : ''}
${formButton(p.buttonLabel)}
<p class="fine">Your details are used only to reply to you.</p>
</form></div></section>`;
        }
        case 'products': {
            const p = s.props;
            // A live product links to its own page (/shop/<id>-<name>, site-product-page.ts); the editor's preview doesn't.
            const card = (name: string, description: string | null, price: string | null, imgSrc: string, imgAlt: string, buy: string, link = '') =>
                `<div class="card">${imgSrc ? `${link ? `<a href="${esc(href(link))}" tabindex="-1" aria-hidden="true">` : ''}<img src="${esc(imgSrc)}" alt="${esc(imgAlt)}" loading="lazy" style="border-radius:var(--r);margin-bottom:12px">${link ? '</a>' : ''}` : ''}<h3>${link ? `<a href="${esc(href(link))}" data-product-link>${esc(name)}</a>` : esc(name)}</h3>${price ? `<p class="price"><strong>${esc(price)}</strong></p>` : ''}${description ? paragraphs(description) : ''}${buy}</div>`;
            // Business Information products, in the section's order; one archived or deleted since is skipped.
            const fromCatalogue = p.productIds.map((id) => formState.products[id]).filter(Boolean).map((pr) => {
                let buy = '';
                // Stock tracked and none left (shop-stock.ts): "Sold out" instead of a Buy button, in the
                // editor's preview too, so the owner sees what buyers see.
                const hasOptions = !!pr.options?.options.length;
                if (pr.buyPence !== null && hasOptions) {
                    // Bought by option only (shop-options.ts): the choice and its price are on the product's page.
                    if (allOptionsSoldOut(pr.options!.options)) buy = SOLD_OUT_HTML;
                    else if (formState.preview) buy = `<p><button class="btn" type="button" disabled>Choose ${esc(pr.options!.group.toLowerCase())}</button></p>`;
                    else if (formState.canSell) buy = `<p><a class="btn" href="${esc(href(productPagePath(pr)))}" data-choose-option>Choose ${esc(pr.options!.group.toLowerCase())}</a></p>`;
                } else if (pr.buyPence !== null && pr.stock != null && pr.stock <= 0) buy = SOLD_OUT_HTML;
                else if (pr.buyPence !== null) {
                    if (formState.preview) buy = `<p><button class="btn" type="button" disabled>${esc(p.buyLabel)}</button></p>`;
                    else if (formState.canSell) buy = buyFormHtml(s.id, pr, p.buyLabel, formState.path);
                }
                const src = pr.imageAssetId ? assetUrlOf(pr.imageAssetId) || '' : '';
                return card(pr.name, pr.description, pr.price, src, pr.name, buy, formState.preview ? '' : productPagePath(pr));
            });
            // Older sites: items typed into the site itself — shown, never sold (moved via Business Information).
            const legacy = p.productIds.length ? [] : p.items.map((it) => card(it.name, it.description, it.price !== null ? formatPrice(it.price) : null, imageSrc(it.image), it.image?.alt ?? '', ''));
            const cards = [...fromCatalogue, ...legacy];
            if (!cards.length) return formState.preview
                ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Products section: the products it shows are archived or removed in Business Information.</p></div></section>` : '';
            const buyable = p.productIds.some((id) => formState.products[id]?.buyPence != null);
            const note = formState.preview && fromCatalogue.length && buyable
                ? '<p class="fine">Buy buttons work on your live site once your Stripe account is connected and your Delivery &amp; returns details are filled in (Orders tab).</p>' : '';
            // Before paying, a buyer can read who sells, delivery and the right to cancel (CCR 2013).
            const terms = !formState.preview && formState.canSell && buyable
                ? `<p class="fine"><a href="${esc(href(SHOP_TERMS_PATH))}">Delivery &amp; returns</a></p>` : '';
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}${note}<div class="grid">${cards.join('')}</div>${viewBasketHtml()}${terms}</div></section>`;
        }
        case 'reviews': {
            // The customers' words from Business Information; the summary is the honest average of all.
            const p = s.props;
            const data = reviewsData;
            const chosen = (p.reviewIds.length ? p.reviewIds : (data?.latest ?? []).slice(0, p.limit)).map((id) => data?.byId[id]).filter(Boolean) as SiteRenderReview[];
            const sum = p.showSummary && data?.summary ? data.summary : null;
            if (!chosen.length && !sum) return formState.preview
                ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Reviews section: add your reviews in Audience ▸ Reviews. Until then it doesn't appear on your live site.</p></div></section>` : '';
            const card = (r: SiteRenderReview) => `<figure class="card rv">${r.rating ? `<p>${stars(r.rating)}</p>` : ''}<blockquote>${paragraphs(r.body, false)}</blockquote><figcaption><strong>${esc(r.authorName)}</strong>${r.authorDetail ? `, ${esc(r.authorDetail)}` : ''}<br><span class="fine">${r.sourceUrl ? `<a href="${esc(r.sourceUrl)}" rel="noopener">${esc(r.sourceLabel)}</a>` : esc(r.sourceLabel)}${r.reviewedOn ? ` · ${esc(monthYear(r.reviewedOn))}` : ''}</span></figcaption></figure>`;
            const summary = sum ? `<p class="rsum">${stars(Math.round(sum.average))} <strong>${sum.average.toFixed(1)} out of 5</strong> <span class="fine">from ${sum.rated} rated review${sum.rated === 1 ? '' : 's'}</span></p>` : '';
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}${summary}${chosen.length ? `<div class="grid">${chosen.map(card).join('')}</div>` : ''}</div></section>`;
        }
        case 'social_feed': {
            // Posts published through Be More Swan, read when the page is drawn — never typed into the site.
            const p = s.props;
            if (!p.enabled) return formState.preview
                ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Social posts section: switched off, so it doesn't appear on your live site. Edit it to switch it back on.</p></div></section>` : '';
            const posts = feedPostsFor(socialFeedData, p.platforms, p.count);
            if (!posts.length) return formState.preview
                ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Social posts section: nothing published through Be More Swan${p.platforms.length ? ' to the platforms it shows' : ''} yet. Until there is, it doesn't appear on your live site.</p></div></section>` : '';
            const card = (post: SiteRenderSocialPost) => {
                const where = post.links.map((l) => l.label).join(', ');
                const src = post.media ? imageSrc({ url: '', assetId: post.media.assetId }) : '';
                const media = src ? mediaHtml({ alt: `Picture from our ${where} post`, video: post.media!.video }, src, 'lazy') : '';
                const links = post.links.map((l) => (l.url ? `<a href="${esc(l.url)}" rel="noopener">See it on ${esc(l.label)}</a>` : `<span>On ${esc(l.label)}</span>`)).join('');
                return `<article class="card sp">${media}<div class="spb"><p class="fine">${esc(shortDate(post.publishedAt))}</p>${post.caption ? `<div class="spt">${paragraphs(post.caption, false)}</div>` : ''}<p class="spl">${links}</p></div></article>`;
            };
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}<div class="grid">${posts.map(card).join('')}</div></div></section>`;
        }
        case 'blog_posts': {
            // The Blog Assistant's newest posts, read when the page is drawn — never typed into the site.
            const p = s.props;
            const note = (why: string) => (formState.preview ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Latest blog posts: ${why} Until then it doesn't appear on your live site.</p></div></section>` : '');
            if (!p.enabled) return note('switched off. Edit it to switch it back on.');
            if (!blogData.on) return note('your blog is switched off (Website ▸ Details ▸ Blog).');
            const posts = (blogData.latest?.posts ?? []).slice(0, p.count);
            if (!posts.length) return note('nothing published by your Blog Assistant yet.');
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}<div class="grid">${posts.map((x) => blogCardHtml(x, h1 ? 'h2' : 'h3')).join('')}</div><p><a class="btn s" href="${esc(href(BLOG_PATH))}">See all posts</a></p></div></section>`;
        }
        case 'listings': {
            // The workspace's own listings (the Listings tab), read when the page is drawn.
            const p = s.props;
            const ofKind = listingsFor(listingsData, { ...p, count: 1000 });
            const cats = p.categories.length ? p.categories : [...new Set(ofKind.map((l) => l.category).filter((c): c is string => !!c))].sort((a, b) => a.localeCompare(b)).slice(0, 20);
            const picked = p.filter && listingPicked && cats.some((c) => c.toLowerCase() === listingPicked!.toLowerCase()) ? listingPicked : null;
            const items = listingsFor(listingsData, p, picked);
            const here = (q: string) => `${href(`${formState.path}${q}`)}#${encodeURIComponent(s.id)}`;
            const filter = p.filter && cats.length > 1
                ? `<nav class="lf" aria-label="Show by category"><a href="${esc(here(''))}"${picked ? '' : ' aria-current="true"'}>All</a>${cats.map((c) => `<a href="${esc(here(`?category=${encodeURIComponent(c)}`))}"${picked && picked.toLowerCase() === c.toLowerCase() ? ' aria-current="true"' : ''}>${esc(c)}</a>`).join('')}</nav>` : '';
            const post = p.allowPosts ? `<p><a class="btn s" href="${esc(href(`${LISTING_POST_PATH}?s=${encodeURIComponent(s.id)}&p=${encodeURIComponent(formState.path)}`))}">${esc(p.postLabel)}</a></p>` : '';
            const tag = h1 ? 'h2' : 'h3';
            const none = p.kind === 'event' ? (picked ? `Nothing coming up in ${esc(picked)} just now.` : 'Nothing coming up just now — check back soon.') : 'Nothing listed yet.';
            const list = items.length
                ? (p.layout === 'list' ? `<ul class="ls">${items.map((l) => listingCardHtml(l, tag, 'list')).join('')}</ul>` : `<div class="grid">${items.map((l) => listingCardHtml(l, tag, 'cards')).join('')}</div>`)
                : `<p>${none}${formState.preview && !listingsData?.all.length ? ' <span class="fine">(Add listings on the Listings tab — this note is only in your preview.)</span>' : ''}</p>`;
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}${filter}${list}${post}</div></section>`;
        }
        case 'stays': {
            // Holiday lets and B&B rooms from Business Information ▸ Stays, read when the page is drawn.
            const p = s.props;
            const list = staysFor(staysData, p.stayIds);
            if (!list.length) {
                return formState.preview ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Stays: nothing to show yet. Add your holiday let or rooms in Business Information ▸ Stays. Until then this doesn't appear on your live site.</p></div></section>` : '';
            }
            const tag = h1 ? 'h2' : 'h3';
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}<div class="grid">${list.map((x) => stayCardHtml(x, tag, p.buttonLabel)).join('')}</div></div></section>`;
        }
        case 'gallery': {
            const p = s.props;
            const tiles = p.images.map((im) => {
                const src = imageSrc(im);
                if (!src) return '';
                return `<figure class="gi">${im.video ? mediaHtml(im, src, 'lazy') : `<a href="${esc(src)}">${mediaHtml(im, src, 'lazy')}</a>`}${im.caption ? `<figcaption>${esc(im.caption)}</figcaption>` : ''}</figure>`;
            }).filter(Boolean);
            if (!tiles.length) return '';
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}<div class="grid gal ${p.layout === 'natural' ? 'nat' : 'sq'}">${tiles.join('')}</div></div></section>`;
        }
        case 'menu': {
            // Names, prices, descriptions and lengths from Business Information; the groups are the owner's.
            const p = s.props;
            const groups = p.groups.map((g) => ({ title: g.title, items: g.productIds.map((id) => formState.products[id]).filter(Boolean) })).filter((g) => g.items.length);
            if (!groups.length) return formState.preview
                ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Menu / price list: the products it shows are archived or removed in Business Information.</p></div></section>` : '';
            // Dietary marks (V · VG · GF …) and allergen words: the owner's statement from Business Information.
            const marksOf = (pr: SiteRenderProduct) => { const m = dietaryMarks(pr.dietary); return m ? ` <span class="dm" title="${esc(dietaryWords(pr.dietary))}">${esc(m)}</span>` : ''; };
            const line = (pr: SiteRenderProduct) => `<li><div class="mi"><span class="mn">${esc(pr.name)}${marksOf(pr)}${p.showDurations && pr.durationMinutes ? ` <span class="mt">${esc(formatDuration(pr.durationMinutes))}</span>` : ''}</span><span class="ml" aria-hidden="true"></span>${pr.price ? `<span class="mp">${esc(pr.price)}</span>` : ''}</div>${p.showDescriptions && pr.description ? `<p class="md">${esc(pr.description)}</p>` : ''}${pr.allergens ? `<p class="md al">${esc(pr.allergens)}</p>` : ''}</li>`;
            const all = groups.flatMap((g) => g.items);
            const key = dietaryKey(all.map((pr) => pr.dietary));
            const foodNote = key || all.some((pr) => pr.allergens) ? `<p class="fine mnote">${key ? `${esc(key)}. ` : ''}Please tell us about any allergies before you order — ask us about allergens.</p>` : '';
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}<div class="grid">${groups.map((g) => `<div>${g.title ? `<h3>${esc(g.title)}</h3>` : ''}<ul class="menu">${g.items.map(line).join('')}</ul></div>`).join('')}</div>${p.note ? `<div class="fine mnote">${paragraphs(p.note)}</div>` : ''}${foodNote}</div></section>`;
        }
        case 'hours': {
            // Everything from Business Information and the site's business details — nothing typed here.
            const p = s.props;
            const info = business.info;
            const st = business.settings!;
            const status = info ? openStatus(info.weeklyHours, info.closures, info.timezone, business.now) : null;
            const rows = info && status ? weekRows(info.weeklyHours, info.timezone, business.now) : [];
            const closed = info ? upcomingClosures(info.closures, info.timezone, business.now) : [];
            const wa = info?.whatsapp ? whatsappUrl(info.whatsapp) : null;
            const buttons = p.showContact ? [
                st.phone ? `<a class="btn" href="tel:${esc(st.phone.replace(/[^0-9+]/g, ''))}">Call ${esc(st.phone)}</a>` : '',
                wa ? `<a class="btn s" href="${esc(wa)}" rel="noopener">WhatsApp</a>` : '',
                st.email ? `<a class="btn s" href="mailto:${esc(st.email)}">Email us</a>` : '',
                info?.visitAddress ? `<a class="btn s" href="${esc(directionsUrl(info.visitAddress))}" rel="noopener">Get directions</a>` : '',
            ].filter(Boolean) : [];
            const hoursHtml = p.showHours && status ? `<p class="badge ${status.open ? 'on' : 'off'}"><strong>${esc(status.text)}</strong></p>
<table class="hrs"><tbody>${rows.map((r) => `<tr${r.today ? ' class="today"' : ''}><th scope="row">${esc(r.day)}</th><td>${esc(r.text)}</td></tr>`).join('')}</tbody></table>
${closed.length ? `<p class="fine">${closed.map((c) => `Closed ${esc(formatDate(c.date))}${c.note ? ` (${esc(c.note)})` : ''}`).join(' · ')}</p>` : ''}` : '';
            const addressHtml = p.showAddress && info?.visitAddress ? `<address>${info.visitAddress.split('\n').map(esc).join('<br>')}</address>` : '';
            if (!hoursHtml && !addressHtml && !buttons.length) {
                return formState.preview
                    ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Opening hours section: add your hours and where to find you in Business Information ▸ Hours &amp; Location, and a phone or email in the Website tab's Business details. Until then it doesn't appear on your live site.</p></div></section>`
                    : '';
            }
            return `<section${cls} id="${esc(s.id)}"><div class="w n">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? paragraphs(p.intro) : ''}${hoursHtml}${addressHtml}${buttons.length ? `<p>${buttons.join('')}</p>` : ''}</div></section>`;
        }
        case 'booking': {
            // Step 1 only — what, or how many. Every later step is its own page (/_book), so the whole
            // flow works with no script. A GET form: choosing a time changes nothing until the last step.
            const p = s.props;
            const b = formState.booking;
            if (p.kind === 'class') {
                // Classes and events: the next few sessions, with places left; the full timetable is /_book.
                const sessions = (b?.sessions ?? []).filter((x) => !p.serviceIds.length || (x.serviceId !== null && p.serviceIds.includes(x.serviceId)));
                const shown = sessions.slice(0, 6);
                const all = `<p><a class="btn${shown.length ? ' s' : ''}" href="${esc(`${BOOK_PATH}?s=${encodeURIComponent(s.id)}`)}">${esc(p.buttonLabel)}</a></p>`;
                const body = shown.length
                    ? `${timetableHtml(shown, s.id, { preview: formState.preview })}${formState.preview ? '<p class="fine">Booking works on your live site, not in this preview.</p>' : all}`
                    : formState.preview
                        ? '<p class="fine">Classes &amp; events section: add dates on the Bookings tab, under Availability. Until then it says there\'s nothing to book yet.</p>'
                        : '<p>There\'s nothing to book just now — new dates are added regularly.</p>';
                return `<section${cls} id="${esc(s.id)}"><div class="w n">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? paragraphs(p.intro) : ''}${body}</div></section>`;
            }
            const services = b ? b.services.filter((x) => !p.serviceIds.length || p.serviceIds.includes(x.id)) : [];
            const ready = !!b && b.ready && (p.kind === 'table' || services.length > 0);
            if (!ready) {
                return formState.preview
                    ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Booking section: set your opening hours${p.kind === 'table' ? '' : ' and give your services a length'} in Business Information ▸ Opening hours &amp; bookings. Until then it doesn't appear on your live site.</p></div></section>`
                    : '';
            }
            const choose = p.kind === 'table'
                ? `<label>How many people?<select name="party" required>${Array.from({ length: b!.maxPartySize }, (_, i) => `<option value="${i + 1}"${i === 1 ? ' selected' : ''}>${i + 1}</option>`).join('')}</select></label>`
                : `<fieldset><legend>${p.kind === 'consultation' ? 'Which kind of session?' : 'What would you like to book?'}</legend>${services.map((x, i) => `<label class="opt"><input type="radio" name="svc" value="${x.id}" required${i === 0 ? ' checked' : ''}> <span><strong>${esc(x.name)}</strong> · ${x.durationMinutes} min${x.price ? ` · ${esc(x.price)}` : ''}${x.deposit ? ` · ${esc(x.deposit)}` : ''}</span></label>`).join('')}</fieldset>`;
            const button = formState.preview
                ? `<button class="btn" type="submit" disabled>${esc(p.buttonLabel)}</button><p class="fine">Booking works on your live site, not in this preview.</p>`
                : `<button class="btn" type="submit">${esc(p.buttonLabel)}</button>`;
            return `<section${cls} id="${esc(s.id)}"><div class="w n">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? paragraphs(p.intro) : ''}
<form class="fm" method="get" action="${BOOK_PATH}"><input type="hidden" name="s" value="${esc(s.id)}">${choose}${button}</form></div></section>`;
        }
        case 'switch':
            return `<section class="sw${bg ? ` ${bg}` : ''}" id="${esc(s.id)}"><div class="w">${switchHtml(s.props)}</div></section>`;
        case 'tap_cards':
        case 'tap_results': {
            const p = s.props;
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}${tapHtml(s)}</div></section>`;
        }
        case 'comparison': {
            const p = s.props;
            const title = [p.heading ? esc(p.heading) : '', p.headingAccent ? `<span class="hx">${esc(p.headingAccent)}</span>` : ''].filter(Boolean).join(' ');
            return `<section${cls} id="${esc(s.id)}"><div class="w">${title ? `<${H}>${title}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}<table class="cmp"><thead><tr><th scope="col">${esc(p.leftLabel)}</th><th scope="col">${esc(p.rightLabel)}</th></tr></thead><tbody>${p.items.map((r) => `<tr><td>${esc(r.left)}</td><td>${esc(r.right)}</td></tr>`).join('')}</tbody></table></div></section>`;
        }
        case 'choice_buttons': {
            const p = s.props;
            const name = esc(p.heading || 'Choose one');
            const to = pickTargets(s);
            const link = (label: string, who: string | null, at: string) => `<a href="${esc(`${href(`${formState.path}?${who ? `for=${encodeURIComponent(who)}&` : ''}pick=${encodeURIComponent(label)}`)}#${at}`)}" rel="nofollow"${label === choicePicked ? ' aria-current="true"' : ''}>${esc(label)}</a>`;
            // No form on the page to lead to: the choices are still words worth reading, just not links.
            const lists = to.length
                ? to.map((x) => `<nav class="cbs" aria-label="${name}"${x.who ? dataFor([x.who]) : ''}>${p.items.map((it) => link(it.label, x.who, x.sectionId)).join('')}</nav>`).join('')
                : `<div class="cbs">${p.items.map((it) => `<span>${esc(it.label)}</span>`).join('')}</div>${formState.preview ? '<p class="fine">These become buttons once this page has a sign-up form for them to fill in.</p>' : ''}`;
            return `<section${cls} id="${esc(s.id)}"><div class="w">${p.heading ? `<${H}>${esc(p.heading)}</${H}>` : ''}${p.intro ? `<div class="intro">${paragraphs(p.intro)}</div>` : ''}${lists}</div></section>`;
        }
        case 'signup': {
            const p = s.props;
            const form = p.formId ? formState.forms[p.formId] : undefined;
            if (!form) {
                // Nothing to sign up to: the live site draws nothing; the preview says why.
                return formState.preview
                    ? `<section${cls} id="${esc(s.id)}"><div class="w n"><p class="fine">Sign-up section: choose one of your sign-up forms for it on the Website tab. Until then it doesn't appear on your live site.</p></div></section>`
                    : '';
            }
            const heading = p.heading || form.content.headline;
            const intro = p.intro || form.content.intro;
            const consent = form.consent.requireCheckbox
                ? `<label class="opt"><input type="checkbox" name="_consent" value="yes" required> ${esc(form.consent.text)}</label>`
                : `<p class="fine">${esc(form.consent.text)}</p>`;
            // A choice button's answer: chosen already in a one-step form, carried to step two otherwise.
            const picked = pickedAnswer(form.fields, choicePicked);
            const carried = picked ? `<input type="hidden" name="_pick" value="${esc(picked.value)}">${form.secondStep ? `<p class="picked">${esc(picked.question)}: <strong>${esc(picked.label)}</strong></p>` : ''}` : '';
            const inner = `${heading ? `<${H}>${esc(heading)}</${H}>` : ''}${intro ? paragraphs(intro) : ''}
${formOpen(s.id, 'signup')}${carried}
${questionsHtml(form.secondStep ? form.fields.filter((f) => f.type === 'email') : form.fields, (_n, f) => (picked?.id === f.id ? [picked.value] : []), form.foldLabel)}
${consent}
${formButton(form.content.buttonLabel || 'Sign up')}
</form>`;
            const cover = p.image ? imageSrc(p.image) : '';
            // With a cover (a free guide's front page): beside the form on a wide screen, above it on a phone.
            return cover
                ? `<section${cls} id="${esc(s.id)}"><div class="w tx left"><img src="${esc(cover)}" alt="${esc(p.image!.alt)}" loading="lazy"><div>${inner}</div></div></section>`
                : `<section${cls} id="${esc(s.id)}"><div class="w n">${inner}</div></section>`;
        }
    }
}

/**
 * The sections that carry the page's <h1>: the first hero, or none (the page title is used). On a page
 * with a switch, each choice's first hero — one shows at a time, so a visitor always meets exactly one.
 */
function h1Sections(page: SitePageDef): Set<number> {
    const heroes = page.sections.map((s, i) => ({ s, i })).filter((x) => x.s.type === 'hero');
    const sw = switchOf(page);
    if (!sw) return new Set(heroes.slice(0, 1).map((x) => x.i));
    const out = new Set<number>();
    for (const o of sw.props.options) {
        const first = heroes.find(({ s }) => !s.look?.audiences || s.look.audiences.includes(o.id));
        if (first) out.add(first.i);
    }
    return out;
}

/**
 * Tappable examples placed beside the opening section (besideHero): what each hero draws in place of its
 * picture, and who still needs the example as a section of its own (null = nobody; [] = everyone). It goes
 * beside every split hero above it that has no picture and shares an audience with it.
 */
function placeTaps(page: SitePageDef): { beside: Map<number, string>; own: Map<number, string[] | null> } {
    const beside = new Map<number, string>();
    const own = new Map<number, string[] | null>();
    const everyone = switchOf(page)?.props.options.map((o) => o.id) ?? [];
    page.sections.forEach((s, i) => {
        if (!isTap(s) || !s.props.besideHero) return;
        const mine = s.look?.audiences ?? everyone;
        const seen = new Set<string>();
        let placed = false;
        page.sections.slice(0, i).forEach((h, j) => {
            if (h.type !== 'hero' || h.props.layout !== 'split' || imageSrc(h.props.image)) return;
            const theirs = h.look?.audiences ?? everyone;
            const shared = mine.filter((a) => theirs.includes(a) && !seen.has(a));
            if (everyone.length ? !shared.length : placed) return;
            shared.forEach((a) => seen.add(a));
            const only = shared.length < theirs.length ? dataFor(shared) : '';
            beside.set(j, `${beside.get(j) ?? ''}<div class="tbeside"${placed ? '' : ` id="${esc(s.id)}"`}${only}>${tapHtml(s)}</div>`);
            placed = true;
        });
        if (!placed) return;
        const left = mine.filter((a) => !seen.has(a));
        own.set(i, left.length ? left : null);
    });
    return { beside: new Map([...beside].map(([j, h]) => [j, `<div>${h}</div>`])), own };
}

function findPage(def: SiteDefinition, path: string): SitePageDef | null {
    const clean = (path || '/').split(/[?#]/)[0].replace(/\/+$/, '') || '/';
    const slug = clean === '/' ? '' : clean.replace(/^\//, '').toLowerCase();
    return def.pages.find((p) => p.slug === slug) ?? null;
}

function structuredData(def: SiteDefinition, page: SitePageDef, origin: string): unknown[] {
    const s = def.settings;
    const out: unknown[] = [];
    if (page.slug === '') {
        out.push({
            '@context': 'https://schema.org', '@type': s.businessType, name: s.siteName, url: `${origin}/`,
            ...(s.description ? { description: s.description } : {}),
            ...(logoSrc(def.theme) ? { logo: logoSrc(def.theme) } : {}),
            ...(s.email ? { email: s.email } : {}),
            ...(s.phone ? { telephone: s.phone } : {}),
            ...(s.socialLinks?.length ? { sameAs: s.socialLinks } : {}),
            ...(s.locality || business.info?.visitAddress ? { address: { '@type': 'PostalAddress',
                ...(business.info?.visitAddress ? { streetAddress: business.info.visitAddress.split('\n').join(', ') } : {}),
                ...(s.locality ? { addressLocality: s.locality } : {}) } } : {}),
            ...(business.info && openingHoursSpecification(business.info.weeklyHours).length ? { openingHoursSpecification: openingHoursSpecification(business.info.weeklyHours) } : {}),
            ...(reviewsData?.summary ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: reviewsData.summary.average.toFixed(1), reviewCount: reviewsData.summary.rated, bestRating: 5, worstRating: 1 } } : {}),
        });
    }
    // Things for sale, as Product + Offer — so search engines and AI assistants can quote the price.
    // Only a fixed price becomes an Offer; "from" or "on request" is shown on the page, not claimed here.
    const listed = new Set<number>();
    for (const sec of page.sections) {
        if (sec.type !== 'products' && sec.type !== 'menu') continue;
        for (const id of sec.type === 'products' ? sec.props.productIds : sec.props.groups.flatMap((g) => g.productIds)) {
            if (listed.has(id)) continue;
            listed.add(id);
            const pr = formState.products[id];
            if (!pr) continue;
            const img = pr.imageAssetId ? assetUrlOf(pr.imageAssetId) : null;
            out.push({
                '@context': 'https://schema.org', '@type': 'Product', name: pr.name,
                ...(pr.description ? { description: pr.description } : {}),
                ...(img ? { image: img } : {}),
                ...productOffers(pr, s.siteName, null),
            });
        }
    }
    const faqs = page.sections.flatMap((x) => (x.type === 'faq' ? x.props.items : []));
    if (faqs.length) {
        out.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
    }
    return out;
}

/** A page that is not one of the site's own pages (the blog) but is indexed like one. */
interface DocHead { title: string; description: string | null; canonical: string; pageUrl: string; robots: string | null; ogType: 'website' | 'article'; image: string | null; ld: unknown[]; menuId: string; }

function documentHtml(def: SiteDefinition, page: SitePageDef | null, ctx: RenderContext, body: string, head?: DocHead, css = ''): string {
    const s = def.settings;
    const path = page ? (page.slug ? `/${page.slug}` : '/') : null;
    const title = head ? head.title : page ? (page.seo.title || (page.slug === '' ? s.siteName : `${page.title} | ${s.siteName}`)) : `Page not found | ${s.siteName}`;
    const description = head ? head.description : page ? (page.seo.description || (page.slug === '' ? s.description : null)) : null;
    const canonical = head ? head.canonical : path ? `${ctx.origin}${path}` : null;
    const pageUrl = head ? head.pageUrl : canonical;
    const indexable = !!(page || head);
    const robots = ctx.preview || !indexable ? 'noindex, nofollow' : head?.robots ?? null;
    const current = head ? head.menuId : page?.id;
    const menu = menuOf(def);
    const sharePicture = imageSrc(s.shareImage);
    const year = ctx.year ?? new Date().getUTCFullYear();
    const ld = head ? head.ld : page ? structuredData(def, page, ctx.origin) : [];
    return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
${description ? `<meta name="description" content="${esc(description)}">` : ''}
${robots ? `<meta name="robots" content="${esc(robots)}">` : ''}
${canonical && !ctx.preview ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
<meta property="og:type" content="${head?.ogType ?? 'website'}">
<meta property="og:site_name" content="${esc(s.siteName)}">
<meta property="og:title" content="${esc(title)}">
${description ? `<meta property="og:description" content="${esc(description)}">` : ''}
${pageUrl ? `<meta property="og:url" content="${esc(pageUrl)}">` : ''}
${head?.image ? `<meta property="og:image" content="${esc(head.image)}">` : sharePicture ? `<meta property="og:image" content="${esc(sharePicture)}">\n<meta property="og:image:alt" content="${esc(s.shareImage!.alt)}">\n<meta name="twitter:card" content="summary_large_image">` : ''}
<meta name="theme-color" content="${esc(def.theme.primaryColor)}">
<style>${themeCss(def.theme)}${css}</style>
${ld.map((x) => `<script type="application/ld+json">${jsonLd(x)}</script>`).join('\n')}
</head>
<body>
${ctx.preview ? '<div class="pv">Preview — this version is not live yet.</div>' : ''}
<header class="hd${def.theme.header === 'centered' ? ' ctr' : ''}"><div class="w">
<a class="brand" href="${esc(href('/'))}">${logoSrc(def.theme) ? `<img src="${esc(logoSrc(def.theme))}" alt="${esc(s.siteName)}">` : esc(s.siteName)}</a>
${menu.length > (def.structure === 'one_page' ? 0 : 1) ? `<nav aria-label="Main"><ul class="nav">${menu.map((m) => `<li${m.children ? ' class="has-sub"' : ''}${page && page.slug === '' ? dataFor(m.audiences) : ''}><a href="${esc(m.sectionId && page && page.slug !== '' ? `${href(m.audiences ? `/?for=${m.audiences[0]}` : '/')}${m.path}` : href(m.path))}"${current && m.pageId === current && !m.sectionId ? ' aria-current="page"' : ''}>${esc(m.label)}</a>${m.children ? `<ul class="sub">${m.children.map((c) => `<li><a href="${esc(href(c.path))}"${current && c.pageId === current ? ' aria-current="page"' : ''}>${esc(c.label)}</a></li>`).join('')}</ul>` : ''}</li>`).join('')}</ul></nav>` : ''}
</div></header>
<main>
${body}
</main>
<footer class="ft"><div class="w">
<div>${def.footer.text ? `${paragraphs(def.footer.text)}` : ''}${s.socialLinks?.length ? `<p class="soc">${s.socialLinks.map((u) => `<a href="${esc(u)}" rel="noopener me">${esc(socialSiteOf(u) ?? 'Profile')}</a>`).join(' · ')}</p>` : ''}<p>© ${year} ${esc(s.siteName)}${s.email ? ` · <a href="mailto:${esc(s.email)}">${esc(s.email)}</a>` : ''}${s.phone ? ` · <a href="tel:${esc(s.phone.replace(/[^0-9+]/g, ''))}">${esc(s.phone)}</a>` : ''}</p></div>
<div><p>${ctx.creditUrl ? `<a href="${esc(ctx.creditUrl)}">Made with Be More Swan</a> · ` : ''}<a href="${esc(ctx.reportUrl)}" rel="nofollow">Report this site</a></p></div>
</div></footer>
</body>
</html>`;
}

/**
 * "Keep a button on screen" (SignupProps.stickyButton): a bar at the foot of a phone screen leading back to the
 * form. No script — it is position:sticky at the end of a wrapper that starts after the last such form and ends
 * before the closing call to action, so it shows only between the two. Null = nothing to keep on screen.
 */
function stickyButtons(page: SitePageDef): { from: number; to: number; html: string } | null {
    const forms = page.sections.flatMap((s, i) => {
        const form = s.type === 'signup' && s.props.stickyButton && s.props.formId ? formState.forms[s.props.formId] : undefined;
        return form ? [{ s, i, form }] : [];
    });
    if (!forms.length) return null;
    const from = forms[forms.length - 1].i + 1;
    const end = page.sections.findIndex((s, i) => i >= from && s.type === 'cta');
    const to = (end < 0 ? page.sections.length : end) - 1;
    if (to < from) return null;
    const html = forms.map(({ s, form }) => `<div${dataFor(s.look?.audiences)}><a class="btn" href="#${esc(s.id)}">${esc(form.content.buttonLabel || 'Sign up')}</a></div>`).join('');
    return { from, to, html: `<div class="stk">${html}</div>` };
}
const STICKY_CSS = '.stk{display:none}@media(max-width:860px){.stk{display:block;position:sticky;bottom:0;z-index:5}.stk>div{padding:10px 16px calc(10px + env(safe-area-inset-bottom));background:var(--b);box-shadow:0 -4px 20px rgba(0,0,0,.2)}.stk .btn{display:block;text-align:center;margin:0}}';

/** One page by path ('/', '/services'). An unknown path is a real 404 page in the site's own look. */
export function renderSitePage(def: SiteDefinition, path: string, ctx: RenderContext): RenderedPage {
    mapPath = ctx.pagePath ?? ((p) => p);
    setPagePaths(def);
    assetUrlOf = ctx.assetUrl ?? (() => null);
    const page = findPage(def, path);
    reviewsData = ctx.reviews ?? null;
    socialFeedData = ctx.socialFeed ?? null;
    blogData = { latest: ctx.blog ?? null, on: blogOn(def) };
    listingsData = ctx.listings ?? null;
    staysData = ctx.stays ?? null;
    // ?category= and ?for= reach here inside the path (the preview) or as the live site's query string.
    const query = new URLSearchParams(path.includes('?') ? path.split('?')[1].split('#')[0] : (ctx.query || ''));
    listingPicked = query.get('category')?.slice(0, 40) || null;
    audiencePicked = query.get('for');
    business = { info: ctx.business ?? null, now: ctx.now ?? new Date(), settings: def.settings };
    setBasketState(ctx);
    formState = { preview: ctx.preview, forms: ctx.forms ?? {}, renderedAt: ctx.renderedAt ?? Date.now(), path: page ? (page.slug ? `/${page.slug}` : '/') : '/', canSell: ctx.canSell === true, products: ctx.products ?? {}, booking: ctx.booking ?? null };
    if (!page) {
        return { status: 404, html: documentHtml(def, null, ctx, `<section><div class="w n"><h1>Page not found</h1><p>That page isn't here. <a href="${esc(href('/'))}">Go to the home page</a>.</p></div></section>`) };
    }
    pickPage = page;
    const asked = query.get('pick')?.trim().toLowerCase();
    choicePicked = asked ? page.sections.flatMap((s) => (s.type === 'choice_buttons' ? s.props.items : [])).find((x) => x.label.toLowerCase() === asked)?.label ?? null : null;
    const h1At = h1Sections(page);
    const { beside, own } = placeTaps(page);
    let body = !h1At.size ? `<section><div class="w n"><h1>${esc(page.title)}</h1></div></section>` : '';
    let shade = false;
    const drawn = page.sections.map((s, i) => {
        // Background: 'auto' keeps the gentle alternation pages have always had; the owner can choose
        // plain, the soft tint, or a band of their brand colour (look.background).
        const look = s.look;
        if (own.get(i) === null) return '';
        const plain = s.type === 'hero' || s.type === 'cta' || s.type === 'switch';
        const auto: SectionBg = shade && !plain ? 'alt' : '';
        const bg: SectionBg = !look || look.background === 'auto' ? auto : look.background === 'soft' ? 'alt' : look.background === 'brand' ? 'band' : look.background === 'gradient' ? 'grad' : look.background === 'dark' ? 'inv' : '';
        if (!plain) shade = !shade;
        let html = sectionHtml(s, h1At.has(i), bg, beside.get(i));
        // Columns for grid sections (look.columns) — a class on the section's one grid.
        if (look && look.columns !== 'auto') html = html.replace(/class="grid(?=[ "])/, `class="grid c${look.columns}`);
        const audiences = own.get(i) ?? look?.audiences;
        return audiences?.length ? html.replace('<section', `<section${dataFor(audiences)}`) : html;
    });
    const stick = stickyButtons(page);
    if (stick) {
        drawn[stick.from] = `<div class="stw">${drawn[stick.from]}`;
        drawn[stick.to] += `${stick.html}</div>`;
    }
    body += drawn.join('\n');
    return { status: 200, html: documentHtml(def, page, ctx, body, undefined, widgetCss(def, page) + (stick ? STICKY_CSS : '') + page.sections.map((s) => { const f = s.type === 'signup' && s.props.formId ? formState.forms[s.props.formId] : undefined; return f && !f.secondStep ? currencyCss(f.fields) : ''; }).join('')) };
}

/** SignupProps.share, once they have signed up: the question, the page to pass on, and what it is called. */
export interface ShareInvite { question: string; url: string; text: string; }
/** Plain links — the site runs no script, so each opens the visitor's own app with the message written. */
function shareHtml(v: ShareInvite): string {
    const msg = encodeURIComponent(`${v.text} ${v.url}`);
    const ways = [['WhatsApp', `https://wa.me/?text=${msg}`], ['Text message', `sms:?&body=${msg}`], ['Email', `mailto:?subject=${encodeURIComponent(v.text)}&body=${msg}`]];
    return `<div class="card" style="margin-top:28px"><p><strong>${esc(v.question)}</strong></p><p>${ways.map(([l, u]) => `<a class="btn s" href="${esc(u)}" rel="noopener" style="margin:0 8px 8px 0">${l}</a>`).join('')}</p><p class="fine">Or copy this link: <span style="overflow-wrap:anywhere;user-select:all">${esc(v.url)}</span></p></div>`;
}

/** A plain page in the site's own look — what a visitor sees after sending a form, or when it fails. */
/**
 * `link`: an optional way on to another address (a quiz result's button) — only ever an http(s) URL
 * read from the stored form definition, never from the query string; drawn before the back button.
 */
export function renderSiteNotice(def: SiteDefinition, ctx: RenderContext, title: string, message: string, back: { label: string; path: string }, link?: { label: string; url: string } | null, share?: ShareInvite | null): string {
    mapPath = ctx.pagePath ?? ((p) => p);
    setPagePaths(def);
    assetUrlOf = ctx.assetUrl ?? (() => null);
    const onward = link && /^https?:\/\//i.test(link.url) ? `<a class="btn" href="${esc(link.url)}">${esc(link.label)}</a> ` : '';
    const body = `<section><div class="w n"><h1>${esc(title)}</h1>${paragraphs(message)}<p>${onward}<a class="btn${onward ? ' s' : ''}" href="${esc(href(back.path))}">${esc(back.label)}</a></p>${share ? shareHtml(share) : ''}</div></section>`;
    return documentHtml(def, null, { ...ctx }, body).replace('<title>Page not found |', `<title>${esc(title)} |`);
}

/** The colours of the switch choice a section belongs to, for a page drawn after its form was sent. */
function audienceCss(def: SiteDefinition, sectionId: string): string {
    const page = def.pages.find((p) => p.sections.some((s) => s.id === sectionId));
    const who = page?.sections.find((s) => s.id === sectionId)?.look?.audiences?.[0];
    const o = page && who ? switchOf(page)?.props.options.find((x) => x.id === who) : undefined;
    return o?.color ? choiceColours(def.theme, o.color, 'body') : '';
}

/**
 * Step two of a two-step sign-up form: the email address is saved, these are the other questions. Drawn
 * as the answer to step one's post (site-serve.ts), so the token never appears in an address.
 */
export function renderSiteSecondStep(def: SiteDefinition, ctx: RenderContext, v: { sectionId: string; form: SiteSignupForm; token: string; error: string | null; backPath: string; pick?: string | null; posted?: URLSearchParams | null }): string {
    startRender(def, ctx);
    formState = { ...formState, preview: ctx.preview, renderedAt: ctx.renderedAt ?? Date.now(), path: v.backPath.split('?')[0] };
    const step = v.form.secondStep ?? { heading: 'A few quick questions', intro: '', buttonLabel: 'Finish' };
    const picked = pickedAnswer(v.form.fields, v.pick ?? null);
    const given: Given = (name, f) => (v.posted ? v.posted.getAll(name) : picked?.id === f.id ? [picked.value] : []);
    const body = `<section><div class="w n"><p class="saved" role="status">✓ Your email address is saved.${v.form.confirmByEmail ? ' Check your inbox for a link to confirm it.' : ''}</p>
<h1>${esc(step.heading)}</h1>${step.intro ? paragraphs(step.intro) : ''}${v.error ? `<p role="alert"><strong>${esc(v.error)}</strong></p>` : ''}
${formOpen(v.sectionId, 'signup')}<input type="hidden" name="_c" value="${esc(v.token)}">
${questionsHtml(v.form.fields.filter((f) => f.type !== 'email'), given, v.form.foldLabel)}
${formButton(step.buttonLabel)}
</form></div></section>`;
    return documentHtml(def, null, { ...ctx }, body, undefined, `${audienceCss(def, v.sectionId)}.saved{font-weight:700}${currencyCss(v.form.fields)}`).replace('<title>Page not found |', `<title>${esc(step.heading)} |`);
}

/** A page of the site's own, with any body — the booking steps (booking-render.ts). Never indexed. */
export function renderSiteShell(def: SiteDefinition, ctx: RenderContext, title: string, bodyHtml: string): string {
    mapPath = ctx.pagePath ?? ((p) => p);
    setPagePaths(def);
    assetUrlOf = ctx.assetUrl ?? (() => null);
    return documentHtml(def, null, { ...ctx }, bodyHtml).replace('<title>Page not found |', `<title>${esc(title)} |`);
}

function startRender(def: SiteDefinition, ctx: RenderContext): void {
    setBasketState(ctx);
    mapPath = ctx.pagePath ?? ((p) => p);
    setPagePaths(def);
    assetUrlOf = ctx.assetUrl ?? (() => null);
    business = { info: ctx.business ?? null, now: ctx.now ?? new Date(), settings: def.settings };
}

/** /blog — the Blog Assistant's posts, newest first, in the site's own look. Page 1 is the indexed list. */
export function renderSiteBlogIndex(def: SiteDefinition, ctx: RenderContext, data: SiteBlogIndex): string {
    startRender(def, ctx);
    const label = def.settings.blog?.menuLabel || 'Blog';
    const first = `${ctx.origin}${BLOG_PATH}`;
    const pageUrl = data.cursor ? `${first}?cursor=${data.cursor}` : first;
    const list = data.posts.length
        ? `<div class="grid c3">${data.posts.map((p) => blogCardHtml(p, 'h2')).join('')}</div>`
        : '<p>No posts yet — check back soon.</p>';
    const pager = data.olderCursor || data.cursor
        ? `<nav class="pager" aria-label="More posts">${data.cursor ? `<a href="${esc(href(BLOG_PATH))}">Newest posts</a>` : '<span></span>'}${data.olderCursor ? `<a href="${esc(href(`${BLOG_PATH}?cursor=${encodeURIComponent(data.olderCursor)}`))}">Older posts</a>` : ''}</nav>` : '';
    const body = `<section><div class="w"><h1>${esc(label)}</h1>${list}${pager}</div></section>`;
    return documentHtml(def, null, ctx, body, {
        title: `${label} | ${def.settings.siteName}`,
        description: `The latest from ${def.settings.siteName}.`,
        // An "Older posts" page shifts with every new post: self-canonical, followed but not indexed.
        canonical: pageUrl, pageUrl, robots: data.cursor ? 'noindex, follow' : null,
        ogType: 'website', image: null, menuId: BLOG_MENU_ID,
        ld: [{ '@context': 'https://schema.org', '@type': 'Blog', name: `${def.settings.siteName} ${label}`, url: first,
            publisher: { '@type': 'Organization', name: def.settings.siteName } }],
    });
}

/**
 * /blog/<slug> — one post. Its body is the Blog Assistant's published HTML (the same that blog-page.ts
 * serves on bemoreswan.com); the site's CSP forbids scripts and frames, so nothing in it can run.
 */
export function renderSiteBlogPost(def: SiteDefinition, ctx: RenderContext, post: SiteBlogPost): string {
    startRender(def, ctx);
    const s = def.settings;
    const pageUrl = `${ctx.origin}${BLOG_PATH}/${encodeURIComponent(post.slug)}`;
    const date = post.publishedAt ? `<time datetime="${esc(post.publishedAt)}">${esc(shortDate(post.publishedAt))}</time>` : '';
    const body = `<article><section><div class="w art">
<p class="meta"><a href="${esc(href(BLOG_PATH))}">← ${esc(s.blog?.menuLabel || 'Blog')}</a>${date ? ` · ${date}` : ''}</p>
<h1>${esc(post.title)}</h1>
${post.imageUrl ? `<img class="hero-img" src="${esc(post.imageUrl)}" alt="${esc(post.imageAlt)}">` : ''}
<div class="body">${post.bodyHtml}</div>
${post.tags.length ? `<ul class="tags">${post.tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
</div></section></article>`;
    return documentHtml(def, null, ctx, body, {
        title: `${post.metaTitle || post.title} | ${s.siteName}`,
        description: post.description || null,
        canonical: post.canonicalUrl, pageUrl,
        robots: /noindex/i.test(post.robots) ? 'noindex, follow' : null,
        ogType: 'article', image: post.imageUrl, menuId: BLOG_MENU_ID,
        ld: [{
            '@context': 'https://schema.org', '@type': 'BlogPosting', headline: post.title, url: post.canonicalUrl, mainEntityOfPage: post.canonicalUrl,
            ...(post.description ? { description: post.description } : {}),
            ...(post.imageUrl ? { image: post.imageUrl } : {}),
            ...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
            ...(post.modifiedAt ? { dateModified: post.modifiedAt } : {}),
            ...(post.tags.length ? { keywords: post.tags.join(', ') } : {}),
            author: { '@type': 'Organization', name: s.siteName },
            publisher: { '@type': 'Organization', name: s.siteName, ...(logoSrc(def.theme) ? { logo: { '@type': 'ImageObject', url: logoSrc(def.theme) } } : {}) },
        }],
    });
}

const SOLD_OUT_HTML = '<p class="price" data-sold-out><strong>Sold out</strong></p>';

/** The basket this render draws for (RenderContext.basket); off = the one-product Buy button. */
let basketState: { on: boolean; id: string | null; count: number } = { on: false, id: null, count: 0 };
const setBasketState = (ctx: RenderContext) => { basketState = ctx.basket?.on && !ctx.preview ? { on: true, id: ctx.basket.id, count: ctx.basket.count } : { on: false, id: null, count: 0 }; };
const basketHref = (id: string) => `${BASKET_PATH}?b=${encodeURIComponent(id)}`;
/** "View basket (3)" under a products section or on a product page, once this address carries a basket. */
const viewBasketHtml = () => (basketState.on && basketState.id && basketState.count > 0 ? `<p class="basket-link"><a class="btn s" href="${esc(basketHref(basketState.id))}" data-view-basket>View basket (${basketState.count})</a></p>` : '');

const availability = (stock: number | null | undefined) => (stock != null ? { availability: stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' } : {});
/** schema.org offers for a product: one per option when it has options (each its own price and stock), else one. */
function productOffers(pr: SiteRenderProduct, siteName: string, url: string | null): { offers?: unknown } {
    if (pr.buyPence === null) return {};
    const seller = { '@type': 'Organization', name: siteName };
    const at = url ? { url } : {};
    if (pr.options?.options.length) {
        const offers = pr.options.options.map((o) => ({ o, pence: optionPence(pr.buyPence, o, pr.currency) })).filter((x) => x.pence !== null)
            .map(({ o, pence }) => ({ '@type': 'Offer', name: o.label, price: (pence! / 100).toFixed(2), priceCurrency: pr.currency || 'GBP', ...at, ...availability(o.stock), seller }));
        return offers.length ? { offers } : {};
    }
    return { offers: { '@type': 'Offer', price: (pr.buyPence / 100).toFixed(2), priceCurrency: pr.currency || 'GBP', ...at, ...availability(pr.stock), seller } };
}

/** The Buy form: which section and product, and the name and price the visitor SAW (checked at the click). */
function buyFormHtml(sectionId: string, pr: SiteRenderProduct, label: string, backPath: string, option?: { id: number; pence: number }): string {
    // A Shopkeeper workspace adds to the basket instead (shop-basket.ts); the same checks run on both.
    const basket = basketState.on ? `<input type="hidden" name="_a" value="add">${basketState.id ? `<input type="hidden" name="_b" value="${esc(basketState.id)}">` : ''}` : '';
    if (basketState.on) label = 'Add to basket';
    return `<form method="post" action="${BUY_ACTION}">${basket}<input type="hidden" name="_s" value="${esc(sectionId)}"><input type="hidden" name="_pid" value="${pr.id}"><input type="hidden" name="_n" value="${esc(pr.name)}">${option ? `<input type="hidden" name="_o" value="${option.id}">` : ''}<input type="hidden" name="_v" value="${option ? option.pence : pr.buyPence}"><input type="hidden" name="_p" value="${esc(backPath)}"><button class="btn" type="submit">${esc(label)}</button></form>`;
}

/**
 * "Tell me when it's back" under a SOLD-OUT product on its own page (shop-waitlist.ts, Phase 2 slice 6): Shopkeeper
 * workspaces only (basketState.on — never in a preview). Posts to /_buy with _a=notify; joins that product's list.
 */
function waitlistFormHtml(sectionId: string, pr: SiteRenderProduct, backPath: string): string {
    if (!basketState.on) return '';
    const b = basketState.id ? `<input type="hidden" name="_b" value="${esc(basketState.id)}">` : '';
    return `<form method="post" action="${BUY_ACTION}" class="waitlist" data-waitlist><input type="hidden" name="_a" value="${WAITLIST_ACTION}">${b}<input type="hidden" name="_s" value="${esc(sectionId)}"><input type="hidden" name="_pid" value="${pr.id}"><input type="hidden" name="_p" value="${esc(backPath)}"><label>Tell me when it's back <input type="email" name="${EMAIL_FIELD}" required autocomplete="email" maxlength="254" inputmode="email" placeholder="Your email address"></label><button class="btn s" type="submit">Tell me</button><p class="fine">One email when it's back in stock. Nothing else.</p></form>`;
}

/** A product's options on its page: each with its own price and its own Buy button (or Sold out). */
function optionsHtml(sectionId: string, pr: SiteRenderProduct, label: string, path: string, selling: boolean): string {
    const po = pr.options!;
    const rows = po.options.map((o) => {
        const pence = optionPence(pr.buyPence, o, pr.currency);
        if (pence === null) return '';
        const price = formatMoney(pence, pr.currency || 'GBP');
        const action = o.stock != null && o.stock <= 0 ? '<span data-sold-out><strong>Sold out</strong></span>'
            : selling ? buyFormHtml(sectionId, pr, label, path, { id: o.id, pence }) : '';
        return `<li data-option="${o.id}"><span><strong>${esc(o.label)}</strong> · ${esc(price)}</span>${action}</li>`;
    }).filter(Boolean).join('');
    return `<h2>${esc(po.group)}</h2><ul class="opts">${rows}</ul>`;
}

/**
 * /shop/<id>-<name> — one product's own page (site-product-page.ts): picture, price, description, and
 * the same Buy form as its card (or Sold out). site-serve.ts serves it only while a products section
 * on the published site offers the product, so `sectionId` is always that section.
 */
export function renderSiteProduct(def: SiteDefinition, ctx: RenderContext, pr: SiteRenderProduct): string | null {
    const sectionId = productSections(def).get(pr.id);
    if (!sectionId) return null;
    startRender(def, ctx);
    const s = def.settings;
    const path = productPagePath(pr);
    const pageUrl = `${ctx.origin}${path}`;
    const section = def.pages.flatMap((p) => p.sections).find((x) => x.id === sectionId);
    const label = section && section.type === 'products' ? section.props.buyLabel : 'Buy now';
    const home = productHomePage(def, pr.id);
    const img = pr.imageAssetId ? assetUrlOf(pr.imageAssetId) || '' : '';
    const selling = ctx.canSell === true && !ctx.preview;
    const hasOptions = pr.buyPence !== null && !!pr.options?.options.length;
    let buy = '';
    if (hasOptions) buy = optionsHtml(sectionId, pr, label, path, selling);
    else if (pr.buyPence !== null && pr.stock != null && pr.stock <= 0) buy = SOLD_OUT_HTML;
    else if (pr.buyPence !== null && selling) buy = buyFormHtml(sectionId, pr, label, path);
    const canBuySomething = hasOptions ? selling && !allOptionsSoldOut(pr.options!.options) : buy !== '' && buy !== SOLD_OUT_HTML;
    const wholeSoldOut = pr.buyPence !== null && (hasOptions ? allOptionsSoldOut(pr.options!.options) : pr.stock != null && pr.stock <= 0);
    // Only once the waiting-list table is on this database (review #908): no box that can only say "not switched on".
    const waitlist = wholeSoldOut && ctx.waitlist === true ? waitlistFormHtml(sectionId, pr, path) : '';
    const terms = canBuySomething ? `<p class="fine"><a href="${esc(href(SHOP_TERMS_PATH))}">Delivery &amp; returns</a></p>` : '';
    const body = `<article><section><div class="w art li pr">
<p class="meta"><a href="${esc(href(home ? home.path : '/'))}">← ${esc(home ? home.title : 'Home')}</a></p>
<h1>${esc(pr.name)}</h1>
${img ? `<img class="hero-img" src="${esc(img)}" alt="${esc(pr.name)}">` : ''}
${pr.price ? `<p class="price"><strong>${esc(pr.price)}</strong></p>` : ''}
${buy}${waitlist}${viewBasketHtml()}${terms}
${pr.description ? `<div class="body">${paragraphs(pr.description)}</div>` : ''}
</div></section></article>`;
    const offer = productOffers(pr, s.siteName, pageUrl);
    return documentHtml(def, null, ctx, body, {
        title: `${pr.name} | ${s.siteName}`,
        description: pr.description ? pr.description.replace(/\s+/g, ' ').slice(0, 160) : null,
        canonical: pageUrl, pageUrl, robots: null, ogType: 'website', image: img || null, menuId: home?.id ?? '',
        ld: [{ '@context': 'https://schema.org', '@type': 'Product', name: pr.name, url: pageUrl, ...(pr.description ? { description: pr.description } : {}), ...(img ? { image: img } : {}), ...offer }],
    });
}

export interface BasketPageView { id: string | null; lines: PricedLine[]; dropped: string[]; canSell: boolean; continuePath: string; /** shop-delivery.ts deliveryWords, when rates are set. */ delivery?: string | null }

/**
 * /basket?b=<id> — the buyer's basket (shop-basket.ts): every line priced from Business Information again,
 * a quantity box and Remove for each, the total, and Check out. No script: every change is a small form to
 * /_buy that comes back here. Never indexed, never cached (site-serve.ts).
 */
export function renderSiteBasket(def: SiteDefinition, ctx: RenderContext, v: BasketPageView): string {
    startRender(def, ctx);
    const s = def.settings;
    const hid = (n: string, val: string | number) => `<input type="hidden" name="${n}" value="${esc(String(val))}">`;
    const bid = v.id ? hid('_b', v.id) : '';
    const back = hid('_p', BASKET_PATH);
    const notes = v.dropped.length ? `<div class="facts">${v.dropped.map((d) => `<p>${esc(d)}: taken out of your basket.</p>`).join('')}</div>` : '';
    let body: string;
    if (!v.id || !v.lines.length) {
        body = `<h1>Your basket</h1>${notes}<p>Your basket is empty.</p><p><a class="btn" href="${esc(href(v.continuePath))}">Continue shopping</a></p>`;
    } else {
        const currency = v.lines[0].currency;
        const rows = v.lines.map((l) => {
            const qtyOpts = Array.from({ length: Math.max(1, l.max) }, (_, i) => `<option value="${i + 1}"${i + 1 === Math.min(l.qty, Math.max(1, l.max)) ? ' selected' : ''}>${i + 1}</option>`).join('');
            const qty = l.max > 0
                ? `<form method="post" action="${BUY_ACTION}" class="qty">${hid('_a', 'set')}${bid}${back}${hid('_i', l.index)}<label>Quantity <select name="_q">${qtyOpts}</select></label> <button class="btn s" type="submit">Update</button></form>`
                : '';
            const remove = `<form method="post" action="${BUY_ACTION}">${hid('_a', 'remove')}${bid}${back}${hid('_i', l.index)}<button class="btn s" type="submit">Remove</button></form>`;
            return `<li data-basket-line="${l.index}"><span><strong>${esc(l.name)}</strong> · ${esc(formatMoney(l.unit, l.currency))} each${l.problem ? ` · <strong data-line-problem>${esc(l.problem)}</strong>` : ''}</span><span>${esc(formatMoney(l.unit * l.qty, l.currency))}</span>${qty}${remove}</li>`;
        }).join('');
        const blocker = checkoutBlocker(v.lines) ?? (v.canSell ? null : 'Online payments aren\'t available right now. Please get in touch with the business to buy these.');
        const checkout = blocker
            ? `<p class="fine" data-basket-blocked>${esc(blocker)}</p>`
            // Phase 2 (shop-buyer-audience.ts): an UNTICKED news box; ticked, the buyer joins the Audience once they've paid.
            : `<form method="post" action="${BUY_ACTION}">${hid('_a', 'checkout')}${bid}${back}<div class="fine" data-basket-news><label><input type="checkbox" name="_news" value="1"> ${esc(newsBoxLabel(s.siteName))}</label><label data-basket-news-email>${esc(EMAIL_HINT)} <input type="email" name="${EMAIL_FIELD}" autocomplete="email" maxlength="254" inputmode="email"></label></div><button class="btn" type="submit">Check out</button></form>`;
        body = `<h1>Your basket</h1>${notes}<ul class="opts basket">${rows}</ul>
<p class="price"><strong>Total: ${esc(formatMoney(basketTotal(v.lines), currency))}</strong></p>
${v.delivery ? `<p data-basket-delivery><strong>Delivery:</strong> ${esc(v.delivery)}. You choose on the next page; the cost is added there before you pay.</p>` : ''}
<p class="fine">Delivery and your right to cancel are on our <a href="${esc(href(SHOP_TERMS_PATH))}">Delivery &amp; returns</a> page. You pay securely on Stripe's page.</p>
${checkout}
<p><a href="${esc(href(v.continuePath))}">← Continue shopping</a></p>`;
    }
    const pageUrl = `${ctx.origin}${BASKET_PATH}`;
    return documentHtml(def, null, ctx, `<section><div class="w art pr">${body}</div></section>`, {
        title: `Your basket | ${s.siteName}`, description: null, canonical: pageUrl, pageUrl, robots: 'noindex, nofollow', ogType: 'website', image: null, menuId: '', ld: [],
    });
}

/** /listings/<slug> — one listing's own page, in the site's own look. */
export function renderSiteListing(def: SiteDefinition, ctx: RenderContext, l: SiteRenderListing): string {
    startRender(def, ctx);
    const s = def.settings;
    const pageUrl = `${ctx.origin}${LISTING_PATH}/${encodeURIComponent(l.slug)}`;
    const img = l.imageAssetId ? assetUrlOf(l.imageAssetId) || '' : '';
    // Back to the page whose listings section shows this kind (the first one), else home.
    const back = def.pages.find((p) => p.sections.some((x) => x.type === 'listings' && x.props.kind === l.kind));
    const backPath = back ? (back.slug ? `/${back.slug}` : '/') : '/';
    const facts = [
        l.when ? `<p><strong>When:</strong> ${esc(l.when)}</p>` : '',
        l.location ? `<p><strong>Where:</strong> ${esc(l.location)}</p>` : '',
        l.category ? `<p><strong>Category:</strong> ${esc(l.category)}</p>` : '',
    ].filter(Boolean).join('');
    const buttons = [
        l.linkUrl ? `<a class="btn" href="${esc(l.linkUrl)}" rel="noopener">${esc(l.linkLabel || (l.kind === 'event' ? 'Find out more' : 'Visit'))}</a>` : '',
        l.kind === 'event' && l.startsOn ? `<a class="btn s" href="${esc(href(`${LISTING_PATH}/${encodeURIComponent(l.slug)}.ics`))}" download>Add to calendar</a>` : '',
    ].filter(Boolean).join('');
    const body = `<article><section><div class="w art li">
<p class="meta"><a href="${esc(href(backPath))}">← ${esc(back ? back.title : 'Home')}</a></p>
<h1>${esc(l.title)}</h1>
${img ? `<img class="hero-img" src="${esc(img)}" alt="${esc(l.imageAlt || '')}">` : ''}
${facts ? `<div class="facts">${facts}</div>` : ''}
${l.summary ? `<p class="sub">${esc(l.summary)}</p>` : ''}
${l.body ? `<div class="body">${paragraphs(l.body)}</div>` : ''}
${buttons ? `<p>${buttons}</p>` : ''}
</div></section></article>`;
    return documentHtml(def, null, ctx, body, {
        title: `${l.title}${l.when ? ` — ${l.when}` : ''} | ${s.siteName}`,
        description: l.summary || (l.body ? l.body.replace(/\s+/g, ' ').slice(0, 160) : null),
        canonical: pageUrl, pageUrl, robots: null, ogType: 'website', image: img || null, menuId: back?.id ?? '',
        ld: [listingLd(l, s.siteName, pageUrl, img || null)],
    });
}

/** Two months of a stay's calendar. A free night links to the booking step starting that day. */
function stayCalendarHtml(v: StayPageView, bookBase: string): string {
    const head = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<th scope="col" abbr="${d}">${d.slice(0, 2)}</th>`).join('');
    const months = v.months.map((m) => {
        const cells = m.days.map((d) => {
            if (!d) return '<td></td>';
            const n = Number(d.date.slice(8));
            const label = new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
            if (d.past || !d.open) return `<td><span class="past">${n}</span></td>`;
            if (d.free <= 0) return `<td><span class="gone" aria-label="${esc(`${label}: booked`)}">${n}</span></td>`;
            return `<td><a href="${esc(href(`${bookBase}&in=${d.date}`))}" aria-label="${esc(`Arrive ${label}`)}">${n}</a></td>`;
        });
        const rows: string[] = [];
        for (let i = 0; i < cells.length; i += 7) rows.push(`<tr>${cells.slice(i, i + 7).join('')}${'<td></td>'.repeat(Math.max(0, 7 - cells.slice(i, i + 7).length))}</tr>`);
        return `<table class="cal"><caption>${esc(m.label)}</caption><thead><tr>${head}</tr></thead><tbody>${rows.join('')}</tbody></table>`;
    }).join('');
    const here = `${STAY_PATH}/${v.stay.slug}`;
    const nav = v.prevMonth || v.nextMonth
        ? `<nav class="calnav" aria-label="Other months">${v.prevMonth ? `<a href="${esc(href(`${here}?month=${v.prevMonth}`))}#dates">← Earlier</a>` : '<span></span>'}${v.nextMonth ? `<a href="${esc(href(`${here}?month=${v.nextMonth}`))}#dates">Later →</a>` : ''}</nav>` : '';
    return `<div class="cals">${months}</div>${nav}`;
}

/** /stays/<slug> — one holiday let or room type: photos, facts, prices from, calendar, and "check dates". */
export function renderSiteStay(def: SiteDefinition, ctx: RenderContext, v: StayPageView, bookPath: string): string {
    startRender(def, ctx);
    const s = def.settings;
    const x = v.stay;
    const pageUrl = `${ctx.origin}${STAY_PATH}/${encodeURIComponent(x.slug)}`;
    const pics = x.images.map((im) => ({ src: assetUrlOf(im.assetId) || '', alt: im.alt })).filter((im) => im.src);
    const back = def.pages.find((p) => p.sections.some((sec) => sec.type === 'stays'));
    const backPath = back ? (back.slug ? `/${back.slug}` : '/') : '/';
    const bookBase = `${bookPath}?stay=${x.id}`;
    const maxRooms = x.stayType === 'room' ? Math.max(1, x.units) : 1;
    const guestOpts = Array.from({ length: x.maxGuests * maxRooms }, (_, i) => `<option value="${i + 1}"${i + 1 === Math.min(2, x.maxGuests) ? ' selected' : ''}>${i + 1}</option>`).join('');
    const roomOpts = maxRooms > 1 ? `<label>Rooms<select name="rooms">${Array.from({ length: maxRooms }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('')}</select></label>` : '';
    const facts = stayFacts(x);
    const times = `Check-in from ${esc(fmtClock(x.checkInTime))} · check-out by ${esc(fmtClock(x.checkOutTime))}`;
    const amenities = x.amenities.map((a) => STAY_AMENITIES[a]).filter(Boolean);
    const body = `<article><section><div class="w art st">
<p class="meta"><a href="${esc(href(backPath))}">← ${esc(back ? back.title : 'Home')}</a></p>
<h1>${esc(x.name)}</h1>
${x.summary ? `<p class="sub">${esc(x.summary)}</p>` : ''}
${pics.length ? `<div class="pics">${pics.slice(0, 5).map((im, i) => `<img src="${esc(im.src)}" alt="${esc(im.alt)}"${i ? ' loading="lazy"' : ''}>`).join('')}</div>` : ''}
<div class="facts">${facts.map((f) => `<span>${esc(f)}</span>`).join('')}${x.fromPrice ? `<span class="price">${esc(x.fromPrice)}</span>` : ''}</div>
${x.description ? `<div class="body">${paragraphs(x.description)}</div>` : ''}
${amenities.length ? `<h2>What's there</h2><ul class="am">${amenities.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
<h2 id="dates">Dates and prices</h2>
<p class="fine">${times}. Choose the day you arrive, or put in your dates below. Crossed-out dates are booked.</p>
${stayCalendarHtml(v, bookBase)}
<form class="fm" method="get" action="${esc(href(bookPath))}">
<input type="hidden" name="stay" value="${x.id}">
<label>Arrive<input type="date" name="in" required min="${esc(v.today)}"></label>
<label>Leave<input type="date" name="out" required min="${esc(v.today)}"></label>
<label>Guests<select name="guests">${guestOpts}</select></label>
${roomOpts}
<button class="btn" type="submit">Check price</button>
</form>
${x.houseRules ? `<h2>House rules</h2><div class="body">${paragraphs(x.houseRules)}</div>` : ''}
<h2>Cancellation</h2><p>${esc(describeCancellation(x.pricing.cancellation))}</p>
${x.address ? `<p><strong>Where:</strong> ${esc(x.address)}</p>` : ''}
${x.licenceNumber ? `<p class="fine">Licence / registration number: ${esc(x.licenceNumber)}</p>` : ''}
</div></section></article>`;
    const isRoom = x.stayType === 'room';
    const ld: Record<string, unknown> = {
        '@context': 'https://schema.org', '@type': isRoom ? 'HotelRoom' : 'VacationRental', name: x.name, url: pageUrl,
        ...(x.summary || x.description ? { description: x.summary || x.description!.slice(0, 300) } : {}),
        ...(pics.length ? { image: pics.map((p) => p.src) } : {}),
        ...(x.address ? { address: x.address } : {}),
        occupancy: { '@type': 'QuantitativeValue', maxValue: x.maxGuests },
        ...(x.bedrooms !== null ? { numberOfBedrooms: x.bedrooms } : {}),
        ...(x.bathrooms !== null ? { numberOfBathroomsTotal: x.bathrooms } : {}),
        ...(amenities.length ? { amenityFeature: amenities.map((a) => ({ '@type': 'LocationFeatureSpecification', name: a, value: true })) } : {}),
        ...(isRoom ? { containedInPlace: { '@type': 'BedAndBreakfast', name: s.siteName, url: ctx.origin } } : { checkinTime: x.checkInTime, checkoutTime: x.checkOutTime }),
    };
    return documentHtml(def, null, ctx, body, {
        title: `${x.name} | ${s.siteName}`,
        description: x.summary || (x.description ? x.description.replace(/\s+/g, ' ').slice(0, 160) : `${facts.join(', ')}.`),
        canonical: pageUrl, pageUrl, robots: null, ogType: 'website', image: pics[0]?.src ?? null, menuId: back?.id ?? '',
        ld: [ld],
    });
}

/** "16:00" → "4pm", "10:30" → "10:30am". */
function fmtClock(t: string): string {
    const [h, m] = t.split(':').map(Number);
    return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''}${h < 12 ? 'am' : 'pm'}`;
}

/** `blog`: the blog's own addresses when it is on — only posts whose canonical is this site belong here. */
export function renderSitemap(def: SiteDefinition, origin: string, blog: Array<{ slug: string; lastmod: string | null }> = [], listings: Array<{ slug: string; lastmod: string | null }> = [], stays: string[] = [], productPaths: string[] = []): string {
    const blogUrls = blogOn(def)
        ? [`  <url><loc>${esc(`${origin}${BLOG_PATH}`)}</loc></url>`, ...blog.map((b) => `  <url><loc>${esc(`${origin}${BLOG_PATH}/${encodeURIComponent(b.slug)}`)}</loc>${b.lastmod ? `<lastmod>${esc(b.lastmod.slice(0, 10))}</lastmod>` : ''}</url>`)]
        : [];
    return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[...def.pages.map((p) => `  <url><loc>${esc(`${origin}${p.slug ? `/${p.slug}` : '/'}`)}</loc></url>`), ...blogUrls,
    ...listings.map((l) => `  <url><loc>${esc(`${origin}${LISTING_PATH}/${encodeURIComponent(l.slug)}`)}</loc>${l.lastmod ? `<lastmod>${esc(l.lastmod.slice(0, 10))}</lastmod>` : ''}</url>`),
    ...stays.map((slug) => `  <url><loc>${esc(`${origin}${STAY_PATH}/${slug}`)}</loc></url>`),
    ...productPaths.map((pp) => `  <url><loc>${esc(`${origin}${pp}`)}</loc></url>`)].join('\n')}
</urlset>
`;
}

export function renderRobots(origin: string, preview: boolean): string {
    return preview ? 'User-agent: *\nDisallow: /\n' : `User-agent: *\nAllow: /\n\nSitemap: ${origin}/sitemap.xml\n`;
}
