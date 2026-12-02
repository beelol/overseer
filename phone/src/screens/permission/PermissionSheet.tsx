import { Choices, type Choice } from '../new/Choices';
import { permissionIcon, PERMISSION_WORDS, type Permission } from './usePermission';

export interface PermissionSheetProps {
  /** The start of the rows' test ids: `<testID>.auto`, `<testID>.acceptEdits`, `<testID>.manual`. */
  readonly testID: string;
  readonly open: boolean;
  readonly onClose: () => void;
  readonly permission: Permission;
}

/**
 * The permission select (AC-328), the Mac's: Auto, Accept edits and Ask first in its words, the
 * daemon's mode marked. Choosing one changes Overseer's mode, as choosing it on the Mac does.
 */
export function PermissionSheet({ testID, open, onClose, permission }: PermissionSheetProps) {
  const choices: readonly Choice[] = permission.choices.map((m) => ({
    id: m.mode,
    label: m.label,
    detail: !permission.canChoose ? PERMISSION_WORDS.offline : m.mode === 'auto' ? `${m.hint} · ${PERMISSION_WORDS.default}` : m.hint,
    icon: permissionIcon(m.mode),
    selected: m.mode === permission.mode,
    disabled: !permission.canChoose,
    onChoose: () => permission.choose(m.mode),
  }));
  return <Choices testID={testID} open={open} onClose={onClose} title={PERMISSION_WORDS.title} choices={choices} />;
}
