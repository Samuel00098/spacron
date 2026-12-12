import { Alert, Linking } from 'react-native';

const SITE = 'https://spacron.vercel.app';
export const PRIVACY_URL = `${SITE}/privacy`;
export const TERMS_URL = `${SITE}/terms`;
const REPORT_URL = 'https://github.com/Samuel00098/spacron-releases/issues/new';

export function openLink(url: string) {
  void Linking.openURL(url).catch(() => Alert.alert('Could not open the link', url));
}

/** Flag a harmful AI reply. The report is public, so the reply itself is never attached. */
export function reportReply() {
  const body = 'What was wrong with the reply?\n\n\nWhich AI agent or model sent it?\n\n\n(This report is public. Do not paste anything private.)';
  Alert.alert(
    'Report this reply',
    'This opens a report on Spacron’s public GitHub page. Your chat is not attached, and anything you type there is visible to everyone.',
    [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Open report', onPress: () => openLink(`${REPORT_URL}?title=${encodeURIComponent('Harmful AI reply')}&body=${encodeURIComponent(body)}`) },
    ],
  );
}
