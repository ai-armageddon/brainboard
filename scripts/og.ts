// Regenerate the homepage link preview with the same renderer used for board invites.
import { writeFile } from 'node:fs/promises';
import { previewImage } from '../server/preview-image.ts';

await writeFile(new URL('../public/og.png', import.meta.url), await previewImage());
console.log('Wrote public/og.png (1200 × 630)');
