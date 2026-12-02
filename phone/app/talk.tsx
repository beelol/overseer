import { Redirect } from 'expo-router';

import { routes } from '@/routes';

/**
 * `overseer://talk`, the address the daemon's notices give Overseer's own moments
 * (daemon/src/notices.rs): it opens Overseer, the first screen.
 */
export default function Talk() {
  return <Redirect href={routes.overseer} />;
}
