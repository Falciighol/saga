// Draws the step display's spectrum on the GPU, in plain WebGL2: a row of bars for each band of sound, all of them moved
// by one small shader. The part a grain plays is lit, and jumps as each grain starts. Space breaks the bars up and fans the
// bands out from the middle, lows at the bottom, and Ambient bends them and adds echoes that drift up and away.

import type { Palette } from '../../lib/theme'

/** The picture's size: bars across the cell, and bands from low to high. */
export const COLUMNS = 400
export const BANDS = 22
/** Echoes drawn behind the bars at any Ambient. */
const ECHOES = 7
/** Pieces Space breaks the cell's bars into. */
const PIECES = 11
/** How fast the jump at the start of a grain is over, per second. */
const SETTLE = 9

const VERTEX = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uBefore, uAfter;
uniform float uMix, uFrom, uSize, uSpace, uAmbient, uTime, uHead, uEcho, uShake, uQuiet, uKick;
uniform vec2 uPixels;
uniform vec3 uLow, uHigh, uRest, uLight;
out vec2 vAt;
out vec4 vColor;
out vec2 vHalf;
out float vSoft;

float chance(float n) { return fract(sin(n * 127.1) * 43758.5453); }

void main() {
  int column = gl_InstanceID % ${COLUMNS}, row = gl_InstanceID / ${COLUMNS};
  float u = (float(column) + .5) / ${COLUMNS}., band = float(row) / ${BANDS - 1}., edge = .012;
  float level = mix(texelFetch(uBefore, ivec2(column, row), 0).r, texelFetch(uAfter, ivec2(column, row), 0).r, uMix);
  // The part that plays; the rest of the cell stays a plain waveform.
  float on = smoothstep(uFrom - 2. * edge, uFrom, u) * (1. - smoothstep(uFrom + uSize, uFrom + uSize + 2. * edge, u));

  // Space breaks the bars into lens shapes, and then each band's start at their own moment.
  float apart = .1 * uSpace + .9 * smoothstep(.3, .85, uSpace);
  float g = (u - uFrom) * ${PIECES}. + chance(band * 17. + 3.) * apart;
  float grain = floor(g), lens = mix(1., pow(max(0., sin(3.14159 * (g - grain))), .75), smoothstep(0., .45, uSpace));
  float r1 = chance(grain * 13.7 + band * 91.3) - .5, r2 = chance(grain * 5.1 + band * 37.7 + 2.) - .5;

  float fan = uSpace * on;
  float y = (band - .5) * 1.5 * fan + r1 * .16 * fan + r2 * uShake * .5 * on;
  float tall = level * mix(.6, mix(.12, 1.08, lens), on) * mix(1.22, .25, smoothstep(0., .8, uSpace) * on);
  float x = .5 + (u - .5) * (1. - .045 * band * fan);

  // Ambient: the flanger bends the bands, and each echo is further up, further on and softer.
  x += sin(band * 7. + u * 11. - uTime * 1.5) * .007 * uAmbient * on * (1. + uEcho * .8) + r2 * uShake * .012 * on;
  x += uEcho * .017 * uAmbient * (.4 + band);
  y += uEcho * (.025 + .05 * band) * uAmbient;
  tall *= 1. + uEcho * .1;

  // A grain starting, and the spot being read.
  tall *= 1. + .28 * uKick * on;
  float lit = uHead < 0. ? 0. : exp(-pow((u - uHead) * 26., 2.)) * on;
  tall *= 1. + .3 * lit;

  float wide = uPixels.x / ${COLUMNS}. * .27 * (1. + uEcho * 1.5 * uAmbient);
  vec2 size = vec2(wide, max(wide, tall * uPixels.y * .43));
  // Bands on top of each other add up, so they're faint until Space takes them apart.
  float clear = smoothstep(.02, .7, uSpace) * on;
  float alpha = mix(mix(.13, .15, on), .82, clear) * smoothstep(.004, .03, level);
  if (uEcho > 0.) alpha = uAmbient * pow(.74, uEcho) * mix(.03, .13, clear) * on * smoothstep(.01, .06, level);
  vec3 color = mix(uLow, mix(uHigh, uLight, .45), clamp(band * band * 1.15 + r1 * .25 * uSpace, 0., 1.));
  color = mix(color, uLight, max(lit * .75, uKick * .35));
  color = mix(uRest, color, on * (1. - uQuiet));
  alpha *= 1. - .55 * uQuiet * on;

  vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.;
  vAt = corner * (size + 1.5);
  gl_Position = vec4((vec2(x, y * .43 + .455) * uPixels + vAt) / uPixels * 2. - 1., 0., 1.);
  vHalf = size;
  vColor = vec4(color, alpha);
  vSoft = uEcho * uAmbient;
}`

/** A bar with round ends, softer the further away its echo is. */
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 vAt;
in vec4 vColor;
in vec2 vHalf;
in float vSoft;
out vec4 color;
void main() {
  float out_ = length(vec2(vAt.x, max(abs(vAt.y) - (vHalf.y - vHalf.x), 0.)));
  float a = 1. - smoothstep(vHalf.x - .7 - vSoft, vHalf.x + .7 + vSoft, out_);
  color = vec4(vColor.rgb, 1.) * vColor.a * a;
}`

