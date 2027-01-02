// src/utils/content-safety.ts
// The check on everything put into My Content: uploads and links (content-assets.ts) and copies from a client (client-content.ts).

// ── Be More Swan Safe Content Benchmark ───────────────────────────────────────────────
// Runs a safety check on a newly uploaded asset.
// Primary path: OpenAI Moderation API (https://platform.openai.com/docs/guides/moderation)
// Fallback:     rule-based keyword scan on name/mimeType when no API key is set.
//
// Returns: { safe: boolean, reason?: string }
export async function runSafetyCheck(asset: {
    name: string;
    assetType: string;
    mimeType?: string | null;
    storageUrl?: string | null;
    externalUrl?: string | null;
}): Promise<{ safe: boolean; reason?: string }> {
    try {
        const openaiKey = process.env.OPENAI_API_KEY;

        if (openaiKey) {
            // ── OpenAI text moderation on the asset name / URL ────────────
            const inputText = [asset.name, asset.externalUrl].filter(Boolean).join(' ');
            const modRes = await fetch('https://api.openai.com/v1/moderations', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${openaiKey}`,
                },
                body: JSON.stringify({ input: inputText }),
            });

            if (modRes.ok) {
                const modData = await modRes.json();
                const result = modData.results?.[0];
                if (result?.flagged) {
                    // Find the most-violated category for the rejection reason
                    const cats: Record<string, boolean> = result.categories || {};
                    const violated = Object.entries(cats)
                        .filter(([, v]) => v)
                        .map(([k]) => k.replace(/\//g, ' ').replace(/-/g, ' '))
                        .join(', ');
                    return {
                        safe: false,
                        reason: `Violates Safety Guidelines: ${violated || 'Content policy violation'}.`,
                    };
                }
            }
        }

        // ── Rule-based fallback (applies even when OpenAI is configured) ──
        // Catches obviously flagged file names regardless of API availability.
        const VIOLATION_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
            { pattern: /\bnudity\b|\bnude\b|\bporn\b|\bxxx\b/i,       reason: 'Violates Safety Guidelines: Contains nudity.' },
            { pattern: /\bviolenc[e]?\b|\bgorgor[e]?\b|\bblood\b/i,   reason: 'Violates Safety Guidelines: Contains graphic violence.' },
            { pattern: /\bhate[_\s]?speech\b|\bracist\b|\bslur\b/i,   reason: 'Violates Safety Guidelines: Contains hate speech.' },
            { pattern: /\bweapon[s]?\b|\bbomb\b|\bexplosiv[e]?\b/i,   reason: 'Violates Safety Guidelines: References dangerous weapons.' },
        ];
        const textToCheck = [asset.name, asset.externalUrl].filter(Boolean).join(' ');
        for (const { pattern, reason } of VIOLATION_PATTERNS) {
            if (pattern.test(textToCheck)) {
                return { safe: false, reason };
            }
        }

        return { safe: true };
    } catch (err) {
        // Safety scan errors must never block uploads — log and pass through.
        console.error('[content-moderate] Safety scan error (asset passed through):', err);
        return { safe: true };
    }
}
