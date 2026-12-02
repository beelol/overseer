import type { Href } from 'expo-router';

/** The app's routes, as the brief names them (phone/docs/app-spec.md). */
export const routes = {
  /**
   * The first screen: Overseer on a paired phone, pairing on one that is not (the app opens on the Overseer chat, like the Mac). Both are the same route, so
   * pairing, being removed and forgetting the Mac change the screen in place.
   */
  home: '/' as Href,
  pair: '/' as Href,
  overseer: '/' as Href,
  /** The agents list, opened from Overseer's Agents button; its back goes to Overseer. */
  agents: '/agents' as Href,
  agent: (run: string) => `/agent/${encodeURIComponent(run)}` as Href,
  mods: (run: string) => `/agent/${encodeURIComponent(run)}/mods` as Href,
  changes: (run: string) => `/agent/${encodeURIComponent(run)}/changes` as Href,
  file: (run: string, path: string, options: { comparison?: string; hunk?: string } = {}) =>
    ({ pathname: `/agent/${encodeURIComponent(run)}/file`, params: { path, ...options } }) as unknown as Href,
  merge: (run: string) => `/agent/${encodeURIComponent(run)}/merge` as Href,
  pr: (run: string) => `/agent/${encodeURIComponent(run)}/pr` as Href,
  newAgent: '/new' as Href,
  accounts: '/accounts' as Href,
  settings: '/settings' as Href,
} as const;
