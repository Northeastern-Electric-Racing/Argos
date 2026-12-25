import type { TimeColumn, ValueColumn } from './packed-columns.utils';

/** One line of a saved graph: a topic's value over time. */
export type SavedLine = { times: TimeColumn; values: ValueColumn };

/** A saved graph: its data, not a Run id, since Run ids restart after a database wipe. */
export type SavedGraph = {
  name: string;
  /** What was graphed, as the page's header named it ("Run #3"). */
  source: string;
  savedAt: number;
  /** Each topic's lines, one per value of a multi-value DataType. */
  series: { topic: string; unit: string; lines: SavedLine[] }[];
};

/*
 * The file: 'ARGF', the format's version and the header's length (4 bytes each, little-endian), then two gzip streams.
 * The first is the header, JSON that names the graph and describes every column; the second is the columns' bytes back
 * to back, all the times then each line's values. gzip's checksums cover both, so damage is found, never drawn.
 *
 * Whole numbers are stored as steps from the one before, which are small for a signal sampled steadily, folded so that
 * small steps down are small too (0, -1, 1, -2 as 0, 1, 2, 3). Every column is stored a byte place at a time, all the
 * lowest bytes first: a noisy signal's noise stays in the lowest places, and gzip finds the rest nearly constant.
 */
const MAGIC = 'ARGF';
const VERSION = 1;
const PREFIX_BYTES = 12;

const RAW_TYPES = { int16: Int16Array, int32: Int32Array, float32: Float32Array, float64: Float64Array };
type RawType = keyof typeof RAW_TYPES;
type Raw = Int16Array | Int32Array | Float32Array | Float64Array;

/** How a column's raw numbers are stored; `width` is the bytes each takes. */
type RawHeader = { type: RawType; width: number };
type FileHeader = Omit<SavedGraph, 'series'> & {
  times: (RawHeader & { base: number; count: number })[];
  /** Each line's times are the times column at that index, as lines sampled together share one; no divisor: decimals. */
  series: { topic: string; unit: string; lines: (RawHeader & { times: number; divisor?: number })[] }[];
};

export async function packSavedGraph({ series, ...about }: SavedGraph): Promise<Uint8Array<ArrayBuffer>> {
  const times: TimeColumn[] = [];
  const timesIndex = (column: TimeColumn): number => {
    const index = times.findIndex((other) => sameTimes(other, column));
    return index === -1 ? times.push(column) - 1 : index;
  };
  const chunks: Uint8Array[] = [];
  const store = (raw: Raw): RawHeader => {
    const { type, width, bytes } = storeRaw(raw);
    chunks.push(bytes);
    return { type, width };
  };

  const indexes = series.map(({ lines }) => lines.map((line) => timesIndex(line.times)));
  const header: FileHeader = {
    ...about,
    times: times.map(({ base, raw }) => ({ base, count: raw.length, ...store(raw) })),
    series: series.map(({ topic, unit, lines }, s) => ({
      topic,
      unit,
      lines: lines.map(({ values }, l) => {
        const stored = { times: indexes[s][l], ...store(values.raw) };
        if (!('decimals' in values)) return { ...stored, divisor: values.divisor };
        chunks.push(values.decimals);
        return stored;
      })
    }))
  };

  const [packedHeader, packedColumns] = await Promise.all([
    through(new CompressionStream('gzip'), [new TextEncoder().encode(JSON.stringify(header))]),
    through(new CompressionStream('gzip'), chunks)
  ]);
  const file = new Uint8Array(PREFIX_BYTES + packedHeader.length + packedColumns.length);
  file.set(new TextEncoder().encode(MAGIC));
  const prefix = new DataView(file.buffer);
  prefix.setUint32(4, VERSION, true);
  prefix.setUint32(8, packedHeader.length, true);
  file.set(packedHeader, PREFIX_BYTES);
  file.set(packedColumns, PREFIX_BYTES + packedHeader.length);
  return file;
}

/** Reads a saved graph file, or throws an Error whose message says why it can't. */
export async function unpackSavedGraph(file: Uint8Array): Promise<SavedGraph> {
  if (file.length < PREFIX_BYTES || new TextDecoder().decode(file.subarray(0, 4)) !== MAGIC) {
    throw new Error('Not a saved graph');
  }
  const prefix = new DataView(file.buffer, file.byteOffset);
  if (prefix.getUint32(4, true) !== VERSION) throw new Error('Saved by a newer version of Argos');
  const columnsStart = PREFIX_BYTES + prefix.getUint32(8, true);
  try {
    const [header, columns] = await Promise.all([
      through(new DecompressionStream('gzip'), [file.subarray(PREFIX_BYTES, columnsStart)]),
      through(new DecompressionStream('gzip'), [file.subarray(columnsStart)])
    ]);
    return readGraph(JSON.parse(new TextDecoder().decode(header)), columns);
  } catch (cause) {
    throw new Error('The file is damaged', { cause });
  }
}

