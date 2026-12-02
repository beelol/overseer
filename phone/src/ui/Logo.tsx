import { Image, View } from 'react-native';
import { SvgXml } from 'react-native-svg';

import { useTheme, type Theme } from '@/theme';

import { CONTINUITY_MARK, LOGOS, MARK, type LogoFile } from './logos.generated';

/** The logo VS Code shows for a harness or a provider, by the names the daemon uses. */
const FILES: Readonly<Record<string, string>> = {
  claude: 'claude',
  'claude-code': 'claudecode',
  claudecode: 'claudecode',
  anthropic: 'anthropic',
  codex: 'codex',
  openai: 'openai',
  opencode: 'opencode',
  github: 'github',
};

export function logoFile(name: string, scheme: Theme['scheme']): LogoFile | null {
  const base = FILES[name.toLowerCase()];
  if (!base) return null;
  const file = `${base}-${scheme}`;
  return file in LOGOS ? (file as LogoFile) : null;
}

export interface LogoProps {
  /** A harness (`claude`, `codex`, `opencode`) or a provider (`anthropic`, `openai`, `github`). */
  readonly name: string;
  readonly size?: keyof Theme['phone']['size']['logo'];
}

/** A provider's logo: the same file VS Code shows, in the current theme. */
export function Logo({ name, size = 'row' }: LogoProps) {
  const theme = useTheme();
  const points = theme.phone.size.logo[size];
  const file = logoFile(name, theme.scheme);
  if (!file) return <Mark size={points} color={theme.colors.muted} />;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: points, height: points }}>
      <SvgXml xml={LOGOS[file]} width={points} height={points} />
    </View>
  );
}

/**
 * Continuity's mark in Overseer's brand gradient, as the Mac's chat draws it (`.cont-mark`: the
 * loops file filled with the accent running to blue, corner to corner).
 */
export function ContinuityMark({ size }: { readonly size: number }) {
  const theme = useTheme();
  const xml = CONTINUITY_MARK.replace(/<title>[^<]*<\/title>/, '')
    .replace('<path ', `<defs><linearGradient id="ov-brand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme.colors.accent}"/><stop offset="1" stop-color="${theme.colors.blue}"/></linearGradient></defs><path fill="url(#ov-brand)" `);
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <SvgXml xml={xml} width={size} height={size} />
    </View>
  );
}

/** Overseer's mark in one colour. */
export function Mark({ size, color }: { readonly size: number; readonly color: string }) {
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <SvgXml xml={MARK} width={size} height={size} color={color} />
    </View>
  );
}

/**
 * Overseer's mark as the door carries it (AC-136, AC-142): the grayscale mark made from the
 * owner's brand files, for the current theme. The door and the Overseer page's header show the
 * same file, so the page the door opens onto wears the mark the door split.
 */
export const DOOR_MARKS = {
  dark: require('../../assets/launch-mark-dark.png'),
  light: require('../../assets/launch-mark-light.png'),
} as const;

/** The same marks filling their square, for the Overseer page's top bar. */
const HEADER_MARKS = {
  dark: require('../../assets/header-mark-dark.png'),
  light: require('../../assets/header-mark-light.png'),
} as const;

/** The door's mark at a header's size. */
export function DoorMark({ size = 'header', testID }: { readonly size?: keyof Theme['phone']['size']['logo']; readonly testID?: string }) {
  const theme = useTheme();
  const points = theme.phone.size.logo[size];
  return (
    <Image
      {...(testID ? { testID } : {})}
      source={(size === 'door' ? DOOR_MARKS : HEADER_MARKS)[theme.scheme]}
      style={{ width: points, height: points }}
      resizeMode="contain"
      fadeDuration={0}
      accessible={false}
      accessibilityIgnoresInvertColors
    />
  );
}

const COLOUR_MARK = require('../../assets/overseer-mark.png');

/**
 * Overseer's own mark in colour (AC-178, `overseer-logo.png`): what the Mac's Overseer chat shows
 * beside Overseer's messages, shown beside its replies on the phone.
 */
export function OverseerAvatar({ testID }: { readonly testID?: string }) {
  const theme = useTheme();
  const points = theme.phone.size.logo.avatar;
  return (
    <Image
      {...(testID ? { testID } : {})}
      source={COLOUR_MARK}
      style={{ width: points, height: points }}
      resizeMode="contain"
      fadeDuration={0}
      accessible={false}
      accessibilityIgnoresInvertColors
    />
  );
}
