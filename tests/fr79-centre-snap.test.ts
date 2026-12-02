// tests/fr79-centre-snap.test.ts
// FR#79 — "show the photo's centre when moving a text box".
//
// Dragging a text box now locks onto the middle of the picture when it comes within a few screen
// pixels, with a guide line, and Option/Alt turns the lock off. The wording panel gains
// "Centre across" / "Centre up and down" buttons for phones and keyboards.
//
// The editor is a browser IIFE, so it is loaded here with a minimal fake window/document and the
// shipped drag is RUN against fake pointer events — not pattern-matched.

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const SRC = readFileSync(path.join(ROOT, 'src/components/image-overlay-editor.js'), 'utf8');

type Listener = (e: Record<string, unknown>) => void;
class FakeEl {
    style: Record<string, string> = {};
    className = '';
    dataset: Record<string, string> = {};
    textContent = "";
    attrs: Record<string, string> = {};
    listeners: Record<string, Listener[]> = {};
    removed = false;
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    addEventListener(t: string, f: Listener) { (this.listeners[t] ||= []).push(f); }
    removeEventListener(t: string, f: Listener) { this.listeners[t] = (this.listeners[t] || []).filter(x => x !== f); }
    fire(t: string, e: Record<string, unknown>) { (this.listeners[t] || []).slice().forEach(f => f(e)); }
    setPointerCapture() { /* no-op */ }
    remove() { this.removed = true; }
}

const body = { kids: [] as FakeEl[], appendChild(el: FakeEl) { this.kids.push(el); return el; } };
const docListeners: Record<string, Listener[]> = {};
const fakeDocument = {
    body,
    addEventListener(t: string, f: Listener) { (docListeners[t] ||= []).push(f); },
    removeEventListener(t: string, f: Listener) { docListeners[t] = (docListeners[t] || []).filter(x => x !== f); },
    fire(t: string, e: Record<string, unknown>) { (docListeners[t] || []).slice().forEach(f => f(e)); },
    createElement: () => new FakeEl(),
    head: { appendChild() { /* styles */ } },
    getElementById: () => null,
    querySelector: () => null,
};
const win: Record<string, any> = {};
new Function('window', 'document', SRC)(win, fakeDocument);
const IOE = win.ImageOverlayEditor;

let failed = 0;
function check(name: string, fn: () => void) {
    try { fn(); console.log(`✓ ${name}`); }
    catch (err) { failed++; console.error(`✗ ${name}\n  ${(err as Error).message}`); }
}

check('snapToCentre locks within a few screen pixels of the middle, and not beyond', () => {
    assert.strictEqual(typeof IOE?.snapToCentre, 'function', 'snapToCentre is not exported');
    // 1000px wide picture: 0.505 is 5px off the middle → locks; 0.52 is 20px off → stays.
    assert.deepStrictEqual(IOE.snapToCentre(0.505, 1000, false), { v: 0.5, snapped: true });
    assert.deepStrictEqual(IOE.snapToCentre(0.52, 1000, false), { v: 0.52, snapped: false });
    // The same fraction on a small phone picture is only 1.5px off → locks.
    assert.deepStrictEqual(IOE.snapToCentre(0.505, 300, false).snapped, true);
    // Option/Alt held → never locks.
    assert.deepStrictEqual(IOE.snapToCentre(0.501, 1000, true), { v: 0.501, snapped: false });
    // A picture not laid out yet never locks (no division by a zero size).
    assert.deepStrictEqual(IOE.snapToCentre(0.5004, 0, false).snapped, false);
});

// render() wires the shared drag onto each box it paints. A fake container and media element
// give it a 1000×500 picture at viewport (100, 50).
function paintOneBox(ov: Record<string, unknown>) {
    const rect = { width: 1000, height: 500, left: 100, top: 50 };
    const nodes: FakeEl[] = [];
    const container = {
        querySelectorAll: () => [],
        querySelector: () => null,
        appendChild: (n: FakeEl) => { nodes.push(n); return n; },
        getBoundingClientRect: () => rect,
    };
    const refEl = { getBoundingClientRect: () => rect };
    IOE.render(container, [ov], { refEl, onMove() { /* editable */ }, onDrop() { /* editable */ } });
    assert.ok(nodes[0], 'render painted no box');
    return nodes[0];
}

