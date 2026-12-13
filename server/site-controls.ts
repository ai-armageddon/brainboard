// Optional local operator integration. Only the separate dashboard creates operations/.
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { z } from 'zod';
import { PUBLIC_URL } from './config.ts';
import { DATA_DIR } from './store.ts';

const directory = path.join(DATA_DIR, 'operations');
const schema = z.strictObject({
  version: z.literal(1),
  signups: z.boolean(),
  invites: z.boolean(),
  publishing: z.boolean(),
  updatedAt: z.iso.datetime({ offset: true }).nullable(),
});
const paused = {
  signups: 'New account registration is paused. You can still sign in.',
  invites: 'New board invitations are paused. Existing links still work.',
  publishing: 'Publishing new public board links is paused. Existing links still work.',
};

export class SiteControlError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** Apply changes on the next request. An absent file preserves default behavior. */
export async function requireSiteAction(action: keyof typeof paused) {
  let controls;
  try {
    controls = schema.parse(JSON.parse(await fs.readFile(path.join(directory, 'controls.json'), 'utf8')));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new SiteControlError(503, 'This action is temporarily unavailable. Please try again later.');
  }
  if (!controls[action]) throw new SiteControlError(403, paused[action]);
}

interface Totals { connections: number; boards: number; voice: number }

/** Only aggregate counts cross the filesystem boundary. No room IDs or personal details. */
export function startSiteMonitor(server: Server, count: () => Promise<Totals>) {
  let writing = false;
  async function sample() {
    if (writing) return;
    writing = true;
    const tmp = path.join(directory, `.live-${randomUUID()}.tmp`);
    try {
      if (!(await fs.stat(directory)).isDirectory()) return;
      const { connections, boards, voice } = await count();
      const data = { asOf: new Date().toISOString(), site: PUBLIC_URL || 'Local Brainboard', connections, boards, voice };
      await fs.writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, path.join(directory, 'live.json'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        await fs.rm(tmp, { force: true }).catch(() => {});
        console.warn('[brainboard] Could not update the local activity snapshot.');
      }
    } finally {
      writing = false;
    }
  }
  void sample();
  const timer = setInterval(sample, 5000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
}
