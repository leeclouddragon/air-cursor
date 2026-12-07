// Unified WebGL2 Liquid Glass Optical Rim Engine (0% idle CPU/GPU).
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

const VERT = `#version 300 es\nin vec2 a;out vec2 v;void main(){v=a*.5+.5;gl_Position=vec4(a,0.,1.);}`;
const FRAG = `#version 300 es\nprecision highp float;in vec2 v;out vec4 o;uniform vec2 s,p;uniform float r,h,q,d,t;float f(vec2 c,vec2 b,float k){vec2 w=abs(c)-b+vec2(k);return min(max(w.x,w.y),0.)+length(max(w,0.))-k;}void main(){vec2 m=s*.5,c=(v-.5)*s;float k=min(r,min(m.x,m.y)),l=f(c,m-vec2(.5),k);if(l>.75)discard;vec2 e=vec2(.75,0.),g=normalize(vec2(f(c+e.xy,m-vec2(.5),k)-f(c-e.xy,m-vec2(.5),k),f(c+e.yx,m-vec2(.5),k)-f(c-e.yx,m-vec2(.5),k))+1e-5);float a=smoothstep(.6,-.6,l),x=exp(l*.78),b=exp(l*.24)*.16,u=pow(max(dot(g,normalize(vec2(-.35,-.94))),0.),1.65),w=pow(max(dot(g,vec2(.3,.95)),0.),2.4)*.1;vec2 z=p-c;float j=length(z),n=(.25+.75*max(dot(g,z/max(j,1.)),0.))*exp(-j/max(min(s.x,s.y)*.9,56.))*(h+q*.5),y=smoothstep(.55,-.5,v.y-.5)*(.028+.018*h),i=mix(.38,.1,d)*(1.-t*.55);float c0=clamp((x*(.22+u*.78+w+n*.65)*i+(b*(.24+u*.4+n*.35)+y)*mix(.22,.06,d))*a,0.,.75);o=vec4(vec3(1.+q*.05)*c0,c0);}`;

class GlassRenderer {
  private gl: WebGL2RenderingContext | null = null;
  private src: HTMLCanvasElement | null = null;
  private u: Record<string, WebGLUniformLocation | null> = {};
  private targets = new Set<GlassTarget>();
  private raf = 0;
  private dark = false;

  constructor() {
    if (typeof document === 'undefined') return;
    this.dark = document.documentElement.dataset.theme === 'dark';
    this.init();
    new MutationObserver(() => {
      const next = document.documentElement.dataset.theme === 'dark';
      if (next !== this.dark) {
        this.dark = next;
        for (const t of this.targets) t.dirty = true;
        this.wake();
      }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  }

  private init() {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
    if (!gl) return;
    const mk = (type: number, code: string) => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, code);
      gl.compileShader(sh);
      return gl.getShaderParameter(sh, gl.COMPILE_STATUS) ? sh : (gl.deleteShader(sh), null);
    };
    const vs = mk(gl.VERTEX_SHADER, VERT);
    const fs = mk(gl.FRAGMENT_SHADER, FRAG);
    const prog = vs && fs ? gl.createProgram() : null;
    if (!vs || !fs || !prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(prog);
    for (const k of 'sprhqdt') this.u[k] = gl.getUniformLocation(prog, k);
    this.src = c;
    this.gl = gl;
  }

  add(t: GlassTarget) {
    this.targets.add(t);
    t.dirty = true;
    this.wake();
  }
  remove(t: GlassTarget) {
    this.targets.delete(t);
  }
  wake() {
    if (!this.raf && this.gl) {
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.flush();
      });
    }
  }

  private flush() {
    const { gl, src, u } = this;
    if (!gl || !src) return;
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
      const rawR = getComputedStyle(t.host).borderTopLeftRadius;
      const rad = rawR.endsWith('%') ? (Math.min(w, h) * parseFloat(rawR)) / 100 : Math.min(parseFloat(rawR) || 0, Math.min(w, h) / 2);
      gl.viewport(0, 0, pw, ph);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform2f(u.s, w, h);
      gl.uniform1f(u.r, rad);
      gl.uniform2f(u.p, t.px, t.py);
      gl.uniform1f(u.h, t.hover);
      gl.uniform1f(u.q, t.press);
      gl.uniform1f(u.d, this.dark ? 1 : 0);
      gl.uniform1f(u.t, t.tinted ? 1 : 0);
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
export const getGlassRenderer = () => (singleton ??= new GlassRenderer());
