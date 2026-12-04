import type { FileImportService } from '../types';

/** A browser opens GPX files through the page itself, not the platform:
 *  nothing is ever handed over. */
export function createWebFileImport(): FileImportService {
  return { onFile: () => () => {} };
}
