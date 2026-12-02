/**
 * src/components/image-overlay-editor.js
 *
 * Text-overlay editor + baker for post images.
 *
 *   window.ImageOverlayEditor.open({ imageUrl, overlays, onDone, suggestText? })
 *     Opens a full-screen editor over `imageUrl`. Lets the user add one or more draggable text
 *     overlays, style each (font, colour, size, box outline, box fill + transparency), add emoji,
 *     and delete them. Calls onDone(overlays[]) when the user saves, or onDone(null) on cancel.
 *
 *     `suggestText(mode, currentText) → Promise<string>` is OPTIONAL and is what puts the
 *     "Suggest wording" / "Improve this" pair in the panel. `mode` is 'suggest' | 'improve'; throw
 *     with a user-readable message and it is shown beside the buttons. Omit it and the row is
 *     removed — this editor is reused by hosts with no assistant behind them, and a button that
 *     cannot work is worse than no button. It stays DOM-agnostic: no post ids in here.
 *
 *   window.ImageOverlayEditor.bake(imageUrl, overlays) → Promise<Blob>   // PNG
 *     Flattens the overlays into the image at its NATIVE resolution and returns a PNG blob.
 *
 * WYSIWYG guarantee: the on-screen preview (DOM) and the bake (canvas) use the SAME geometry —
 * positions are stored as 0..1 fractions of width/height, font size as a fraction of image height,
 * and box padding / border / line-height are the same ratios in both. So what the user drags is
 * exactly what gets published, at any resolution.
 *
 * An overlay:
 *   { id, text, x, y, fontFamily, fontSizePct, color, boxStroke|null, boxFill|null, boxOpacity }
 *   x, y         — centre of the text box, 0..1 of image width/height
 *   fontSizePct  — font size as a fraction of image height (0..1)
 *   boxWidthPct  — the widest the box may be, as a fraction of image WIDTH (0.2..1, default 0.9).
 *                  Words wrap to fit inside it (issue #123); typed line breaks are kept.
 *   boxStroke    — outline colour hex, or null for no outline
 *   boxFill      — background colour hex, or null for no background
 *   boxOpacity   — background alpha 0..1 (1 = solid). Slider shows transparency = 1 - opacity.
 */
