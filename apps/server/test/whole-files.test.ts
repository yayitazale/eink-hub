import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'b8hub-'));
process.env.DATA_DIR = dataDir;
process.env.AUTH_DISABLED = 'true';

const { ensureDirs, config } = await import('../src/config.js');
const { openDb, schema } = await import('../src/db/index.js');
const { buildApp } = await import('../src/app.js');
const { saveLocalUpload } = await import('../src/lib/images.js');
const { writeWhole } = await import('../src/lib/files.js');

ensureDirs();
const db = openDb(config.dbPath);
const { app } = await buildApp(db, { logger: false });

afterAll(async () => {
  await app.close();
});

describe('files several requests share (#109)', () => {
  it('every Canvas gets the whole picture when several ask for the same new one at once', async () => {
    const tokens = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const t of tokens) {
      db.insert(schema.frames).values({ name: t, host: `127.0.0.1:${t}`, upstreamToken: t, mode: 'pull', createdAt: 0, welcomeShown: true }).run();
    }
    let cut = 0;
    for (let round = 0; round < 8; round++) {
      // Noise, so the file is large enough to be caught half-written.
      const photo = await sharp(crypto.randomBytes(1200 * 1600 * 3), { raw: { width: 1200, height: 1600, channels: 3 } }).jpeg().toBuffer();
      const { id } = await saveLocalUpload(db, photo, `${round}.jpg`);
      db.update(schema.frames).set({ pendingImageId: id }).run();
      await Promise.all(
        tokens.map(async (t) => {
          const { data } = (await app.inject({ url: `/eink_pull?pull_id=${t}${round}`, headers: { 'x-access-token': t } })).json();
          const jpeg = (await app.inject({ url: new URL(data.image_url).pathname })).rawPayload;
          if (!jpeg.subarray(-2).equals(Buffer.from([0xff, 0xd9]))) cut++;
        }),
      );
    }
    expect(cut).toBe(0);
    expect(fs.readdirSync(config.cacheDir).filter((f) => f.includes('tmp'))).toEqual([]);
  }, 60_000);

  it('a file written again is never seen empty or cut off', async () => {
    const file = path.join(dataDir, 'shared.bin');
    const buf = crypto.randomBytes(8 * 1024 * 1024);
    await writeWhole(file, buf);
    let writing = true;
    const writes = (async () => {
      for (let i = 0; i < 10; i++) await writeWhole(file, buf);
      writing = false;
    })();
    const sizes = new Set<number>();
    while (writing) sizes.add((await fs.promises.readFile(file)).length);
    await writes;
    expect([...sizes]).toEqual([buf.length]);
  });

  it('a write that fails leaves the file as it was and nothing behind', async () => {
    const dir = fs.mkdtempSync(path.join(dataDir, 'fail-'));
    // A folder in its place: the rename fails.
    fs.mkdirSync(path.join(dir, 'taken'));
    await expect(writeWhole(path.join(dir, 'taken'), Buffer.from('x'))).rejects.toThrow();
    expect(fs.readdirSync(dir)).toEqual(['taken']);
  });
});
