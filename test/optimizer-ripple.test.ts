import { describe, expect, it } from 'vitest'
import { createRipple } from '../src/client/prompt-optimizer/ripple.ts'

function ripple(light: boolean, reduced = false) {
  const width = 600
  const height = 120
  const layout = { width, height, buttonX: 540, buttonY: 96, corner: 18, cornerShape: 'round', light }
  const data = new Uint8ClampedArray(width * height * 4)
  const field = reduced ? undefined : new Uint8ClampedArray(data.length)
  const palette = Uint8ClampedArray.from({ length: 4096 }, (_, i) => i / 16)
  const draw = createRipple(layout, { width, height, data }, field, palette)
  const alpha = (x: number, y: number) => data[(y * width + x) * 4 + 3]
  return { draw, alpha, data, field }
}

describe('optimizer ripple', () => {
  it.each(['round', 'superellipse(1.5)'])('matches the straight stroke at all four %s corners', cornerShape => {
    const width = 160
    const height = 80
    const corner = 28
    const scale = 4
    const data = new Uint8ClampedArray(width * height * scale * scale * 4)
    const draw = createRipple({ width, height, buttonX: 120, buttonY: 60, corner, cornerShape, light: true },
      { width: width * scale, height: height * scale, data }, undefined, new Uint8ClampedArray(4096))
    draw(1200)
    const alpha = (x: number, y: number) => data[(Math.floor(y * scale) * width * scale + Math.floor(x * scale)) * 4 + 3]
    const diagonal = corner * (1 - 2 ** (-1 / (cornerShape === 'round' ? 2 : 2 ** 1.5)))
    for (const depth of [1.25, 2.75]) {
      const d = diagonal + depth / Math.SQRT2
      for (const x of [d, width - d]) {
        for (const y of [d, height - d]) expect(Math.abs(alpha(x, y) - alpha(width / 2, depth))).toBeLessThan(5)
      }
    }
  })

  it.each([true, false])('lights only reached edges and refracts a single crest (light=%s)', light => {
    const { draw, alpha, field } = ripple(light)
    draw(0)
    expect(alpha(540, 96)).toBeGreaterThan(0)
    expect(alpha(0, 60)).toBe(0)
    const slope = draw(600)!
    expect(alpha(599, 60)).toBe(255)
    expect(alpha(0, 60)).toBe(0)
    expect(alpha(540, 96)).toBe(0)
    expect(Math.min(...slope)).toBeLessThan(.1)
    expect(Math.max(...slope)).toBeGreaterThan(.9)
    expect(slope[0]).toBe(.5)
    expect(slope[255]).toBe(.5)
    const crest = Array.from({ length: 520 }, (_, x) => alpha(x + 20, 96))
    expect(crest.filter((opacity, x) => opacity > 60 && crest[x - 1] <= 60)).toHaveLength(1)
    const peakX = 20 + crest.indexOf(Math.max(...crest))
    expect(Math.abs(field![(96 * 600 + peakX) * 4] - 127.5)).toBeLessThan(2)
  })

  it('completes the sweep in 1200 ms and circulates only the border every 3.6 seconds', () => {
    const { draw, alpha, data } = ripple(false)
    expect(draw(1199)).toBeDefined()
    expect(draw(1200)).toBeUndefined()
    const start = data.slice(300 * 4, 301 * 4)
    for (const [x, y] of [[0, 60], [599, 60], [300, 0], [300, 119], [5, 5]]) expect(alpha(x, y)).toBeGreaterThan(200)
    for (const time of [2100, 4800, 30000]) {
      expect(draw(time)).toBeUndefined()
      expect(alpha(300, 60)).toBe(0)
      expect(alpha(540, 96)).toBe(0)
      if (time === 2100) expect(data.slice(300 * 4, 301 * 4)).not.toEqual(start)
      if (time === 4800) expect(data.slice(300 * 4, 301 * 4)).toEqual(start)
    }
  })

  it('can skip the sweep and displacement map for reduced motion', () => {
    const { draw, alpha } = ripple(true, true)
    expect(draw(0)).toBeUndefined()
    expect(alpha(540, 96)).toBe(0)
    expect(alpha(0, 60)).toBe(255)
  })
})
