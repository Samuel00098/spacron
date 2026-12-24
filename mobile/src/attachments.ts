import { requireOptionalNativeModule } from 'expo';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';

export type PickedFile = { name: string; data: string };

export async function pickFile(): Promise<PickedFile | undefined> {
  // Older development builds may receive this JS before the native picker is installed.
  if (!requireOptionalNativeModule('ExpoDocumentPicker')) {
    throw new Error('Update the Spacron mobile app to attach files. You can still send photos.');
  }
  const { getDocumentAsync } = await import('expo-document-picker');
  const { File } = await import('expo-file-system');
  const result = await getDocumentAsync({copyToCacheDirectory:true, multiple:false});
  if (result.canceled) return;
  const asset = result.assets[0];
  const doc = new File(asset.uri);
  if (doc.size > 5 * 1024 * 1024) throw new Error('Choose a file up to 5 MB.');
  if (!doc.size) throw new Error('This file is empty or unavailable.');
  return {name:asset.name, data:await doc.base64()};
}

/** A photo as base64 JPEG, small enough for one message to the desktop. */
export async function pickPhoto(): Promise<string | undefined> {
  const result = await launchImageLibraryAsync({ mediaTypes: ['images'] });
  if (result.canceled) return;
  const { uri, width, height } = result.assets[0];
  for (const size of [1280, 900, 640, 440]) {
    const image = await manipulateAsync(uri, [{resize: width > height ? {width: Math.min(width,size)} : {height: Math.min(height,size)}}],
      {format: SaveFormat.JPEG, compress: 0.75, base64: true});
    if (image.base64 && image.base64.length <= 150000) return image.base64;
  }
  throw new Error('Choose a smaller image.');
}