(function () {
  'use strict';

  // ── Shared geometry (identical in preview and bake) ──────────────────────────
  const PAD_RATIO    = 0.30;  // box padding    = fontSize * PAD_RATIO
  const LINE_HEIGHT  = 1.25;  // line height    = fontSize * LINE_HEIGHT
  const BORDER_RATIO = 0.07;  // border width   = fontSize * BORDER_RATIO (min 1px)
  const RADIUS_RATIO = 0.15;  // corner radius  = fontSize * RADIUS_RATIO
  const BOX_W_MIN    = 0.2;   // narrowest box  = 20% of the picture's width
  const BOX_W_MAX    = 1;     // widest box     = the whole width

  // The picker, and — more importantly — what each choice actually RESOLVES to.
  //
  // These used to be bare OS font names passed straight through to the renderer. Lambda has none of
  // them and Chrome substitutes silently, so the published video was set in a different face from
  // the one the reviewer approved, with a differently sized box (the box is sized by the rendered
  // text). window.OverlayFonts is generated from src/lib/overlay-fonts.ts — the same module the
  // Remotion composition imports — so the two cannot drift. See scripts/gen-client-constants.ts.
  //
  // The literal list is the last-resort fallback for a page that somehow loaded this file without
  // platform-constants.js: the ids are unchanged, so nothing breaks, it just loses the webfonts.
  const OF = (typeof window !== 'undefined' && window.OverlayFonts) || null;
  const FONTS = OF
    ? OF.all.map((f) => ({ id: f.id, label: f.label, stack: f.stack }))
    : ['Arial', 'Helvetica', 'Verdana', 'Trebuchet MS', 'Georgia', 'Times New Roman', 'Courier New', 'Impact', 'Comic Sans MS']
        .map((id) => ({ id: id, label: id, stack: id }));

  /** The CSS stack for a stored family name. One answer, shared with the render. */
  function fontStack(id) {
    if (OF) return OF.stack(id);
    const hit = FONTS.find((f) => f.id.toLowerCase() === String(id || '').trim().toLowerCase());
    return (hit || FONTS[0]).stack;
  }

  /** Resolves once the webfaces are usable. Canvas will NOT fetch them on its own. */
  function fontsReady() {
    return OF ? OF.ready() : Promise.resolve();
  }
  // GENERATED from OVERLAY_ANIMS in src/lib/overlay-geometry.ts, same as the fonts above. This was
  // a hand copy with a comment asking a test to keep it honest; now the list has one source and the
  // test has nothing left to catch. A name that drifts here is stored and then silently ignored by
  // the renderer, which is the quietest possible way for a chosen effect to do nothing.
  const OA = (typeof window !== 'undefined' && window.OverlayAnims) || null;
  const ANIMS = OA
    ? OA.OPTIONS.map((a) => ({ id: a.id, label: a.label }))
    : [{ id: 'none', label: 'Cut' }, { id: 'fade', label: 'Fade' },
       { id: 'rise', label: 'Rise' }, { id: 'pop', label: 'Pop' }];

  const EMOJIS = ['😀','😍','🎉','🔥','✨','💯','👍','❤️','🙌','😎','🥳','💪','☕','🌟','📣','✅','👉','🎁','😂','🤩'];

  const DEFAULTS = {
    fontFamily: 'Arial',
    fontSizePct: 0.07,
    boxWidthPct: 0.9,
    color: '#ffffff',
    boxStroke: null,
    boxFill: '#000000',
    boxOpacity: 0.5,
  };

  const uid = () => 'ov_' + Math.random().toString(36).slice(2, 9);
  const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function hexToRgba(hex, alpha) {
    const m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex || '');
    if (!m) return `rgba(0,0,0,${alpha})`;
    return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${alpha})`;
  }

  // Typed line breaks. Each typed line is then wrapped to the box width (wrapLines).
  const lines = (text) => String(text == null ? '' : text).split('\n');

  /** The widest the box may be, as a share of the picture's width. Old boxes have none: 90%. */
  function boxWidthOf(ov) {
    const n = Number(ov && ov.boxWidthPct);
    return Number.isFinite(n) && n > 0 ? clamp(n, BOX_W_MIN, BOX_W_MAX) : DEFAULTS.boxWidthPct;
  }

  /**
   * Word-wrap `text` to `maxW` pixels, the way the browser's `white-space: pre-wrap` does it: typed
   * breaks kept, greedy at spaces, the space at a break dropped, and a single word wider than the
   * box broken between letters (`overflow-wrap: break-word`). Before issue #123 nothing wrapped,
   * and an ordinary sentence ran off both sides of the photo.
   */
  function wrapLines(text, maxW, measure) {
    const out = [];
    for (const typed of lines(text)) {
      if (measure(typed) <= maxW) { out.push(typed); continue; }
      let cur = '';
      for (const word of typed.split(' ')) {
        const next = cur ? cur + ' ' + word : word;
        if (measure(next) <= maxW) { cur = next; continue; }
        if (cur) out.push(cur);
        cur = word;
        // One word that is wider than the box on its own. Split by whole characters (Array.from),
        // never UTF-16 units, or a run of emojis is cut through a surrogate pair.
        let chars = Array.from(cur);
        while (chars.length > 1 && measure(cur) > maxW) {
          let n = chars.length - 1;
          while (n > 1 && measure(chars.slice(0, n).join('')) > maxW) n--;
          out.push(chars.slice(0, n).join(''));
          chars = chars.slice(n);
          cur = chars.join('');
        }
      }
      out.push(cur);
    }
    return out;
  }

  /**
   * Where everything in one box goes, at a picture of W×H pixels. `measure(text, fontPx, family)`
   * returns a width in pixels (the canvas's measureText in the bake). Shared by the bake and the
   * repro test for issue #123, so the test checks the geometry the published picture is drawn with.
   *
   * Mirrors the preview's CSS: `width: max-content` capped by `max-width` = boxWidthPct of the
   * picture, so a short box hugs its words and a long one stops at the cap and wraps.
   */
  function layout(ov, W, H, measure) {
    const fontSize = clamp(ov.fontSizePct || DEFAULTS.fontSizePct, 0.005, 0.5) * H;
    const pad    = fontSize * PAD_RATIO;
    const lh     = fontSize * LINE_HEIGHT;
    const border = Math.max(1, fontSize * BORDER_RATIO);
    const family = fontStack(ov.fontFamily || DEFAULTS.fontFamily);
    const m = (t) => measure(t || ' ', fontSize, family);
    // The content box inside the cap. The preview is border-box, so its border comes out of the cap.
    const maxContent = Math.max(fontSize, boxWidthOf(ov) * W - pad * 2 - (ov.boxStroke ? border * 2 : 0));
    let natural = 0;
    for (const l of lines(ov.text)) natural = Math.max(natural, m(l));
    const ls = wrapLines(ov.text, maxContent, m);
    const contentW = Math.min(natural, maxContent);
    return {
      fontSize, pad, lh, border, family, lines: ls, contentW,
      boxW: contentW + pad * 2,
      boxH: ls.length * lh + pad * 2,
      radius: fontSize * RADIUS_RATIO,
    };
  }

  // ── Load an image, resolving with its natural dimensions ─────────────────────
  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      // Harmless for data: URLs (same-origin); lets a CORS-clean remote image bake too.
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image failed to load.'));
      img.src = src;
    });
  }

  // ── Roundrect helper (older Safari lacks ctx.roundRect) ──────────────────────
  function roundRectPath(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // ── Draw one overlay onto a canvas context at a given render scale ────────────
  // `H` is the reference height (natural for bake) used to turn fontSizePct into pixels.
  function drawOverlay(ctx, ov, W, H) {
    // The STACK, not the bare name: canvas honours a font list exactly as CSS does, and measureText
    // is what sizes the box — so measuring with a different face is how the preview and the
    // published file end up disagreeing about where the box edges are.
    const L = layout(ov, W, H, (t, px, family) => {
      ctx.font = `${px}px ${family}`;
      return ctx.measureText(t).width;
    });
    const { pad, lh, border, radius, boxW, boxH } = L;
    const ls = L.lines;
    ctx.font = `${L.fontSize}px ${L.family}`;
    ctx.textBaseline = 'top';
    const cx = clamp(ov.x, 0, 1) * W;
    const cy = clamp(ov.y, 0, 1) * H;
    const x = cx - boxW / 2;
    const y = cy - boxH / 2;

    // Background fill (with transparency).
    if (ov.boxFill) {
      ctx.fillStyle = hexToRgba(ov.boxFill, ov.boxOpacity == null ? 1 : ov.boxOpacity);
      roundRectPath(ctx, x, y, boxW, boxH, radius);
      ctx.fill();
    }
    // Outline.
    if (ov.boxStroke) {
      ctx.lineWidth = border;
      ctx.strokeStyle = ov.boxStroke;
      roundRectPath(ctx, x, y, boxW, boxH, radius);
      ctx.stroke();
    }
    // Text, each line centred in the box — as the preview and the video render centre it.
    ctx.fillStyle = ov.color || DEFAULTS.color;
    ctx.textAlign = 'center';
    for (let i = 0; i < ls.length; i++) {
      ctx.fillText(ls[i], cx, y + pad + i * lh);
    }
    ctx.textAlign = 'left';
  }

  // ── Style a DOM node as an overlay, sized against a reference height (px) ─────
  // Shared by the interactive editor preview and the read-only canvas renderer, so a text box
  // looks the same wherever it is drawn — and the same as the bake, which uses the ratios above.
  // Defaults are applied defensively here because the read-only renderer receives raw stored
  // overlays that were never merged with DEFAULTS (the editor's state always is).
  // `refWidthPx` (the picture's rendered width) sets the cap the words wrap at; without it the cap
  // is a share of the container, which is the picture wherever the container covers it exactly.
  function styleOverlayNode(node, ov, refHeightPx, refWidthPx) {
    const fontSize = clamp(ov.fontSizePct == null ? DEFAULTS.fontSizePct : ov.fontSizePct, 0.005, 0.5) * refHeightPx;
    node.style.left = (clamp(ov.x, 0, 1) * 100) + '%';
    node.style.top = (clamp(ov.y, 0, 1) * 100) + '%';
    node.style.fontFamily = fontStack(ov.fontFamily || DEFAULTS.fontFamily);
    node.style.fontSize = fontSize + 'px';
    node.style.maxWidth = refWidthPx ? (boxWidthOf(ov) * refWidthPx) + 'px' : (boxWidthOf(ov) * 100) + '%';
    node.style.color = ov.color || DEFAULTS.color;
    node.style.padding = (fontSize * PAD_RATIO) + 'px';
    node.style.borderRadius = (fontSize * RADIUS_RATIO) + 'px';
    node.style.border = ov.boxStroke ? `${Math.max(1, fontSize * BORDER_RATIO)}px solid ${ov.boxStroke}` : 'none';
    node.style.background = ov.boxFill ? hexToRgba(ov.boxFill, ov.boxOpacity == null ? 1 : ov.boxOpacity) : 'transparent';
    node.textContent = ov.text || ' ';
  }

  // ── Public: paint read-only overlay nodes over an image, for a live preview ───
  // Used on the Review-Queue canvas so the post shows its real overlaid text without baking a flat
  // image first. `container` must be a positioned element covering the image; `refEl` (default: the
  // container's own <img>) supplies the pixel height that fontSizePct is measured against. Returns
  // the created nodes, each tagged data-id, so the caller can wire click/drag — this only paints.
  // Safe to call repeatedly; it removes the nodes it made. Returns [] if the image is not laid out
  // yet, so the caller should re-run on the image's load event and on resize.
  /**
   * Paint overlay nodes over a picture, optionally draggable.
   *
   * `opts.onMove` / `opts.onDrop` turn the read-only preview into an editable one — which is what
   * lets the post editor's own canvas position a box without opening the modal. `opts.refEl` is the
   * MEDIA element, and is what positions are measured against.
   */
  function render(container, overlays, opts) {
    opts = opts || {};
    ensureStyles();
    container.querySelectorAll('.ioe-ov').forEach((n) => n.remove());
    const refEl = opts.refEl || container.querySelector('img') || container;
    const refRect = refEl.getBoundingClientRect();
    const h = refRect.height;
    if (!h) return [];
    const nodes = [];
    for (const ov of (overlays || [])) {
      if (!ov || !String(ov.text || '').trim()) continue;
      const node = document.createElement('div');
      node.className = 'ioe-ov';
      node.dataset.id = ov.id || '';
      node.style.cursor = opts.cursor || 'pointer';
      // The layer that hosts these is click-through so the bare image stays selectable; each text
      // box opts itself back in so it can be clicked to select the overlays layer.
      node.style.pointerEvents = 'auto';
      styleOverlayNode(node, ov, h, refRect.width);
      container.appendChild(node);
      if (opts.onMove || opts.onDrop || opts.onGrab) {
        node.style.cursor = opts.cursor || 'move';
        attachPositionDrag(node, ov, () => {
          const r = refEl.getBoundingClientRect();
          return { w: r.width, h: r.height, left: r.left, top: r.top };
        }, { onGrab: opts.onGrab, onMove: opts.onMove, onDrop: opts.onDrop });
      }
      nodes.push(node);
    }
    return nodes;
  }

  // ── Public: bake overlays into the image at native resolution ────────────────
  async function bake(imageUrl, overlays) {
    // Before ANY measuring. An unloaded webfont makes measureText silently return the fallback's
    // metrics, which bakes a box sized for a font the picture is not set in — the exact drift this
    // whole change removes, reintroduced at the last step.
    await fontsReady();
    const img = await loadImage(imageUrl);
    const W = img.naturalWidth || img.width;
    const H = img.naturalHeight || img.height;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, W, H);
    for (const ov of (overlays || [])) {
      if (!ov || !String(ov.text || '').trim()) continue;
      drawOverlay(ctx, ov, W, H);
    }
    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Could not render the image.')), 'image/png');
    });
  }

  // ── Styles (injected once) ───────────────────────────────────────────────────
  function ensureStyles() {
    if (document.getElementById('ioe-styles')) return;
    const el = document.createElement('style');
    el.id = 'ioe-styles';
    el.textContent = `
      .ioe-backdrop{position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.75);display:flex;align-items:center;justify-content:center;padding:16px}
      .ioe-modal{background:#fff;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.35);width:min(1000px,96vw);max-height:94vh;display:flex;flex-direction:column;overflow:hidden}
      .ioe-head{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;border-bottom:1px solid #eef2f7}
      .ioe-head h3{font-size:15px;font-weight:800;color:#0f172a;margin:0}
      .ioe-body{display:flex;gap:16px;padding:16px;overflow:auto}
      .ioe-stagewrap{flex:1 1 auto;min-width:0;display:flex;align-items:center;justify-content:center;background:#0f172a;border-radius:12px;overflow:hidden}
      .ioe-stage{position:relative;display:inline-block;max-width:100%;max-height:64vh;line-height:0;user-select:none;touch-action:none}
      .ioe-stage img,.ioe-stage video{display:block;max-width:100%;max-height:64vh;pointer-events:none}
      .ioe-ov{position:absolute;line-height:${LINE_HEIGHT};white-space:pre-wrap;overflow-wrap:break-word;width:max-content;text-align:center;cursor:move;box-sizing:border-box;transform:translate(-50%,-50%);overflow:visible}
      .ioe-ov.sel{outline:2px dashed #ec4899;outline-offset:3px}
      /* Scrolls on its own, so browsing the controls does not drag the picture off-screen —
         and so the rows below the fold are reachable without scrolling the whole modal. */
      .ioe-side{flex:0 0 300px;display:flex;flex-direction:column;gap:12px;min-height:0;overflow-y:auto;padding-right:4px}
      /* ⚠️ flex-shrink:0, and it is load-bearing.
         A column flex container whose content is taller than it is shrinks EVERY child to make it
         fit — it does not scroll first. .ioe-sect is overflow:hidden, so it has no minimum and
         collapses to a hairline, while a textarea or a <select> holds its intrinsic height and
         looks untouched. The result is a section that is present in the DOM, correctly built, with
         the right text inside it, and about one pixel tall: "the section has disappeared",
         reported three times, every investigation finding the markup perfect. Without this line the
         overflow-y above never engages, because there is never any overflow left to scroll. */
      .ioe-side > *{flex-shrink:0}
      .ioe-side.empty{align-items:stretch}
      /* The shared controls mounted OUTSIDE the modal. In the modal the spacing between rows comes
         from .ioe-side's own gap; a bare container has none, so the sections butt together. */
      .ioe-stack{display:flex;flex-direction:column;gap:10px}
      .ioe-stack > *{flex-shrink:0}
      .ioe-row{display:flex;flex-direction:column;gap:5px}
      .ioe-row label{font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:.03em}
      .ioe-inline{display:flex;align-items:center;gap:8px}
      .ioe-sect{border:1px solid #e5e7eb;border-radius:10px;overflow:hidden}
      .ioe-sect-h{width:100%;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;background:#f8fafc;border:0;font-size:11px;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:.03em;cursor:pointer}
      .ioe-sect-h:hover{background:#f1f5f9}
      .ioe-sect-x{font-size:14px;color:#94a3b8}
      .ioe-sect-b{padding:10px;display:flex;flex-direction:column;gap:10px}
      .ioe-chips{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px}
      .ioe-chip{font-size:10px;font-weight:700;padding:2px 8px;border-radius:6px;border:1px solid #e5e7eb;background:#fff;color:#6b7280;cursor:pointer}
      .ioe-chip:hover{border-color:#d1d5db}
      .ioe-chip.on{border-color:#f472b6;background:#fdf2f8;color:#be185d}
      .ioe-when{position:relative;height:26px;border-radius:6px;background:#f1f5f9;overflow:hidden;user-select:none}
      .ioe-when-lit{position:absolute;top:0;bottom:0;background:rgba(236,72,153,.25)}
      .ioe-when-h{position:absolute;top:0;bottom:0;width:8px;margin-left:-4px;border-radius:4px;background:#ec4899;cursor:ew-resize}
      .ioe-modal textarea,.ioe-modal select,.ioe-modal input[type=text]{width:100%;font-size:13px;border:1px solid #cbd5e1;border-radius:9px;padding:8px 10px;box-sizing:border-box;font-family:inherit}
      .ioe-modal textarea{resize:vertical;min-height:56px}
      .ioe-modal input[type=color]{width:38px;height:32px;padding:0;border:1px solid #cbd5e1;border-radius:8px;background:#fff;cursor:pointer}
      .ioe-modal input[type=range]{width:100%}
      .ioe-btn{font-size:13px;font-weight:700;border-radius:9px;padding:9px 14px;cursor:pointer;border:1px solid transparent;transition:.15s}
      .ioe-btn.primary{background:#059669;color:#fff}.ioe-btn.primary:hover{background:#047857}
      .ioe-btn.ghost{background:#fff;color:#334155;border-color:#cbd5e1}.ioe-btn.ghost:hover{background:#f8fafc}
      .ioe-btn.danger{background:#fff;color:#dc2626;border-color:#fecaca}.ioe-btn.danger:hover{background:#fef2f2}
      .ioe-btn.block{width:100%}
      .ioe-btn:disabled{opacity:.5;cursor:not-allowed}
      .ioe-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 18px;border-top:1px solid #eef2f7}
      .ioe-ai{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:6px 0 2px}
      .ioe-ai .ioe-btn{font-size:11px;padding:5px 9px;background:#ecfdf5;color:#065f46;border-color:#a7f3d0}
      .ioe-ai .ioe-btn:hover:not(:disabled){background:#d1fae5}
      .ioe-ai-msg{font-size:11px;font-weight:600;color:#64748b}
      .ioe-ai-msg.err{color:#dc2626}
      .ioe-emojis{display:flex;flex-wrap:wrap;gap:2px}
      .ioe-emojis button{font-size:18px;line-height:1;background:none;border:0;padding:3px;cursor:pointer;border-radius:6px}
      .ioe-emojis button:hover{background:#f1f5f9}
      .ioe-hint{font-size:12px;color:#64748b;text-align:center;padding:20px 8px}
      .ioe-count{font-size:12px;color:#64748b}
      .ioe-none{display:flex;align-items:center;gap:6px;font-size:12px;color:#475569}
      .ioe-swatchoff{opacity:.35}
      /* The same controls mounted in the post editor's side panel, outside .ioe-modal, had no sizing
         at all: a bare colour input there is a sliver too small to tap on a tablet. */
      .ioe-stack input[type=color]{width:38px;height:32px;padding:0;border:1px solid #cbd5e1;border-radius:8px;background:#fff;cursor:pointer}
      .ioe-stack input[type=range]{width:100%;touch-action:pan-y}
    `;
    document.head.appendChild(el);
  }

  /** The clip a moment of the finished video falls in. Mirrors _pceSpanAt in workspace.html. */
  function spanAt(spans, t) {
    if (!spans || !spans.length) return null;
    for (const sp of spans) if (t < sp.end - 0.001) return sp;
    return spans[spans.length - 1];
  }

  const fmtS = (n) => `${Math.round(n * 10) / 10}s`;

  // ── The interactive editor ───────────────────────────────────────────────────
  /**
   * `spans` is the post's CUT, when it has one: [{ i, start, end, len }] in seconds of the finished
   * video. The editor has never managed timing — it passed startS/endS through untouched — which was
   * right while "when" was one number in a panel elsewhere. On a multi-clip post it is two questions
   * ("which clip, where in it") and they belong beside the text they describe: deciding what a box
   * says and deciding when it shows are the same act of writing.
   *
   * Absent or single-clip, everything below is skipped and the editor behaves exactly as before.
   */
  function open({ imageUrl, overlays, onDone, suggestText, spans, video }) {
    ensureStyles();
    const state = (overlays || []).map((o) => ({ ...DEFAULTS, ...o, id: o.id || uid() }));
    let selectedId = state.length ? state[state.length - 1].id : null;

    // ── When this box shows ────────────────────────────────────────────────────
    // Rendered only for a real cut. On a still, or a single clip, "when" has one answer and a
    // control offering to choose it is noise.
    /**
     * ⚠️ Read fresh every time, never snapshotted.
     *
     * `spans` and `video` may be passed as VALUES or as GETTERS, and the getter form is the one the
     * page uses — because a clip's length is measured asynchronously off a <video> element, so at
     * the moment this modal opens the answer is quite often "not yet". Snapshotting it produced a
     * modal that had decided, permanently, that the post was not a cut: no clip chips, no timing,
     * and no explanation. Exactly the failure mode this feature has had three times already, in
     * three different places.
     */
    const readSpans = () => {
      const v = typeof spans === 'function' ? spans() : spans;
      return Array.isArray(v) && v.length > 1 ? v : null;
    };
    const isVideo = () => (typeof video === 'function' ? !!video() : !!video);

    function ovSpan(ov) {
      return spanAt(readSpans(), ov.startS == null ? 0 : ov.startS);
    }

    function timingRow(ov) {
      const cut = readSpans();
      // A video whose clips have not finished measuring yet: say so. Rendering nothing is
      // indistinguishable from the feature not existing, which is how it was reported.
      // ── Say WHY, always ─────────────────────────────────────────────────────
      // There are three reasons these controls can be absent and they look identical on screen: the
      // post is a photo, the post is one clip, or the clips have not finished measuring. Rendering
      // nothing for all three sent two rounds of "the section has disappeared" — the section was
      // correct every time and simply mute about it. Silence is the bug.
      if (!cut) {
        if (!isVideo()) {
          return '<p class="ioe-count">This is a photo post — the text is part of the picture, so it has no timing.</p>';
        }
        const raw = typeof spans === 'function' ? spans() : spans;
        return Array.isArray(raw)
          ? '<p class="ioe-count">One clip, so there is nothing to choose between — this text shows for the whole video. Add another clip to place it on one of them.</p>'
          : '<p class="ioe-count">Reading the clips… the per-clip controls appear once their lengths are known.</p>';
      }
      const sp = ovSpan(ov);
      const start = ov.startS == null ? 0 : ov.startS;
      const end = ov.endS == null ? sp.end : Math.min(ov.endS, sp.end);
      const a = Math.max(0, (start - sp.start) / sp.len) * 100;
      const b = Math.min(1, (end - sp.start) / sp.len) * 100;
      const chips = cut.map((x) => `<button type="button" data-clip="${x.i}"
        class="ioe-chip${x.i === sp.i ? ' on' : ''}">Clip ${x.i + 1}</button>`).join('');
      return `
        <div class="ioe-row">
          <label>Shows on</label>
          <div class="ioe-chips">${chips}</div>
          <div class="ioe-when" data-when-track>
            <div class="ioe-when-lit" data-when-lit style="left:${a}%;width:${Math.max(0, b - a)}%"></div>
            <span class="ioe-when-h" data-when="start" style="left:${a}%" role="slider" tabindex="0" aria-label="When the text appears"></span>
            <span class="ioe-when-h" data-when="end" style="left:${b}%" role="slider" tabindex="0" aria-label="When the text disappears"></span>
          </div>
          <span class="ioe-count" data-when-label>Clip ${sp.i + 1} · ${fmtS(start - sp.start)} → ${fmtS(end - sp.start)} of it</span>
        </div>`;
    }

    /**
     * Put the selected box's clip on the stage, at the moment the box appears.
     *
     * `t` is seconds of the FINISHED video; the element needs seconds into its own source, so the
     * clip's own in point is added back. Paused throughout — this is a frame to judge against, not
     * playback, and a clip that started playing under a drag would move the thing being aimed at.
     */
    async function showClipFrame(ov, t) {
      if (!readSpans() || !vidEl) return;
      const sp = ovSpan(ov);
      const clip = sp && sp.clip;
      if (!clip || !clip.url) return;
      imgEl.style.display = 'none';
      vidEl.style.display = '';
      if (vidEl.getAttribute('src') !== clip.url) {
        vidEl.src = clip.url;
        await new Promise((res) => {
          if (vidEl.readyState >= 1) return res();
          vidEl.addEventListener('loadedmetadata', res, { once: true });
          vidEl.addEventListener('error', res, { once: true });
        });
        // The clip's shape decides how tall the stage is, and fontSizePct is measured against that.
        // A frame later, so the swap has actually been laid out — measuring in the same tick reads
        // the size the element had before it was shown.
        requestAnimationFrame(renderOverlays);
      }
      vidEl.pause();
      const within = Math.max(0, (t == null ? sp.start : t) - sp.start);
      try { vidEl.currentTime = (clip.inS || 0) + within; } catch (e) { /* not seekable yet */ }
    }

    // ── Collapsible sections ───────────────────────────────────────────────────
    // The panel grew from "text, font, colour" to eight groups, which on a laptop means the thing
    // you came to change is below the fold. Which sections are open is remembered for the life of
    // the editor, so opening a box, closing it and opening another does not reset the view.
    const openSections = { text: true, style: false, when: true, anim: false };

    function sect(key, title, body) {
      if (!body) return '';
      const on = openSections[key] !== false;
      return `
        <div class="ioe-sect${on ? ' on' : ''}" data-sect="${key}">
          <button type="button" class="ioe-sect-h" data-sect-toggle="${key}" aria-expanded="${on}">
            <span>${title}</span><span class="ioe-sect-x">${on ? '−' : '+'}</span>
          </button>
          <div class="ioe-sect-b"${on ? '' : ' style="display:none"'}>${body}</div>
        </div>`;
    }

    /**
     * How the box arrives and leaves.
     *
     * Video only. A still's text is flattened into the pixels — there is no time for anything to
     * happen in — so offering motion there would promise something the published image cannot do.
     */
    function animRow(ov) {
      if (!isVideo()) return '';
      const cur = ov.anim || 'none';
      return `
        <div class="ioe-row">
          <div class="ioe-chips">${ANIMS.map((a) => `<button type="button" data-anim="${a.id}"
            class="ioe-chip${a.id === cur ? ' on' : ''}">${a.label}</button>`).join('')}</div>
          <span class="ioe-count">Applies to the rendered video, not to the still preview.</span>
        </div>`;
    }

    /** Move the handles without rebuilding the panel — a rebuild mid-drag drops the pointer. */
    function paintWhen(ov) {
      const cut = readSpans();
      if (!cut) return;
      const track = backdrop.querySelector('[data-when-track]');
      if (!track) return;
      const sp = ovSpan(ov);
      const start = ov.startS == null ? 0 : ov.startS;
      const end = ov.endS == null ? sp.end : Math.min(ov.endS, sp.end);
      const a = Math.max(0, (start - sp.start) / sp.len) * 100;
      const b = Math.min(1, (end - sp.start) / sp.len) * 100;
      const lit = track.querySelector('[data-when-lit]');
      if (lit) { lit.style.left = a + '%'; lit.style.width = Math.max(0, b - a) + '%'; }
      const h1 = track.querySelector('[data-when="start"]');
      const h2 = track.querySelector('[data-when="end"]');
      if (h1) h1.style.left = a + '%';
      if (h2) h2.style.left = b + '%';
      const lbl = backdrop.querySelector('[data-when-label]');
      if (lbl) lbl.textContent = `Clip ${sp.i + 1} · ${fmtS(start - sp.start)} → ${fmtS(end - sp.start)} of it`;
    }

    const backdrop = document.createElement('div');
    backdrop.className = 'ioe-backdrop';
    backdrop.innerHTML = `
      <div class="ioe-modal" role="dialog" aria-modal="true" aria-label="Add text to image">
        <div class="ioe-head">
          <h3>Add text to your image</h3>
          <button class="ioe-btn ghost" data-act="cancel" aria-label="Close">Cancel</button>
        </div>
        <div class="ioe-body">
          <div class="ioe-stagewrap">
            <!-- Two backdrops, one shown at a time. A still post keeps the <img> it always had; a
                 cut shows the CLIP the selected text sits on, because "where does this go" cannot be
                 answered against a frame of a different clip. -->
            <div class="ioe-stage" data-stage><img alt="Post image" data-img><video data-vid muted playsinline preload="metadata" style="display:none"></video></div>
          </div>
          <div class="ioe-side" data-side></div>
        </div>
        <div class="ioe-foot">
          <span class="ioe-count" data-count></span>
          <div class="ioe-inline">
            <button class="ioe-btn ghost" data-act="add">+ Add text</button>
            <button class="ioe-btn primary" data-act="save">Save overlays</button>
          </div>
        </div>
      </div>`;
    document.body.appendChild(backdrop);

    const stage = backdrop.querySelector('[data-stage]');
    const imgEl = backdrop.querySelector('[data-img]');
    const vidEl = backdrop.querySelector('[data-vid]');
    const side = backdrop.querySelector('[data-side]');
    const countEl = backdrop.querySelector('[data-count]');
    imgEl.src = imageUrl;

    function close(result) {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      if (onDone) onDone(result);
    }
    function onKey(e) { if (e.key === 'Escape') close(null); }
    document.addEventListener('keydown', onKey);

    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(null); });

    // ── Render the overlay DOM nodes over the image ────────────────────────────
    /**
     * Whichever backdrop is actually on screen.
     *
     * This measured the <img> unconditionally, which was fine while the <img> was the only backdrop
     * there was. Once a clip could replace it, the hidden image measured 0×0 — so fontSizePct, which
     * is a fraction of the backdrop's HEIGHT, resolved to zero and every box rendered as an empty
     * two-pixel square. Dragging was equally broken, since it positions against the same rect.
     */
    function backdropEl() {
      return vidEl && vidEl.style.display !== 'none' ? vidEl : imgEl;
    }

    function stageMetrics() {
      const r = backdropEl().getBoundingClientRect();
      return { w: r.width, h: r.height, left: r.left, top: r.top };
    }

    /** Whenever the selection changes, the stage follows it onto that box's clip. */
    function syncStageToSelection() {
      if (!readSpans()) return;
      const ov = state.find((o) => o.id === selectedId);
      if (ov) showClipFrame(ov, ov.startS);
    }

    /**
     * The boxes that belong on the clip currently being shown.
     *
     * The stage drew ALL of them, which on a cut stacked every overlay in the post on top of
     * whichever clip you were looking at — so four boxes on four different clips looked like four
     * boxes on every clip, and there was no way to tell which was which. A box belongs to the clip
     * its start time falls in; that is the same rule the chips and the renderer use.
     */
    function stageOverlays() {
      if (!readSpans()) return state;
      const sel = state.find((o) => o.id === selectedId);
      if (!sel) return state;
      const here = ovSpan(sel).i;
      return state.filter((o) => ovSpan(o).i === here);
    }

    function renderOverlays() {
      // Clear existing nodes (keep the backdrops).
      stage.querySelectorAll('.ioe-ov').forEach((n) => n.remove());
      const { w, h } = stageMetrics();
      for (const ov of stageOverlays()) {
        const node = document.createElement('div');
        node.className = 'ioe-ov' + (ov.id === selectedId ? ' sel' : '');
        node.dataset.id = ov.id;
        styleOverlayNode(node, ov, h, w);
        stage.appendChild(node);
        attachDrag(node, ov);
      }
      const shown = stageOverlays().length;
      countEl.textContent = !state.length ? 'No overlays yet'
        : readSpans() && shown !== state.length
          ? `${shown} of ${state.length} text overlays — showing this clip's`
          : `${state.length} text overlay${state.length > 1 ? 's' : ''}`;
    }

    // ── Drag to reposition ─────────────────────────────────────────────────────
    // The gesture itself is attachPositionDrag, shared with the post editor's canvas. What is left
    // here is what the MODAL does about it: selecting a box moves the stage onto that box's clip.
    function attachDrag(node, ov) {
      attachPositionDrag(node, ov, stageMetrics, {
        onGrab: () => {
          const changed = selectedId !== ov.id;
          selectedId = ov.id;
          if (changed) setTimeout(() => syncStageToSelection(), 0);
          renderSide();
          markSelected();
        },
      });
    }

    function markSelected() {
      stage.querySelectorAll('.ioe-ov').forEach((n) => n.classList.toggle('sel', n.dataset.id === selectedId));
    }

    // ── Side panel: controls for the selected overlay ──────────────────────────
    function renderSide() {
      const ov = state.find((o) => o.id === selectedId);
      if (!ov) {
        side.classList.add('empty');
        side.innerHTML = `<div class="ioe-hint">Click <b>+ Add text</b> to place a text box on the image, then drag it into position and style it here.</div>`;
        return;
      }
      side.classList.remove('empty');
      const transparencyPct = Math.round((1 - (ov.boxOpacity == null ? 1 : ov.boxOpacity)) * 100);
      // Which box am I editing? With several on several clips, the canvas alone cannot answer it —
      // the ones on other clips are not even on screen. Picking from here moves the stage to that
      // box's clip, which is the only way to reach a box that is not in front of you.
      const boxList = state.length < 2 ? '' : `
        <div class="ioe-row">
          <label>Text boxes</label>
          <div class="ioe-chips">${state.map((o) => {
            const label = String(o.text || 'Empty').split('\n')[0].slice(0, 18) || 'Empty';
            const where = readSpans() ? ` · C${ovSpan(o).i + 1}` : '';
            return `<button type="button" data-pick="${esc(o.id)}" class="ioe-chip${o.id === selectedId ? ' on' : ''}">${esc(label)}${where}</button>`;
          }).join('')}</div>
        </div>`;
      side.innerHTML = `
        ${boxList}
        <div class="ioe-row"><label>Text</label></div>
        ${textRowHtml(ov, typeof suggestText === 'function')}
        <!-- ── Above the styling, deliberately ──────────────────────────────────────────────
             On a video the question "which clip, and when" is the one being answered; the colour
             of the box is not. These sat at the BOTTOM of the panel, below seven styling rows, in
             a column that scrolls with the whole modal body — so on a laptop they were off-screen
             unless you knew to scroll for them, and "the section has disappeared" was reported
             three times over. Being rendered is not the same as being findable. -->
        ${sect('when', 'When it shows', timingRow(ov))}
        ${sect('anim', 'How it appears', animRow(ov))}
        ${lookRowsHtml(ov)}
        <button class="ioe-btn danger block" data-act="delete">Delete this overlay</button>
      `;
      wireSide(ov);
    }

    function wireSide(ov) {
      const rerender = () => { renderOverlays(); markSelected(); };
      // ⚠️ ONE wiring, shared with the post editor's panel — see wireStyleControls. This was ~70
      // lines of listeners written out here, and the same listeners written out again would be the
      // third copy of a control set in this file's history. The two that already happened (the font
      // list, the animation list) both drifted, and both drifts were silent.
      wireStyleControls(side, ov, {
        onChange: rerender,
        suggestText: typeof suggestText === 'function' ? suggestText : null,
        // The modal repaints its own panel for the controls that change what OTHER controls look
        // like — turning a box fill off disables the transparency slider.
        rerender: renderSide,
      });

      for (const b of backdrop.querySelectorAll('[data-sect-toggle]')) {
        b.addEventListener('click', () => {
          const key = b.getAttribute('data-sect-toggle');
          openSections[key] = openSections[key] === false;
          renderSide();
        });
      }
      // Pick a different box — including one on another clip, which the stage then moves to.
      for (const b of backdrop.querySelectorAll('[data-pick]')) {
        b.addEventListener('click', () => {
          selectedId = b.getAttribute('data-pick');
          renderOverlays(); renderSide(); syncStageToSelection();
        });
      }

      // ── When: the clip, and where in it ──────────────────────────────────────
      const cutNow = readSpans();
      if (cutNow) {
        for (const b of backdrop.querySelectorAll('[data-clip]')) {
          b.addEventListener('click', () => {
            // Keep how long it shows for and re-base onto the new clip — "the same text, on the
            // next clip" is the move, not "the same seconds".
            const from = ovSpan(ov);
            const to = cutNow[Number(b.getAttribute('data-clip'))];
            if (!to) return;
            const within = (ov.startS == null ? 0 : ov.startS) - from.start;
            const shown = (ov.endS == null ? from.end : ov.endS) - (ov.startS == null ? 0 : ov.startS);
            ov.startS = to.start + Math.min(within, Math.max(0, to.len - 0.2));
            ov.endS = Math.min(to.end, ov.startS + Math.max(0.2, shown));
            if (ov.startS <= 0.001) ov.startS = undefined;
            // The stage's contents change with the clip, so both are redrawn.
            renderOverlays();
            renderSide();
            showClipFrame(ov, ov.startS);
          });
        }
        const track = backdrop.querySelector('[data-when-track]');
        if (track) {
          let edge = null;
          track.addEventListener('pointerdown', (e) => {
            const h = e.target.closest && e.target.closest('[data-when]');
            if (!h) return;
            edge = h.getAttribute('data-when');
            h.setPointerCapture && h.setPointerCapture(e.pointerId);
            e.preventDefault();
          });
          track.addEventListener('pointermove', (e) => {
            if (!edge) return;
            const box = track.getBoundingClientRect();
            if (!box.width) return;
            const sp = ovSpan(ov);
            const f = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
            const t = sp.start + f * sp.len;
            const MIN = 0.2;
            if (edge === 'start') {
              const end = ov.endS == null ? sp.end : ov.endS;
              ov.startS = Math.min(t, end - MIN);
              if (ov.startS <= sp.start + 0.001 && sp.i === 0) ov.startS = undefined;
            } else {
              ov.endS = Math.max(t, (ov.startS == null ? sp.start : ov.startS) + MIN);
            }
            // Paint only. Rebuilding the panel mid-drag tears the handle out from under the pointer.
            paintWhen(ov);
            // ...and show the frame under the handle being moved, which is the whole point of a
            // slider over a number: the start is chosen by seeing where it starts.
            showClipFrame(ov, edge === 'start' ? ov.startS : ov.endS);
          });
          const stop = () => { edge = null; };
          track.addEventListener('pointerup', stop);
          track.addEventListener('pointercancel', stop);
        }
      }

      side.querySelector('[data-act="delete"]').addEventListener('click', () => {
        const i = state.findIndex((o) => o.id === ov.id);
        if (i >= 0) state.splice(i, 1);
        selectedId = state.length ? state[state.length - 1].id : null;
        renderOverlays(); renderSide(); syncStageToSelection();
      });
    }

    // ── Footer actions ─────────────────────────────────────────────────────────
    backdrop.querySelector('[data-act="cancel"]').addEventListener('click', () => close(null));
    backdrop.querySelector('[data-act="add"]').addEventListener('click', () => {
      // A second box starts on the SAME clip as the one that was selected — adding text while
      // looking at clip three and having it appear over clip one is the thing that makes the
      // feature look like it only works once.
      // The clip ON SCREEN, which is the selected box's clip — a new box belongs where the user is
      // looking, and now that the stage only shows one clip's boxes, that is unambiguous.
      const sel = state.find((o) => o.id === selectedId);
      const onSpan = readSpans() && sel ? ovSpan(sel) : null;
      const ov = newOverlay(onSpan ? { startS: onSpan.start, endS: onSpan.end } : {});
      state.push(ov);
      selectedId = ov.id;
      renderOverlays(); renderSide();
      // Focus the text field so the user can type immediately.
      const ta = side.querySelector('[data-f="text"]');
      if (ta) { ta.focus(); ta.select(); }
    });
    backdrop.querySelector('[data-act="save"]').addEventListener('click', () => {
      // Drop blank overlays so an empty box never bakes into the image.
      const clean = state.filter((o) => String(o.text || '').trim().length > 0)
        .map((o) => ({
          id: o.id, text: o.text, x: o.x, y: o.y,
          fontFamily: o.fontFamily, fontSizePct: o.fontSizePct, color: o.color,
          ...(o.boxWidthPct != null ? { boxWidthPct: o.boxWidthPct } : {}),
          boxStroke: o.boxStroke, boxFill: o.boxFill, boxOpacity: o.boxOpacity,
          // Pass through video timing (startS/endS) untouched — the editor doesn't manage it, but it
          // must not drop it, or editing a box's text/style would wipe when it appears on the video.
          ...(o.startS != null ? { startS: o.startS } : {}),
          ...(o.endS != null ? { endS: o.endS } : {}),
          ...(o.anim && o.anim !== 'none' ? { anim: o.anim } : {}),
        }));
      close(clean);
    });

    // ── The clips arrive late ──────────────────────────────────────────────────
    // Their lengths are read off <video> elements on the page, so "is this a cut" is often still
    // unanswerable when this modal opens. Waiting for the user to click something would mean the
    // controls appear only if they happen to poke the panel; this brings them in as soon as the
    // answer exists, and stops asking once it does or once it plainly never will.
    let spanWatch = 0;
    const watchForSpans = () => {
      if (!backdrop.isConnected) return;
      if (readSpans()) { renderSide(); syncStageToSelection(); return; }
      if (++spanWatch > 25) return;            // ~10s, then it is not a cut and never was
      setTimeout(watchForSpans, 400);
    };
    if (!readSpans()) setTimeout(watchForSpans, 400);

    // The backdrop must be laid out before we can size overlays against it.
    if (imgEl.complete && imgEl.naturalWidth) { renderOverlays(); renderSide(); syncStageToSelection(); }
    else imgEl.addEventListener('load', () => { renderOverlays(); renderSide(); syncStageToSelection(); }, { once: true });
    // The clip that replaces it has its own dimensions, so overlays are re-sized when it arrives.
    if (vidEl) vidEl.addEventListener('loadedmetadata', () => requestAnimationFrame(renderOverlays));
    // Keep overlay sizing correct if the modal/image resizes.
    window.addEventListener('resize', renderOverlays);
  }

  /**
   * What a new text box is, before anyone has typed in it.
   *
   * Shared so the modal's "+ Add text" and the post editor's per-clip "+" cannot disagree about the
   * defaults — a box added one way looking different from a box added the other way is the kind of
   * thing that gets reported as "it changed my font".
   *
   * `startS` of zero is stored as absent: the first second of the video is what "no start" MEANS,
   * and writing the default onto the row is noise the renderer then has to ignore.
   */
  function newOverlay(opts) {
    opts = opts || {};
    const ov = Object.assign({}, DEFAULTS, {
      id: uid(),
      text: opts.text == null ? 'Your text' : opts.text,
      x: 0.5,
      y: 0.5,
    });
    if (opts.startS) ov.startS = opts.startS;
    if (opts.endS != null) ov.endS = opts.endS;
    return ov;
  }

  // ── Lining a box up with the middle of the picture (FR#79) ───────────────────────────────────
  // Positions are the CENTRE of the box (x/y above), so "is it centred?" is simply "is x 0.5?" —
  // which nobody can judge by eye while dragging. Near the middle the box locks onto it and a guide
  // line shows; Option/Alt held while dragging turns the lock off for a deliberate near-miss.
  //
  // The distance is in SCREEN pixels, not a fraction of the picture: 2% of a wide photo is a big jump
  // on a laptop and nothing on a phone, while a few pixels feels the same everywhere.
  const SNAP_PX = 8;

  /** Pure. `v` 0..1 along an axis `sizePx` long → { v, snapped }. Exported for the tests. */
  function snapToCentre(v, sizePx, off) {
    if (off || !(sizePx > 0) || !(Math.abs(v - 0.5) * sizePx <= SNAP_PX)) return { v, snapped: false };
    return { v: 0.5, snapped: true };
  }

  /**
   * The two guide lines, drawn over the PICTURE's rectangle (`m`, viewport pixels — the same rect
   * the drag measures against, so the line is exactly where the box locks). position:fixed on the
   * body rather than inside the host's layer: the modal and the post editor's canvas lay their layers
   * out differently, and this way neither can clip or offset the line. pointer-events:none so they
   * never take the pointer from the box being dragged.
   */
  // The pair on screen right now. A new drag clears any left over, whatever stopped the last one.
  let liveGuides = null;

  function centreGuides(m) {
    if (liveGuides) liveGuides.remove();
    const line = (vertical) => {
      const el = document.createElement('div');
      el.className = 'ioe-guide';
      el.setAttribute('aria-hidden', 'true');
      Object.assign(el.style, {
        position: 'fixed', zIndex: '10000', pointerEvents: 'none', display: 'none',
        background: '#ec4899', boxShadow: '0 0 0 1px rgba(255,255,255,.7)',
        left: (vertical ? m.left + m.w / 2 : m.left) + 'px',
        top: (vertical ? m.top : m.top + m.h / 2) + 'px',
        width: vertical ? '1px' : m.w + 'px',
        height: vertical ? m.h + 'px' : '1px',
      });
      document.body.appendChild(el);
      return el;
    };
    const v = line(true);
    const h = line(false);
    const g = {
      show(x, y) { v.style.display = x ? 'block' : 'none'; h.style.display = y ? 'block' : 'none'; },
      remove() { v.remove(); h.remove(); if (liveGuides === g) liveGuides = null; },
    };
    liveGuides = g;
    return g;
  }

  /**
   * Drag a box around whatever it is drawn over.
   *
   * Shared, like the controls above: the modal positions a box this way and so does the post
   * editor's canvas, and one of them having a subtly different idea of where the pointer is would
   * be a bug nobody could describe. Positions are stored as fractions of the MEDIA's box, not the
   * layer's — a letterboxed video and its layer are not the same rectangle, and using the wrong one
   * puts every box out by the size of the bars.
   *
   * `getRect` is read once, at pointerdown: re-reading it per move would let a reflow move the
   * reference frame under the pointer. `onDrop` is told whether anything actually moved, so a plain
   * click can select without writing a position that has not changed.
   */
  function attachPositionDrag(node, ov, getRect, hooks) {
    hooks = hooks || {};
    // ⚠️ Set BEFORE any touch starts. Without it a finger on an iPad is a pan, not a drag: the
    // browser scrolls the modal (so the picture slides along under the finger) and then cancels the
    // pointer stream, leaving the box where it was. preventDefault on pointerdown cannot stop that.
    node.style.touchAction = 'none';
    node.style.webkitUserSelect = 'none';
    node.style.webkitTouchCallout = 'none';
    node.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      // The box is the target, not anything behind it that also listens for a drag.
      e.stopPropagation();
      if (hooks.onGrab) hooks.onGrab(ov);
      const m = getRect();
      if (!m || !(m.w > 0) || !(m.h > 0)) return;
      let moved = false;
      try { node.setPointerCapture(e.pointerId); } catch (err) { /* not capturable */ }
      const guides = centreGuides(m);
      const move = (ev) => {
        moved = true;
        const sx = snapToCentre(clamp((ev.clientX - m.left) / m.w, 0, 1), m.w, ev.altKey);
        const sy = snapToCentre(clamp((ev.clientY - m.top) / m.h, 0, 1), m.h, ev.altKey);
        ov.x = sx.v;
        ov.y = sy.v;
        guides.show(sx.snapped, sy.snapped);
        node.style.left = (ov.x * 100) + '%';
        node.style.top = (ov.y * 100) + '%';
        if (hooks.onMove) hooks.onMove(ov);
      };
      let done = false;
      // Page-level too, for THIS pointer only: a box removed mid-drag (the modal redraws every box on a
      // resize or a phone rotating) gets no events itself — the Pointer Events spec sends its
      // lostpointercapture, and the pointerup that follows, to the document instead.
      const onDoc = (ev) => { if (ev && ev.pointerId === e.pointerId) up(); };
      const up = () => {
        if (done) return;
        done = true;
        guides.remove();
        ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => document.removeEventListener(t, onDoc));
        node.removeEventListener('pointermove', move);
        node.removeEventListener('pointerup', up);
        node.removeEventListener('lostpointercapture', up);
        // ⚠️ pointercancel too. Without it a drag the browser cancels — a touch turning into a
        // scroll, the element being removed — leaves the move listener attached to the node for as
        // long as it lives, still writing positions.
        node.removeEventListener('pointercancel', up);
        if (hooks.onDrop) hooks.onDrop(ov, moved);
      };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', up);
      node.addEventListener('pointercancel', up);
      // A box removed mid-drag (the modal redraws every box on a resize or a phone rotating) gets no
      // pointerup or pointercancel — but it does lose pointer capture. Without this the guide lines,
      // which live on <body>, would stay on screen until the page reloads.
      node.addEventListener('lostpointercapture', up);
      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((t) => document.addEventListener(t, onDoc));
    });
  }

  // ══ Shared controls ═══════════════════════════════════════════════════════════════════════════
  //
  // What a text box LOOKS like — its wording, face, size, colour, box and motion — asked for in one
  // place and rendered wherever it is needed. The modal uses these, and so does the post editor's
  // clip list, which is what lets the modal eventually go away without the controls being written
  // out a second time. Two copies of a control set is how the font list and the animation list both
  // drifted before; the fix each time was one source, and this is that source.
  //
  // Deliberately NOT here: which clip a box is on and when it shows. Those are properties of the
  // CUT, they are answered by the timeline's own rows, and an overlay on a still has neither.

  /** Open/closed per section, remembered for the life of the page rather than per panel. */
  const SHARED_OPEN = { text: true, look: false, anim: false };

  function sharedSect(key, title, body) {
    if (!body) return '';
    const on = SHARED_OPEN[key] !== false;
    return `
      <div class="ioe-sect${on ? ' on' : ''}" data-sect="${key}">
        <button type="button" class="ioe-sect-h" data-sect-toggle="${key}" aria-expanded="${on}">
          <span>${title}</span><span class="ioe-sect-x">${on ? '\u2212' : '+'}</span>
        </button>
        <div class="ioe-sect-b"${on ? '' : ' style="display:none"'}>${body}</div>
      </div>`;
  }

  /**
   * The wording, and the assistant that can write it.
   *
   * Overlay copy is the one piece of a post that is read on mute in about a second, and it is the
   * piece people stare at a blank box over. Improve is disabled until there is something to
   * improve — asking a model to improve an empty string returns an apology, not wording.
   */
  function textRowHtml(ov, withAi) {
    return `
      <div class="ioe-row">
        <textarea data-f="text" maxlength="500" placeholder="Type your text\u2026">${esc(ov.text || '')}</textarea>
        ${withAi ? `<div class="ioe-ai" data-ai-row>
          <button type="button" data-ai="suggest" class="ioe-btn">\u2728 Suggest wording</button>
          <button type="button" data-ai="improve" class="ioe-btn"${String(ov.text || '').trim() ? '' : ' disabled'}>Improve this</button>
          <span data-ai-msg class="ioe-ai-msg"></span>
        </div>` : ''}
        <div class="ioe-emojis" data-emojis>${EMOJIS.map((em) => `<button type="button" data-em="${em}">${em}</button>`).join('')}</div>
      </div>
      ${centreRowHtml()}`;
  }

  /**
   * Centre buttons (FR#79). The drag snaps to the middle too, but a finger on a phone, or someone
   * using the keyboard, cannot line a box up by dragging — a button can. No "already centred" state:
   * a drag moves the box without redrawing this panel, so a lit button would soon be telling a lie.
   */
  function centreRowHtml() {
    return `
      <div class="ioe-row" data-centre-row>
        <label>Line it up</label>
        <div class="ioe-chips">
          <button type="button" data-centre="x" class="ioe-chip">\u2194 Centre across</button>
          <button type="button" data-centre="y" class="ioe-chip">\u2195 Centre up and down</button>
        </div>
      </div>`;
  }

  /** Face, size, colour, outline, background. */
  function lookRowsHtml(ov) {
    const transparencyPct = Math.round((1 - (ov.boxOpacity == null ? 1 : ov.boxOpacity)) * 100);
    return `
      <div class="ioe-row">
        <label>Font</label>
        <select data-f="fontFamily">${FONTS.map((f) => `<option value="${f.id}"${f.id === ov.fontFamily ? ' selected' : ''} style="font-family:${f.stack}">${f.label}</option>`).join('')}</select>
      </div>
      <div class="ioe-row">
        <label>Font size \u2014 ${Math.round(ov.fontSizePct * 100)}%</label>
        <input type="range" data-f="fontSizePct" min="2" max="25" step="1" value="${Math.round(ov.fontSizePct * 100)}">
      </div>
      <div class="ioe-row">
        <label>Box width \u2014 ${Math.round(boxWidthOf(ov) * 100)}% of the picture</label>
        <input type="range" data-f="boxWidthPct" min="${BOX_W_MIN * 100}" max="${BOX_W_MAX * 100}" step="1" value="${Math.round(boxWidthOf(ov) * 100)}" title="Words wrap onto the next line to stay inside this width">
      </div>
      <div class="ioe-row">
        <label>Font colour</label>
        <div class="ioe-inline"><input type="color" data-f="color" value="${ov.color || '#ffffff'}"><span class="ioe-count">${ov.color}</span></div>
      </div>
      <div class="ioe-row">
        <label>Box outline</label>
        <div class="ioe-inline">
          <label class="ioe-none"><input type="checkbox" data-f="strokeOn" ${ov.boxStroke ? 'checked' : ''}> Show</label>
          <input type="color" data-f="boxStroke" value="${ov.boxStroke || '#ec4899'}" class="${ov.boxStroke ? '' : 'ioe-swatchoff'}">
        </div>
      </div>
      <div class="ioe-row">
        <label>Box background</label>
        <div class="ioe-inline">
          <label class="ioe-none"><input type="checkbox" data-f="fillOn" ${ov.boxFill ? 'checked' : ''}> Show</label>
          <input type="color" data-f="boxFill" value="${ov.boxFill || '#000000'}" class="${ov.boxFill ? '' : 'ioe-swatchoff'}">
        </div>
      </div>
      <div class="ioe-row">
        <label>Background transparency \u2014 ${transparencyPct}%</label>
        <input type="range" data-f="transparency" min="0" max="100" step="1" value="${transparencyPct}">
      </div>`;
  }

  /**
   * How the box arrives and leaves. Video only — a still's text is flattened into the pixels, so
   * there is no time for anything to happen in, and offering motion would promise something the
   * published image cannot do.
   */
  function animRowsHtml(ov, isVideo) {
    if (!isVideo) return '';
    const cur = ov.anim || 'none';
    return `
      <div class="ioe-row">
        <div class="ioe-chips">${ANIMS.map((a) => `<button type="button" data-anim="${a.id}"
          class="ioe-chip${a.id === cur ? ' on' : ''}">${a.label}</button>`).join('')}</div>
      </div>`;
  }

  /**
   * Wire whichever of the above are present inside `root`.
   *
   * `onChange` is called after every edit — repaint whatever is showing the box. `onCommit` is
   * called when a change is finished (a committed colour, a chosen font) and is where a host saves.
   * Anything absent from `root` is simply skipped, so the same wiring serves a panel with the AI row
   * and one without.
   */
  function wireStyleControls(root, ov, opts) {
    opts = opts || {};
    const q = (sel) => root.querySelector(sel);
    const changed = () => { if (opts.onChange) opts.onChange(ov); };
    const committed = () => { if (opts.onCommit) opts.onCommit(ov); };
    const redraw = () => { if (opts.rerender) opts.rerender(); };

    const ta = q('[data-f="text"]');
    if (ta) ta.addEventListener('input', (e) => {
      ov.text = e.target.value;
      const imp = q('[data-ai="improve"]');
      if (imp) imp.disabled = !String(ov.text || '').trim();
      changed();
    });
    if (ta) ta.addEventListener('change', committed);

    root.querySelectorAll('[data-centre]').forEach((b) => {
      b.addEventListener('click', () => {
        ov[b.getAttribute('data-centre') === 'y' ? 'y' : 'x'] = 0.5;
        changed(); committed();
      });
    });

    const aiRow = q('[data-ai-row]');
    if (aiRow && typeof opts.suggestText === 'function') {
      const msg = q('[data-ai-msg]');
      const buttons = Array.prototype.slice.call(aiRow.querySelectorAll('[data-ai]'));
      aiRow.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-ai]');
        if (!btn || btn.disabled) return;
        const before = btn.textContent;
        buttons.forEach((b) => { b.disabled = true; });
        btn.textContent = 'Thinking\u2026';
        if (msg) { msg.textContent = ''; msg.classList.remove('err'); }
        try {
          const text = await opts.suggestText(btn.dataset.ai, ov.text || '');
          ov.text = text;
          // The textarea is the model the rest of the panel reads from, so write it there AND
          // repaint — not one or the other, or the box and the picture disagree.
          if (ta) ta.value = text;
          changed();
          committed();
        } catch (err) {
          if (msg) { msg.textContent = (err && err.message) || 'Could not write that wording.'; msg.classList.add('err'); }
        } finally {
          btn.textContent = before;
          buttons.forEach((b) => { b.disabled = false; });
          const imp = q('[data-ai="improve"]');
          if (imp) imp.disabled = !String(ov.text || '').trim();
        }
      });
    } else if (aiRow) {
      // A button that cannot work is worse than no button: the editor is reused by surfaces with no
      // assistant behind them.
      aiRow.remove();
    }

    const fam = q('[data-f="fontFamily"]');
    if (fam) fam.addEventListener('change', (e) => { ov.fontFamily = e.target.value; changed(); committed(); });

    const size = q('[data-f="fontSizePct"]');
    if (size) {
      size.addEventListener('input', (e) => {
        ov.fontSizePct = clamp(Number(e.target.value) / 100, 0.02, 0.25);
        const lbl = e.target.previousElementSibling;
        if (lbl) lbl.textContent = `Font size \u2014 ${Math.round(ov.fontSizePct * 100)}%`;
        changed();
      });
      size.addEventListener('change', committed);
    }

    const bw = q('[data-f="boxWidthPct"]');
    if (bw) {
      bw.addEventListener('input', (e) => {
        ov.boxWidthPct = clamp(Number(e.target.value) / 100, BOX_W_MIN, BOX_W_MAX);
        const lbl = e.target.previousElementSibling;
        if (lbl) lbl.textContent = `Box width \u2014 ${Math.round(ov.boxWidthPct * 100)}% of the picture`;
        changed();
      });
      bw.addEventListener('change', committed);
    }

    // Every picker applies its value on 'change' as well as 'input'. Safari on iPad can close its
    // colour popover having sent only 'change', and a handler that only COMMITTED there saved the
    // old colour: the font colour simply never moved.
    const col = q('[data-f="color"]');
    if (col) {
      const apply = (e) => {
        ov.color = e.target.value;
        if (e.target.nextElementSibling) e.target.nextElementSibling.textContent = ov.color;
        changed();
      };
      col.addEventListener('input', apply);
      col.addEventListener('change', (e) => { apply(e); committed(); });
    }

    const strokeOn = q('[data-f="strokeOn"]');
    if (strokeOn) strokeOn.addEventListener('change', (e) => {
      const sw = q('[data-f="boxStroke"]');
      ov.boxStroke = e.target.checked ? ((sw && sw.value) || '#ec4899') : null;
      changed(); committed(); redraw();
    });
    // Choosing a colour for an outline or background that is switched off switches it on. The
    // swatch used to ignore taps until "Show" was ticked, which read as a broken control.
    const switchOn = (box, swatch) => {
      const cb = q(`[data-f="${box}"]`);
      if (cb) cb.checked = true;
      if (swatch) swatch.classList.remove('ioe-swatchoff');
    };
    const stroke = q('[data-f="boxStroke"]');
    if (stroke) {
      const apply = (e) => { ov.boxStroke = e.target.value; switchOn('strokeOn', stroke); changed(); };
      stroke.addEventListener('input', apply);
      stroke.addEventListener('change', (e) => { apply(e); committed(); });
    }

    const fillOn = q('[data-f="fillOn"]');
    if (fillOn) fillOn.addEventListener('change', (e) => {
      const sw = q('[data-f="boxFill"]');
      ov.boxFill = e.target.checked ? ((sw && sw.value) || '#000000') : null;
      changed(); committed(); redraw();
    });
    const fill = q('[data-f="boxFill"]');
    const fillOnNow = () => {
      if (ov.boxFill) return;
      ov.boxFill = (fill && fill.value) || '#000000';
      switchOn('fillOn', fill);
    };
    if (fill) {
      const apply = (e) => { ov.boxFill = e.target.value; switchOn('fillOn', fill); changed(); };
      fill.addEventListener('input', apply);
      fill.addEventListener('change', (e) => { apply(e); committed(); });
    }

    // Always live. It was disabled until the background was ticked on, so on a box with no
    // background the slider could not be moved at all; moving it now turns the background on.
    const trans = q('[data-f="transparency"]');
    if (trans) {
      const apply = (e) => {
        fillOnNow();
        ov.boxOpacity = clamp(1 - Number(e.target.value) / 100, 0, 1);
        const lbl = e.target.previousElementSibling;
        if (lbl) lbl.textContent = `Background transparency \u2014 ${e.target.value}%`;
        changed();
      };
      trans.addEventListener('input', apply);
      trans.addEventListener('change', (e) => { apply(e); committed(); });
    }

    root.querySelectorAll('[data-emojis] button').forEach((b) => {
      b.addEventListener('click', () => {
        if (!ta) return;
        const at = ta.selectionStart || ta.value.length;
        const em = b.dataset.em;
        ta.value = ta.value.slice(0, at) + em + ta.value.slice(ta.selectionEnd || at);
        ov.text = ta.value;
        ta.focus();
        ta.selectionStart = ta.selectionEnd = at + em.length;
        changed(); committed();
      });
    });

    root.querySelectorAll('[data-anim]').forEach((b) => {
      b.addEventListener('click', () => {
        const next = b.getAttribute('data-anim');
        // 'none' is the default, and storing the default writes a field onto every overlay row for
        // no reason. undefined and 'none' read the same through readOverlayAnim.
        ov.anim = next === 'none' ? undefined : next;
        changed(); committed(); redraw();
      });
    });
  }

  /**
   * Mount the shared controls into any container — the post editor's clip list, in practice.
   *
   * Collapsible, because this is eight controls in a 22rem column beside a video and all of them at
   * once is a wall. Which sections are open is remembered across selections, so working through
   * four boxes does not mean opening "Look" four times.
   */
  function styleControls(container, opts) {
    opts = opts || {};
    const ov = opts.overlay;
    if (!container) return;
    ensureStyles();
    if (!ov) { container.innerHTML = ''; return; }
    container.classList.add('ioe-stack');
    const draw = () => {
      container.innerHTML = sharedSect('text', 'Wording', textRowHtml(ov, typeof opts.suggestText === 'function'))
        + sharedSect('look', 'Font, colour, outline and background', lookRowsHtml(ov))
        + sharedSect('anim', 'How it appears', animRowsHtml(ov, !!opts.video));
      wireStyleControls(container, ov, {
        onChange: opts.onChange, onCommit: opts.onCommit, suggestText: opts.suggestText, rerender: draw,
      });
      container.querySelectorAll('[data-sect-toggle]').forEach((b) => {
        b.addEventListener('click', () => {
          const key = b.getAttribute('data-sect-toggle');
          SHARED_OPEN[key] = SHARED_OPEN[key] === false;
          draw();
        });
      });
    };
    draw();
  }

  window.ImageOverlayEditor = { open, bake, render, styleControls, layout, snapToCentre, newOverlay };
})();
