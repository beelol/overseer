import { useCallback, useMemo, useState } from 'react';

import { useCapabilities } from '@/platform';

import { TREE_STYLE } from './accounts';

// A setting of the phone's own, kept with its other settings (PHONE_OWN_SCOPES): it holds nothing
// of the Mac, so forgetting the Mac leaves it as it was.
type AccountsStored = { accountsTree: 'short' | 'full' };

/**
 * How the Accounts tree lists providers under a group, the phone's own setting as the Mac has
 * `overseer.accountsTree` (AC-310, AC-320): 'short' (the default) lists only providers with an
 * account in the group; 'full' lists every one. Kept on the phone; every tree drawn on it (the
 * Accounts screen, the limit card's sheet) follows it.
 */
export function useTreeStyle(): readonly ['short' | 'full', (style: 'short' | 'full') => void] {
  const { keyValue } = useCapabilities();
  const store = useMemo(() => keyValue.scope<AccountsStored>('settings'), [keyValue]);
  const [style, setStyle] = useState<'short' | 'full'>(() => (store.get('accountsTree') === 'full' ? 'full' : TREE_STYLE));
  const set = useCallback((next: 'short' | 'full') => { store.set('accountsTree', next); setStyle(next); }, [store]);
  return [style, set] as const;
}
