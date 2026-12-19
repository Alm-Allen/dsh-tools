export const SWEEP_MS = 1200
const EASE_POWER = 4.3
const BAND = 21
const SHINE = .84
export const REFRACTION_SCALE = 12
const BORDER_SECONDS = 3.6

function smooth(ratio: number): number {
  const t = Math.max(0, Math.min(1, ratio))
  return t * t * (3 - 2 * t)
}

function glow(distance: number): number {
  return 1 / (1 + distance * distance) ** 2
}

interface RippleLayout {
  width: number
  height: number
  buttonX: number
  buttonY: number
  corner: number
  cornerShape: string
  light: boolean
}

// 距离图的 R 存波峰到达位置，G、B 存折射方向。每帧只需更新 SVG 的 256 项斜率表
export function createRipple(
  { width, height, buttonX, buttonY, corner, cornerShape, light }: RippleLayout,
  picture: Pick<ImageData, 'width' | 'height' | 'data'>, field: Uint8ClampedArray | undefined, palette: Uint8ClampedArray,
): (elapsedMs: number) => number[] | undefined {
  const { width: columns, height: rows, data: pixels } = picture
  const distance = new Float32Array(columns * rows)
  const colors = new Uint16Array(distance.length)
  const stretch = Math.max(1, Math.min(3.2, width / height * .52))
  const halfTop = width / 2 - corner
  // CSS superellipse(k) 的幂为 2^k。四角共用一段轮廓，按法线量线宽，按弧长取色
  const power = cornerShape === 'squircle' ? 4 : 2 ** Number(cornerShape.match(/superellipse\(([\d.]+)\)/)?.[1] ?? 1)
  const segments = []
  let arcEnd = halfTop
  let lastX = corner
  let lastY = 0
  const segmentCount = corner > 0 ? 48 : 0
  for (let i = 1; i <= segmentCount; i++) {
    const angle = i / segmentCount * Math.PI / 2
    const sin = Math.sin(angle)
    const cos = Math.cos(angle)
    const radius = corner / (sin ** power + cos ** power) ** (1 / power)
    const x = corner - radius * sin
    const y = corner - radius * cos
    const length = Math.hypot(lastX - x, y - lastY)
    segments.push({ x: lastX, y: lastY, tx: (x - lastX) / length, ty: (y - lastY) / length, start: arcEnd })
    arcEnd += length
    lastX = x
    lastY = y
  }
  const quarter = arcEnd + height / 2 - corner
  const borderPixels: number[] = []
  const borderPosition: number[] = []
  const borderOpacity: number[] = []
  let limit = 0
  for (let column = 0; column < columns; column++) {
    const x = (column + .5) * width / columns
    const u = Math.min(x, width - x)
    const bend = 1 + (stretch - 1) * smooth((buttonX - x - 70) / (width * .46))
    const dx = x - buttonX
    for (let row = 0; row < rows; row++) {
      const p = row * columns + column
      const y = (row + .5) * height / rows
      const v = Math.min(y, height - y)
      let inset = Math.min(u, v)
      let arc = v < u ? width / 2 - u : quarter - (height / 2 - v)
      if (u < corner && v < corner) {
        for (const segment of segments) {
          const du = u - segment.x
          const dv = v - segment.y
          const depth = du * segment.ty - dv * segment.tx
          if (depth >= inset) continue
          inset = depth
          arc = segment.start + du * segment.tx + dv * segment.ty
        }
      }
      if (inset > 16 && !field) continue
      const dy = (y - buttonY) * bend
      const radius = Math.hypot(dx, dy)
      distance[p] = radius
      // 画布按卡片圆角裁剪，外接矩形的尖角不能延长扫过时间
      if (inset >= 0) limit = Math.max(limit, radius)
      const tint = (x / width - .7 * (y / height - .85)) / 1.49
      colors[p] = Math.round(1023 * Math.max(0, Math.min(1, tint))) * 4
      if (field) {
        const normalY = dy * bend + .23 * radius * Math.sin(.037 * x + .028 * y)
        const length = Math.hypot(dx, normalY) || 1
        field[4 * p + 1] = 127.5 * (1 + dx / length)
        field[4 * p + 2] = 127.5 * (1 + normalY / length)
        field[4 * p + 3] = 255
      }

      // 从上边中点按顺时针弧长取色，圆角和直边流速相同
      if (inset > 16) continue
      if (y > height / 2) arc = 2 * quarter - arc
      if (x < width / 2) arc = 4 * quarter - arc
      borderPixels.push(p)
      borderPosition.push(arc / (4 * quarter))
      const halo = (light ? .18 : .34) * (1 - Math.max(0, inset) / 16) ** 3
      borderOpacity.push(Math.min(1, smooth((2.5 - inset) / 1.1) + halo))
    }
  }

  if (field) {
    for (let p = 0; p < distance.length; p++) {
      distance[p] = Math.min(limit, distance[p])
      field[p * 4] = distance[p] * 255 / limit
    }
  }
  const profile = new Uint8ClampedArray(Math.ceil(limit * 2) + 1)
  const highlight = new Float32Array(profile.length)
  const slope = new Array<number>(256)
  let wasCrossing = false

  return elapsedMs => {
    const t = field ? Math.min(1, elapsedMs / SWEEP_MS) : 1
    const crossing = t < 1
    const forward = t ** EASE_POWER
    const progress = forward / (forward + (1 - t) ** EASE_POWER)
    const front = limit * progress
    if (crossing) {
      const settle = smooth((1 - t) / .16)
      const strength = SHINE * (light ? .68 : 1) * (.35 + .65 * smooth(t / .2)) * settle
      const refraction = smooth(t / .18) * settle
      for (let i = 0; i < profile.length; i++) {
        const offset = (i * .5 - front) / BAND
        profile[i] = 255 * strength * (.62 * glow(offset * 1.2) + .32 * glow(offset * .57))
        highlight[i] = (light ? .19 : .58) * glow(offset * 5)
      }
      for (let p = 0; p < distance.length; p++) {
        const i = Math.round(distance[p] * 2)
        const target = p * 4
        pixels[target + 3] = profile[i]
        if (!profile[i]) continue
        for (let c = 0; c < 3; c++) {
          const channel = palette[colors[p] + c]
          pixels[target + c] = channel + (255 - channel) * highlight[i]
        }
      }
      for (let i = 0; i < slope.length; i++) {
        const offset = (i * limit / 255 - front) / BAND
        const deflection = offset * Math.exp(.5 - .5 * offset * offset)
        slope[i] = Math.abs(offset) >= 4 ? .5 : .5 - .5 * deflection * refraction
      }
    }
    if (!crossing && wasCrossing) pixels.fill(0)
    wasCrossing = crossing

    const flow = elapsedMs / (1000 * BORDER_SECONDS)
    const blend = smooth((progress - .66) / .34)
    for (let i = 0; i < borderPixels.length; i++) {
      const p = borderPixels[i]
      const contact = crossing ? smooth((front - distance[p] + 8) / 8) : 1
      const target = p * 4
      const alpha = borderOpacity[i] * contact
      if (crossing && pixels[target + 3] >= alpha * 255) continue
      const phase = borderPosition[i] - flow
      const ramp = 1 - Math.abs(2 * (phase - Math.floor(phase)) - 1)
      const moving = Math.round(1023 * ramp) * 4
      for (let c = 0; c < 3; c++) {
        pixels[target + c] = palette[colors[p] + c] * (1 - blend) + palette[moving + c] * blend
      }
      pixels[target + 3] = alpha * 255
    }
    return crossing ? slope : undefined
  }
}
