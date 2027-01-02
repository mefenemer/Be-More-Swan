// src/utils/client-content.ts
// Copying between a client's files (client-files.ts) and My Content. Always a copy, so deleting one never breaks the
// other, and only when somebody presses the button: assistants draft from My Content, and never see a client's files.
// My Content is each person's own, so only the person's own items can be copied from it, and a copy into it is theirs.

import { randomUUID } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { contentAssets, workFiles } from '../../db/schema';
import { cleanId, ClientWorkError } from '../config/client-work';
import { copiedName, COPY_TYPES, linkName, readUrl, toMyContent } from '../config/client-files';
import { listFile, own, ownerOf, r2Store, roomFor, type Store } from './client-files';
import { runSafetyCheck } from './content-safety';
import { buildTenantKey } from './storage-keys';

type Db = any;
type Body = Record<string, unknown>;

/** Stored for this workspace, rather than shared music or another workspace's. Older uploads carry only the person. */
const isOurs = (key: string, orgId: number, userId: number): boolean =>
    [`content/org-${orgId}/`, `${orgId}/`, `content/org-unknown/user-${userId}/`].some((p) => key.startsWith(p)) && !key.includes('..');

/** Add a copy of something in My Content to a client or project. A My Content link is added as a link. */
export async function addFromContent(db: Db, orgId: number, userId: number, b: Body, store: Store = r2Store()): Promise<number> {
    const assetId = cleanId(b.assetId);
    const [a] = assetId ? await db.select().from(contentAssets)
        .where(and(eq(contentAssets.id, assetId), eq(contentAssets.userId, userId), eq(contentAssets.organisationId, orgId), isNull(contentAssets.purgedAt))).limit(1) : [];
    if (!a || a.status === 'rejected') throw new ClientWorkError('That is no longer in My Content.', 404);
    const owner = await ownerOf(db, orgId, b);
    if (!a.storageKey) {
        const url = readUrl(a.externalUrl ?? a.storageUrl);
        const [row] = await db.insert(workFiles).values({ organisationId: orgId, ...owner, addedBy: userId, name: linkName(a.name, url), url, status: 'ready' }).returning({ id: workFiles.id });
        return row.id;
    }
    const mimeType = String(a.mimeType ?? '').split(';')[0].trim().toLowerCase();
    if (!Object.hasOwn(COPY_TYPES, mimeType) || !isOurs(a.storageKey, orgId, userId)) throw new ClientWorkError('That item can’t be copied. Download it from My Content, then add it here.');
    const size = await store.size(a.storageKey);
    if (!size) throw new ClientWorkError('That item’s file is missing from My Content.', 404);
    await roomFor(db, orgId, size);
    const ext = COPY_TYPES[mimeType];
    const r2Key = buildTenantKey(orgId, 'client_file', `file.${ext}`, randomUUID());
    // The row first: if the copy doesn't finish, the nightly clean-up finds it and removes whatever was stored.
    const [row] = await db.insert(workFiles).values({ organisationId: orgId, ...owner, addedBy: userId, name: copiedName(a.name, ext), r2Key, mimeType, sizeBytes: size }).returning({ id: workFiles.id });
    await store.copy(a.storageKey, r2Key);
    await listFile(db, orgId, row.id, size);
    return row.id;
}

/** Put a copy of a client's picture or video in the person's own My Content, where assistants can use it. */
export async function copyToContent(db: Db, orgId: number, userId: number, b: Body, store: Store = r2Store(), check: typeof runSafetyCheck = runSafetyCheck): Promise<number> {
    const f = await own(db, orgId, b.id, 'ready');
    if (!f.r2Key || !toMyContent(f.mimeType)) throw new ClientWorkError('Only pictures and videos can be copied to My Content.');
    const assetType = f.mimeType.startsWith('video/') ? 'video' : 'image';
    const { safe, reason } = await check({ name: f.name, assetType, mimeType: f.mimeType });
    if (!safe) throw new ClientWorkError(reason || 'This can’t go in My Content.');
    const size = await store.size(f.r2Key);
    if (!size) throw new ClientWorkError('That file could not be found.', 404);
    await roomFor(db, orgId, size);
    const storageKey = `content/org-${orgId}/user-${userId}/${randomUUID()}.${COPY_TYPES[f.mimeType]}`;
    await store.copy(f.r2Key, storageKey);
    try {
        const [asset] = await db.insert(contentAssets).values({ userId, organisationId: orgId, name: f.name, assetType, mimeType: f.mimeType, fileSize: size, storageKey, status: 'pending' }).returning({ id: contentAssets.id });
        return asset.id;
    } catch (err) {
        await store.remove(storageKey).catch(() => {});
        throw err;
    }
}
