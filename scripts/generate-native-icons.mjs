// Renders the Expo app's icons (native/assets/) from the logo SVGs in
// public/. Run manually when the logo changes:
//
//   node scripts/generate-native-icons.mjs

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const projectRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = join(projectRoot, 'public');
const assetsDir = join(projectRoot, 'native', 'assets');

// The logo's own colours: a lime mark on a dark teal tile.
const TILE_COLOR = '#1a434e';
const MARK_COLOR = '#c3f44d';

const ICON_SIZE_PX = 1024;
/** Android masks an adaptive icon to its launcher's shape; only the middle
 *  two thirds are guaranteed visible, so the mark is drawn inside that. */
const ADAPTIVE_MARK_SCALE = 0.62;

const tileLogo = readFileSync(
  join(publicDir, 'Bike-Chatt_Logo-primary-blue-green.svg'),
);
const markLogo = readFileSync(join(publicDir, 'Bike-Chatt_Logo-white.svg'));

/** The bare mark, centred on a transparent square, in `color`. */
async function mark(color, scale) {
  const svg = markLogo.toString('utf8').replaceAll('#fff', color);
  const markSizePx = Math.round(ICON_SIZE_PX * scale);
  const rendered = await sharp(Buffer.from(svg))
    .resize(markSizePx, markSizePx, { fit: 'contain' })
    .png()
    .toBuffer();
  const marginPx = Math.round((ICON_SIZE_PX - markSizePx) / 2);
  return sharp({
    create: {
      width: ICON_SIZE_PX,
      height: ICON_SIZE_PX,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  }).composite([{ input: rendered, left: marginPx, top: marginPx }]);
}

// iOS and the stores: a full-bleed square with no transparency (the App
// Store rejects an alpha channel), so the tile's rounded corners are filled
// with the tile colour and the OS applies its own mask.
await sharp(tileLogo)
  .resize(ICON_SIZE_PX, ICON_SIZE_PX)
  .flatten({ background: TILE_COLOR })
  .png()
  .toFile(join(assetsDir, 'icon.png'));

// Splash: the tile as drawn, rounded corners and all, over the theme colour
// that app.config.ts sets behind it.
await sharp(tileLogo)
  .resize(ICON_SIZE_PX, ICON_SIZE_PX)
  .png()
  .toFile(join(assetsDir, 'splash-icon.png'));

// Android adaptive icon: the mark over a solid colour set in app.config.ts,
// plus a single-colour version for themed icons.
await (await mark(MARK_COLOR, ADAPTIVE_MARK_SCALE))
  .png()
  .toFile(join(assetsDir, 'android-icon-foreground.png'));
await (await mark('#ffffff', ADAPTIVE_MARK_SCALE))
  .png()
  .toFile(join(assetsDir, 'android-icon-monochrome.png'));

console.log(`Wrote the app icons to ${assetsDir}`);
