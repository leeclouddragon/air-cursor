// Unified WebGL2 Liquid Glass Optical Rim Engine (0% idle CPU/GPU).
// Pairs native 120Hz GPU backdrop-filter refraction with a single shared WebGL2 SDF shader
// that paints Apple macOS Tahoe bevel specular highlights, Fresnel rim light, and pointer-tracked
// directional caustic sheen across all glass surfaces.

export interface GlassTarget {
  canvas: HTMLCanvasElement;
  host: HTMLElement;
  dirty: boolean;
  hover: number;
  press: number;
  px: number;
  py: number;
  tinted: boolean;
}

const VERT = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}`;

const FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 fragColor;

uniform vec2 u_size;
uniform float u_radius;
uniform vec2 u_pointer;
uniform float u_hover;
uniform float u_press;
uniform float u_dark;
uniform float u_tinted;

float sdRoundRect(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

void main() {
  vec2 halfSize = u_size * 0.5;
  vec2 p = (v_uv - 0.5) * u_size;
  float r = min(u_radius, min(halfSize.x, halfSize.y));
  float d = sdRoundRect(p, halfSize - vec2(0.5), r);
  if (d > 0.75) discard;

  // Analytical SDF edge normal for bevel refraction lighting
  vec2 e = vec2(0.75, 0.0);
  vec2 grad = normalize(vec2(
    sdRoundRect(p + e.xy, halfSize - vec2(0.5), r) - sdRoundRect(p - e.xy, halfSize - vec2(0.5), r),
    sdRoundRect(p + e.yx, halfSize - vec2(0.5), r) - sdRoundRect(p - e.yx, halfSize - vec2(0.5), r)
  ) + 1e-5);

  float aa = smoothstep(0.6, -0.6, d);
  float edge = exp(d * 0.62);           // sharp outer Fresnel rim (1..3px)
  float bevel = exp(d * 0.16) * 0.34;   // soft inner optical bevel band

  // Studio skylight from top-left + subtle bottom bounce
  vec2 skyDir = normalize(vec2(-0.42, -0.91));
  float skyRim = pow(max(dot(grad, skyDir), 0.0), 1.45);
  float bounceRim = pow(max(dot(grad, vec2(0.35, 0.94)), 0.0), 2.2) * 0.28;

  // Pointer-tracked directional specular caustic along glass edge
  vec2 toPtr = u_pointer - p;
  float ptrDist = length(toPtr);
  float ptrFalloff = exp(-ptrDist / max(min(u_size.x, u_size.y) * 0.95, 56.0));
  vec2 ptrDir = toPtr / max(ptrDist, 1.0);
  float ptrSpec = (0.35 + 0.65 * max(dot(grad, ptrDir), 0.0)) * ptrFalloff * (u_hover + u_press * 0.6);

  // Subtle top studio inner sheen
  float topSheen = smoothstep(0.55, -0.5, v_uv.y - 0.5) * (0.055 + 0.03 * u_hover);

  // Micro chromatic edge dispersion (restrained neutral glass clarity)
  float disp = edge * (0.06 + 0.09 * ptrSpec) * (1.0 - u_tinted * 0.6);
  vec3 tintShift = vec3(
    1.0 + disp * grad.x * 0.45,
    1.0 + disp * 0.12,
    1.0 - disp * grad.x * 0.45
  );

  float rimStrength = mix(0.72, 0.22, u_dark) * (1.0 - u_tinted * 0.45);
  float rim = edge * (0.32 + skyRim * 0.95 + bounceRim + ptrSpec * 1.15) * rimStrength;
  float innerGlow = (bevel * (0.35 + skyRim * 0.55 + ptrSpec * 0.6) + topSheen) * mix(0.38, 0.14, u_dark);

  // Crisp hairline dark outer edge in light mode for architectural definition
  float outerLine = smoothstep(-1.2, -0.1, d) * smoothstep(0.5, -0.2, d);
  float alpha = clamp((rim + innerGlow) * aa, 0.0, 0.92);
  vec3 col = tintShift * (1.0 + u_press * 0.08);

  if (u_dark < 0.5 && u_tinted < 0.5) {
    float lineA = outerLine * 0.065;
    col = mix(col, vec3(0.0), lineA / max(alpha + lineA, 1e-4));
    alpha = clamp(alpha + lineA * (1.0 - alpha), 0.0, 0.94);
  }

  fragColor = vec4(col * alpha, alpha);
}`;

class GlassRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private glCanvas: HTMLCanvasElement | null = null;
  private prog: WebGLProgram | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private targets = new Set<GlassTarget>();
  private raf = 0;
  private dark = false;
  private themeMo: MutationObserver | null = null;

  constructor() {
    if (typeof document === 'undefined') return;
    this.dark = document.documentElement.dataset.theme === 'dark';
    this.initWebGL();
    this.themeMo = new MutationObserver(() => {
      const next = document.documentElement.dataset.theme === 'dark';
      if (next !== this.dark) {
        this.dark = next;
        for (const t of this.targets) t.dirty = true;
        this.wake();
      }
    });
    this.themeMo.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
  }

  private initWebGL() {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      premultipliedAlpha: true,
      powerPreference: 'low-power',
    });
    if (!gl) return;

    const compile = (type: number, src: string) => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        gl.deleteShader(s);
        return null;
      }
      return s;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) return;
    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);

    for (const name of ['u_size', 'u_radius', 'u_pointer', 'u_hover', 'u_press', 'u_dark', 'u_tinted']) {
      this.uniforms[name] = gl.getUniformLocation(prog, name);
    }
    this.glCanvas = canvas;
    this.gl = gl;
    this.prog = prog;
  }

  add(target: GlassTarget) {
    this.targets.add(target);
    target.dirty = true;
    this.wake();
  }

  remove(target: GlassTarget) {
    this.targets.delete(target);
  }

  wake() {
    if (this.raf || !this.gl) return;
    this.raf = window.requestAnimationFrame(() => {
      this.raf = 0;
      this.flush();
    });
  }

  private flush() {
    const gl = this.gl;
    const src = this.glCanvas;
    if (!gl || !src || !this.prog) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const t of this.targets) {
      if (!t.dirty) continue;
      t.dirty = false;

      const w = t.host.offsetWidth;
      const h = t.host.offsetHeight;
      if (w < 2 || h < 2) continue;

      const pw = Math.ceil(w * dpr);
      const ph = Math.ceil(h * dpr);
      if (src.width !== pw || src.height !== ph) {
        src.width = pw;
        src.height = ph;
      }
      if (t.canvas.width !== pw || t.canvas.height !== ph) {
        t.canvas.width = pw;
        t.canvas.height = ph;
      }

      const cs = getComputedStyle(t.host);
      const rawR = cs.borderTopLeftRadius;
      const radius = rawR.endsWith('%')
        ? (Math.min(w, h) * parseFloat(rawR)) / 100
        : Math.min(parseFloat(rawR) || 0, Math.min(w, h) / 2);

      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(this.uniforms.u_size, w, h);
      gl.uniform1f(this.uniforms.u_radius, radius);
      gl.uniform2f(this.uniforms.u_pointer, t.px, t.py);
      gl.uniform1f(this.uniforms.u_hover, t.hover);
      gl.uniform1f(this.uniforms.u_press, t.press);
      gl.uniform1f(this.uniforms.u_dark, this.dark ? 1 : 0);
      gl.uniform1f(this.uniforms.u_tinted, t.tinted ? 1 : 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      const ctx = t.canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, pw, ph);
        ctx.drawImage(src, 0, 0);
      }
    }
  }
}

let singleton: GlassRenderer | null = null;
export function getGlassRenderer(): GlassRenderer {
  if (!singleton) singleton = new GlassRenderer();
  return singleton;
}
