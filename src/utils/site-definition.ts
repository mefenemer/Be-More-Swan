// src/utils/site-definition.ts — what a Website Assistant site IS. docs/website-assistant-plan.md §4.2, §5.1.
//
// A site is a JSON definition — theme, navigation, pages, sections, footer, business details — that
// our own renderer (site-render.ts) turns into HTML. The model NEVER writes HTML: it proposes typed
// operations (add a section, change a headline, reorder, set the theme), and every one of them, and
// every save from the editor, passes through ONE gate: `normaliseSiteDefinition`. That is the Form
// Builder pattern (memory: form-builder-definition), and it is what makes these promises hold:
//   · every page renders, on every screen size, because only known sections with known props exist;
//   · nothing a user or a model types can become markup, script or a dangerous link — text is text,
//     links are https / mailto / tel / one of the site's own pages, images are https with alt text;
//   · the plan's page cap, one home page, unique page addresses and readable colours always hold.
//
// PURE: no database, no network. tests/site-definition.test.ts.

import { fillTemplateWords, templateById } from '../config/site-templates';
import { contrastRatio, normalizeHex, readableInkOn } from './brand-kit';
import { mapInlineLinks, mapPropStrings } from './site-rich-text';
import { clampText, stripLoneSurrogates } from './text-safe';
import { SOCIAL_PLATFORMS, type SocialPlatform } from '../config/platform-formats';

// ── Shapes ──────────────────────────────────────────────────────────────────────────────────

/**
 * Lettering. The first four are the device's own fonts; the rest are pairings of open-licence fonts
 * we host ourselves (/site-fonts — no visitor is sent to Google), drawn by site-render.ts FONT_PAIRS.
 */
export type FontKey = 'sans' | 'serif' | 'rounded' | 'system'
    | 'editorial' | 'classic' | 'elegant' | 'modern' | 'bold' | 'friendly' | 'tech' | 'warm'
    | 'expressive' | 'characterful' | 'geometric' | 'startup' | 'arty' | 'poster' | 'soft';
export type SpacingKey = 'compact' | 'regular' | 'airy';
export type HeaderKey = 'standard' | 'centered';
export type RadiusKey = 'none' | 'small' | 'medium' | 'large';
export type ButtonStyleKey = 'solid' | 'outline' | 'pill';
export type CardStyleKey = 'bordered' | 'shadow' | 'flat';
export const BUTTON_STYLES: readonly ButtonStyleKey[] = ['solid', 'outline', 'pill'];
export const CARD_STYLES: readonly CardStyleKey[] = ['bordered', 'shadow', 'flat'];
export type BusinessType = 'Organization' | 'LocalBusiness' | 'ProfessionalService' | 'Store';

export interface SiteTheme {
    primaryColor: string;
    textColor: string;
    backgroundColor: string;
    font: FontKey;
    radius: RadiusKey;
    /** Room around sections (templates, owner, 2026-10-18). Optional: absent = 'regular', today's look. */
    spacing?: SpacingKey;
    /** A soft tint for alternating sections; null = the grey of today. */
    accentColor?: string | null;
    /**
     * A second brand colour (2026-11-08): the button in a call-to-action band, so it stands out on
     * the main colour — Restorative Futures' terracotta "Book" on teal. null/absent = today's look.
     */
    secondaryColor?: string | null;
    /** Buttons: filled (today), outlined, or filled and fully rounded. Absent = 'solid'. (2026-11-08) */
    buttonStyle?: ButtonStyleKey;
    /** Cards (features, steps, testimonials…): a thin border (today), a soft shadow, or flat. Absent = 'bordered'. */
    cardStyle?: CardStyleKey;
    /** Headings in their own colour; must read on the background. null/absent = the text colour. */
    headingColor?: string | null;
    /** The header band's colour (its words take a readable ink); null/absent = the page background. */
    headerColor?: string | null;
    /** The footer band's colour; null/absent = the page background. */
    footerColor?: string | null;
    /**
     * The words on the main colour (2026-12-31): 'text' = the site's own text colour wherever it reads well
     * there (dark words on a bright red), instead of the white that is chosen first. Absent = automatic.
     */
    primaryInk?: 'text';
    /** The logo and menu side by side ('standard'), or the logo centred above the menu. */
    header?: HeaderKey;
    /** https URL of the logo; null = the site name in text. */
    logoUrl: string | null;
    /**
     * A logo from the workspace's own media library (content_assets id) — what "Choose picture"
     * sets. Wins over logoUrl. Ownership is checked when it is saved (site-store.ts verifySiteAssets).
     */
    logoAssetId?: number | null;
}

export interface SiteSettings {
    siteName: string;
    /**
     * Their profiles elsewhere (2026-11-08): https addresses on the social sites in SOCIAL_LINK_SITES,
     * linked in the footer and given to search engines (schema.org sameAs). An import brings them.
     */
    socialLinks?: string[];
    /** The picture shown when someone shares a link to the site (og:image), on every page without its own. Only when set. */
    shareImage?: Image;
    /** The search description of the home page when it has none of its own. */
    description: string | null;
    businessType: BusinessType;
    /** Town or city — what a buyer (or an AI assistant) needs to know where you work. */
    locality: string | null;
    email: string | null;
    phone: string | null;
    /**
     * What this website does (owner, 2026-10-16): the optional features switched ON. null = never
     * chosen, everything offered. A feature switched off hides its kinds of section from the editor,
     * the chat and the AI draft, and its tab (Orders, Bookings) from the assistant.
     */
    features: SiteFeature[] | null;
    /** The template this site was started from (src/config/site-templates.ts) — the AI draft then
     *  writes the words INTO that layout rather than a new one. Null = none. */
    template?: string | null;
    /**
     * The Blog Assistant's posts on this site (site-blog.ts): /blog lists them and /blog/<slug> shows
     * each one, drawn by our renderer in the site's own look — no embed, no script. The posts live in
     * the Blog Assistant (blog_posts); the site holds only this switch and the menu label. Absent = off.
     */
    blog?: SiteBlogSettings;
}

export interface SiteBlogSettings { enabled: boolean; menuLabel: string; }
/** Where a site's blog lives. A page may not take this address while the blog is on. */
export const BLOG_PATH = '/blog';
export const BLOG_SLUG = 'blog';
export const DEFAULT_BLOG_LABEL = 'Blog';
/** Whether this site shows the Blog Assistant's posts at /blog. */
export const blogOn = (def: Pick<SiteDefinition, 'settings'>): boolean => def.settings.blog?.enabled === true;

export const SITE_FEATURES = ['shop', 'bookings', 'menu', 'hours', 'gallery', 'reviews', 'signup', 'faq', 'listings', 'stays'] as const;
export type SiteFeature = typeof SITE_FEATURES[number];
/** The kinds of section each feature brings. Everything not listed is always offered. */
export const FEATURE_SECTIONS: Record<SiteFeature, SectionType[]> = {
    shop: ['products'], bookings: ['booking'], menu: ['menu'], hours: ['hours'],
    gallery: ['gallery'], reviews: ['reviews'], signup: ['signup', 'choice_buttons'], faq: ['faq'], listings: ['listings'], stays: ['stays'],
};
export const FEATURE_LABELS: Record<SiteFeature, string> = {
    shop: 'Sell things (shop and Buy buttons)', bookings: 'Take bookings (appointments, tables, classes)', menu: 'A food or drinks menu',
    hours: 'Opening hours', gallery: 'A picture gallery', reviews: 'Customer reviews', signup: 'Email sign-up and free downloads', faq: 'Questions and answers',
    listings: 'Listings — an events calendar, a directory or another list',
    stays: 'Holiday lets or B&B rooms (stays by the night)',
};
/** The feature a kind of section belongs to, or null when it is always offered. */
export function featureOf(type: SectionType): SiteFeature | null {
    return (SITE_FEATURES.find((f) => FEATURE_SECTIONS[f].includes(type)) as SiteFeature | undefined) ?? null;
}
/** Whether this site offers a kind of section. */
export function sectionAllowed(settings: Pick<SiteSettings, 'features'>, type: SectionType): boolean {
    const f = featureOf(type);
    return !f || !settings.features || settings.features.includes(f);
}
function cleanFeatures(v: unknown): SiteFeature[] | null {
    if (!Array.isArray(v)) return null;
    return SITE_FEATURES.filter((f) => v.includes(f));
}

export interface Link { label: string; href: string; }
/**
 * A picture: either a web address (url) or one of the workspace's own library pictures (assetId —
 * what "Choose picture" and chat attachments set; url is then ''). A library picture is drawn
 * through a signed, permanent link (newsletter-media-url.ts), and is checked to belong to the
 * workspace whenever it is saved (site-store.ts verifySiteAssets).
 */
export interface Image {
    url: string; alt: string; assetId?: number | null;
    /**
     * A library VIDEO rather than a picture (owner, 2026-10-17): drawn as a silent, looping video.
     * Only ever true for a library asset, and set from the asset itself when the site is saved
     * (markVideos) — never trusted from the editor or the model. Allowed in a hero, a text section
     * and a gallery; a logo, a sign-up picture or a product picture stays a picture.
     */
    video?: boolean;
}

export interface HeroProps {
    /** 'cover': the picture fills the section behind the words (templates, 2026-10-18). */
    layout: 'centered' | 'split' | 'banner' | 'cover';
    eyebrow: string | null;
    headline: string;
    subheadline: string | null;
    primaryCta: Link | null;
    secondaryCta: Link | null;
    image: Image | null;
}
/**
 * `link` (optional, 2026-11-08): where the card leads — "Read more" to the page about that course or
 * service. An imported site keeps its card links this way; drawn as a link under the card's words.
 */
export interface ItemsProps { heading: string | null; intro: string | null; items: Array<{ title: string; body: string; link?: Link | null; image?: Image | null }>; }
/** Text, optionally with a picture beside it (left or right — on a phone it sits above the words). */
/** headingAlign: where the heading sits (FR#8, 2026-11-10). Absent = left, so older sites read unchanged. */
export type HeadingAlign = 'left' | 'center' | 'right';
/** textAlign: where the body text sits (FR#11, 2026-11-12). Absent = left, the same as headingAlign. */
export interface TextProps { heading: string | null; body: string; image: Image | null; imageSide: 'left' | 'right'; headingAlign?: HeadingAlign; textAlign?: HeadingAlign; }
export interface FaqProps { heading: string | null; items: Array<{ q: string; a: string }>; }
export interface CtaProps { heading: string; body: string | null; button: Link; }
/** What customers say — the proof a buyer looks for (and the Mystery Shopper checks for). */
export interface TestimonialsProps { heading: string | null; items: Array<{ quote: string; name: string; detail: string | null }>; }
/**
 * An enquiry form (step 3b). Name, email, message (and phone when asked). Messages are kept for the
 * site's owner (site_enquiries) — they are NOT a sign-up: nobody joins the Audience by asking a question.
 */
/** `offerUpdates`: an unticked "Send me news and offers by email" box — ticked, the enquirer joins the Audience (enquiry-audience.ts). */
export interface ContactProps { heading: string | null; intro: string | null; askPhone: boolean; buttonLabel: string; offerUpdates: boolean; }
/**
 * One of the workspace's Form Builder sign-up forms, drawn on the site (step 3b). `formId` is an
 * audience_forms id; whether it belongs to this workspace and is active is checked when the page is
 * drawn and again when someone signs up — a form that is not usable draws nothing on the live site.
 */
/** `image`: optional — a cover beside the form, e.g. the free guide's front page (a lead magnet). */
export interface SignupProps {
    heading: string | null; intro: string | null; formId: number | null; image: Image | null;
    /** On a phone, a button to this form stays at the bottom of the screen once they have scrolled past it. */
    stickyButton?: true;
    /** Asked after they sign up ("Know someone who'd want this?"), above ways to share the page. */
    share?: string;
}
/**
 * Things the business sells. `productIds` are Business Information ▸ Products & Services rows
 * (org_products) — the ONE place names, prices and pictures live: the page and checkout read them
 * from there (site-shop.ts loadSiteProducts), so a price changed once changes everywhere. Only a
 * product with a FIXED price gets a Buy button (product-price.ts buyablePence).
 *
 * `items` is the older shape (owner-typed copies inside the site), kept only so a site made before
 * products moved can still be drawn and its items moved into Business Information (sites.ts
 * products_import). New sections never get items; legacy items are shown but never sold.
 */
/**
 * Bookings (docs/booking-plan.md). The section is only the doorway: services come from Business
 * Information products with a duration, opening hours and rules from Business Information ▸ Opening
 * hours & bookings, and every step after the first is a page of its own (/_book — booking-render.ts).
 * `serviceIds` empty = every bookable service. `askStaff` offers a choice of who (or "anyone").
 */
/**
 * Opening hours & contact: the "Open now · closes 6pm" badge, the week's hours, closed days coming
 * up, and one-tap Call / WhatsApp / Email / Directions — all read from Business Information (hours,
 * where to find you) and the site's business details (phone, email). Holds no facts of its own.
 */
