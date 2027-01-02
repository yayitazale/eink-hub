import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Write a file that others may be reading, or that stays once it exists (cached renders, originals):
 * under another name first, then renamed, so nobody finds it half-written, not even after a crash.
 */
export async function writeWhole(file: string, buf: Buffer) {
  // The name must not start like the file's: the cache is listed by render hash (see ownImageIds).
  const tmp = path.join(path.dirname(file), `.tmp-${crypto.randomUUID()}`);
  try {
    await fs.writeFile(tmp, buf);
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
