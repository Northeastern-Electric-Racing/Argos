import type { Chart, Plugin } from 'chart.js';
import Theme from 'src/services/theme.service';

/** What the marker shows: the signal's level, and where on the live time axis the saved graph crosses it. */
export type TriggerMark = { key: string; level: number; time: number | undefined; label: string };

/** The ring around the crossing (px). */
export const RING_RADIUS = 5;
const LABEL = { font: "12px 'Roboto', sans-serif", height: 18, padding: 6, gap: 4 };

/**
 * Draws the trigger over the plot while there is one to show: a dashed line at its level, on its signal's axis, and a
 * line at the saved graph's crossing, ringed where the two meet. Once lined up, the live signal crosses there too.
 */
export function createTriggerMarker(mark: () => TriggerMark | undefined): Plugin<'line'> {
  return {
    id: 'triggerMarker',
    afterDatasetsDraw(chart) {
      const shown = mark();
      if (!shown) return;
      const { ctx, chartArea, scales } = chart;
      const y = scales[chart.data.datasets.find(({ label }) => label === shown.key)?.yAxisID ?? 'y'];
      const levelPx = shown.level >= y.min && shown.level <= y.max ? y.getPixelForValue(shown.level) : undefined;
      const { x } = scales;
      const inView = shown.time !== undefined && shown.time >= x.min && shown.time <= x.max;
      const timePx = inView ? x.getPixelForValue(shown.time!) : undefined;

      ctx.save();
      ctx.strokeStyle = Theme.fg;
      ctx.lineWidth = 1;
      ctx.setLineDash([8, 4]);
      if (levelPx !== undefined) line(ctx, chartArea.left, levelPx, chartArea.right, levelPx);
      ctx.setLineDash([]);
      if (timePx !== undefined) {
        line(ctx, timePx, chartArea.top, timePx, chartArea.bottom);
        drawLabel(chart, timePx, shown.label);
        if (levelPx !== undefined) {
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(timePx, levelPx, RING_RADIUS, 0, 2 * Math.PI);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  };
}

function line(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number): void {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
}

/** The label at the top of the crossing's line, on its right, or its left where it would leave the plot. */
function drawLabel({ ctx, chartArea }: Chart<'line'>, x: number, text: string): void {
  ctx.font = LABEL.font;
  const width = ctx.measureText(text).width + 2 * LABEL.padding;
  const left = x + LABEL.gap + width <= chartArea.right ? x + LABEL.gap : x - LABEL.gap - width;
  const top = chartArea.top + LABEL.gap;
  ctx.fillStyle = Theme.infoBackground;
  ctx.fillRect(left, top, width, LABEL.height);
  ctx.fillStyle = Theme.fg;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + LABEL.padding, top + LABEL.height / 2);
}
