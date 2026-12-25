import { DataType, GraphData, ObservableGraphInfo } from 'src/utils/types.utils';
import { timeColumn, valueColumn } from './packed-columns.utils';
import { SavedGraph, SavedLine } from './saved-graph-file.utils';

const packLine = (points: readonly GraphData[]): SavedLine => ({
  times: timeColumn(Float64Array.from(points, ({ x }) => x)),
  values: valueColumn(Float64Array.from(points, ({ y }) => y))
});

/** The graph on screen as a graph to save, leaving out topics with nothing shown, or null when none has anything. */
export function snapshotGraph(
  source: string,
  dataTypes: readonly DataType[],
  shown: readonly ObservableGraphInfo[]
): SavedGraph | null {
  const series = shown
    .filter(({ updates }) => updates.value.some((line) => line.length > 0))
    .map(({ label, updates }) => ({
      topic: label,
      unit: dataTypes.find(({ name }) => name === label)?.unit ?? '',
      lines: updates.value.map(packLine)
    }));
  if (!series.length) return null;
  const start = Math.min(...series.flatMap(({ lines }) => lines.map(({ times }) => times.base || times.raw[0])));
  return { name: `${source.replace(/[#\\/:*?"<>|]/g, '')} ${fileTime(start)}`, source, savedAt: Date.now(), series };
}

/** A local time that sorts and is allowed in a file's name: 2026-11-07 13.00.05. */
function fileTime(time: number): string {
  const date = new Date(time);
  const pad = (part: number) => String(part).padStart(2, '0');
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-');
  return `${day} ${[date.getHours(), date.getMinutes(), date.getSeconds()].map(pad).join('.')}`;
}
