// src/utils/blog-settings-access.ts — who may change a setting for the WHOLE blog (owner, 2026-12-03).
//
// Blog-wide settings change every article at once: the default feature image (FR#83, which also
// rebuilds every live article without its own picture) and renaming / removing a keyword on every
// article. Owners and admins only — an invited member can be limited to some assistants
// (member-assistant-access), and a teammate given only Social shouldn't restyle the whole blog.
// One article's own picture and keywords stay open to anyone who can edit that article.
//
// Shared by the endpoints (blog-default-picture.ts, blog-keywords.ts), the chat cards
// (chat-blog-default-picture.ts, chat-blog-keywords.ts) and the page, which gets the answer back from
// the GETs as canManageBlogSettings and hides the controls. Same shape as workspace-rules.ts.
//
// Pure. No database access.

export const BLOG_SETTINGS_ROLES: readonly string[] = ['owner', 'admin'];

/** May this workspace role change a setting that applies to every article? */
export function canManageBlogSettings(role: string | null | undefined): boolean {
    return typeof role === 'string' && BLOG_SETTINGS_ROLES.includes(role);
}

export const BLOG_SETTINGS_FORBIDDEN =
    'Only the workspace owner or an admin can change a setting for the whole blog. Ask one of them — you can still change this on one article in Blog Studio.';
