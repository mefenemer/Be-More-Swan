// src/config/client-files.ts
// What may be kept under Files on the Clients page: everyday documents and pictures, or a web link.
// Pure. src/utils/client-files.ts does the work.

import { cleanText, ClientWorkError } from './client-work';

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILE_NAME = 200;

const OFFICE = 'application/vnd.openxmlformats-officedocument';
/** By the name's ending: browsers often can't name an Office file's type. Nothing here can run as a page (no SVG or HTML). */
export const FILE_TYPES: Record<string, string> = {
    pdf: 'application/pdf', doc: 'application/msword', docx: `${OFFICE}.wordprocessingml.document`, xls: 'application/vnd.ms-excel', xlsx: `${OFFICE}.spreadsheetml.sheet`,
    ppt: 'application/vnd.ms-powerpoint', pptx: `${OFFICE}.presentationml.presentation`, csv: 'text/csv', txt: 'text/plain',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
};
/** Opened in the browser; anything else is downloaded. */
const SHOWN = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'audio/mpeg'];

/** What a copy from My Content may be, and its ending: everything My Content takes (content-upload-url.ts). */
export const COPY_TYPES: Record<string, string> = {
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg', 'application/pdf': 'pdf',
    'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/mpeg': 'mpg',
    'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/webm': 'weba', 'audio/ogg': 'ogg',
};
/** What may go the other way: pictures and videos our own posts can use. */
export const toMyContent = (mimeType: string | null): boolean => !!mimeType && (/^image\/(jpeg|png|gif|webp)$/.test(mimeType) || (mimeType.startsWith('video/') && Object.hasOwn(COPY_TYPES, mimeType)));

export interface FileRow { id: number; clientId: number; projectId: number | null; name: string; url: string | null; mimeType: string | null; sizeBytes: number | null; createdAt: Date;
    /** On its project's page for the client (client-share.ts). */
    clientSees: boolean }

const ending = (name: string): string => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? '').toLowerCase();

/** A name to show and to download it as: no folders or control characters. */
function cleanName(v: unknown): string | null {
    // eslint-disable-next-line no-control-regex
    return cleanText(typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/[\\/]/g, '-') : v, MAX_FILE_NAME);
}

/** A file about to be uploaded: its name, the type we give it, and its size. */
export function readUpload(b: Record<string, unknown>): { name: string; ext: string; mimeType: string; sizeBytes: number } {
    const raw = typeof b.name === 'string' ? b.name.trim() : '';
    const ext = ending(raw);
    if (!Object.hasOwn(FILE_TYPES, ext)) throw new ClientWorkError('That kind of file can’t be added here. Use a PDF, Word, Excel, PowerPoint, text or picture file, or add a link to it instead.');
    const sizeBytes = Number(b.size);
    if (!Number.isInteger(sizeBytes) || sizeBytes <= 0) throw new ClientWorkError('That file is empty.');
    if (sizeBytes > MAX_FILE_BYTES) throw new ClientWorkError('Files can be up to 25 MB. Add a link to a bigger one instead.');
    // A very long name is shortened in the middle, so it keeps its ending.
    const base = cleanName(raw.slice(0, -(ext.length + 1))) ?? 'File';
    return { name: `${[...base].slice(0, MAX_FILE_NAME - ext.length - 1).join('')}.${ext}`, ext, mimeType: FILE_TYPES[ext], sizeBytes };
}

/** A web address, as typed or pasted. */
export function readUrl(v: unknown): string {
    const s = cleanText(v, 2000);
    if (!s) throw new ClientWorkError('Choose a file, or paste a link.');
    let u: URL;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^[^/:]+\.[^/:]+:\d/.test(s) ? s : `https://${s}`); } catch { throw new ClientWorkError('That link doesn’t look right. Copy it again from your browser.'); }
    if (!['https:', 'http:'].includes(u.protocol) || !u.hostname.includes('.') || u.username || u.password) throw new ClientWorkError('That link doesn’t look right. Copy it again from your browser.');
    return u.href;
}

/** A link's name: what they typed, or the site it goes to. */
export const linkName = (v: unknown, url: string): string => cleanName(v) ?? new URL(url).hostname.replace(/^www\./, '');

/** A copy's name: its own, with the ending its type has. */
export function copiedName(v: unknown, ext: string): string {
    const name = cleanName(v) ?? 'File';
    const has = ending(name);
    return has === ext || (ext === 'jpg' && has === 'jpeg') ? name : `${[...name].slice(0, MAX_FILE_NAME - ext.length - 1).join('')}.${ext}`;
}

/** An upload renamed: it keeps its ending, so it still opens in the right app. */
export function renamed(v: unknown, old: string): string {
    const ext = ending(old); const name = cleanName(v);
    if (!name) throw new ClientWorkError('The file’s name is needed.');
    return ending(name) === ext ? name : `${[...name].slice(0, MAX_FILE_NAME - ext.length - 1).join('')}.${ext}`;
}

/** How storage should send a file back: pictures and PDFs open, the rest download. */
export function disposition(name: string, mimeType: string): string {
    const plain = name.replace(/[^\w.\- ]/g, '_');
    const full = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    return `${SHOWN.includes(mimeType) ? 'inline' : 'attachment'}; filename="${plain}"; filename*=UTF-8''${full}`;
}
