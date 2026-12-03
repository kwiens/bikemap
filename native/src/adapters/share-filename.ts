// The page names the file it wants shared. That name becomes a path in the
// cache directory, so it is reduced to a bare file name first.

const FALLBACK_FILENAME = 'export';
/** Well under every filesystem's 255-byte component limit, even when each
 *  character is a multi-byte one. */
const MAX_FILENAME_CHARS = 80;

export function safeFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? '';
  const cleaned = base
    // Control characters and the ones Android's share targets or a FAT
    // volume reject.
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return FALLBACK_FILENAME;
  if (cleaned.length <= MAX_FILENAME_CHARS) return cleaned;
  const dot = cleaned.lastIndexOf('.');
  const extension = dot > 0 ? cleaned.slice(dot).slice(0, 12) : '';
  return cleaned.slice(0, MAX_FILENAME_CHARS - extension.length) + extension;
}