/**
 * A menu or price list: Business Information products and services, in groups the owner names
 * ("Starters", "Cuts & colour"), as name · price lines. Like `products`, it holds only WHICH products
 * and in what order — names, prices, descriptions and lengths are read from Business Information when
 * the page is drawn, so a price changed there changes here. Nothing on it is bought; see `products`.
 */
export interface MenuGroup { title: string | null; productIds: number[]; }
export interface MenuProps { heading: string | null; intro: string | null; groups: MenuGroup[]; showDescriptions: boolean; showDurations: boolean; note: string | null; }
/**
 * A gallery: the owner's own pictures (library assets, or an https address) — each with a description
 * of what it shows (alt, required) and an optional caption. `layout` square = an even grid of cropped
 * tiles; natural = each picture at its own shape. Every picture links to itself at full size (no
 * script on customer sites, so no lightbox).
 */
export interface GalleryImage extends Image { caption: string | null; }
export interface GalleryProps { heading: string | null; intro: string | null; layout: 'square' | 'natural'; images: GalleryImage[]; }
/**
 * Reviews from Audience ▸ Reviews (org_reviews) — the customers' words, never typed into
 * the site. `reviewIds` chooses which to quote, in order; empty = the newest. The summary ("4.8 ★
 * from 23 reviews") is always the honest average of every review recorded, hidden ones included.
 */
export interface ReviewsProps { heading: string | null; intro: string | null; reviewIds: number[]; limit: number; showSummary: boolean; }
/**
 * The latest social posts (site-social-feed.ts) — ONLY posts published through Be More Swan, read
 * when the page is drawn, so the section holds no posts: just which platforms ([] = all), how many,
 * and whether it is on. `enabled` false keeps the section (and its settings and place) but leaves it
 * off the live site — "turn the feed off for now" without losing where it was.
 */
export interface SocialFeedProps { heading: string | null; intro: string | null; platforms: SocialPlatform[]; count: number; enabled: boolean; }
/**
 * The newest posts from the Blog Assistant (site-blog.ts) — read when the page is drawn, so the section
 * holds no posts: only how many and whether it is on. Each card links to /blog/<slug>, so adding one
 * switches the site's blog on (applyOperation).
 */
export interface BlogPostsProps { heading: string | null; intro: string | null; count: number; enabled: boolean; }
/**
 * Listings (site-listings.ts, the Listings tab): the workspace's own events (dated) or entries
 * (places, people, jobs…), read when the page is drawn — the section holds no entries, only which
 * kind, which categories ([] = all), upcoming only or all, how many, and whether visitors may send
 * one in ("Post your event" — it waits for the owner's approval before it appears). `filter` draws a
 * category filter (plain links, no script). Each entry has its own page at /listings/<slug>.
 */
export interface ListingsProps { heading: string | null; intro: string | null; kind: 'event' | 'entry'; categories: string[]; show: 'upcoming' | 'all'; count: number; layout: 'cards' | 'list'; filter: boolean; allowPosts: boolean; postLabel: string; }
/**
 * Stays (stays.ts, Business Information ▸ Stays): holiday lets and B&B room types, read when the page
 * is drawn — the section holds only WHICH ones ([] = every active one), never names or prices. Each
 * has its own page at /stays/<slug> with its calendar; booking starts at /_book?stay=<id>.
 */
export interface StaysProps { heading: string | null; intro: string | null; stayIds: number[]; buttonLabel: string; }
/**
 * A switch at the top of a page: "I'm an influencer / I'm a business" (owner, 2026-12-31). Each option
 * is an audience; any section on the page can be shown to some of them only (SectionLook.audiences), so
 * the page changes as the visitor picks — with no script (radio buttons and CSS, site-render.ts). The
 * first option is picked unless the address says otherwise (?for=<option id>). `color` repaints the
 * page's main colour for that audience; null keeps the site's own.
 */
export interface SwitchOption { id: string; label: string; color: string | null; }
export interface SwitchProps { label: string; options: SwitchOption[]; }
/**
 * Example cards a visitor can answer (owner, 2026-12-31): each card shows a picture, a title and a line,
 * with a No and a Yes button. Yes shows the yes words; No asks why (`reasons`, each with its own reply),
 * or shows the no words when there are no reasons. Nothing is sent or stored — it shows how the business
 * works. No script. `besideHero` puts it in the opening section above it, in place of a picture.
 */
export interface TapReason { label: string; reply: string; }
export interface TapCardsProps {
    heading: string | null; intro: string | null; besideHero: boolean;
    items: Array<{ title: string; body: string; image?: Image | null }>;
    noLabel: string; yesLabel: string;
    yesTitle: string; yesBody: string | null;
    noTitle: string; noBody: string | null; reasons: TapReason[];
    replyTitle: string; nextLabel: string; caption: string | null;
}
/**
 * Example results with a button that changes them (owner, 2026-12-31): a big number ("7 of 20 said yes"),
 * bars, and a tip whose button shows the after figures ("Raise it to £150" → 10). No script. The figures
 * are the owner's own example, so `caption` says they are one.
 */
export interface TapResultsProps {
    heading: string | null; intro: string | null; besideHero: boolean;
    count: number; countAfter: number; countLabel: string;
    items: Array<{ label: string; before: number; after: number }>;
    tip: string; buttonLabel: string; tipAfter: string; buttonAfterLabel: string; caption: string | null;
}
/**
 * A two-column table: "What you're used to" beside "With us" (owner, 2026-12-31). `headingAccent` is a second
 * part of the heading in the site's tint. The right-hand column is the owner's side, on the tint.
 */
export interface ComparisonProps { heading: string | null; headingAccent: string | null; intro: string | null; leftLabel: string; rightLabel: string; items: Array<{ left: string; right: string }>; }
/**
 * Buttons a visitor picks from ("Beauty", "Fitness"), each leading to the page's sign-up form with that answer
 * filled in (owner, 2026-12-31). A button matches any choice question in the form that offers the same words, so
 * nothing links the two but the wording. Plain links (?pick=), no script; on a page with a switch each visitor
 * goes to the form their choice shows.
 */
export interface ChoiceButtonsProps { heading: string | null; intro: string | null; items: Array<{ label: string }>; }
export interface HoursProps { heading: string | null; intro: string | null; showHours: boolean; showContact: boolean; showAddress: boolean; }
/** 'class': classes and events — dated sessions with places (class-sessions.ts), not times from opening hours. */
export type BookingSectionKind = 'appointment' | 'consultation' | 'table' | 'class';
export interface BookingProps { heading: string | null; intro: string | null; kind: BookingSectionKind; serviceIds: number[]; askStaff: boolean; buttonLabel: string; }
export interface ProductItem { name: string; description: string | null; price: number | null; image: Image | null; }
export interface ProductsProps { heading: string | null; intro: string | null; productIds: number[]; items: ProductItem[]; collectAddress: boolean; buyLabel: string; }

/**
 * How a section looks, on top of what it says — the same for every section type. Closed set of
 * choices (never CSS): `background` auto = the alternating tint the page has always had; `columns`
 * applies to grid sections (features, steps, testimonials, products); `menuLabel` makes the section
 * a menu entry on a one-page site (the menu links down the page to it).
 */
/** 'dark' = a band in the site's text colour, with words in its background colour. */
export interface SectionLook { background: 'auto' | 'plain' | 'soft' | 'brand' | 'gradient' | 'dark'; columns: 'auto' | 2 | 3; menuLabel: string | null;
    /** Only for these options of the page's switch (SwitchOption ids). Absent = everyone. */
    audiences?: string[]; }
export const DEFAULT_LOOK: SectionLook = { background: 'auto', columns: 'auto', menuLabel: null };

export type Section = SectionBody & { look?: SectionLook };
export type SectionBody =
    | { id: string; type: 'hero'; props: HeroProps }
    | { id: string; type: 'features'; props: ItemsProps }
    | { id: string; type: 'steps'; props: ItemsProps }
    | { id: string; type: 'text'; props: TextProps }
    | { id: string; type: 'faq'; props: FaqProps }
    | { id: string; type: 'cta'; props: CtaProps }
    | { id: string; type: 'testimonials'; props: TestimonialsProps }
    | { id: string; type: 'contact'; props: ContactProps }
    | { id: string; type: 'signup'; props: SignupProps }
    | { id: string; type: 'products'; props: ProductsProps }
    | { id: string; type: 'booking'; props: BookingProps }
    | { id: string; type: 'hours'; props: HoursProps }
    | { id: string; type: 'menu'; props: MenuProps }
    | { id: string; type: 'gallery'; props: GalleryProps }
    | { id: string; type: 'reviews'; props: ReviewsProps }
    | { id: string; type: 'social_feed'; props: SocialFeedProps }
    | { id: string; type: 'blog_posts'; props: BlogPostsProps }
    | { id: string; type: 'listings'; props: ListingsProps }
    | { id: string; type: 'stays'; props: StaysProps }
    | { id: string; type: 'switch'; props: SwitchProps }
    | { id: string; type: 'tap_cards'; props: TapCardsProps }
    | { id: string; type: 'tap_results'; props: TapResultsProps }
    | { id: string; type: 'comparison'; props: ComparisonProps }
    | { id: string; type: 'choice_buttons'; props: ChoiceButtonsProps };
export type SectionType = SectionBody['type'];
export const SECTION_TYPES: readonly SectionType[] = ['hero', 'features', 'steps', 'text', 'faq', 'testimonials', 'cta', 'contact', 'signup', 'products', 'booking', 'hours', 'menu', 'gallery', 'reviews', 'social_feed', 'blog_posts', 'listings', 'stays', 'switch', 'tap_cards', 'tap_results', 'comparison', 'choice_buttons'];

export interface SitePageDef {
    id: string;
    /** '' is the home page; otherwise the page's address, e.g. 'services'. */
    slug: string;
    title: string;
    seo: { title: string | null; description: string | null };
    sections: Section[];
    /** Left out of the menu, still reachable by its address — a landing page for an ad or a post. */
    hideFromMenu: boolean;
    /**
     * Shown in the menu UNDER this page (its pageId), in a drop-down — "Testimonials" under "About
     * Us", the courses under "Our Courses" (2026-11-08: the menu holds LIMITS.navItems entries, and
     * Restorative Futures' 13 pages lost Contact and Booking from it). One level only: the parent is
     * never the home page and never under another page itself. Absent/null = an entry of its own.
     */
    menuParent?: string | null;
}

export interface SiteDefinition {
    version: 1;
    theme: SiteTheme;
    settings: SiteSettings;
    /** Page ids, in menu order. Empty = every page, in page order. */
    nav: Array<{ label: string; pageId: string }>;
    pages: SitePageDef[];
    footer: { text: string | null };
    /**
     * 'pages' — the menu lists pages. 'one_page' — everything that matters is on the home page and
     * the menu links down it to the sections that have a menu label (other pages may still exist,
     * e.g. landing pages, and are listed after those unless hidden).
     */
    structure: 'pages' | 'one_page';
    /**
     * Old addresses that now live elsewhere on this site (2026-11-08): an imported page whose address
     * changed (/services/coaching → /coaching), so links and search results that point at the old one
     * still arrive. Answered with a 301 by site-serve.ts. Absent = none.
     */
    redirects?: SiteRedirect[];
}
export interface SiteRedirect { from: string; to: string; }

// ── Limits ──────────────────────────────────────────────────────────────────────────────────

export const LIMITS = {
    siteName: 80, description: 170, locality: 80, email: 254, phone: 30,
    pageTitle: 80, seoTitle: 65, seoDescription: 170, slug: 80,
    redirects: 100, sectionsPerPage: 40, navItems: 7, navChildren: 12, navLabel: 30, navChildLabel: 48, footer: 300,
    headline: 120, subheadline: 300, eyebrow: 40, ctaLabel: 40, href: 500, alt: 150,
    itemTitle: 80, itemBody: 400, intro: 300, textBody: 3000, faqItems: 15, q: 200, a: 1000,
    features: 9, stepsMin: 2, steps: 6, testimonials: 9, quote: 500, personName: 80, personDetail: 80,
    buttonLabel: 40, products: 12, productName: 80, productDescription: 400,
    menuGroups: 12, menuItems: 100, menuNote: 300, galleryImages: 24, caption: 150, reviewsShown: 12, socialPosts: 12, blogPosts: 12, listingsShown: 60, listingCategories: 20, listingCategory: 40,
    switchOptionsMin: 2, switchOptions: 4, tapCards: 6, tapReasons: 6, tapLabel: 30, tapText: 200, tapBars: 6, tapFigure: 9999, compareRows: 12, compareCell: 160, choiceButtons: 20,
    /** Pence. Stripe's GBP minimum is 30p; the ceiling is a sanity bound for a small-business shop. */
    minPrice: 30, maxPrice: 1_000_000,
} as const;

/**
 * What the editor counts each text box against, so an owner sees "too long" while typing rather
 * than a shortened sentence afterwards. Mirrors cleanSection (tests/site-text-clamp.test.ts holds
 * the two together): `fields` by prop name, `sectionFields` where a section's own limit differs,
 * `itemFields` inside lists, `linkLabel` for button text.
 */
