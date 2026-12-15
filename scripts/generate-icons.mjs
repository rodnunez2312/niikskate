/**
 * Builds the site and app icons from branding/niikskate-graffiti-logo.png:
 * the logo centered on solid black, at every size the browser, iOS and the PWA manifest use.
 *
 *   node scripts/generate-icons.mjs
 *
 * After changing the icons, bump the ?v= numbers on the icon links in nuxt.config.ts and in
 * public/manifest.json so browsers and phones fetch the new files.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const SOURCE = join(root, 'branding/niikskate-graffiti-logo.png')
const BLACK = { r: 0, g: 0, b: 0, alpha: 1 }

/** Logo `width` (share of the square) centered on black. */
async function icon(size, width) {
  const logo = await sharp(SOURCE).trim().resize({ width: Math.round(size * width), fit: 'inside' }).toBuffer()
  return sharp({ create: { width: size, height: size, channels: 4, background: BLACK } })
    .composite([{ input: logo, gravity: 'center' }])
    .flatten({ background: BLACK })
    .png({ compressionLevel: 9 })
    .toBuffer()
}

/** .ico holding PNG images (supported by every current browser). */
function ico(images) {
  const header = Buffer.alloc(6 + images.length * 16)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = header.length
  images.forEach(({ size, data }, i) => {
    const entry = 6 + i * 16
    header.writeUInt8(size >= 256 ? 0 : size, entry)
    header.writeUInt8(size >= 256 ? 0 : size, entry + 1)
    header.writeUInt16LE(1, entry + 4)
    header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(data.length, entry + 8)
    header.writeUInt32LE(offset, entry + 12)
    offset += data.length
  })
  return Buffer.concat([header, ...images.map(image => image.data)])
}

// Tiny favicons need every pixel: the logo nearly edge to edge.
const outputs = [
  ['public/favicon-32.png', 32, 0.98],
  ['public/apple-touch-icon.png', 180, 0.86],
  ['public/icons/icon-192.png', 192, 0.86],
  ['public/icons/icon-512.png', 512, 0.86],
  // Maskable: Android may crop to a circle; keep the logo inside the central safe zone.
  ['public/icons/icon-maskable-512.png', 512, 0.72],
]

for (const [file, size, width] of outputs) {
  await mkdir(dirname(join(root, file)), { recursive: true })
  await writeFile(join(root, file), await icon(size, width))
  console.log('wrote', file)
}

const favicons = await Promise.all([16, 32, 48].map(async size => ({ size, data: await icon(size, 0.98) })))
await writeFile(join(root, 'public/favicon.ico'), ico(favicons))
console.log('wrote public/favicon.ico')
