/**
 * Photo of a handwritten list (parchi): take one with the camera or pick one
 * from the gallery. Returns base64 for POST /notes/read. In a browser the
 * camera option opens the file picker (phones offer the camera there).
 */
import * as ImagePicker from 'expo-image-picker';

export type PhotoSource = 'camera' | 'library';

export interface NotePhoto {
  uri: string;
  base64: string;
  mimeType: string;
}

/** null = the user backed out; 'denied' = no camera / photos permission. */
export type PhotoPicker = (
  source: PhotoSource,
) => Promise<NotePhoto | 'denied' | null>;

const DATA_URI = /^data:([^;]+);base64,(.+)$/;

export const pickNotePhoto: PhotoPicker = async source => {
  const permission =
    source === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return 'denied';

  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ['images'],
    quality: 0.6, // plenty for handwriting, keeps the upload small
    base64: true,
  };
  const result =
    source === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;

  // Web gives a data: URI; native gives base64 alongside a file URI.
  const fromUri = asset.uri.match(DATA_URI);
  const base64 = asset.base64 ?? fromUri?.[2];
  if (!base64) return null;
  return {
    uri: asset.uri,
    base64,
    mimeType: asset.mimeType ?? fromUri?.[1] ?? 'image/jpeg',
  };
};
