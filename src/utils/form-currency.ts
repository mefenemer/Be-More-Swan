// src/utils/form-currency.ts — amounts in a form question that follow the country someone picks
// (owner, 2026-12-31: "Budget amounts always show £, even for US visitors"). tests/form-currency.test.ts.
//
// A question names the country question it follows (FormField.currencyFrom). The owner types amounts once,
// with one symbol ("£100 to £250"); someone who answers "United States" sees "$100 to $250". Only the
// SYMBOL changes, never the number: this is what to call the money, not a conversion.
//
// The map lives on the server; a form carries only its own answers' symbols (publicDefinition `money`), so
// subscribe.js and the hosted site draw the same thing. The answer is saved with the symbol they saw.

const BY_SYMBOL: Record<string, string> = {
    '£': 'uk|united kingdom|great britain|britain|gb|england|scotland|wales|northern ireland',
    '$': 'us|usa|u.s.|u.s.a.|united states|united states of america|america|the united states',
    '€': 'ireland|republic of ireland|france|germany|spain|italy|portugal|netherlands|the netherlands|belgium|austria|finland|greece|luxembourg|malta|cyprus|slovenia|slovakia|estonia|latvia|lithuania|croatia|europe|eurozone',
    'A$': 'australia', 'C$': 'canada', 'NZ$': 'new zealand',
};
const SYMBOLS = new Map(Object.entries(BY_SYMBOL).flatMap(([sym, names]) => names.split('|').map((n) => [n, sym] as const)));

/** The symbol for a country answer, or null when we don't know it ("Another country"): amounts stay as typed. */
export function currencySymbolFor(country: string): string | null {
    return SYMBOLS.get(String(country).trim().toLowerCase()) ?? null;
}
/** Every currency symbol in `text`, replaced with `symbol`. */
export function swapSymbols(text: string, symbol: string | null): string {
    return symbol ? text.replace(/(?:NZ|A|C)\$|[£$€]/g, () => symbol) : text;
}

export interface FieldMoney { from: string; by: Record<string, string>; }
interface MoneyField { id: string; label: string; placeholder: string; help: string; options: { value: string; label: string }[]; money?: FieldMoney; }

/** What a public form says about a question that follows a country: the question, and each answer's symbol. */
export function moneyOf(from: { id: string; options: { value: string; label: string }[] }): FieldMoney {
    return { from: from.id, by: Object.fromEntries(from.options.flatMap((o) => { const s = currencySymbolFor(o.label); return s ? [[o.value, s]] : []; })) };
}

/**
 * The other ways this question may have to be drawn, one per symbol that changes its words, with the country
 * answers each is for. Drawn side by side on a hosted site, which has no script (site-render.ts).
 */
export function moneyVariants<T extends MoneyField>(f: T): Array<{ name: string; values: string[]; field: T }> {
    const out = new Map<string, string[]>();
    for (const [value, sym] of Object.entries(f.money?.by ?? {})) {
        const words = [f.label, f.help, f.placeholder, ...f.options.map((o) => o.label)];
        if (words.some((w) => swapSymbols(w, sym) !== w)) out.set(sym, [...(out.get(sym) ?? []), value]);
    }
    return [...out].map(([sym, values], i) => ({
        name: `a_${f.id}-${i + 1}`, values,
        field: { ...f, label: swapSymbols(f.label, sym), help: swapSymbols(f.help, sym), placeholder: swapSymbols(f.placeholder, sym), options: f.options.map((o) => ({ ...o, label: swapSymbols(o.label, sym) })) },
    }));
}