export const EDITOR_LIMITS = {
    fields: { eyebrow: LIMITS.eyebrow, headline: LIMITS.headline, subheadline: LIMITS.subheadline, heading: LIMITS.headline, intro: LIMITS.intro, buttonLabel: LIMITS.buttonLabel, buyLabel: LIMITS.buttonLabel, note: LIMITS.menuNote },
    sectionFields: { text: { body: LIMITS.textBody }, cta: { body: LIMITS.subheadline } } as Partial<Record<SectionType, Record<string, number>>>,
    itemFields: { title: LIMITS.itemTitle, body: LIMITS.itemBody, q: LIMITS.q, a: LIMITS.a, quote: LIMITS.quote, name: LIMITS.personName, detail: LIMITS.personDetail, left: LIMITS.compareCell, right: LIMITS.compareCell },
    linkLabel: LIMITS.ctaLabel,
} as const;

/**
 * The most pages a site may have. No plan limits pages (owner, 2026-10-31 — the £29 plan's 5 and
 * the Busywork Buster's 15 were removed); this is only a safety ceiling so a runaway draft or
 * import can't build an unusable site. Not advertised anywhere — if a real customer reaches it,
 * raise it.
 */
export const DEFAULT_MAX_PAGES = 100;
/** Below this, body text on the background is hard to read (WCAG AA for body text). */
export const MIN_TEXT_CONTRAST = 4.5;
/** Page addresses we serve ourselves, which a page may never take. */
// 'listings': each listing's own page is /listings/<slug> (site-listings.ts LISTING_PATH).
// 'stays': each holiday let / room type has its own page at /stays/<slug> (site-stays.ts STAY_PATH).
export const RESERVED_SLUGS = new Set(['sitemap.xml', 'robots.txt', 'api', 'preview', 'assets', 'favicon.ico', '_bms', 'report', 'listings', 'stays']);

export const DEFAULT_THEME: SiteTheme = {
    primaryColor: '#1f2937', textColor: '#1f2937', backgroundColor: '#ffffff', font: 'sans', radius: 'medium', logoUrl: null,
};

// ── Text and link cleaning ──────────────────────────────────────────────────────────────────

/** Plain text: control characters out, whitespace collapsed (newlines kept where `multiline`), clamped. */
export function cleanText(v: unknown, max: number, multiline = false): string {
    if (typeof v !== 'string') return '';
    let s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    s = multiline
        ? s.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').split('\n').map((l) => l.trim()).join('\n').trim()
        : s.replace(/\s+/g, ' ').trim();
    if (s.length <= max) return s;
    const cut = clampText(s, max);
    onShortened?.(cut);
    return cut;
}

/**
 * Told about every text cleanText had to shorten while normaliseSiteDefinition runs, so the owner
 * hears about it instead of finding a sentence cut short on their live site. Normalising is
 * synchronous, so one module-level listener is enough.
 */
let onShortened: ((kept: string) => void) | null = null;

/** The warning for one shortened text: where it now ends, so the owner can find it. */
export function shortenedWarning(kept: string): string {
    const tail = kept.length > 50 ? `…${stripLoneSurrogates(kept.slice(-50)).replace(/^\S*\s/, '')}` : kept;
    return `Some text was too long for its place and was shortened. It now ends "${tail}" — check it reads well.`;
}
const textOrNull = (v: unknown, max: number, multiline = false) => cleanText(v, max, multiline) || null;

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const ID_RE = /^[a-z0-9_-]{1,24}$/;

/** A page address from anything a person or model typed: 'Our Services!' → 'our-services'. */
export function slugify(v: unknown): string {
    return cleanText(v, 200).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
        .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, LIMITS.slug).replace(/-+$/, '');
}

/**
 * A link a visitor can safely follow: https, mailto, tel, an in-page anchor, or one of this site's
 * own pages ('/' or '/<slug>' — checked against the real pages in a second pass). Everything else —
 * javascript:, data:, plain http, protocol-relative — is refused (null).
 */
