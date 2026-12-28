import { File } from "expo-file-system";

/**
 * What `read` makes of a file picked with a password or a key in it. The system copied it into the app's cache, where
 * it would stay until the phone wants the room: the copy goes once it is read, or refused.
 */
export async function readPickedSecret<T>(uri: string, read: (file: File) => T | Promise<T>): Promise<T> {
  const file = new File(uri);
  try {
    return await read(file);
  } finally {
    if (file.exists) file.delete();
  }
}
