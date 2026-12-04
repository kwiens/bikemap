import {
  deleteRide,
  getRideSummaries,
  getStorageUsage,
  loadRide,
  renameRide,
  saveRide,
} from '@/utils/ride-storage';
import type { RideStoreService } from '../types';

/** The browser keeps rides in IndexedDB, as the public site always has. */
export function createWebRides(): RideStoreService {
  return {
    list: () => getRideSummaries(),
    load: (id) => loadRide(id),
    save: (ride) => saveRide(ride),
    rename: (id, name) => renameRide(id, name),
    delete: (id) => deleteRide(id),
    async usage() {
      const usage = await getStorageUsage();
      return usage.totalKB > 0 ? usage : null;
    },
  };
}
