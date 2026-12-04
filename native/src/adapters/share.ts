import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform, Share } from 'react-native';
import type { ShareAdapter } from '../bridge/host';
import { safeFilename } from './share-filename';

// Shared files are written to their own cache subdirectory, so clearing the
// previous export never touches anything else the system keeps in the cache.
function exportDirectory(): Directory {
  const directory = new Directory(Paths.cache, 'bikemap-exports');
  directory.create({ idempotent: true, intermediates: true });
  return directory;
}

export const expoShare: ShareAdapter = {
  async shareFile({ filename, mimeType, content }) {
    if (!(await Sharing.isAvailableAsync())) {
      throw new Error('Sharing is not available on this device');
    }
    const file = new File(exportDirectory(), safeFilename(filename));
    file.create({ overwrite: true });
    await file.write(content);
    // Resolves when the sheet closes. Neither platform says whether the
    // rider picked a target or dismissed it, so a dismissal is not an error.
    // iOS works the type out from the file extension; `mimeType` is what
    // Android's share intent filters targets by.
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: filename });
  },

  async shareLink(url) {
    // iOS shares a URL as a link (with a preview); Android's share intent
    // only carries text.
    await Share.share(Platform.OS === 'ios' ? { url } : { message: url });
  },
};
