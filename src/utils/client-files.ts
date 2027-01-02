// src/utils/client-files.ts
// Files and links on the Clients page, for a client or one of their projects (db/z-client-files.sql). Rules are in
// src/config/client-files.ts. Kept in our own private storage and out of workspace_assets and content_assets, so no
// assistant reads them. The client opens only the ones the owner chose, through client-share.ts. The browser uploads straight to storage with a short-lived address made here, then says so.

import { randomUUID } from 'node:crypto';
import { S3Client, CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import { workFiles } from '../../db/schema';
import { cleanId, ClientWorkError } from '../config/client-work';
import { disposition, linkName, MAX_FILE_BYTES, readUpload, readUrl, renamed, type FileRow } from '../config/client-files';
import { GONE, resolveOwner } from './client-work';
import { storageMeter } from './library-retention';
import { buildTenantKey, keyBelongsToOrg } from './storage-keys';

type Db = any;
type Body = Record<string, unknown>;
const MAX_FILES = 5000;
const DAY = 86_400_000;

/** The storage calls, so tests can stand in for them. */
export interface Store {
    putUrl(key: string, mimeType: string, sizeBytes: number): Promise<string>;
    /** Its size, or null when nothing is there. */
    size(key: string): Promise<number | null>;
    getUrl(key: string, mimeType: string, as: string): Promise<string>;
    copy(from: string, to: string): Promise<void>;
    remove(key: string): Promise<void>;
}

/** Cloudflare R2, where every other upload goes. */
export function r2Store(): Store {
    const { R2_ENDPOINT: endpoint, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey, R2_BUCKET_NAME: Bucket } = process.env;
    if (!endpoint || !accessKeyId || !secretAccessKey || !Bucket) throw new ClientWorkError('Files can’t be stored here yet. You can still add links.', 503);
    // WHEN_REQUIRED: see storage-request-upload.ts.
    const s3 = new S3Client({ region: 'auto', endpoint, credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' });
    return {
        putUrl: (Key, ContentType, ContentLength) => getSignedUrl(s3, new PutObjectCommand({ Bucket, Key, ContentType, ContentLength }), { expiresIn: 900 }),
        size: async (Key) => {
            try { return (await s3.send(new HeadObjectCommand({ Bucket, Key }))).ContentLength ?? 0; }
            catch (err: any) { if (err?.name === 'NotFound' || err?.$metadata?.httpStatusCode === 404) return null; throw err; }
        },
        getUrl: (Key, ResponseContentType, as) => getSignedUrl(s3, new GetObjectCommand({ Bucket, Key, ResponseContentType, ResponseContentDisposition: as }), { expiresIn: 300 }),
        copy: async (from, Key) => { await s3.send(new CopyObjectCommand({ Bucket, Key, CopySource: `${Bucket}/${from.split('/').map(encodeURIComponent).join('/')}` })); },
        remove: async (Key) => { await s3.send(new DeleteObjectCommand({ Bucket, Key })); },
    };
}

export async function loadFiles(db: Db, orgId: number): Promise<FileRow[]> {
    return db.select({ id: workFiles.id, clientId: workFiles.clientId, projectId: workFiles.projectId, name: workFiles.name, url: workFiles.url, mimeType: workFiles.mimeType, sizeBytes: workFiles.sizeBytes, createdAt: workFiles.createdAt, clientSees: workFiles.clientSees })
        .from(workFiles).where(and(eq(workFiles.organisationId, orgId), eq(workFiles.status, 'ready'))).orderBy(desc(workFiles.id)).limit(MAX_FILES);
}

export async function ownerOf(db: Db, orgId: number, b: Body): Promise<{ clientId: number; projectId: number | null }> {
    const { clientId, projectId } = await resolveOwner(db, orgId, cleanId(b.clientId), cleanId(b.projectId));
    if (!clientId) throw new ClientWorkError('Choose a client for this file.');
    return { clientId, projectId };
}

export async function roomFor(db: Db, orgId: number, bytes: number): Promise<void> {
    const meter = await storageMeter(db, orgId);
    if (meter && meter.limitBytes !== null && meter.usedBytes + bytes > meter.limitBytes) {
        throw new ClientWorkError('Your workspace’s storage is full. Delete some files, or add a link to this one instead.', 413);
    }
}

/** Step 1 of an upload: where the browser should send the file. Not listed until fileUploaded has seen it. */
export async function startUpload(db: Db, orgId: number, userId: number, b: Body, store: Store = r2Store()): Promise<{ id: number; uploadUrl: string; mimeType: string }> {
    const f = readUpload(b);
    const owner = await ownerOf(db, orgId, b);
    await roomFor(db, orgId, f.sizeBytes);
    const r2Key = buildTenantKey(orgId, 'client_file', `file.${f.ext}`, randomUUID());
    const uploadUrl = await store.putUrl(r2Key, f.mimeType, f.sizeBytes);
    const [row] = await db.insert(workFiles).values({ organisationId: orgId, ...owner, addedBy: userId, name: f.name, r2Key, mimeType: f.mimeType, sizeBytes: f.sizeBytes }).returning({ id: workFiles.id });
    return { id: row.id, uploadUrl, mimeType: f.mimeType };
}

export async function own(db: Db, orgId: number, id: unknown, status: string): Promise<any> {
    const fileId = cleanId(id);
    const [f] = fileId ? await db.select().from(workFiles).where(and(eq(workFiles.id, fileId), eq(workFiles.organisationId, orgId), eq(workFiles.status, status))).limit(1) : [];
    if (!f) throw new ClientWorkError(GONE, 404);
    return f;
}

const count = (db: Db, orgId: number, bytes: number) => db.execute(sql`INSERT INTO storage_usage (organisation_id, used_bytes, updated_at) VALUES (${orgId}, GREATEST(0, ${bytes}::bigint), now())
    ON CONFLICT (organisation_id) DO UPDATE SET used_bytes = GREATEST(0, storage_usage.used_bytes + ${bytes}::bigint), updated_at = now()`);

/** Step 2: list it and count it, by the size storage has rather than the one the browser gave. */
export async function fileUploaded(db: Db, orgId: number, b: Body, store: Store = r2Store()): Promise<number> {
    const f = await own(db, orgId, b.id, 'pending');
    const size = await store.size(f.r2Key);
    if (size === null) throw new ClientWorkError('The upload didn’t finish. Please try again.', 409);
    try {
        if (size === 0) throw new ClientWorkError('That file is empty.');
        if (size > MAX_FILE_BYTES) throw new ClientWorkError('Files can be up to 25 MB. Add a link to a bigger one instead.');
        await roomFor(db, orgId, size);
    } catch (err) {
        await db.update(workFiles).set({ status: 'deleted', updatedAt: new Date() }).where(eq(workFiles.id, f.id));
        throw err;
    }
    await listFile(db, orgId, f.id, size);
    return f.id;
}

/** Put a stored file on the page and on the storage count. */
export async function listFile(db: Db, orgId: number, id: number, size: number): Promise<void> {
    await db.transaction(async (tx: Db) => {
        // Said twice, it is counted once.
        const [ready] = await tx.update(workFiles).set({ status: 'ready', sizeBytes: size, updatedAt: new Date() }).where(and(eq(workFiles.id, id), eq(workFiles.status, 'pending'))).returning({ id: workFiles.id });
        if (ready) await count(tx, orgId, size);
    });
}

/** Add a link, or change a link's or file's name, address, client or project. */
export async function saveFile(db: Db, orgId: number, b: Body, userId: number | null = null): Promise<number> {
    const owner = await ownerOf(db, orgId, b);
    if (!cleanId(b.id)) {
        const url = readUrl(b.url);
        const [row] = await db.insert(workFiles).values({ organisationId: orgId, ...owner, addedBy: userId, name: linkName(b.name, url), url, status: 'ready' }).returning({ id: workFiles.id });
        return row.id;
    }
    const f = await own(db, orgId, b.id, 'ready');
    const url = f.url === null ? null : readUrl(b.url);
    // In another project now: off the client's page until it is chosen there.
    const unshare = f.projectId !== owner.projectId ? { clientSees: false } : {};
    await db.update(workFiles).set({ ...owner, ...unshare, url, name: url ? linkName(b.name, url) : renamed(b.name, f.name), updatedAt: new Date() }).where(and(eq(workFiles.id, f.id), eq(workFiles.status, 'ready')));
    return f.id;
}

/** Take files off the page and off the storage count. The nightly clean-up removes what was stored. */
async function drop(tx: Db, orgId: number, which: any): Promise<number> {
    const gone = await tx.update(workFiles).set({ status: 'deleted', updatedAt: new Date() }).where(and(eq(workFiles.organisationId, orgId), eq(workFiles.status, 'ready'), which)).returning({ sizeBytes: workFiles.sizeBytes });
    const bytes = gone.reduce((n: number, f: any) => n + (f.sizeBytes ?? 0), 0);
    if (bytes) await count(tx, orgId, -bytes);
    return gone.length;
}
export async function deleteFile(db: Db, orgId: number, id: number): Promise<void> {
    if (!(await db.transaction((tx: Db) => drop(tx, orgId, eq(workFiles.id, id))))) throw new ClientWorkError(GONE, 404);
}
/** With the client, inside the same transaction. */
export const dropClientFiles = (tx: Db, orgId: number, clientId: number): Promise<number> => drop(tx, orgId, eq(workFiles.clientId, clientId));

/** A five-minute address for one stored file. */
export async function openFile(db: Db, orgId: number, id: unknown, store: Store = r2Store()): Promise<string> {
    const f = await own(db, orgId, id, 'ready');
    if (!keyBelongsToOrg(f.r2Key, orgId)) throw new ClientWorkError(GONE, 404);
    return store.getUrl(f.r2Key, f.mimeType, disposition(f.name, f.mimeType));
}

/** Nightly (storage-lifecycle-cleanup.ts): remove deleted files and uploads never finished. What fails is tried again the next night. */
export async function purgeFiles(db: Db, remove: (key: string) => Promise<boolean>, now = new Date()): Promise<number> {
    const rows = await db.select({ id: workFiles.id, r2Key: workFiles.r2Key }).from(workFiles)
        .where(or(eq(workFiles.status, 'deleted'), and(eq(workFiles.status, 'pending'), lt(workFiles.createdAt, new Date(now.getTime() - DAY))))).orderBy(workFiles.updatedAt).limit(500);
    let n = 0;
    for (const f of rows) {
        if (f.r2Key && !(await remove(f.r2Key))) {
            // To the back of the queue, so files that won't go can't hold up the rest.
            await db.update(workFiles).set({ updatedAt: now }).where(eq(workFiles.id, f.id));
            continue;
        }
        await db.delete(workFiles).where(eq(workFiles.id, f.id)); n++;
    }
    return n;
}
