// src/utils/client-public-page.ts
// The look of the pages a client opens from a private link: a project (client-project.ts) and a quote (client-quote.ts).
// No scripts, never cached, never listed by search engines.

export const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const day = (iso: string): string => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'Europe/London' });

export function html(statusCode: number, title: string, body: string) {
    return {
        statusCode,
        headers: {
            'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer',
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        },
        body: `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>*{box-sizing:border-box}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;margin:0;background:#f7f5f0;color:#1f1e1b;padding:1.5rem 1rem;line-height:1.5}
main{max-width:640px;margin:0 auto;overflow-wrap:anywhere}h1{font-size:1.625rem;line-height:1.25;margin:.25rem 0}h2{font-size:1.0625rem;margin:0 0 .25rem}h3{font-size:1rem;margin:0}p{margin:.25rem 0}
section{background:#fff;border-radius:1rem;padding:1.25rem;margin-top:1rem;box-shadow:0 2px 12px rgba(0,0,0,.05)}.soft{color:#5c574b;font-size:.925rem}.item{border-top:1px solid #ece8df;padding:.75rem 0}.item:last-child{padding-bottom:0}
a{color:inherit;font-weight:700;display:inline-block;padding:.35rem 0}.note{white-space:pre-line}.error{background:#fdecec;color:#8f1616;border-radius:.6rem;padding:.75rem 1rem;margin-top:1rem}
details{margin-top:.6rem}summary{cursor:pointer;font-weight:700;padding:.6rem 0;min-height:44px}label{display:block;font-weight:700;font-size:.925rem;margin-top:.6rem}
input,textarea{display:block;width:100%;margin-top:.25rem;padding:.7rem;border:1px solid #8a8577;border-radius:.6rem;font:inherit;font-weight:400;background:#fff;color:inherit}
.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:.95rem}th{text-align:left;font-size:.8rem;color:#5c574b}th,td{padding:.6rem .5rem .6rem 0;border-bottom:1px solid #ece8df;vertical-align:top}th.n,td.n{text-align:right;padding-right:0;padding-left:.5rem;white-space:nowrap}.total{display:flex;justify-content:space-between;gap:1rem;margin-top:.5rem}.total.big{font-size:1.25rem;font-weight:700}
button{margin-top:.9rem;padding:.8rem 1.25rem;min-height:44px;border:0;border-radius:.6rem;background:#1f1e1b;color:#fff;font:inherit;font-weight:700;cursor:pointer}
button:focus-visible,summary:focus-visible,input:focus-visible,textarea:focus-visible{outline:3px solid #6b8afd;outline-offset:2px}</style></head><body><main>${body}</main></body></html>`,
    };
}

export const message = (statusCode: number, heading: string, text: string) => html(statusCode, heading, `<section><h1>${esc(heading)}</h1><p>${esc(text)}</p></section>`);
export const missing = () => message(404, 'This link doesn’t work', 'Check that you have the whole link, or ask the business that sent it for a new one.');