export function cleanHref(v: unknown): string | null {
    const s = cleanText(v, LIMITS.href);
    if (!s) return null;
    if (s === '/' || /^\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) return s;
    // A page with a switch, opened at one of its choices (SwitchProps): /?for=business.
    if (/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*)?\?for=[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) return s;
    if (/^#[a-z0-9_-]{1,40}$/i.test(s)) return s;
    if (/^mailto:[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/i.test(s)) return s;
    if (/^tel:\+?[0-9 ()-]{5,20}$/i.test(s)) return s.replace(/\s+/g, '');
    try {
        const u = new URL(s);
        if (u.protocol !== 'https:' || u.username || u.password) return null;
        return u.toString();
    } catch { return null; }
}

/** A card with its picture replaced — or taken off (null), leaving no empty `image` key behind. */
function withCardImage(it: ItemsProps['items'][number], image: Image | null): ItemsProps['items'][number] {
    const { image: _old, ...rest } = it;
    return image ? { ...rest, image } : rest;
}

/** A card with its link replaced — or taken off (null), leaving no empty `link` key behind. */
function withItemLink(it: ItemsProps['items'][number], link: Link | null): ItemsProps['items'][number] {
    const { link: _old, ...rest } = it;
    return link ? { ...rest, link } : rest;
}

function cleanLink(v: unknown): Link | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const label = cleanText(o.label, LIMITS.ctaLabel);
    const href = cleanHref(o.href);
    return label && href ? { label, href } : null;
}

/** An image must be https AND described — an image without alt text is dropped, not shipped. */
function cleanImage(v: unknown, warn: (m: string) => void): Image | null {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    const alt = cleanText(o.alt, LIMITS.alt);
    const assetId = Number(o.assetId);
    if (Number.isInteger(assetId) && assetId > 0) {
        if (!alt) { warn('A picture was left out: every picture needs a short description of what it shows.'); return null; }
        return o.video === true ? { url: '', alt, assetId, video: true } : { url: '', alt, assetId };
    }
    const url = cleanHref(o.url);
    if (!url || !url.startsWith('https://')) { if (o.url) warn('An image was left out: it needs an https address.'); return null; }
    if (!alt) { warn('An image was left out: every image needs a short description (alt text).'); return null; }
    return { url, alt };
}

// ── Sections ────────────────────────────────────────────────────────────────────────────────

function items(v: unknown, max: number, warn: (m: string) => void): ItemsProps['items'] {
    const list = Array.isArray(v) ? v : [];
    const out = list.map((x) => {
        const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
        const link = cleanLink(o.link);
        // A card's own picture (2026-11-08): shown across its top. Pictures only — never a video.
        const image = o.image ? cleanImage(o.image, warn) : null;
        const item: ItemsProps['items'][number] = { title: cleanText(o.title, LIMITS.itemTitle), body: cleanText(o.body, LIMITS.itemBody, true) };
        if (link) item.link = link;
        if (image) item.image = image;
        return item;
    }).filter((x) => x.title);
    if (out.length > max) warn(`Only the first ${max} items were kept.`);
    return out.slice(0, max);
}

/** One section's props, cleaned. Null = not a usable section (dropped, with a warning). */
export function cleanSection(type: unknown, rawProps: unknown, warn: (m: string) => void): Omit<Section, 'id'> | null {
    const p = (rawProps && typeof rawProps === 'object' ? rawProps : {}) as Record<string, unknown>;
    switch (type) {
        case 'hero': {
            const headline = cleanText(p.headline, LIMITS.headline);
            if (!headline) { warn('A hero section was left out: it needs a headline.'); return null; }
            const layout = p.layout === 'split' || p.layout === 'banner' || p.layout === 'cover' ? p.layout : 'centered';
            return { type: 'hero', props: {
                layout, headline,
                eyebrow: textOrNull(p.eyebrow, LIMITS.eyebrow),
                subheadline: textOrNull(p.subheadline, LIMITS.subheadline),
                primaryCta: cleanLink(p.primaryCta), secondaryCta: cleanLink(p.secondaryCta),
                image: cleanImage(p.image, warn),
            } };
        }
        case 'features':
        case 'steps': {
            const max = type === 'features' ? LIMITS.features : LIMITS.steps;
            const list = items(p.items, max, warn);
            if (!list.length) { warn(`A ${type} section was left out: it has no items.`); return null; }
            if (type === 'steps' && list.length < LIMITS.stepsMin) { warn('A steps section was left out: it needs at least two steps.'); return null; }
            return { type, props: { heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true), items: list } };
        }
        case 'text': {
            const body = cleanText(p.body, LIMITS.textBody, true);
            if (!body) { warn('A text section was left out: it is empty.'); return null; }
            // Heading alignment: kept only when it isn't the default left, so a stored definition only grows when used.
            // Body text alignment (FR#11) follows the same rule.
            const align = (v: unknown): HeadingAlign | null => v === 'center' || v === 'centre' ? 'center' : v === 'right' ? 'right' : null;
            const headingAlign = align(p.headingAlign);
            const textAlign = align(p.textAlign);
            return { type: 'text', props: { heading: textOrNull(p.heading, LIMITS.headline), body, image: cleanImage(p.image, warn), imageSide: p.imageSide === 'left' ? 'left' : 'right', ...(headingAlign ? { headingAlign } : {}), ...(textAlign ? { textAlign } : {}) } };
        }
        case 'faq': {
            const list = (Array.isArray(p.items) ? p.items : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                return { q: cleanText(o.q, LIMITS.q), a: cleanText(o.a, LIMITS.a, true) };
            }).filter((x) => x.q && x.a);
            if (!list.length) { warn('A questions section was left out: it has no questions with answers.'); return null; }
            if (list.length > LIMITS.faqItems) warn(`Only the first ${LIMITS.faqItems} questions were kept.`);
            return { type: 'faq', props: { heading: textOrNull(p.heading, LIMITS.headline), items: list.slice(0, LIMITS.faqItems) } };
        }
        case 'testimonials': {
            const list = (Array.isArray(p.items) ? p.items : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                return { quote: cleanText(o.quote, LIMITS.quote, true), name: cleanText(o.name, LIMITS.personName), detail: textOrNull(o.detail, LIMITS.personDetail) };
            }).filter((x) => x.quote && x.name);
            // A quote with nobody's name on it is the kind of proof buyers distrust — it needs one.
            if (!list.length) { warn('A testimonials section was left out: each quote needs the customer\'s name.'); return null; }
            if (list.length > LIMITS.testimonials) warn(`Only the first ${LIMITS.testimonials} testimonials were kept.`);
            return { type: 'testimonials', props: { heading: textOrNull(p.heading, LIMITS.headline), items: list.slice(0, LIMITS.testimonials) } };
        }
        case 'cta': {
            const heading = cleanText(p.heading, LIMITS.headline);
            const button = cleanLink(p.button);
            if (!heading || !button) { warn('A call-to-action section was left out: it needs a heading and a button.'); return null; }
            return { type: 'cta', props: { heading, body: textOrNull(p.body, LIMITS.subheadline, true), button } };
        }
        case 'contact': {
            return { type: 'contact', props: {
                heading: textOrNull(p.heading, LIMITS.headline),
                intro: textOrNull(p.intro, LIMITS.intro, true),
                askPhone: p.askPhone === true,
                buttonLabel: cleanText(p.buttonLabel, LIMITS.buttonLabel) || 'Send message',
                offerUpdates: p.offerUpdates !== false,
            } };
        }
        case 'products': {
            const ids = [...new Set((Array.isArray(p.productIds) ? p.productIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
            if (ids.length > LIMITS.products) warn(`Only the first ${LIMITS.products} products were kept.`);
            const list = (Array.isArray(p.items) ? p.items : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                const raw = o.price;
                const pence = raw === null || raw === undefined || raw === '' ? null : Math.round(Number(raw));
                let price: number | null = null;
                if (pence !== null) {
                    if (Number.isFinite(pence) && pence >= LIMITS.minPrice && pence <= LIMITS.maxPrice) price = pence;
                    else warn(`A price was left out: it must be between £${(LIMITS.minPrice / 100).toFixed(2)} and £${(LIMITS.maxPrice / 100).toLocaleString('en-GB')}.`);
                }
                return { name: cleanText(o.name, LIMITS.productName), description: textOrNull(o.description, LIMITS.productDescription, true), price, image: cleanImage(o.image, warn) };
            }).filter((x) => x.name);
            if (!ids.length && !list.length) { warn('A products section was left out: choose at least one of your products.'); return null; }
            if (list.length > LIMITS.products) warn(`Only the first ${LIMITS.products} items were kept.`);
            return { type: 'products', props: {
                heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true),
                productIds: ids.slice(0, LIMITS.products),
                items: list.slice(0, LIMITS.products), collectAddress: p.collectAddress === true,
                buyLabel: cleanText(p.buyLabel, LIMITS.buttonLabel) || 'Buy now',
            } };
        }
        case 'reviews': {
            const ids = [...new Set((Array.isArray(p.reviewIds) ? p.reviewIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
            if (ids.length > LIMITS.reviewsShown) warn(`A reviews section quotes up to ${LIMITS.reviewsShown} reviews; the rest were left out.`);
            const limit = Number(p.limit);
            return { type: 'reviews', props: {
                heading: textOrNull(p.heading, LIMITS.headline) ?? 'What our customers say', intro: textOrNull(p.intro, LIMITS.intro, true),
                reviewIds: ids.slice(0, LIMITS.reviewsShown),
                limit: Number.isInteger(limit) && limit >= 1 && limit <= LIMITS.reviewsShown ? limit : 6,
                showSummary: p.showSummary !== false,
            } };
        }
        case 'social_feed': {
            const platforms = SOCIAL_PLATFORMS.filter((x) => Array.isArray(p.platforms) && p.platforms.map((v) => (v === 'twitter' ? 'x' : v)).includes(x));
            const count = Number(p.count);
            return { type: 'social_feed', props: {
                heading: textOrNull(p.heading, LIMITS.headline) ?? 'Latest from us', intro: textOrNull(p.intro, LIMITS.intro, true),
                platforms,
                count: Number.isInteger(count) && count >= 1 && count <= LIMITS.socialPosts ? count : 6,
                enabled: p.enabled !== false,
            } };
        }
        case 'blog_posts': {
            const count = Number(p.count);
            return { type: 'blog_posts', props: {
                heading: textOrNull(p.heading, LIMITS.headline) ?? 'From our blog', intro: textOrNull(p.intro, LIMITS.intro, true),
                count: Number.isInteger(count) && count >= 1 && count <= LIMITS.blogPosts ? count : 3,
                enabled: p.enabled !== false,
            } };
        }
        case 'listings': {
            const count = Number(p.count);
            const cats = [...new Set((Array.isArray(p.categories) ? p.categories : []).map((c) => cleanText(c, LIMITS.listingCategory)).filter(Boolean))];
            return { type: 'listings', props: {
                heading: textOrNull(p.heading, LIMITS.headline) ?? (p.kind === 'entry' ? 'Directory' : 'What\'s on'), intro: textOrNull(p.intro, LIMITS.intro, true),
                kind: p.kind === 'entry' ? 'entry' : 'event',
                categories: cats.slice(0, LIMITS.listingCategories),
                show: p.show === 'all' ? 'all' : 'upcoming',
                count: Number.isInteger(count) && count >= 1 && count <= LIMITS.listingsShown ? count : 12,
                layout: p.layout === 'list' ? 'list' : 'cards',
                filter: p.filter !== false,
                allowPosts: p.allowPosts === true,
                postLabel: cleanText(p.postLabel, LIMITS.buttonLabel) || (p.kind === 'entry' ? 'Add a listing' : 'Post your event'),
            } };
        }
        case 'stays': {
            const ids = [...new Set((Array.isArray(p.stayIds) ? p.stayIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
            return { type: 'stays', props: {
                heading: textOrNull(p.heading, LIMITS.headline) ?? 'Stay with us', intro: textOrNull(p.intro, LIMITS.intro, true),
                stayIds: ids.slice(0, 50),
                buttonLabel: cleanText(p.buttonLabel, LIMITS.buttonLabel) || 'See dates and prices',
            } };
        }
        case 'gallery': {
            const raw = Array.isArray(p.images) ? p.images : [];
            const images = raw.map((x) => {
                const img = cleanImage(x, warn);
                if (!img) return null;
                const o = x as Record<string, unknown>;
                return { ...img, caption: textOrNull(o.caption, LIMITS.caption) };
            }).filter((x): x is GalleryImage => !!x);
            if (!images.length) { warn('A gallery was left out: add at least one picture, each with a short description of what it shows.'); return null; }
            if (images.length > LIMITS.galleryImages) warn(`A gallery shows up to ${LIMITS.galleryImages} pictures; the rest were left out.`);
            return { type: 'gallery', props: {
                heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true),
                layout: p.layout === 'natural' ? 'natural' : 'square', images: images.slice(0, LIMITS.galleryImages),
            } };
        }
        case 'menu': {
            // Each product once across the whole menu; empty groups dropped; the item cap counts all groups.
            const seen = new Set<number>();
            let left: number = LIMITS.menuItems;
            const rawGroups = Array.isArray(p.groups) ? p.groups : [];
            if (rawGroups.length > LIMITS.menuGroups) warn(`Only the first ${LIMITS.menuGroups} menu groups were kept.`);
            const groups = rawGroups.slice(0, LIMITS.menuGroups).map((g) => {
                const o = (g && typeof g === 'object' ? g : {}) as Record<string, unknown>;
                const ids = (Array.isArray(o.productIds) ? o.productIds : []).map(Number)
                    .filter((n) => Number.isInteger(n) && n > 0 && !seen.has(n) && (seen.add(n), true));
                const kept = ids.slice(0, Math.max(0, left));
                if (kept.length < ids.length) warn(`A menu shows up to ${LIMITS.menuItems} items; the rest were left out.`);
                left -= kept.length;
                return { title: textOrNull(o.title, LIMITS.itemTitle), productIds: kept };
            }).filter((g) => g.productIds.length);
            if (!groups.length) { warn('A menu was left out: choose at least one of your products or services.'); return null; }
            return { type: 'menu', props: {
                heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true), groups,
                showDescriptions: p.showDescriptions !== false, showDurations: p.showDurations === true,
                note: textOrNull(p.note, LIMITS.menuNote, true),
            } };
        }
        case 'hours': {
            const flag = (k: string) => p[k] !== false;   // on unless turned off
            return { type: 'hours', props: {
                heading: textOrNull(p.heading, LIMITS.headline) ?? 'Opening hours', intro: textOrNull(p.intro, LIMITS.intro, true),
                showHours: flag('showHours'), showContact: flag('showContact'), showAddress: flag('showAddress'),
            } };
        }
        case 'booking': {
            const kind = p.kind === 'table' || p.kind === 'consultation' || p.kind === 'class' ? p.kind : 'appointment';
            return { type: 'booking', props: {
                heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true), kind,
                serviceIds: [...new Set((Array.isArray(p.serviceIds) ? p.serviceIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50),
                askStaff: kind !== 'table' && kind !== 'class' && p.askStaff === true,
                buttonLabel: cleanText(p.buttonLabel, LIMITS.buttonLabel) || (kind === 'table' ? 'Find a table' : kind === 'class' ? 'See all dates' : 'Choose a time'),
            } };
        }
        case 'signup': {
            const id = Number(p.formId);
            return { type: 'signup', props: {
                heading: textOrNull(p.heading, LIMITS.headline),
                intro: textOrNull(p.intro, LIMITS.intro, true),
                formId: Number.isInteger(id) && id > 0 ? id : null,
                image: cleanImage(p.image, warn),
                ...(p.stickyButton === true ? { stickyButton: true as const } : {}),
                ...(cleanText(p.share, LIMITS.headline) ? { share: cleanText(p.share, LIMITS.headline) } : {}),
            } };
        }
        case 'switch': {
            const used = new Set<string>();
            const options = (Array.isArray(p.options) ? p.options : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                const label = cleanText(o.label, LIMITS.tapLabel);
                if (!label) return null;
                // The id is what sections and links (?for=) refer to, so renaming an option keeps it.
                const base = (typeof o.id === 'string' && o.id.length <= 24 && AUDIENCE_RE.test(o.id) ? o.id : slugify(label).slice(0, 24).replace(/-+$/, '')) || 'option';
                let id = base; let n = 2;
                while (used.has(id)) id = `${base.slice(0, 21)}-${n++}`;
                used.add(id);
                return { id, label, color: normalizeHex(typeof o.color === 'string' ? o.color : '') ?? null };
            }).filter((x): x is SwitchOption => !!x);
            if (options.length < LIMITS.switchOptionsMin) { warn('A switch was left out: it needs at least two choices.'); return null; }
            if (options.length > LIMITS.switchOptions) warn(`A switch can have up to ${LIMITS.switchOptions} choices; the rest were left out.`);
            return { type: 'switch', props: { label: cleanText(p.label, LIMITS.itemTitle) || 'Choose who you are', options: options.slice(0, LIMITS.switchOptions) } };
        }
        case 'tap_cards': {
            const list = items(p.items, LIMITS.tapCards, warn).map(({ link: _link, ...it }) => it);
            if (!list.length) { warn('An example cards section was left out: it needs at least one card with a title.'); return null; }
            const allReasons = (Array.isArray(p.reasons) ? p.reasons : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                return { label: cleanText(o.label, LIMITS.tapLabel), reply: cleanText(o.reply, LIMITS.tapText) };
            }).filter((x) => x.label);
            if (allReasons.length > LIMITS.tapReasons) warn(`Only the first ${LIMITS.tapReasons} reasons were kept.`);
            return { type: 'tap_cards', props: {
                heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true), besideHero: p.besideHero === true,
                items: list,
                noLabel: cleanText(p.noLabel, LIMITS.tapLabel) || 'No', yesLabel: cleanText(p.yesLabel, LIMITS.tapLabel) || 'Yes',
                yesTitle: cleanText(p.yesTitle, LIMITS.itemTitle) || 'That\'s a yes.', yesBody: textOrNull(p.yesBody, LIMITS.tapText),
                noTitle: cleanText(p.noTitle, LIMITS.itemTitle) || (allReasons.length ? 'What put you off?' : 'That\'s a no.'), noBody: textOrNull(p.noBody, LIMITS.tapText),
                reasons: allReasons.slice(0, LIMITS.tapReasons),
                replyTitle: cleanText(p.replyTitle, LIMITS.itemTitle) || 'Noted.',
                nextLabel: cleanText(p.nextLabel, LIMITS.buttonLabel) || 'Show another',
                caption: textOrNull(p.caption, LIMITS.caption),
            } };
        }
        case 'tap_results': {
            const figure = (v: unknown) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(0, Math.min(LIMITS.tapFigure, n)) : 0; };
            const after = (v: unknown, before: unknown) => figure(v === undefined || v === null || v === '' ? before : v);
            const bars = (Array.isArray(p.items) ? p.items : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                return { label: cleanText(o.label, LIMITS.tapLabel), before: figure(o.before), after: after(o.after, o.before) };
            }).filter((x) => x.label);
            if (bars.length > LIMITS.tapBars) warn(`Only the first ${LIMITS.tapBars} bars were kept.`);
            const countLabel = cleanText(p.countLabel, LIMITS.itemTitle);
            if (!countLabel) { warn('An example results section was left out: say what the big number counts.'); return null; }
            const buttonLabel = cleanText(p.buttonLabel, LIMITS.buttonLabel);
            return { type: 'tap_results', props: {
                heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true), besideHero: p.besideHero === true,
                count: figure(p.count), countAfter: after(p.countAfter, p.count), countLabel,
                items: bars.slice(0, LIMITS.tapBars),
                tip: cleanText(p.tip, LIMITS.tapText), buttonLabel,
                tipAfter: cleanText(p.tipAfter, LIMITS.tapText), buttonAfterLabel: cleanText(p.buttonAfterLabel, LIMITS.buttonLabel) || 'Start again',
                caption: textOrNull(p.caption, LIMITS.caption),
            } };
        }
        case 'comparison': {
            const rows = (Array.isArray(p.items) ? p.items : []).map((x) => {
                const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
                return { left: cleanText(o.left, LIMITS.compareCell), right: cleanText(o.right, LIMITS.compareCell) };
            }).filter((x) => x.left || x.right);
            if (!rows.length) { warn('A comparison table was left out: it needs at least one row.'); return null; }
            if (rows.length > LIMITS.compareRows) warn(`A comparison table shows up to ${LIMITS.compareRows} rows; the rest were left out.`);
            return { type: 'comparison', props: {
                heading: textOrNull(p.heading, LIMITS.headline), headingAccent: textOrNull(p.headingAccent, LIMITS.itemTitle), intro: textOrNull(p.intro, LIMITS.intro, true),
                leftLabel: cleanText(p.leftLabel, LIMITS.buttonLabel) || 'Without us', rightLabel: cleanText(p.rightLabel, LIMITS.buttonLabel) || 'With us',
                items: rows.slice(0, LIMITS.compareRows),
            } };
        }
        case 'choice_buttons': {
            const seen = new Set<string>();
            const labels = (Array.isArray(p.items) ? p.items : []).map((x) => cleanText(typeof x === 'string' ? x : (x as { label?: unknown } | null)?.label, LIMITS.itemTitle))
                .filter((l) => l && !seen.has(l.toLowerCase()) && !!seen.add(l.toLowerCase()));
            if (!labels.length) { warn('A set of choice buttons was left out: it needs at least one button.'); return null; }
            if (labels.length > LIMITS.choiceButtons) warn(`Only the first ${LIMITS.choiceButtons} buttons were kept.`);
            return { type: 'choice_buttons', props: { heading: textOrNull(p.heading, LIMITS.headline), intro: textOrNull(p.intro, LIMITS.intro, true), items: labels.slice(0, LIMITS.choiceButtons).map((label) => ({ label })) } };
        }
        default:
            warn(`A section of an unknown kind was left out.`);
            return null;
    }
}

/** A switch option's id, as sections (look.audiences) and links (?for=) name it. */
export const AUDIENCE_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The page's switch, or null. The gate keeps at most one per page. */
export function switchOf(page: Pick<SitePageDef, 'sections'>): Extract<Section, { type: 'switch' }> | null {
    return (page.sections.find((s) => s.type === 'switch') as Extract<Section, { type: 'switch' }> | undefined) ?? null;
}

