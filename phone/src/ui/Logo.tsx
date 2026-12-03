import { Image, View } from 'react-native';
import { SvgXml } from 'react-native-svg';

import { useTheme, type Theme } from '@/theme';

import { CONTINUITY_MARK } from './logos.generated';

/**
 * Continuity's mark in Overseer's brand gradient, as the Mac's chat draws it (`.cont-mark`: the
 * loops file filled with the accent running to blue, corner to corner).
 */
export function ContinuityMark({ size }: { readonly size: number }) {
  const theme = useTheme();
  const gradient = `<defs><linearGradient id="ov-brand" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${theme.colors.accent}"/><stop offset="1" stop-color="${theme.colors.blue}"/></linearGradient></defs>`;
  const xml = CONTINUITY_MARK.replace('stroke="black"', 'stroke="url(#ov-brand)"').replace('<path ', `${gradient}<path `);
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={{ width: size, height: size }}>
      <SvgXml xml={xml} width={size} height={size} />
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