function readGraph({ times: timeHeaders, series, ...about }: FileHeader, columns: Uint8Array): SavedGraph {
  let read = 0;
  const take = (length: number): Uint8Array => {
    const bytes = columns.subarray(read, (read += length));
    if (bytes.length !== length) throw new Error('Columns end early');
    return bytes;
  };
  const load = ({ type, width }: RawHeader, count: number) => loadRaw(type, take(count * width), count);

  const times = timeHeaders.map((header): TimeColumn => {
    return { base: header.base, raw: load(header, header.count) as TimeColumn['raw'] };
  });
  return {
    ...about,
    series: series.map(({ topic, unit, lines }) => ({
      topic,
      unit,
      lines: lines.map((line) => {
        const { [line.times]: lineTimes } = times;
        const { length } = lineTimes.raw;
        const raw = load(line, length);
        const values = line.divisor === undefined ? { raw, decimals: take(length).slice() } : { raw, divisor: line.divisor };
        return { times: lineTimes, values: values as ValueColumn };
      })
    }))
  };
}

function sameTimes(a: TimeColumn, b: TimeColumn): boolean {
  if (a.raw === b.raw) return a.base === b.base;
  return a.base === b.base && a.raw.length === b.raw.length && a.raw.every((time, i) => time === b.raw[i]);
}

function storeRaw(raw: Raw): RawHeader & { bytes: Uint8Array } {
  const type = (Object.keys(RAW_TYPES) as RawType[]).find((name) => raw instanceof RAW_TYPES[name])!;
  if (raw instanceof Float32Array || raw instanceof Float64Array) {
    const width = raw.BYTES_PER_ELEMENT;
    const source = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
    const bytes = new Uint8Array(raw.byteLength);
    for (let place = 0; place < width; place++) {
      for (let i = 0; i < raw.length; i++) bytes[place * raw.length + i] = source[i * width + place];
    }
    return { type, width, bytes };
  }

  const steps = new Uint32Array(raw.length);
  let previous = 0;
  let used = 0;
  for (let i = 0; i < raw.length; i++) {
    // Wraps at 32 bits, and wraps back when the steps are added up
    const step = (raw[i] - previous) | 0;
    previous = raw[i];
    steps[i] = (step << 1) ^ (step >> 31);
    used |= steps[i];
  }
  const width = Math.max(1, Math.ceil((32 - Math.clz32(used)) / 8));
  const bytes = new Uint8Array(raw.length * width);
  for (let place = 0; place < width; place++) {
    for (let i = 0; i < raw.length; i++) bytes[place * raw.length + i] = steps[i] >>> (8 * place);
  }
  return { type, width, bytes };
}

function loadRaw(type: RawType, bytes: Uint8Array, count: number): Raw {
  const raw = new RAW_TYPES[type](count);
  const width = count && bytes.length / count;
  if (raw instanceof Float32Array || raw instanceof Float64Array) {
    const target = new Uint8Array(raw.buffer);
    for (let place = 0; place < width; place++) {
      for (let i = 0; i < count; i++) target[i * width + place] = bytes[place * count + i];
    }
    return raw;
  }

  const steps = new Uint32Array(count);
  for (let place = 0; place < width; place++) {
    for (let i = 0; i < count; i++) steps[i] |= bytes[place * count + i] << (8 * place);
  }
  let previous = 0;
  for (let i = 0; i < count; i++) {
    previous = (previous + ((steps[i] >>> 1) ^ -(steps[i] & 1))) | 0;
    raw[i] = previous;
  }
  return raw;
}

/** Everything a compression stream makes of the chunks. */
async function through(
  stream: CompressionStream | DecompressionStream,
  chunks: readonly Uint8Array[]
): Promise<Uint8Array<ArrayBuffer>> {
  const source = new ReadableStream<BufferSource>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk as Uint8Array<ArrayBuffer>);
      controller.close();
    }
  });
  return new Uint8Array(await new Response(source.pipeThrough(stream)).arrayBuffer());
}
