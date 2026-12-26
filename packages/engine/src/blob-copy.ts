import { type BlobStore, StorageError } from "@agenteschat/adapters";
import { UPLOAD_PART_BYTES, uploadPartBytes } from "@agenteschat/tokens/files";

/**
 * One object from a store to another. Past one part it goes in parts as it is read (ADR 0328), so a big file is never
 * whole in memory; `beat` runs before the first and after each, so a long copy isn't taken for a dead one.
 */
export async function copyObject(
  source: BlobStore,
  from: string,
  target: BlobStore,
  key: string,
  object: { size: number; contentType: string },
  beat: (uploadId: string) => PromiseLike<unknown>,
) {
  const missing = () => new StorageError("not_found", `missing object ${from}`);
  if (object.size <= UPLOAD_PART_BYTES || !source.stream) {
    const whole = await source.get(from);
    if (!whole) throw missing();
    await target.put(key, whole.body, { contentType: whole.contentType });
    return;
  }
  const partSize = uploadPartBytes(object.size);
  const { contentType } = object;
  const upload = { key, partSize, id: await target.parts.start(key, { contentType }) };
  try {
    await beat(upload.id);
    for (let number = 1, at = 0; at < object.size; number++, at += partSize) {
      const end = Math.min(at + partSize, object.size) - 1;
      // Asked a range at a time: a part sent slowly never holds the source's connection open for the whole file.
      const part = await source.stream(from, { start: at, end });
      if (!part) throw missing();
      await target.parts.put(upload, number, new Uint8Array(await new Response(part).arrayBuffer()));
      await beat(upload.id);
    }
    await target.parts.complete(upload, await target.parts.list(upload));
  } catch (error) {
    await target.parts.abort(upload).catch(() => undefined);
    throw error;
  }
}