/** What the display shows, and what it moves towards. */
export interface Shape {
  /** Where the part that's heard begins and how much of the cell it is, 0–1. */
  from: number
  size: number
  space: number
  ambient: number
  /** 1 when the step makes no sound. */
  quiet: number
}

type Moved = keyof Shape | 'mix'
/** How hard each value is pulled to where it should be. The part follows the pointer; Space is loose, and overshoots. */
const STIFF: Record<Moved, number> = { from: 900, size: 900, space: 150, ambient: 260, quiet: 260, mix: 260 }
const LOOSE = 0.62
/** Closer than this it has arrived. */
const NEAR = 0.0008

/** Any CSS color as three 0–1 numbers. */
function rgb(color: string): [number, number, number] {
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.fillStyle = color
  // Reading it back gives "#rrggbb" for every opaque color.
  const n = parseInt(ctx.fillStyle.slice(1), 16)
  return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}

const UNIFORMS = [
  ...['uBefore', 'uAfter', 'uMix', 'uFrom', 'uSize', 'uSpace', 'uAmbient', 'uTime', 'uHead', 'uEcho', 'uShake', 'uQuiet', 'uKick'],
  ...['uPixels', 'uLow', 'uHigh', 'uRest', 'uLight']
] as const

export class SpectrumGl {
  private gl: WebGL2RenderingContext
  private uniforms: Record<string, WebGLUniformLocation | null> = {}
  private now: Record<Moved, number> = { from: 0, size: 1, space: 0, ambient: 0, quiet: 0, mix: 1 }
  private speed: Record<Moved, number> = { from: 0, size: 0, space: 0, ambient: 0, quiet: 0, mix: 0 }
  private picture: Uint8Array | null = null
  /** Something has been shown, so the next change is a move. */
  private settled = false
  /** How far the bars are shaken out of place, how high they still jump, and how much longer the echoes drift, in seconds. */
  private shake = 0
  private jump = 0
  private awake = 0
  private time = 0
  private changed = true
  private headShown = false

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl
  }

  /** Null where there's no WebGL2, or it can't draw this. */
  static on(canvas: HTMLCanvasElement): SpectrumGl | null {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false })
    if (!gl) return null
    const program = gl.createProgram()
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT]
    ] as const) {
      const shader = gl.createShader(type)
      if (!shader) return null
      gl.shaderSource(shader, source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null
    gl.useProgram(program)
    gl.bindVertexArray(gl.createVertexArray())
    const drawn = new SpectrumGl(gl)
    for (const name of UNIFORMS) drawn.uniforms[name] = gl.getUniformLocation(program, name)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    for (const unit of [0, 1]) {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, COLUMNS, BANDS, 0, gl.RED, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    }
    gl.uniform1i(drawn.uniforms.uBefore, 0)
    gl.uniform1i(drawn.uniforms.uAfter, 1)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    return drawn
  }

  recolor({ accentWave, accentInk, wave2, text }: Palette) {
    const { gl, uniforms } = this
    gl.uniform3fv(uniforms.uLow, rgb(accentWave))
    gl.uniform3fv(uniforms.uHigh, rgb(accentInk))
    gl.uniform3fv(uniforms.uRest, rgb(wave2))
    gl.uniform3fv(uniforms.uLight, rgb(text))
    this.changed = true
  }

  /** Gives the GPU's memory back at once. */
  end() {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  resize(width: number, height: number) {
    this.gl.viewport(0, 0, width, height)
    this.gl.uniform2f(this.uniforms.uPixels, width, height)
    this.changed = true
  }

  /** Shows another cell: its picture takes over from the last one's. */
  show(picture: Uint8Array) {
    if (picture === this.picture) return
    const { gl } = this
    const load = (unit: number, data: Uint8Array) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, COLUMNS, BANDS, gl.RED, gl.UNSIGNED_BYTE, data)
    }
    // The first one grows out of nothing.
    load(0, this.picture ?? new Uint8Array(COLUMNS * BANDS))
    load(1, picture)
    this.picture = picture
    this.now.mix = 0
    this.speed.mix = 0
    this.changed = true
  }

  /** A knob was turned by this much of its range: the bars are shaken loose, and the echoes drift for a moment. */
  poke(knob: 'grains' | 'size' | 'space' | 'ambient', by: number) {
    if (knob !== 'ambient') this.shake = Math.min(0.55, this.shake + by * (knob === 'grains' ? 5 : 2))
    this.awake = Math.max(this.awake, knob === 'ambient' || this.now.ambient > 0.02 ? 2.2 : 0.6)
  }

  /** A grain starts: the part it plays jumps, and settles before a slow next one. */
  kick() {
    this.jump = 1
  }

  /**
   * Moves everything towards `to` by `seconds` and draws it. `head` is the spot being read, 0–1, or null. `playing` keeps the
   * echoes drifting, and `calm` (reduced motion) goes straight there. Returns false once it has come to rest.
   */
  frame(to: Shape, seconds: number, { head, playing, calm }: { head: number | null; playing: boolean; calm: boolean }): boolean {
    let moving = false
    const goals: Record<Moved, number> = { ...to, mix: 1 }
    for (const key of Object.keys(goals) as Moved[]) {
      const goal = goals[key]
      if (calm || !this.settled) {
        moving ||= this.now[key] !== goal
        this.now[key] = goal
        this.speed[key] = 0
        continue
      }
      const stiff = STIFF[key]
      const damping = 2 * Math.sqrt(stiff) * (key === 'space' ? LOOSE : 1)
      // In small steps, so a slow frame doesn't throw it past where it's going.
      for (let i = 0; i < 4; i++) {
        this.speed[key] += ((goal - this.now[key]) * stiff - this.speed[key] * damping) * (seconds / 4)
        this.now[key] += this.speed[key] * (seconds / 4)
      }
      if (Math.abs(goal - this.now[key]) > NEAR || Math.abs(this.speed[key]) > NEAR * 6) moving = true
      else if (this.now[key] !== goal) {
        this.now[key] = goal
        this.speed[key] = 0
        this.changed = true
      }
    }
    this.settled = true

    if (calm) this.shake = this.awake = this.jump = 0
    this.jump *= Math.exp(-seconds * SETTLE)
    if (this.jump > 0.01) moving = true
    else this.jump = 0
    this.shake *= Math.exp(-seconds * 6)
    if (this.shake > 0.004) moving = true
    else this.shake = 0
    if (playing && to.ambient > 0 && !calm) this.awake = Math.max(this.awake, 0.4)
    this.awake = Math.max(0, this.awake - seconds)
    if (this.awake > 0 && this.now.ambient > 0.008) {
      this.time += seconds * Math.min(1, this.awake * 2)
      moving = true
    }

    if (moving || this.changed || head != null || this.headShown) this.draw(head)
    this.changed = false
    this.headShown = head != null
    return moving || head != null
  }

  private draw(head: number | null) {
    const { gl, uniforms, now } = this
    const clamp = (v: number) => Math.max(0, Math.min(1, v))
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (!this.picture) return
    gl.uniform1f(uniforms.uMix, clamp(now.mix))
    gl.uniform1f(uniforms.uFrom, now.from)
    gl.uniform1f(uniforms.uSize, now.size)
    gl.uniform1f(uniforms.uSpace, Math.max(0, now.space))
    gl.uniform1f(uniforms.uAmbient, Math.max(0, now.ambient))
    gl.uniform1f(uniforms.uTime, this.time)
    gl.uniform1f(uniforms.uHead, head ?? -1)
    gl.uniform1f(uniforms.uShake, this.shake)
    gl.uniform1f(uniforms.uKick, this.jump)
    gl.uniform1f(uniforms.uQuiet, clamp(now.quiet))
    // The furthest echo first, so the bars themselves are on top.
    for (let echo = now.ambient > 0.008 ? ECHOES : 0; echo >= 0; echo--) {
      gl.uniform1f(uniforms.uEcho, echo)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, COLUMNS * BANDS)
    }
  }
}