/** A section's look: a closed set of choices, so nothing here can become CSS. */
export const GRID_TYPES: readonly SectionType[] = ['features', 'steps', 'testimonials', 'products', 'menu', 'gallery', 'reviews', 'social_feed', 'blog_posts', 'listings', 'stays'];
export function cleanLook(raw: unknown, type: SectionType): SectionLook {
    const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const background = o.background === 'plain' || o.background === 'soft' || o.background === 'brand' || o.background === 'gradient' || o.background === 'dark' ? o.background : 'auto';
    const cols = Number(o.columns);
    const audiences = type === 'switch' || !Array.isArray(o.audiences) ? []
        : [...new Set(o.audiences.filter((a): a is string => typeof a === 'string' && a.length <= 24 && AUDIENCE_RE.test(a)))].slice(0, LIMITS.switchOptions);
    return {
        // The opening section already has its own layouts (centred / beside a picture / banner); it can
        // also sit on the brand or the dark colour, for a picture or a widget beside the words on a coloured page.
        background: type === 'hero' && background !== 'brand' && background !== 'dark' ? 'auto' : background,
        columns: GRID_TYPES.includes(type) && (cols === 2 || cols === 3) ? cols : 'auto',
        menuLabel: textOrNull(o.menuLabel, LIMITS.navLabel),
        // Only when set, so a stored definition only grows when used.
        ...(audiences.length ? { audiences } : {}),
    };
}

// ── Theme and settings ──────────────────────────────────────────────────────────────────────

export const FONTS: readonly FontKey[] = ['sans', 'serif', 'rounded', 'system', 'editorial', 'classic', 'elegant', 'modern', 'bold', 'friendly', 'tech', 'warm',
    'expressive', 'characterful', 'geometric', 'startup', 'arty', 'poster', 'soft'];
const SPACINGS: readonly SpacingKey[] = ['compact', 'regular', 'airy'];
const HEADERS: readonly HeaderKey[] = ['standard', 'centered'];
const RADII: readonly RadiusKey[] = ['none', 'small', 'medium', 'large'];
const BUSINESS_TYPES: readonly BusinessType[] = ['Organization', 'LocalBusiness', 'ProfessionalService', 'Store'];

export function cleanTheme(raw: unknown, warn: (m: string) => void, base: SiteTheme = DEFAULT_THEME): SiteTheme {
    const t = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const colour = (v: unknown, fallback: string) => normalizeHex(typeof v === 'string' ? v : '') ?? fallback;
    let textColor = colour(t.textColor, base.textColor);
    let backgroundColor = colour(t.backgroundColor, base.backgroundColor);
    // Readable or nothing: an unreadable pair falls back to the defaults rather than shipping.
    if (contrastRatio(textColor, backgroundColor) < MIN_TEXT_CONTRAST) {
        warn('Those text and background colours are too hard to read together, so the defaults were kept.');
        textColor = DEFAULT_THEME.textColor;
        backgroundColor = DEFAULT_THEME.backgroundColor;
    }
    const logo = cleanHref(t.logoUrl);
    return {
        primaryColor: colour(t.primaryColor, base.primaryColor),
        textColor, backgroundColor,
        font: FONTS.includes(t.font as FontKey) ? (t.font as FontKey) : base.font,
        radius: RADII.includes(t.radius as RadiusKey) ? (t.radius as RadiusKey) : base.radius,
        logoUrl: logo && logo.startsWith('https://') ? logo : (t.logoUrl === null ? null : base.logoUrl),
        logoAssetId: t.logoAssetId === null ? null
            : Number.isInteger(Number(t.logoAssetId)) && Number(t.logoAssetId) > 0 ? Number(t.logoAssetId) : (base.logoAssetId ?? null),
        spacing: SPACINGS.includes(t.spacing as SpacingKey) ? (t.spacing as SpacingKey) : (base.spacing ?? 'regular'),
        accentColor: t.accentColor === null ? null : (normalizeHex(typeof t.accentColor === 'string' ? t.accentColor : '') ?? base.accentColor ?? null),
        secondaryColor: t.secondaryColor === null ? null : (normalizeHex(typeof t.secondaryColor === 'string' ? t.secondaryColor : '') ?? base.secondaryColor ?? null),
        header: HEADERS.includes(t.header as HeaderKey) ? (t.header as HeaderKey) : (base.header ?? 'standard'),
        ...optionalLook(t, base, backgroundColor, warn),
    };
}

/**
 * The 2026-11-08 design settings, each present only when set (so older sites read exactly as before).
 * A heading colour that can't be read on the background is refused; header and footer bands take
 * whatever ink reads on them (site-render.ts), so any colour is safe there.
 */
function optionalLook(t: Record<string, unknown>, base: SiteTheme, background: string, warn: (m: string) => void): Partial<SiteTheme> {
    const out: Partial<SiteTheme> = {};
    const pick = <K extends 'buttonStyle' | 'cardStyle'>(k: K, list: readonly string[]) => {
        const v = list.includes(t[k] as string) ? (t[k] as SiteTheme[K]) : t[k] === null ? undefined : base[k];
        if (v) out[k] = v;
    };
    pick('buttonStyle', BUTTON_STYLES);
    pick('cardStyle', CARD_STYLES);
    const col = (k: 'headingColor' | 'headerColor' | 'footerColor') => {
        if (t[k] === null) return null;
        return normalizeHex(typeof t[k] === 'string' ? (t[k] as string) : '') ?? base[k] ?? null;
    };
    const heading = col('headingColor');
    if (heading && contrastRatio(heading, background) < MIN_HEADING_CONTRAST) warn('That heading colour is too hard to read on the background, so headings stay in the text colour.');
    else if (heading) out.headingColor = heading;
    const header = col('headerColor');
    if (header) out.headerColor = header;
    const footer = col('footerColor');
    if (footer) out.footerColor = footer;
    if (t.primaryInk === 'text' || (t.primaryInk === undefined && base.primaryInk === 'text')) out.primaryInk = 'text';
    return out;
}
/** Large text (headings) needs 3:1 (WCAG AA for large text). */
const MIN_HEADING_CONTRAST = 3;

/** Every library picture the site uses (logo, hero pictures, product pictures). */
export function assetIdsIn(def: SiteDefinition): number[] {
    const ids = new Set<number>();
    if (def.theme.logoAssetId) ids.add(def.theme.logoAssetId);
    if (def.settings.shareImage?.assetId) ids.add(def.settings.shareImage.assetId);
    for (const p of def.pages) {
        for (const s of p.sections) {
            if ((s.type === 'hero' || s.type === 'text' || s.type === 'signup') && s.props.image?.assetId) ids.add(s.props.image.assetId);
            if (s.type === 'products') for (const it of s.props.items) if (it.image?.assetId) ids.add(it.image.assetId);
            if (s.type === 'gallery') for (const im of s.props.images) if (im.assetId) ids.add(im.assetId);
            if (s.type === 'features' || s.type === 'steps' || s.type === 'tap_cards') for (const it of s.props.items) if (it.image?.assetId) ids.add(it.image.assetId);
        }
    }
    return [...ids];
}

/** The same site with these library pictures taken out (they are not this workspace's to use). */
export function withoutAssets(def: SiteDefinition, drop: Set<number>): SiteDefinition {
    if (!drop.size) return def;
    const keep = <T extends { assetId?: number | null } | null>(img: T): T | null => (img && img.assetId && drop.has(img.assetId) ? null : img);
    const { shareImage, ...settings } = def.settings;
    return {
        ...def,
        settings: { ...settings, ...shareSetting(keep(shareImage ?? null)) },
        theme: { ...def.theme, logoAssetId: def.theme.logoAssetId && drop.has(def.theme.logoAssetId) ? null : def.theme.logoAssetId ?? null },
        pages: def.pages.map((p) => ({ ...p, sections: p.sections.map((s) => {
            if (s.type === 'hero') return { ...s, props: { ...s.props, image: keep(s.props.image) } };
            if (s.type === 'text') return { ...s, props: { ...s.props, image: keep(s.props.image) } };
            if (s.type === 'signup') return { ...s, props: { ...s.props, image: keep(s.props.image) } };
            if (s.type === 'products') return { ...s, props: { ...s.props, items: s.props.items.map((it) => ({ ...it, image: keep(it.image) })) } };
            if (s.type === 'gallery') return { ...s, props: { ...s.props, images: s.props.images.filter((im) => keep(im)) } };
            if (s.type === 'features' || s.type === 'steps') return { ...s, props: { ...s.props, items: s.props.items.map((it) => withCardImage(it, keep(it.image ?? null))) } };
            if (s.type === 'tap_cards') return { ...s, props: { ...s.props, items: s.props.items.map((it) => withCardImage(it, keep(it.image ?? null))) } };
            return s;
        }) }))
            // A gallery left with no pictures is no gallery.
            .map((p) => ({ ...p, sections: p.sections.filter((s) => s.type !== 'gallery' || s.props.images.length) })),
    };
}

/**
 * Set every library picture's `video` flag from what the asset really is, and take a video out of a
 * place that only shows pictures (the logo, a sign-up section, a product). `videos` is the set of
 * this workspace's library assets that are videos. Returns how many were taken out.
 */
export function markVideos(def: SiteDefinition, videos: Set<number>): { definition: SiteDefinition; removed: number } {
    let removed = 0;
    const flag = <T extends Image | null>(img: T): T => {
        if (!img || !img.assetId) return img;
        const { video: _drop, ...rest } = img;
        return (videos.has(img.assetId) ? { ...rest, video: true } : rest) as T;
    };
    const pictureOnly = <T extends Image | null>(img: T): T | null => {
        if (img && img.assetId && videos.has(img.assetId)) { removed++; return null; }
        return img ? flag(img) : img;
    };
    const logoIsVideo = !!def.theme.logoAssetId && videos.has(def.theme.logoAssetId);
    if (logoIsVideo) removed++;
    const { shareImage, ...settings } = def.settings;
    const definition: SiteDefinition = {
        ...def,
        settings: { ...settings, ...shareSetting(pictureOnly(shareImage ?? null)) },
        theme: logoIsVideo ? { ...def.theme, logoAssetId: null } : def.theme,
        pages: def.pages.map((p) => ({ ...p, sections: p.sections.map((sec) => {
            if (sec.type === 'hero' || sec.type === 'text') return { ...sec, props: { ...sec.props, image: flag(sec.props.image) } };
            if (sec.type === 'gallery') return { ...sec, props: { ...sec.props, images: sec.props.images.map((im) => flag(im)) } };
            if (sec.type === 'signup') return { ...sec, props: { ...sec.props, image: pictureOnly(sec.props.image) } };
            if (sec.type === 'products') return { ...sec, props: { ...sec.props, items: sec.props.items.map((it) => ({ ...it, image: pictureOnly(it.image) })) } };
            if (sec.type === 'features' || sec.type === 'steps') return { ...sec, props: { ...sec.props, items: sec.props.items.map((it) => (it.image ? withCardImage(it, pictureOnly(it.image)) : it)) } };
            if (sec.type === 'tap_cards') return { ...sec, props: { ...sec.props, items: sec.props.items.map((it) => (it.image ? withCardImage(it, pictureOnly(it.image)) : it)) } };
            return sec;
        }) })),
    } as SiteDefinition;
    return { definition, removed };
}

/** The colour a button's label must be on the primary colour — dark or light, whichever reads. */
export function buttonInk(theme: SiteTheme): string {
    return inkOnMain(theme, theme.primaryColor);
}
/** The words on a main colour — the site's own, or a switch choice's: the owner's preference where it reads. */
export function inkOnMain(theme: SiteTheme, colour: string): string {
    return theme.primaryInk === 'text' && contrastRatio(theme.textColor, colour) >= MIN_TEXT_CONTRAST ? theme.textColor : readableInkOn(colour);
}