check('dragging near the middle locks the box to it and shows a guide; letting go removes it', () => {
    const ov = { id: 'a', text: 'Hi', x: 0.2, y: 0.2, fontSizePct: 0.05 };
    const node = paintOneBox(ov);
    body.kids.length = 0;
    node.fire('pointerdown', { preventDefault() {}, stopPropagation() {}, pointerId: 1 });
    // 6px right of the middle across, well off the middle up-and-down.
    node.fire('pointermove', { clientX: 100 + 506, clientY: 50 + 100, altKey: false });
    assert.strictEqual(ov.x, 0.5, 'the box did not lock to the middle across');
    assert.strictEqual(ov.y, 0.2);
    const guides = body.kids.filter(k => k.className === 'ioe-guide');
    assert.strictEqual(guides.length, 2, 'no guide lines were drawn');
    const vertical = guides.find(g => g.style.width === '1px')!;
    const horizontal = guides.find(g => g.style.height === '1px')!;
    assert.strictEqual(vertical.style.display, 'block', 'the across-the-middle guide is hidden');
    assert.strictEqual(horizontal.style.display, 'none', 'the up-and-down guide shows while off-centre');
    assert.strictEqual(vertical.style.left, '600px', 'the guide is not on the middle of the picture');
    assert.strictEqual(vertical.style.pointerEvents, 'none', 'the guide would steal the pointer');
    node.fire('pointerup', {});
    assert.ok(guides.every(g => g.removed), 'the guide lines stay on screen after letting go');
});

check('a box removed mid-drag (lost pointer capture) still takes its guide lines away', () => {
    const ov = { id: 'c', text: 'Hi', x: 0.2, y: 0.2, fontSizePct: 0.05 };
    const node = paintOneBox(ov);
    body.kids.length = 0;
    node.fire('pointerdown', { preventDefault() {}, stopPropagation() {}, pointerId: 1 });
    node.fire('pointermove', { clientX: 600, clientY: 300, altKey: false });
    // The removed box hears nothing; the spec sends lostpointercapture to the DOCUMENT.
    fakeDocument.fire('lostpointercapture', { pointerId: 2 });   // someone else's pointer: ignored
    assert.ok(body.kids.filter(k => k.className === 'ioe-guide').some(g => !g.removed), 'another pointer ended this drag');
    fakeDocument.fire('lostpointercapture', { pointerId: 1 });
    assert.ok(body.kids.filter(k => k.className === 'ioe-guide').every(g => g.removed), 'guide lines left on screen');
    assert.ok(Object.values(docListeners).every(l => l.length === 0), 'page-level listeners left attached');
});

check('a new drag clears any guide lines a previous drag left behind', () => {
    const a = paintOneBox({ id: 'd', text: 'Hi', x: 0.2, y: 0.2, fontSizePct: 0.05 });
    body.kids.length = 0;
    a.fire('pointerdown', { preventDefault() {}, stopPropagation() {}, pointerId: 5 });   // never ends
    const b = paintOneBox({ id: 'e', text: 'Yo', x: 0.7, y: 0.7, fontSizePct: 0.05 });
    b.fire('pointerdown', { preventDefault() {}, stopPropagation() {}, pointerId: 6 });
    assert.strictEqual(body.kids.filter(k => k.className === 'ioe-guide' && !k.removed).length, 2, 'stale guides stayed');
    b.fire('pointerup', {});
});

check('Option/Alt while dragging places the box exactly where the pointer is', () => {
    const ov = { id: 'b', text: 'Hi', x: 0.2, y: 0.2, fontSizePct: 0.05 };
    const node = paintOneBox(ov);
    node.fire('pointerdown', { preventDefault() {}, stopPropagation() {}, pointerId: 1 });
    node.fire('pointermove', { clientX: 100 + 506, clientY: 50 + 252, altKey: true });
    assert.strictEqual(ov.x, 0.506);
    assert.strictEqual(ov.y, 0.504);
    node.fire('pointercancel', {});
});

check('the wording panel offers centre buttons, and they set the position and save', () => {
    assert.match(SRC, /data-centre="x"[^>]*>\\u2194 Centre across</, 'no "Centre across" button');
    assert.match(SRC, /data-centre="y"[^>]*>\\u2195 Centre up and down</, 'no "Centre up and down" button');
    assert.match(SRC, /\$\{centreRowHtml\(\)\}/, 'the centre row is not in the wording section');
    const wire = SRC.slice(SRC.indexOf('function wireStyleControls('));
    assert.match(wire.slice(0, 2500), /querySelectorAll\('\[data-centre\]'\)[\s\S]{0,200}= 0\.5;\s*changed\(\); committed\(\);/,
        'the buttons do not set the box to the middle, repaint and save');
});

check('newOverlay stays the last export (post-clip-editor reads it there)', () => {
    assert.match(SRC, /snapToCentre, newOverlay \};/);
});

if (failed) { console.error(`\n${failed} check(s) failed`); process.exit(1); }
