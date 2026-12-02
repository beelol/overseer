import { useCallback, useMemo } from 'react';

import { agents } from '@/model';
import { useSession, useSessionValue } from '@/session';

export interface Permission {
  /** Overseer's one mode (AC-328), as the daemon keeps it: the mode the Mac's select shows too. */
  readonly mode: string;
  /** "Auto", "Accept edits", "Ask first". */
  readonly label: string;
  /** False while the phone is not connected to the Mac: the mode is changed only where it is kept. */
  readonly canChoose: boolean;
  readonly choices: typeof agents.PERMISSION_MODES;
  readonly choose: (mode: string) => void;
}

/**
 * The phone's permission select, the Mac's own: Overseer's one mode, kept once in the daemon.
 * The phone reads it from the state it loads on every connection and from the `task_mode`
 * event, whichever surface changed it, and changes it with the Mac's call
 * (`permission.task_mode`). It keeps no mode of its own, so the phone and the Mac never differ.
 */
export function usePermission(enabled = true): Permission {
  const session = useSession();
  const online = useSessionValue((s) => s.connection === 'online');
  const mode = agents.taskMode(useSessionValue((s) => s.state.taskMode));
  const canChoose = enabled && online;
  const choose = useCallback(
    (next: string) => {
      if (!canChoose || next === mode) return;
      // The daemon's answer and its event bring the new mode back to every select.
      session.request('permission.task_mode', { mode: next }).then(
        () => undefined,
        () => undefined,
      );
    },
    [canChoose, mode, session],
  );
  return useMemo(() => ({ mode, label: agents.modeLabel(mode), canChoose, choices: agents.PERMISSION_MODES, choose }), [mode, canChoose, choose]);
}

/** The words of the select, the Mac's (extension/media/composer.js). */
export const PERMISSION_WORDS = {
  title: 'Permission mode',
  /** Beside Auto, as on the Mac. */
  default: 'default',
  /** Under every mode while the phone is not connected to the Mac. */
  offline: 'Changes when the Mac is connected',
} as const;

/** The icons the Mac's select uses beside each mode (composer.js PERMISSIONS). */
export const PERMISSION_ICONS = { auto: 'sparkle', acceptEdits: 'edit', manual: 'shield', plan: 'eye' } as const;

export function permissionIcon(mode: string): 'sparkle' | 'edit' | 'shield' | 'eye' {
  return PERMISSION_ICONS[mode as keyof typeof PERMISSION_ICONS] ?? 'shield';
}
