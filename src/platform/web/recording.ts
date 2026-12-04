import type { RecordingService } from '../types';

/**
 * A browser cannot record while the page is suspended, so there is nothing
 * to delegate to: the recorder reads its own position watch and keeps its
 * own checkpoint.
 */
export function createWebRecording(): RecordingService {
  return {
    isBackgroundCapable: () => false,
    start: () => Promise.resolve('foreground'),
    pause: () => {},
    resume: () => {},
    stop: () => {},
    acknowledge: () => {},
    sync: () => Promise.resolve(null),
    replay: () => Promise.resolve(null),
    onFixes: () => () => {},
  };
}