/** An address as a redirect compares it: path only, lower case, no trailing slash or ".html". */
export function redirectKey(path: string): string {
    let p = (path || '/').split(/[?#]/)[0];
    try { p = decodeURIComponent(p); } catch { /* keep as sent */ }
    p = p.toLowerCase().replace(/\/index\.html?$/, '/').replace(/\.html?$/, '').replace(/\/+$/, '');
    return p || '/';
}
const REDIRECT_FROM = /^\/[a-z0-9\-._~%/!$&'()*+,;=:@]{1,200}$/;
/** Redirects kept: an old address no page uses, to one of the site's pages (or a blog post, when the blog is on); each old address once. */
/** One blog post's address on the site (site-blog.ts siteBlogRoute) — where an imported post's old address goes. */
const BLOG_POST_TO = /^\/blog\/[a-z0-9][a-z0-9-]{0,99}$/;
function cleanRedirects(v: unknown, pagePaths: Set<string>): SiteRedirect[] {
    const out: SiteRedirect[] = [];
    for (const x of Array.isArray(v) ? v : []) {
        const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
        const from = redirectKey(String(o.from ?? ''));
        const to = String(o.to ?? '');
        const toPost = pagePaths.has(BLOG_PATH) && BLOG_POST_TO.test(to);
        if (!REDIRECT_FROM.test(from) || from.startsWith('/_') || pagePaths.has(from) || (!pagePaths.has(to) && !toPost) || from === to) continue;
        if (out.some((r) => r.from === from) || out.length >= LIMITS.redirects) continue;
        out.push({ from, to });
    }
    return out;
}
/** Where an old address now lives, or null. Only for an address no page answers at. */
export function redirectFor(def: SiteDefinition, path: string): string | null {
    const key = redirectKey(path);
    const listed = def.redirects?.find((r) => r.from === key)?.to;
    if (listed) return listed;
    // An old file-style address of a page that now lives at its plain one (about.html, /About.HTML →
    // /about): an imported site's links and search results still arrive (2026-11-09).
    const raw = (path || '/').split(/[?#]/)[0];
    if (/\.(html?|php|aspx?|jsp)$/i.test(raw) || /[A-Z]/.test(raw)) {
        if (def.pages.some((p) => (p.slug ? `/${p.slug}` : '/') === key) && key !== raw) return key;
    }
    return null;
}

/** The social sites a footer link may go to, by host, with the name it is shown as. */
export const SOCIAL_LINK_SITES: Record<string, string> = {
    'instagram.com': 'Instagram', 'facebook.com': 'Facebook', 'linkedin.com': 'LinkedIn', 'x.com': 'X', 'twitter.com': 'X',
    'tiktok.com': 'TikTok', 'youtube.com': 'YouTube', 'threads.net': 'Threads', 'threads.com': 'Threads', 'pinterest.com': 'Pinterest',
    'pinterest.co.uk': 'Pinterest', 'bsky.app': 'Bluesky',
};
/** The name a social link is shown as ("Instagram"), or null when it is not one of SOCIAL_LINK_SITES. */
export function socialSiteOf(url: string): string | null {
    try {
        const h = new URL(url).hostname.toLowerCase().replace(/^(www|m|uk)\./, '');
        return SOCIAL_LINK_SITES[h] ?? null;
    } catch { return null; }
}
function cleanSocialLinks(v: unknown): string[] {
    const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\s+/) : [];
    const out: string[] = [];
    for (const x of list) {
        const h = cleanHref(x);
        if (h && h.startsWith('https://') && socialSiteOf(h) && !out.includes(h) && out.length < 8) out.push(h);
    }
    return out;
}

const shareSetting = (img: Image | null | undefined): { shareImage?: Image } => (img ? { shareImage: img } : {});

function cleanSettings(raw: unknown, base?: SiteSettings, warn: (m: string) => void = () => {}): SiteSettings {
    const s = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const has = (k: string) => Object.prototype.hasOwnProperty.call(s, k);
    const email = cleanText(s.email, LIMITS.email);
    const phone = cleanText(s.phone, LIMITS.phone);
    return {
        siteName: cleanText(s.siteName, LIMITS.siteName) || base?.siteName || 'My business',
        description: has('description') ? textOrNull(s.description, LIMITS.description) : base?.description ?? null,
        businessType: BUSINESS_TYPES.includes(s.businessType as BusinessType) ? (s.businessType as BusinessType) : base?.businessType ?? 'Organization',
        locality: has('locality') ? textOrNull(s.locality, LIMITS.locality) : base?.locality ?? null,
        email: has('email') ? (/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email) ? email : null) : base?.email ?? null,
        phone: has('phone') ? (/^\+?[0-9 ()-]{5,30}$/.test(phone) ? phone : null) : base?.phone ?? null,
        features: has('features') ? cleanFeatures(s.features) : base?.features ?? null,
        template: has('template') ? (templateById(s.template) ? String(s.template) : null) : base?.template ?? null,
        socialLinks: has('socialLinks') ? cleanSocialLinks(s.socialLinks) : base?.socialLinks ?? [],
        ...blogSetting(has('blog') ? s.blog : undefined, base?.blog),
        ...shareSetting(has('shareImage') ? cleanImage(s.shareImage, warn) : base?.shareImage),
    };
}

/** `blog` only when it has ever been set, so a site that never touched it keeps the shape it had. */
function blogSetting(raw: unknown, base: SiteBlogSettings | undefined): { blog?: SiteBlogSettings } {
    if (raw === undefined) return base ? { blog: base } : {};
    const o = (raw && typeof raw === 'object' ? raw : { enabled: raw === true }) as Record<string, unknown>;
    return { blog: {
        enabled: o.enabled === undefined ? base?.enabled === true : o.enabled === true,
        menuLabel: cleanText(o.menuLabel, LIMITS.navLabel) || base?.menuLabel || DEFAULT_BLOG_LABEL,
    } };
}

// ── The gate ────────────────────────────────────────────────────────────────────────────────

export interface NormaliseOptions { maxPages?: number; }
export interface NormaliseResult { definition: SiteDefinition; warnings: string[]; }

/**
 * The ONE way a definition becomes trusted. Never throws, and always returns a site that renders:
 * an empty or broken input becomes a one-page starter. What it dropped or changed is in `warnings`,
 * in words a business owner can read.
 */
export function normaliseSiteDefinition(raw: unknown, opts: NormaliseOptions = {}): NormaliseResult {
    const warnings: string[] = [];
    const warn = (m: string) => { if (!warnings.includes(m)) warnings.push(m); };
    const outer = onShortened;
    onShortened = (kept) => warn(shortenedWarning(kept));
    try { return normalise(raw, opts, warn, warnings); } finally { onShortened = outer; }
}

function normalise(raw: unknown, opts: NormaliseOptions, warn: (m: string) => void, warnings: string[]): NormaliseResult {
    const maxPages = Math.max(1, opts.maxPages ?? DEFAULT_MAX_PAGES);
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

    const settings = cleanSettings(r.settings, undefined, warn);
    const theme = cleanTheme(r.theme, warn);

    // Pages: ids unique and well-formed, slugs unique and not reserved, exactly one home.
    const usedPageIds = new Set<string>();
    const usedSlugs = new Set<string>();
    const pages: SitePageDef[] = [];
    let sectionCounter = 0;
    const usedSectionIds = new Set<string>();
    const heldSectionIds = new Set<string>();
    const nextSectionId = (want: unknown) => {
        if (typeof want === 'string' && ID_RE.test(want) && !usedSectionIds.has(want)) { usedSectionIds.add(want); return want; }
        let id: string;
        do { id = `s${++sectionCounter}`; } while (usedSectionIds.has(id) || heldSectionIds.has(id));
        usedSectionIds.add(id);
        return id;
    };

    const rawPages = Array.isArray(r.pages) ? r.pages : [];
    // A new section never takes the id of one further down: that one would be renamed, and every link to it
    // (#s3), and the owner's place in the editor, would point at the wrong section (found on Nod, 2026-12-31).
    for (const rp of rawPages) for (const rs of Array.isArray((rp as { sections?: unknown } | null)?.sections) ? (rp as { sections: unknown[] }).sections : []) {
        const id = (rs as { id?: unknown } | null)?.id;
        if (typeof id === 'string') heldSectionIds.add(id);
    }
    for (const rp of rawPages) {
        const p = (rp && typeof rp === 'object' ? rp : {}) as Record<string, unknown>;
        const title = cleanText(p.title, LIMITS.pageTitle);
        if (!title) { warn('A page without a title was left out.'); continue; }
        let slug = p.slug === '' || p.slug === '/' ? '' : slugify(p.slug ?? title);
        if (slug && RESERVED_SLUGS.has(slug)) slug = `${slug}-page`;
        // /blog belongs to the Blog Assistant's posts while the blog is on.
        if (slug === BLOG_SLUG && settings.blog?.enabled) { slug = `${BLOG_SLUG}-page`; warn(`Your blog uses /${BLOG_SLUG}, so the page "${title}" moved to /${BLOG_SLUG}-page.`); }
        if (slug === '' && usedSlugs.has('')) slug = slugify(title) || 'page';   // a second "home" becomes a normal page
        let unique = slug; let n = 2;
        while (usedSlugs.has(unique)) unique = `${slug}-${n++}`;
        if (pages.length >= maxPages) { warn(`A site can have up to ${maxPages} page${maxPages === 1 ? '' : 's'}, so "${title}" was left out.`); continue; }
        let id = typeof p.id === 'string' && ID_RE.test(p.id) && !usedPageIds.has(p.id) ? p.id : '';
        if (!id) { let k = pages.length + 1; do { id = `p${k++}`; } while (usedPageIds.has(id)); }
        usedPageIds.add(id); usedSlugs.add(unique);

        const rawSections = Array.isArray(p.sections) ? p.sections : [];
        if (rawSections.length > LIMITS.sectionsPerPage) warn(`A page can have up to ${LIMITS.sectionsPerPage} sections; the rest were left out.`);
        const sections: Section[] = [];
        for (const rs of rawSections.slice(0, LIMITS.sectionsPerPage)) {
            const s = (rs && typeof rs === 'object' ? rs : {}) as Record<string, unknown>;
            const cleaned = cleanSection(s.type, s.props, warn);
            if (cleaned) sections.push({ id: nextSectionId(s.id), ...cleaned, look: cleanLook(s.look, cleaned.type) } as Section);
        }
        // One switch per page, and a section may only be for a choice that switch still has: without one,
        // or once its choices are gone, the section is for everyone again rather than for nobody.
        const sw = switchOf({ sections });
        if (sw) for (let i = sections.length - 1; i >= 0; i--) if (sections[i].type === 'switch' && sections[i] !== sw) { sections.splice(i, 1); warn('A page can have one switch, so the second was left out.'); }
        const known = new Set(sw?.props.options.map((o) => o.id) ?? []);
        for (const s of sections) {
            if (!s.look?.audiences) continue;
            const { audiences, ...rest } = s.look;
            const kept = audiences.filter((a) => known.has(a));
            s.look = kept.length ? { ...rest, audiences: kept } : rest;
        }
        const seo = (p.seo && typeof p.seo === 'object' ? p.seo : {}) as Record<string, unknown>;
        pages.push({
            id, slug: unique, title,
            seo: { title: textOrNull(seo.title, LIMITS.seoTitle), description: textOrNull(seo.description, LIMITS.seoDescription) },
            sections,
            hideFromMenu: p.hideFromMenu === true,
            menuParent: typeof p.menuParent === 'string' && ID_RE.test(p.menuParent) ? p.menuParent : null,
        });
    }

    // Exactly one home page: the first page becomes home when none is.
    if (!pages.length) {
        pages.push({ id: 'p1', slug: '', title: 'Home', seo: { title: null, description: null }, hideFromMenu: false, sections: [
            { id: nextSectionId(null), type: 'hero', props: { layout: 'centered', eyebrow: null, headline: settings.siteName, subheadline: null, primaryCta: null, secondaryCta: null, image: null }, look: { ...DEFAULT_LOOK } },
        ] });
    } else if (!pages.some((p) => p.slug === '')) {
        usedSlugs.delete(pages[0].slug);
        pages[0].slug = '';
    }
    // Home first, so the menu and the sitemap start where a visitor does. The home page is always in the menu.
    pages.sort((a, b) => (a.slug === '' ? -1 : b.slug === '' ? 1 : 0));
    pages[0].hideFromMenu = false;
    pages[0].menuParent = null;
    // A drop-down parent must be a page here, not the home page, not itself, and not under another page.
    const pageById = new Map(pages.map((p) => [p.id, p]));
    for (const p of pages) {
        const parent = p.menuParent ? pageById.get(p.menuParent) : undefined;
        if (p.menuParent && (!parent || parent === p || parent.slug === '' || (parent.menuParent && pageById.get(parent.menuParent)))) p.menuParent = null;
    }
    for (const p of pages) if (p.menuParent && pages.some((c) => c.menuParent === p.id)) p.menuParent = null;

    // Internal links must point at a page that exists.
    const pagePaths = new Set(pages.map((p) => (p.slug ? `/${p.slug}` : '/')));
    if (settings.blog?.enabled) pagePaths.add(BLOG_PATH);
    const checkLink = (l: Link | null): Link | null => {
        if (!l || !l.href.startsWith('/')) return l;
        if (pagePaths.has(l.href.split('?')[0])) return l;
        warn(`A button pointed at a page that doesn't exist (${l.href}), so it was removed.`);
        return null;
    };
    for (const page of pages) {
        page.sections = page.sections.flatMap((s): Section[] => {
            if (s.type === 'hero') return [{ ...s, props: { ...s.props, primaryCta: checkLink(s.props.primaryCta), secondaryCta: checkLink(s.props.secondaryCta) } }];
            if (s.type === 'cta') {
                const button = checkLink(s.props.button);
                if (!button) { warn('A call-to-action section was left out: its button pointed nowhere.'); return []; }
                return [{ ...s, props: { ...s.props, button } }];
            }
            if ((s.type === 'features' || s.type === 'steps') && s.props.items.some((it) => it.link)) {
                return [{ ...s, props: { ...s.props, items: s.props.items.map((it) => (it.link ? withItemLink(it, checkLink(it.link)) : it)) } }] as Section[];
            }
            return [s];
        });
    }

    // Navigation: only pages that exist, each once, at most LIMITS.navItems.
    const navSeen = new Set<string>();
    const nav = (Array.isArray(r.nav) ? r.nav : []).flatMap((x) => {
        const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
        const pageId = typeof o.pageId === 'string' ? o.pageId : '';
        const page = pages.find((p) => p.id === pageId);
        if (!page || navSeen.has(pageId)) return [];
        navSeen.add(pageId);
        return [{ label: cleanText(o.label, LIMITS.navLabel) || clampText(page.title, LIMITS.navLabel), pageId }];
    }).slice(0, LIMITS.navItems);

    const footer = { text: textOrNull((r.footer as Record<string, unknown> | undefined)?.text, LIMITS.footer, true) };

    const structure = r.structure === 'one_page' ? 'one_page' : 'pages';
    const redirects = cleanRedirects(r.redirects, pagePaths);
    return { definition: { version: 1, theme, settings, nav, pages, footer, structure, ...(redirects.length ? { redirects } : {}) }, warnings };
}

/**
 * The menu a visitor sees. Several pages: the nav as set, or every page not hidden, in order.
 * One page: the home page's sections that have a menu label (links down the page), then any other
 * page not hidden. `pageId` is the page the entry belongs to; `sectionId` when it is a jump.
 */
/** The menu entry the blog adds (pageId is not a page's — no page has it). */
export const BLOG_MENU_ID = '_blog';

export interface MenuEntry { label: string; path: string; pageId: string; sectionId?: string; /** The switch choices this jump is for (SectionLook.audiences). */ audiences?: string[]; children?: Array<{ label: string; path: string; pageId: string }> }

export function menuOf(def: SiteDefinition): MenuEntry[] {
    const toPage = (p: SitePageDef, label?: string) => ({ label: clampText(label || p.title, LIMITS.navLabel), path: p.slug ? `/${p.slug}` : '/', pageId: p.id });
    // The blog is always last in the menu, and always fits: it takes the last place if the menu is full.
    const blog = blogOn(def) ? [{ label: def.settings.blog!.menuLabel || DEFAULT_BLOG_LABEL, path: BLOG_PATH, pageId: BLOG_MENU_ID }] : [];
    const room = LIMITS.navItems - blog.length;
    if (def.structure === 'one_page') {
        const home = def.pages[0];
        const jumps = home ? home.sections.filter((s) => s.look?.menuLabel).map((s) => ({ label: s.look!.menuLabel!, path: `#${s.id}`, pageId: home.id, sectionId: s.id, ...(s.look?.audiences ? { audiences: s.look.audiences } : {}) })) : [];
        const others = def.pages.slice(1).filter((p) => !p.hideFromMenu).map((p) => toPage(p));
        return [...[...jumps, ...others].slice(0, room), ...blog];
    }
    // Pages with a menuParent go in that page's drop-down — unless the parent isn't in the menu, when
    // they stand on their own rather than vanish from it.
    const visible = def.pages.filter((p) => !p.hideFromMenu);
    const topIds = new Set(def.nav.length ? def.nav.map((n) => n.pageId) : visible.filter((p) => !p.menuParent).map((p) => p.id));
    const isChild = (p: SitePageDef) => !!p.menuParent && topIds.has(p.menuParent) && p.menuParent !== p.id;
    const entries = def.nav.length
        ? def.nav.filter((n) => { const pg = def.pages.find((p) => p.id === n.pageId); return !pg || !isChild(pg); })
        : visible.filter((p) => !isChild(p)).slice(0, LIMITS.navItems).map((p) => ({ label: clampText(p.title, LIMITS.navLabel), pageId: p.id }));
    return [...entries.flatMap((n) => {
        const page = def.pages.find((p) => p.id === n.pageId);
        if (!page) return [];
        const entry: MenuEntry = toPage(page, n.label);
        const kids = visible.filter((c) => isChild(c) && c.menuParent === page.id).slice(0, LIMITS.navChildren).map((c) => ({ ...toPage(c), label: clampText(c.title, LIMITS.navChildLabel) }));
        if (kids.length) entry.children = kids;
        return [entry];
    }).slice(0, room), ...blog];
}

// ── Operations (what the editor and the chat cards both send) ──────────────────────────────

export type SiteOperation =
    | { op: 'add_page'; title: string; slug?: string }
    | { op: 'update_page'; pageId: string; title?: string; slug?: string; seo?: { title?: string | null; description?: string | null }; hideFromMenu?: boolean; menuParent?: string | null }
    | { op: 'remove_page'; pageId: string }
    | { op: 'add_section'; pageId: string; section: { type: SectionType; props: unknown; look?: Partial<SectionLook> }; index?: number }
    | { op: 'update_section'; pageId: string; sectionId: string; props?: Record<string, unknown>; look?: Partial<SectionLook> }
    | { op: 'set_structure'; structure: 'pages' | 'one_page' }
    /** Every page's sections onto the home page, in page order; links to those pages become jumps. */
    | { op: 'combine_pages' }
    /** A template (site-templates.ts): its design only, or its design AND its pages as a fresh start. */
    | { op: 'apply_template'; templateId: string; mode: 'design' | 'full'; keepColours?: boolean }
    /** The reverse: the home page's sections go to their own pages (planSplit) — by menu label, else by kind. */
    | { op: 'split_pages' }
    | { op: 'remove_section'; pageId: string; sectionId: string }
    | { op: 'move_section'; pageId: string; sectionId: string; toIndex: number; toPageId?: string }
    | { op: 'set_nav'; items: Array<{ label?: string; pageId: string }> }
    | { op: 'set_theme'; theme: Partial<Record<keyof SiteTheme, unknown>> }
    | { op: 'set_settings'; settings: Partial<Record<keyof SiteSettings, unknown>> }
    | { op: 'set_footer'; text: string | null }
    | { op: 'set_redirects'; redirects: SiteRedirect[] };

export type OperationResult = { ok: true; definition: SiteDefinition; warnings: string[] } | { ok: false; error: string };

/**
 * The gate's notes are written for a draft it tidied ("…was left out", "…the defaults were kept").
 * When the user's OWN change is refused, nothing changed — so say that instead.
 */
export function refusalFrom(note: string | undefined, fallback: string): string {
    if (!note) return fallback;
    if (/too hard to read/.test(note)) return 'Those text and background colours are too hard to read together, so nothing was changed. Try a darker text colour or a lighter background.';
    const m = /^An? [^:]*? was left out: (.*)$/.exec(note);
    return m ? `Not saved — ${m[1]}` : note;
}

/**
 * Which home-page sections become which pages, for split_pages. Sections with a menu label (what
 * combine_pages leaves) mark where pages start, so a combine then a split gives the pages back.
 * Without labels, sections go where a visitor would look for them: the shop, bookings, classes,
 * the menu, the gallery, questions, and contact with opening hours; the rest stay on Home.
 */
const PAGE_FOR_TYPE: Partial<Record<SectionType, string>> = {
    products: 'Shop', menu: 'Menu', gallery: 'Gallery', faq: 'Questions', contact: 'Contact', hours: 'Contact',
};
export function planSplit(sections: Section[]): { home: Section[]; parts: Array<{ title: string; sections: Section[] }>; byLabel: boolean } {
    const home: Section[] = [];
    const parts: Array<{ title: string; sections: Section[] }> = [];
    if (sections.some((sec, i) => i > 0 && sec.look?.menuLabel)) {
        sections.forEach((sec, i) => {
            const label = i > 0 ? sec.look?.menuLabel : null;
            if (label) parts.push({ title: label, sections: [sec] });
            else (parts.length ? parts[parts.length - 1].sections : home).push(sec);
        });
        return { home, parts, byLabel: true };
    }
    sections.forEach((sec, i) => {
        const title = i === 0 ? undefined
            : sec.type === 'booking' ? (sec.props.kind === 'class' ? 'Classes' : sec.props.kind === 'table' ? 'Book a table' : 'Book')
            : PAGE_FOR_TYPE[sec.type];
        if (!title) { home.push(sec); return; }
        const part = parts.find((pt) => pt.title === title);
        if (part) part.sections.push(sec); else parts.push({ title, sections: [sec] });
    });
    return { home, parts, byLabel: false };
}

/**
 * Apply one change, then re-run the gate. Refuses (with a sentence a person can act on) anything
 * that would silently do nothing or break a rule: removing the home page, a page over the plan's
 * cap, an id that doesn't exist, a section that would be dropped as invalid.
 */
export function applySiteOperation(def: SiteDefinition, op: SiteOperation, opts: NormaliseOptions = {}): OperationResult {
    // An edit cleans its section before the gate runs, so the gate would see text already short:
    // hear about cuts for the whole operation.
    const cuts: string[] = [];
    const outer = onShortened;
    onShortened = (kept) => cuts.push(shortenedWarning(kept));
    let r: OperationResult;
    try { r = applyOperation(def, op, opts); } finally { onShortened = outer; }
    return r.ok && cuts.length ? { ...r, warnings: [...new Set([...cuts, ...r.warnings])] } : r;
}

/**
 * A card's changes, in order: the first refusal stops the batch (nothing is kept). A page added in the
 * card is named by the address its add_page asked for — and that name means the NEW page even when an
 * older page already had the address (the new one is moved to "-2" by the gate). Without this the
 * card's sections landed on the old page and the new page stayed empty (issue #31, 2026-11-08).
 */
export function applySiteOperationBatch(def: SiteDefinition, ops: SiteOperation[], opts: NormaliseOptions = {}):
    { ok: true; definition: SiteDefinition; warnings: string[] } | { ok: false; error: string; index: number } {
    const added = new Map<string, string>();   // the address add_page asked for → the new page's id
    const warnings: string[] = [];
    for (let i = 0; i < ops.length; i++) {
        let op = ops[i];
        const alias = (ref: unknown) => {
            if (typeof ref !== 'string' || def.pages.some((p) => p.id === ref)) return ref;
            return added.get(slugify(ref.replace(/^\//, ''))) ?? ref;
        };
        if ('pageId' in op) op = { ...op, pageId: alias(op.pageId) } as SiteOperation;
        if (op.op === 'move_section' && op.toPageId) op = { ...op, toPageId: alias(op.toPageId) as string };
        const r = applySiteOperation(def, op, opts);
        if (!r.ok) return { ok: false, error: r.error, index: i };
        if (op.op === 'add_page') {
            const page = r.definition.pages.find((p) => !def.pages.some((old) => old.id === p.id));
            const asked = slugify(op.slug || op.title || '');
            if (page && asked) added.set(asked, page.id);
        }
        def = r.definition;
        for (const w of r.warnings) if (!warnings.includes(w)) warnings.push(w);
    }
    return { ok: true, definition: def, warnings };
}

function applyOperation(def: SiteDefinition, op: SiteOperation, opts: NormaliseOptions): OperationResult {
    const maxPages = Math.max(1, opts.maxPages ?? DEFAULT_MAX_PAGES);
    const next: SiteDefinition = JSON.parse(JSON.stringify(def));
    // A page added earlier in the same card has no id the model could know, so it is named by its
    // address: add_page "retirement-coaching", then add_section pageId "retirement-coaching" (prod
    // 2026-11-08, org 40 — the whole landing page was refused with "That page no longer exists").
    // An id always wins; the address is only tried when no page has that id. Never the home page ('').
    const byIdOrSlug = (ref: unknown) => typeof ref !== 'string' ? undefined
        : next.pages.find((p) => p.id === ref) ?? next.pages.find((p) => p.slug !== '' && p.slug === slugify(ref.replace(/^\//, '')));
    if ('pageId' in op) { const found = byIdOrSlug(op.pageId); if (found) op = { ...op, pageId: found.id } as SiteOperation; }
    if (op.op === 'move_section' && op.toPageId) { const found = byIdOrSlug(op.toPageId); if (found) op = { ...op, toPageId: found.id }; }
    const page = 'pageId' in op ? next.pages.find((p) => p.id === op.pageId) : undefined;
    if ('pageId' in op && !page) return { ok: false, error: 'That page no longer exists.' };
    const sectionIndex = page && 'sectionId' in op ? page.sections.findIndex((s) => s.id === op.sectionId) : -1;
    if ('sectionId' in op && sectionIndex < 0) return { ok: false, error: 'That section no longer exists.' };

    switch (op.op) {
        case 'add_page': {
            if (next.pages.length >= maxPages) return { ok: false, error: `A site can have up to ${maxPages} page${maxPages === 1 ? '' : 's'}, and this one has them all. Remove a page to add another.` };
            const title = cleanText(op.title, LIMITS.pageTitle);
            if (!title) return { ok: false, error: 'A new page needs a title.' };
            next.pages.push({ id: '', slug: slugify(op.slug || title) || 'page', title, seo: { title: null, description: null }, sections: [], hideFromMenu: false });
            // A menu that was set by hand (set_nav) lists only its own entries, so a new page would never
            // show in it (prod 2026-11-08, issue #31: "pages proposed in a card never appeared"). It
            // joins the end once the gate has given it an id — or, if the menu is full, they are told.
            if (next.nav.length) {
                const r = normaliseSiteDefinition(next, opts);
                const added = r.definition.pages.find((p) => !def.pages.some((old) => old.id === p.id));
                if (!added) return { ok: true, definition: r.definition, warnings: r.warnings };
                if (r.definition.nav.length < LIMITS.navItems) r.definition.nav.push({ label: clampText(added.title, LIMITS.navLabel), pageId: added.id });
                else r.warnings.push(`Your menu is full, so "${added.title}" isn't in it yet. Change the menu on the Website tab to add it.`);
                return { ok: true, definition: r.definition, warnings: r.warnings };
            }
            break;
        }
        case 'update_page': {
            if (op.title !== undefined) { const t = cleanText(op.title, LIMITS.pageTitle); if (!t) return { ok: false, error: 'A page needs a title.' }; page!.title = t; }
            if (op.slug !== undefined && page!.slug !== '') {
                const s = slugify(op.slug);
                if (!s) return { ok: false, error: 'That page address has no letters or numbers in it.' };
                if (next.pages.some((p) => p !== page && p.slug === s)) return { ok: false, error: `Another page already uses /${s}.` };
                page!.slug = s;
            }
            if (op.seo) page!.seo = { ...page!.seo, ...op.seo } as SitePageDef['seo'];
            if (op.hideFromMenu !== undefined) {
                if (page!.slug === '' && op.hideFromMenu) return { ok: false, error: 'The home page is always in the menu.' };
                page!.hideFromMenu = op.hideFromMenu === true;
            }
            if (op.menuParent !== undefined) {
                if (op.menuParent === null || op.menuParent === '') page!.menuParent = null;
                else {
                    const parent = byIdOrSlug(op.menuParent);
                    if (!parent) return { ok: false, error: 'The page to put it under no longer exists.' };
                    if (page!.slug === '') return { ok: false, error: 'The home page always has its own place in the menu.' };
                    if (parent === page) return { ok: false, error: 'A page can\'t go under itself in the menu.' };
                    if (parent.slug === '') return { ok: false, error: 'Pages can\'t go under the home page in the menu — choose another page.' };
                    if (parent.menuParent) return { ok: false, error: `"${parent.title}" is itself under another page in the menu. Choose a page that has its own place in the menu.` };
                    if (next.pages.some((c) => c.menuParent === page!.id)) return { ok: false, error: `Other pages are under "${page!.title}" in the menu, so it can't go under another page. Move those first.` };
                    page!.menuParent = parent.id;
                }
            }
            break;
        }
        case 'remove_page': {
            if (page!.slug === '') return { ok: false, error: 'The home page can\'t be removed — every site needs one.' };
            next.pages = next.pages.filter((p) => p !== page);
            next.nav = next.nav.filter((n) => n.pageId !== op.pageId);
            // Pages that were under it in the menu get their own place again.
            for (const c of next.pages) if (c.menuParent === op.pageId) c.menuParent = null;
            break;
        }
        case 'add_section': {
            if (page!.sections.length >= LIMITS.sectionsPerPage) return { ok: false, error: `A page can have up to ${LIMITS.sectionsPerPage} sections.` };
            const why: string[] = [];
            const cleaned = cleanSection(op.section?.type, op.section?.props, (m) => why.push(m));
            if (cleaned && !sectionAllowed(next.settings, cleaned.type)) {
                const f = featureOf(cleaned.type)!;
                return { ok: false, error: `"${FEATURE_LABELS[f]}" is switched off for this website. Switch it on under Website ▸ Details ▸ What your website does, then add it.` };
            }
            if (!cleaned) return { ok: false, error: refusalFrom(why[0], 'That section isn\'t complete yet.') };
            // Latest blog posts link to /blog/<slug> — those pages exist only while the blog is on.
            if (cleaned.type === 'blog_posts' && !blogOn(next)) next.settings.blog = { enabled: true, menuLabel: next.settings.blog?.menuLabel || DEFAULT_BLOG_LABEL };
            const at = Number.isInteger(op.index) ? Math.max(0, Math.min(op.index!, page!.sections.length)) : page!.sections.length;
            page!.sections.splice(at, 0, { id: '', ...cleaned, look: cleanLook(op.section?.look, cleaned.type) } as Section);
            break;
        }
        case 'update_section': {
            const current = page!.sections[sectionIndex];
            const why: string[] = [];
            const cleaned = cleanSection(current.type, { ...current.props, ...(op.props ?? {}) }, (m) => why.push(m));
            if (!cleaned) return { ok: false, error: refusalFrom(why[0], 'That change would leave the section incomplete.') };
            page!.sections[sectionIndex] = { id: current.id, ...cleaned, look: cleanLook({ ...(current.look ?? DEFAULT_LOOK), ...(op.look ?? {}) }, current.type) } as Section;
            break;
        }
        case 'remove_section': {
            page!.sections.splice(sectionIndex, 1);
            break;
        }
        case 'move_section': {
            // toPageId: onto another page (the social feed's "Show it on" — owner 2026-10-20). The
            // section keeps its id, props and look; toIndex is its place on the page it lands on.
            const dest = op.toPageId && op.toPageId !== page!.id ? next.pages.find((p) => p.id === op.toPageId) : page!;
            if (!dest) return { ok: false, error: 'That page no longer exists.' };
            if (dest !== page && dest.sections.length >= LIMITS.sectionsPerPage) return { ok: false, error: `A page can have up to ${LIMITS.sectionsPerPage} sections.` };
            const [s] = page!.sections.splice(sectionIndex, 1);
            const to = Math.max(0, Math.min(Number.isInteger(op.toIndex) ? op.toIndex : (dest === page ? 0 : dest.sections.length), dest.sections.length));
            dest.sections.splice(to, 0, s);
            break;
        }
        case 'set_nav': {
            next.nav = (Array.isArray(op.items) ? op.items : []).map((i) => ({ label: cleanText(i.label, LIMITS.navLabel), pageId: i.pageId }));
            break;
        }
        case 'set_theme': {
            const why: string[] = [];
            next.theme = cleanTheme({ ...next.theme, ...op.theme }, (m) => why.push(m), next.theme);
            if (why.length) return { ok: false, error: refusalFrom(why[0], 'That design change was not saved.') };
            break;
        }
        case 'set_settings': {
            const why: string[] = [];
            next.settings = cleanSettings({ ...next.settings, ...op.settings }, next.settings, (m) => why.push(m));
            if (op.settings?.shareImage && why.length) return { ok: false, error: why[0] };
            break;
        }
        case 'set_footer': {
            next.footer = { text: op.text };
            break;
        }
        case 'set_redirects': {
            next.redirects = Array.isArray(op.redirects) ? op.redirects : [];
            break;
        }
        case 'set_structure': {
            next.structure = op.structure === 'one_page' ? 'one_page' : 'pages';
            break;
        }
        case 'combine_pages': {
            const [home, ...rest] = next.pages;
            if (!rest.length) return { ok: false, error: 'Your site already has just one page.' };
            const total = next.pages.reduce((n, p) => n + p.sections.length, 0);
            if (total > LIMITS.sectionsPerPage) return { ok: false, error: `One page can hold up to ${LIMITS.sectionsPerPage} sections, and your pages have ${total} between them. Remove ${total - LIMITS.sectionsPerPage} first.` };
            // Each page's first section becomes its menu entry; links to a page become jumps to that section.
            const jumpTo = new Map<string, string>();
            for (const p of rest) {
                if (!p.sections.length) continue;
                const first = p.sections[0];
                first.look = { ...(first.look ?? DEFAULT_LOOK), menuLabel: first.look?.menuLabel || clampText(p.title, LIMITS.navLabel) };
                jumpTo.set(`/${p.slug}`, `#${first.id}`);
                home.sections.push(...p.sections);
            }
            const fix = (l: Link | null): Link | null => (l && jumpTo.has(l.href) ? { ...l, href: jumpTo.get(l.href)! } : l);
            for (const sec of home.sections) {
                if (sec.type === 'hero') { sec.props.primaryCta = fix(sec.props.primaryCta); sec.props.secondaryCta = fix(sec.props.secondaryCta); }
                if (sec.type === 'cta') sec.props.button = fix(sec.props.button) ?? sec.props.button;
                if (sec.type === 'features' || sec.type === 'steps') sec.props.items = sec.props.items.map((it) => (it.link ? withItemLink(it, fix(it.link)) : it));
                // Links inside sentences ([words](/page)) move with their page too.
                sec.props = mapPropStrings(sec.props, (t) => (t.includes('](') ? mapInlineLinks(t, (h) => fix({ label: 'x', href: h })!.href) : t)) as typeof sec.props;
            }
            next.pages = [home];
            next.nav = [];
            next.structure = 'one_page';
            break;
        }
        case 'apply_template': {
            const t = templateById(op.templateId);
            if (!t) return { ok: false, error: 'That template isn\'t available.' };
            const { primaryColor, textColor, backgroundColor, ...design } = t.theme;
            next.theme = { ...next.theme, ...design, ...(op.keepColours ? {} : { primaryColor, textColor, backgroundColor }) };
            const templateHero = t.pages[0].sections.find((x) => x.type === 'hero');
            if (op.mode === 'design') {
                // The look of the opening section is part of the design; the words and pictures stay.
                const layout = templateHero ? String(templateHero.props.layout) as HeroProps['layout'] : null;
                if (layout) for (const pg of next.pages) for (const sec of pg.sections) if (sec.type === 'hero') sec.props.layout = layout;
                break;
            }
            // A fresh start from the template: its pages, in their words with the business's name,
            // leaving out anything the site has switched off (What your website does).
            const words = fillTemplateWords(t.pages, { name: next.settings.siteName, town: next.settings.locality });
            next.pages = words.slice(0, maxPages).map((pg, i) => ({
                id: '', slug: i === 0 ? '' : pg.slug, title: pg.title, seo: { title: null, description: null }, hideFromMenu: false,
                sections: pg.sections.filter((sec) => sectionAllowed(next.settings, sec.type as SectionType)) as unknown as Section[],
            }));
            next.nav = [];
            next.structure = t.structure;
            next.settings = { ...next.settings, template: t.id };
            break;
        }
        case 'split_pages': {
            const [home, ...rest] = next.pages;
            const plan = planSplit(home.sections);
            if (!plan.parts.length) return { ok: false, error: 'There is nothing to split: everything on your home page belongs there. Add pages from the Pages list instead.' };
            // A part whose page already exists (a Contact page, say) joins it rather than making a second.
            const existing = (title: string) => rest.find((p) => p.slug === slugify(title) || p.title.toLowerCase() === title.toLowerCase());
            const newCount = plan.parts.filter((pt) => !existing(pt.title)).length;
            if (1 + rest.length + newCount > maxPages) return { ok: false, error: `That would make ${1 + rest.length + newCount} pages, and a site can have up to ${maxPages}. ${plan.byLabel ? 'Remove a menu label from a section to keep it on the home page' : 'Remove a section from the home page'} first.` };
            const taken = new Set(next.pages.map((p) => p.slug));
            const made: SitePageDef[] = [];
            const target = new Map<Section, SitePageDef>();
            for (const part of plan.parts) {
                const into = existing(part.title);
                if (into) { into.sections.push(...part.sections); part.sections.forEach((x) => target.set(x, into)); continue; }
                const base = slugify(part.title) || 'page';
                let slug = RESERVED_SLUGS.has(base) ? `${base}-page` : base; let n = 2;
                while (taken.has(slug)) slug = `${base}-${n++}`;
                taken.add(slug);
                const first = part.sections[0];
                if (first.look?.menuLabel === part.title) first.look = { ...first.look, menuLabel: null };
                const pg = { id: '', slug, title: clampText(part.title, LIMITS.pageTitle), seo: { title: null, description: null }, sections: part.sections, hideFromMenu: false } as SitePageDef;
                made.push(pg);
                part.sections.forEach((x) => target.set(x, pg));
            }
            // Jumps down the page to a section that now lives on another page go to that page instead.
            const pageOf = new Map<string, string>();
            for (const [sec, pg] of target) pageOf.set(`#${sec.id}`, `/${pg.slug}`);
            const fix = (l: Link | null): Link | null => (l && pageOf.has(l.href) ? { ...l, href: pageOf.get(l.href)! } : l);
            home.sections = plan.home;
            next.pages = [home, ...made, ...rest];
            for (const pg of next.pages) for (const sec of pg.sections) {
                if (sec.type === 'hero') { sec.props.primaryCta = fix(sec.props.primaryCta); sec.props.secondaryCta = fix(sec.props.secondaryCta); }
                if (sec.type === 'cta') sec.props.button = fix(sec.props.button) ?? sec.props.button;
                if (sec.type === 'features' || sec.type === 'steps') sec.props.items = sec.props.items.map((it) => (it.link ? withItemLink(it, fix(it.link)) : it));
                // Links inside sentences ([words](/page)) move with their page too.
                sec.props = mapPropStrings(sec.props, (t) => (t.includes('](') ? mapInlineLinks(t, (h) => fix({ label: 'x', href: h })!.href) : t)) as typeof sec.props;
            }
            next.nav = [];
            next.structure = 'pages';
            break;
        }
        default:
            return { ok: false, error: 'Unknown change.' };
    }
    // New pages and sections get their ids from the gate; everything else is re-checked there.
    for (const p of next.pages) for (const s of p.sections) if (!s.id) (s as { id: unknown }).id = undefined;
    const { definition, warnings } = normaliseSiteDefinition(next, opts);
    return { ok: true, definition, warnings };
}
