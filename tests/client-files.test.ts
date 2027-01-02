// tests/client-files.test.ts — what may be kept under Files on the Clients page (src/config/client-files.ts).
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { copiedName, COPY_TYPES, disposition, FILE_TYPES, linkName, MAX_FILE_BYTES, readUpload, readUrl, renamed, toMyContent } from '../src/config/client-files';
import { ALLOWED_MIME_TYPES } from '../netlify/functions/content-upload-url';
import { SHARED_LIBRARY_PREFIX } from '../src/lib/music-library';

let failed = 0;
function check(name: string, fn: () => void): void {
    try { fn(); console.log(`  ✓ ${name}`); } catch (err) { failed++; console.error(`  ✗ ${name}\n    ${(err as Error).message}`); }
}
console.log('Clients page — files');

check('everyday files are taken by their ending, and the type is ours, not the browser’s', () => {
    assert.deepStrictEqual(readUpload({ name: ' Brief v2.PDF ', size: 10, type: 'text/html' }), { name: 'Brief v2.pdf', ext: 'pdf', mimeType: 'application/pdf', sizeBytes: 10 });
    for (const name of ['page.html', 'logo.svg', 'run.exe', 'files.zip', 'noending', 'x.constructor', '.pdf.js', '', null]) assert.throws(() => readUpload({ name, size: 10 }), /can’t be added here/, String(name));
});
check('nothing that could run as a page is allowed', () => {
    assert.ok(!Object.values(FILE_TYPES).some((t) => /html|svg|xml$|javascript/.test(t)));
});
check('size: up to 25 MB, never empty', () => {
    readUpload({ name: 'a.pdf', size: MAX_FILE_BYTES });
    assert.throws(() => readUpload({ name: 'a.pdf', size: MAX_FILE_BYTES + 1 }), /25 MB/);
    for (const size of [0, -1, 1.5, 'x', undefined]) assert.throws(() => readUpload({ name: 'a.pdf', size }), /empty/);
});
check('names keep their ending, and hold no folders or hidden characters', () => {
    assert.strictEqual(readUpload({ name: '../a\u202eb\n.pdf', size: 1 }).name, '..-a b.pdf');
    const long = readUpload({ name: `${'é'.repeat(300)}.docx`, size: 1 }).name;
    assert.ok([...long].length <= 200 && long.endsWith('.docx'));
    assert.strictEqual(renamed('Final', 'draft.pdf'), 'Final.pdf');
    assert.strictEqual(renamed('Final.PDF', 'draft.pdf'), 'Final.PDF');
    assert.strictEqual(renamed('Final.exe', 'draft.pdf'), 'Final.exe.pdf');
    assert.throws(() => renamed(' ', 'draft.pdf'), /needed/);
});
check('copies: My Content’s own types, a name with the right ending, and only pictures and videos go back', () => {
    for (const t of ALLOWED_MIME_TYPES) assert.ok(Object.hasOwn(COPY_TYPES, t), t);
    assert.deepStrictEqual([copiedName('Launch', 'mp4'), copiedName('a.jpeg', 'jpg'), copiedName('a.png', 'jpg'), copiedName('', 'png')], ['Launch.mp4', 'a.jpeg', 'a.png.jpg', 'File.png']);
    assert.deepStrictEqual(['image/png', 'video/mp4', 'image/svg+xml', 'image/heic', 'application/pdf', null].map(toMyContent), [true, true, false, false, false, false]);
});
check('links are web addresses only', () => {
    assert.strictEqual(readUrl('drive.google.com/file?id=1'), 'https://drive.google.com/file?id=1');
    assert.strictEqual(readUrl('example.com:8080/x'), 'https://example.com:8080/x');
    assert.strictEqual(readUrl(' http://example.com '), 'http://example.com/');
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'https://user:pw@example.com', 'localhost', 'hello there']) assert.throws(() => readUrl(bad), /doesn’t look right/, bad);
    assert.throws(() => readUrl(''), /Choose a file, or paste a link/);
    assert.strictEqual(linkName('', 'https://www.dropbox.com/x'), 'dropbox.com');
    assert.strictEqual(linkName('Photos', 'https://www.dropbox.com/x'), 'Photos');
});
check('pictures and PDFs open, the rest download, and a name can’t break the header', () => {
    assert.match(disposition('a.pdf', 'application/pdf'), /^inline/);
    assert.match(disposition('a.csv', 'text/csv'), /^attachment/);
    assert.strictEqual(disposition('Café "x"\'.docx', FILE_TYPES.docx), 'attachment; filename="Caf_ _x__.docx"; filename*=UTF-8\'\'Caf%C3%A9%20%22x%22%27.docx');
});
check('the page offers exactly the endings the server takes', () => {
    const offered = /FILE_ENDINGS = '([^']+)'/.exec(readFileSync('clients.js', 'utf8'))![1].split(',').map((e) => e.slice(1));
    assert.deepStrictEqual(offered.sort(), Object.keys(FILE_TYPES).sort());
});
process.exitCode = failed ? 1 : 0;

// The real loadMine from the page, given a list that mixes the person's own music with ours.
const source = /async function loadMine\(\) \{[\s\S]*?\n  \}/.exec(readFileSync('clients.js', 'utf8'))![0];
const list = { pending: [{ id: 1, storageKey: `${SHARED_LIBRARY_PREFIX}music/a.mp3` }, { id: 2, storageKey: 'content/org-1/user-1/b.mp3' }], posted: [{ id: 3, storageKey: null, externalUrl: 'https://example.com' }] };
const loadMine = new Function('fetch', `return (${source})()`) as (f: unknown) => Promise<{ id: number }[]>;
loadMine(async () => ({ ok: true, json: async () => ({ assets: list }) })).then((items) => {
    assert.deepStrictEqual(items.map((i) => i.id), [3, 2]);
    console.log('  ✓ shared music is left out when choosing from My Content');
}).catch((err) => { console.error('  ✗ shared music is left out when choosing from My Content\n', err); process.exitCode = 1; });
