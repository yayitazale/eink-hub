import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b8hub-'));
process.env.DATA_DIR = dataDir;
process.env.AUTH_DISABLED = 'true';

const { ensureDirs, config } = await import('../src/config.js');
const { openDb, schema } = await import('../src/db/index.js');
const { buildApp } = await import('../src/app.js');
const { saveLocalUpload } = await import('../src/lib/images.js');

ensureDirs();
const db = openDb(config.dbPath);
const { app } = await buildApp(db, { logger: false });

afterAll(async () => {
  await app.close();
});

const SECOND = 1000;
/** The change is at 06:30 and the Canvas wakes a little early for it, as real ones do. */
const WAKE = new Date(2026, 0, 10, 6, 27).getTime();
const TOMORROW = new Date(2026, 0, 11, 6, 30).getTime();

describe('a picture the Canvas never confirmed', () => {
  const headers = { 'x-access-token': 'retry-token' };
  const imageIds: number[] = [];
  let collectionId: number;
  let frameId: number;

  beforeAll(async () => {
    for (const background of ['#e07a5f', '#3d405b', '#81b29a']) {
      const photo = await sharp({ create: { width: 1200, height: 1600, channels: 3, background } }).jpeg().toBuffer();
      imageIds.push((await saveLocalUpload(db, photo, `${background.slice(1)}.jpg`)).id);
    }
    collectionId = (await app.inject({ method: 'POST', url: '/api/collections', payload: { name: 'Daily', type: 'manual', imageIds } })).json().id;
  });

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: WAKE });
    frameId = db
      .insert(schema.frames)
      .values({ name: 'Retry', host: '127.0.0.1:1', upstreamToken: 'retry-token', mode: 'pull', createdAt: WAKE, welcomeShown: true })
      .returning()
      .get().id;
    const schedule = { kind: 'days', days: 1, at: '06:30' };
    await app.inject({ method: 'PUT', url: `/api/frames/${frameId}/assignment`, payload: { collectionId, schedule } });
    db.update(schema.assignments).set({ nextChange: WAKE + 180 * SECOND }).where(eq(schema.assignments.frameId, frameId)).run();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.inject({ method: 'DELETE', url: `/api/frames/${frameId}` });
  });

  /** What the Canvas gets `after` seconds later: the picture's URL, or nothing. */
  const pull = async (id: string, after = 0) => {
    vi.setSystemTime(Date.now() + after * SECOND);
    const { data } = (await app.inject({ url: `/eink_pull${id && `?pull_id=${id}`}`, headers })).json();
    expect(Date.parse(data.next_cron_time)).toBe(TOMORROW);
    return data.image_url as string | undefined;
  };
  const signal = (id: string, success: 0 | 1) => app.inject({ url: `/eink_signal?pull_id=${id}&success=${success}`, headers });
  const setFrame = (values: Partial<typeof schema.frames.$inferInsert>) => db.update(schema.frames).set(values).where(eq(schema.frames.id, frameId)).run();

  it('is handed again until the Canvas confirms it, as one picture in the history', async () => {
    const url = await pull('a');
    expect(url).toBeDefined();
    expect(await pull('b', 48)).toBe(url);
    expect(await pull('c', 48)).toBe(url);
    await signal('c', 1);
    expect(await pull('d', 48)).toBeUndefined();
    const history = db.select().from(schema.history).where(eq(schema.history.frameId, frameId)).all();
    expect(history).toMatchObject([{ pullId: 'c', success: true }]);
    expect(db.select().from(schema.frames).where(eq(schema.frames.id, frameId)).get()!.currentImageId).toBe(history[0].imageId);
  });

  it('is handed again when the Canvas downloaded it and says it could not show it', async () => {
    const url = await pull('a');
    await app.inject({ url: new URL(url!).pathname });
    await signal('a', 0);
    expect(await pull('b', 5)).toBe(url);
  });

  it('is handed again for 10 minutes, however often the Canvas asked', async () => {
    const url = await pull('a');
    // A 10-inch one waits 5 minutes before it asks again.
    expect(await pull('b', 390)).toBe(url);
    expect(await pull('c', 209)).toBe(url);
    expect(await pull('d', 2)).toBeUndefined();
  });

  it('is handed again as it was sent when it was sent by hand', async () => {
    db.update(schema.assignments).set({ nextChange: TOMORROW }).where(eq(schema.assignments.frameId, frameId)).run();
    setFrame({ pendingImageId: imageIds[0], pendingOpts: { fit: 'contain', bg: 'black' } });
    const url = await pull('a');
    expect(url).toBeDefined();
    expect(await pull('b', 48)).toBe(url);
  });

  it.each([
    ['a photo sent by hand', 'display'],
    ['the welcome picture', 'actions/clear'],
    ['a gallery photo', 'play'],
  ])('does not replace %s since, even one it showed before', async (_, action) => {
    // An awake Canvas, which takes whatever is sent to it.
    const canvas = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ status: 100, code: 200 }));
    const payload = action === 'play' ? { gallery: 'default', image: 'a_P.jpg' } : { imageId: imageIds[0] };
    const send = async () => {
      const res = await app.inject({ method: 'POST', url: `/api/frames/${frameId}/${action}`, payload });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain('queued');
    };
    try {
      await send();
      expect(await pull('a')).toBeDefined();
      await send();
    } finally {
      canvas.mockRestore();
    }
    expect(await pull('b', 48)).toBeUndefined();
  });

  it('does not replace the welcome picture a sleeping Canvas fetched after Clear', async () => {
    const url = await pull('a');
    await app.inject({ method: 'POST', url: `/api/frames/${frameId}/actions/clear` });
    const welcome = await pull('b', 48);
    expect(welcome).toBeDefined();
    expect(welcome).not.toBe(url);
    expect(await pull('c', 48)).toBeUndefined();
  });

  it.each([
    ['turned', { orientation: 'landscape' }],
    ['given another resolution', { width: 480, height: 800 }],
  ])('is not handed again to a Canvas that was %s since, which it no longer fits', async (_, payload) => {
    // Yesterday's picture is on it: with none, it would get the welcome picture drawn again.
    setFrame({ currentImageId: imageIds[0] });
    expect(await pull('a')).toBeDefined();
    const res = await app.inject({ method: 'PATCH', url: `/api/frames/${frameId}`, payload });
    expect(res.statusCode).toBe(200);
    expect(await pull('b', 48)).toBeUndefined();
  });

  it('is handed again after a change of settings that leaves the picture as it was', async () => {
    const url = await pull('a');
    await app.inject({ method: 'PATCH', url: `/api/frames/${frameId}`, payload: { name: 'Renamed', orientation: 'portrait' } });
    expect(await pull('b', 48)).toBe(url);
  });

  it('is not handed again once it was deleted from the library', async () => {
    const photo = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: '#f2cc8f' } }).jpeg().toBuffer();
    const { id } = await saveLocalUpload(db, photo, 'deleted.jpg');
    setFrame({ pendingImageId: id });
    db.update(schema.assignments).set({ nextChange: TOMORROW }).where(eq(schema.assignments.frameId, frameId)).run();
    expect(await pull('a')).toBeDefined();
    expect((await app.inject({ method: 'DELETE', url: `/api/images/${id}` })).statusCode).toBe(200);
    expect(await pull('b', 48)).toBeUndefined();
  });

  it('is not handed again to a Canvas that sends no pull_id, which it could not confirm', async () => {
    expect(await pull('a')).toBeDefined();
    expect(await pull('', 48)).toBeUndefined();
  });
});
