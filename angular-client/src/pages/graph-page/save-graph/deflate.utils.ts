/** Text as zlib-compressed bytes. */
export const deflate = async (text: string): Promise<Uint8Array<ArrayBuffer>> =>
  // A Response's body rather than a Blob's stream(), which jsdom lacks
  new Uint8Array(await new Response(new Response(text).body!.pipeThrough(new CompressionStream('deflate'))).arrayBuffer());

/** deflate's text back; throws on bytes that are not whole zlib data. */
export const inflate = (bytes: Uint8Array<ArrayBuffer>): Promise<string> =>
  new Response(new Response(bytes).body!.pipeThrough(new DecompressionStream('deflate'))).text();
