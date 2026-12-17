import { LayerView, SavedGraph } from './saved-layer.utils';

// Each vertex is a saved [time, value] pair; one transform per axis puts it where the live chart's scales would
const VERTEX_SHADER = `#version 300 es
in vec2 point;
uniform vec2 offset;
uniform vec2 scale;
uniform vec2 bias;
void main() {
  gl_Position = vec4((point - offset) * scale + bias, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform vec4 color;
out vec4 fragColor;
void main() {
  fragColor = color;
}`;

/** What the layer has cost, for the overlay benchmark. */
export interface SavedLayerStats {
  /** The GPU WebGL renders on (WEBGL_debug_renderer_info); SwiftShader means software. */
  renderer: string;
  /** Points on the GPU, and how long their one upload took. */
  points: number;
  uploadMs: number;
  /** Redraws (only when the view changes), and the main-thread time they took in all. */
  draws: number;
  drawMs: number;
}

export interface SavedLayer {
  /** Uploads a saved graph's points to the GPU, once; the same series again (even moved to a new start) are kept. */
  open(graph: SavedGraph | undefined): void;
  /** Redraws for the chart's current view, unless that is the view already drawn. */
  draw(view: LayerView): void;
  destroy(): void;
  readonly stats: SavedLayerStats;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader');
  return shader;
}

/**
 * Draws a saved graph with WebGL2 on `canvas`, which sits under the live Chart.js canvas. Each series' points go to
 * the GPU once, in a static buffer; zoom, pan, resizes and axis changes only change the per-series transform (a few
 * uniforms), never the points. Returns null where WebGL2 is unavailable.
 */
export function createSavedLayer(canvas: HTMLCanvasElement): SavedLayer | null {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, depth: false, stencil: false });
  if (!gl) return null;

  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program');
  const pointLocation = gl.getAttribLocation(program, 'point');
  const uniform = (name: string) => gl.getUniformLocation(program, name);
  const offset = uniform('offset');
  const scale = uniform('scale');
  const bias = uniform('bias');
  const color = uniform('color');

  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const stats: SavedLayerStats = {
    renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    points: 0,
    uploadMs: 0,
    draws: 0,
    drawMs: 0
  };

  let opened: SavedGraph | undefined;
  let lines: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer; count: number }[] = [];
  /** The view last drawn, as a key; undefined forces the next draw. */
  let drawnKey: string | undefined;

  const release = () => {
    lines.forEach(({ vao, buffer }) => {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
    });
    lines = [];
  };

  return {
    stats,
    open(graph) {
      const sameSeries = graph?.series === opened?.series;
      opened = graph;
      drawnKey = undefined;
      if (sameSeries) return;
      release();
      const started = performance.now();
      lines = (graph?.series ?? []).map(({ points }) => {
        const vao = gl.createVertexArray()!;
        const buffer = gl.createBuffer()!;
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(pointLocation);
        gl.vertexAttribPointer(pointLocation, 2, gl.FLOAT, false, 0, 0);
        return { vao, buffer, count: points.length / 2 };
      });
      gl.bindVertexArray(null);
      stats.points = lines.reduce((sum, { count }) => sum + count, 0);
      stats.uploadMs = performance.now() - started;
      if (!graph) gl.clear(gl.COLOR_BUFFER_BIT);
    },
    draw(view) {
      const key = JSON.stringify(view);
      if (key === drawnKey || lines.length === 0) return;
      drawnKey = key;
      const started = performance.now();
      if (canvas.width !== view.width || canvas.height !== view.height) {
        canvas.width = view.width;
        canvas.height = view.height;
      }
      gl.viewport(0, 0, view.width, view.height);
      gl.disable(gl.SCISSOR_TEST);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(...view.scissor);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(program);
      view.series.forEach(({ x, y, color: rgba, first, count }, i) => {
        const line = lines[i];
        if (!line) return;
        gl.uniform2f(offset, x.offset, y.offset);
        gl.uniform2f(scale, x.scale, y.scale);
        gl.uniform2f(bias, x.bias, y.bias);
        gl.uniform4f(color, ...rgba);
        gl.bindVertexArray(line.vao);
        gl.drawArrays(gl.LINE_STRIP, first, count);
      });
      gl.bindVertexArray(null);
      stats.draws++;
      stats.drawMs += performance.now() - started;
    },
    destroy() {
      release();
      gl.deleteProgram(program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  };
}
