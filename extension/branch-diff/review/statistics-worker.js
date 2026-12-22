import { statistics } from './statistics';
import { inspectChanges } from './change-checks';
self.onmessage = event => {
  const { id, original, modified, path } = event.data;
  try {
    const stats = statistics(original, modified);
    if (path && stats.ranges) stats.issues = inspectChanges(path, modified, stats.ranges);
    self.postMessage({ id, ...stats });
  }
  catch { self.postMessage({ id, reason: 'Diff classification failed. Counts are unavailable.' }); }
};
