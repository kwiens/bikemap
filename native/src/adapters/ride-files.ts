// Saved rides on disk: one compact file per ride (src/rides/ride-file.ts)
// and an index, in
// `Documents/rides` (iOS) or `files/rides` (Android).
//
// Those directories are included in the rider's own device backups (iCloud or
// a computer on iOS, Google's Auto Backup and device-to-device transfer on
// Android). That is deliberate, even though a ride is precise location
// history: the point of keeping rides here is that they survive what the
// WebView's storage does not, a new phone included, and the backups belong to
// the rider. They are not readable by other apps and not exposed in Files.
// Android's cloud backup stops for the whole app past 25 MB, about 450 hours
// of rides in that format; device-to-device transfer has no such cap.

import { Directory, File, Paths } from 'expo-file-system';
import {
  createHostRideStore,
  type HostRideStore,
  type RideFiles,
} from '../rides/store';

function ridesDirectory(): Directory {
  const directory = new Directory(Paths.document, 'rides');
  directory.create({ idempotent: true, intermediates: true });
  return directory;
}

const rideFiles: RideFiles = {
  async list() {
    return ridesDirectory()
      .list()
      .filter((entry): entry is File => entry instanceof File)
      .map((file) => file.name);
  },
  async read(name) {
    const file = new File(ridesDirectory(), name);
    return file.exists ? file.text() : null;
  },
  // Write a sibling and move it over the original, so a process killed
  // mid-write leaves the old file whole.
  async write(name, content) {
    const directory = ridesDirectory();
    const temporary = new File(directory, `${name}.tmp`);
    temporary.create({ overwrite: true });
    await temporary.write(content);
    temporary.moveSync(new File(directory, name), { overwrite: true });
  },
  async remove(name) {
    const file = new File(ridesDirectory(), name);
    if (file.exists) file.delete();
  },
};

export const rideStore: HostRideStore = createHostRideStore(rideFiles, {
  log: (message, detail) => console.warn(`[rides] ${message}`, detail),
});
