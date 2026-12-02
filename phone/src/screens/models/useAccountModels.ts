import { useEffect, useMemo, useRef, useState } from 'react';

import { models } from '@/model';
import { useSession, useSessionValue } from '@/session';

import { readStored, useStore, writeStored } from '../agents/stored';

type AccountModels = models.AccountModels;
const { listOf, NO_MODELS, sameList } = models;

/** The last list the Mac gave for each account, kept between launches (`keyValue.scope('models')`). */
export type ModelsStore = { readonly [account: string]: AccountModels };

/**
 * An account's own model list, asked of the Mac (`auto.models.list`) whenever the account is
 * shown and the connection is there. Until it answers, the list is what it said the last time;
 * for an account it never listed, there is nothing to choose but the default and a typed name.
 */
export function useAccountModels(account: string | null | undefined, enabled = true): AccountModels {
  const session = useSession();
  const kept = useStore<ModelsStore>('models');
  const online = useSessionValue((s) => s.connection === 'online');
  const before = useMemo(() => (account ? readStored(kept, account, NO_MODELS) : NO_MODELS), [kept, account]);
  const [said, setSaid] = useState<{ readonly account: string; readonly list: AccountModels } | null>(null);
  const list = said !== null && said.account === account ? said.list : before;
  const shown = useRef(list);
  useEffect(() => {
    shown.current = list;
  }, [list]);

  useEffect(() => {
    if (!online || !enabled || !account) return undefined;
    let current = true;
    session.request('auto.models.list', { profile_id: account }).then(
      (answer) => {
        if (!current) return;
        const next = listOf(answer);
        if (sameList(shown.current, next)) return;
        writeStored(kept, account, next);
        setSaid({ account, list: next });
      },
      // A Mac that does not answer keeps what it said the last time.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [session, kept, online, enabled, account]);

  return list;
}
