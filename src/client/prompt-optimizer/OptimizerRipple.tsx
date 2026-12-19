import { useId, useLayoutEffect, useRef } from 'react'
import { createRipple, REFRACTION_SCALE, SWEEP_MS } from './ripple.ts'

export function OptimizerRipple({ active }: { active: boolean }): React.JSX.Element | null {
  const id = useId()
  const svg = useRef<SVGSVGElement>(null)
  const fading = useRef<HTMLCanvasElement>()

  useLayoutEffect(() => {
    if (!active) {
      const canvas = fading.current
      if (!canvas) return
      // 请求结束立即恢复编辑，边框按 Demo 的临界阻尼曲线独立淡出
      const opacity = Array.from({ length: 22 }, (_, i) => {
        const t = 2 * Math.PI * i * 20 / 310
        return (1 + t) * Math.exp(-t)
      })
      const fade = canvas.animate({ opacity }, 420)
      fade.onfinish = () => canvas.remove()
      return () => {
        fade.cancel()
        canvas.remove()
        fading.current = undefined
      }
    }
    const defs = svg.current
    const button = defs?.closest('button')
    const card = button?.closest<HTMLElement>('[data-composer-card]')
    const editor = card?.querySelector<HTMLElement>('[data-composer-input]')
    if (!defs || !button || !card || !editor) return

    const canvas = document.createElement('canvas')
    const texture = document.createElement('canvas')
    const context = canvas.getContext('2d')
    const brush = texture.getContext('2d')
    if (!context || !brush) return

    texture.width = 1024
    texture.height = 1
    const ink = brush.createLinearGradient(0, 0, texture.width, 0)
    ink.addColorStop(0, '#3185f6')
    ink.addColorStop(.55, '#795cf2')
    ink.addColorStop(1, '#e35294')
    brush.fillStyle = ink
    brush.fillRect(0, 0, texture.width, 1)
    const palette = brush.getImageData(0, 0, texture.width, 1).data

    // 画布在卡片背景与文字之间，随宿主滚动和裁剪，不跨越菜单和其他会话
    const isolation = card.style.isolation
    card.style.isolation = 'isolate'
    canvas.setAttribute('aria-hidden', 'true')
    Object.assign(canvas.style, {
      position: 'absolute', inset: '0', width: '100%', height: '100%', borderRadius: 'inherit', pointerEvents: 'none', zIndex: '-1',
    })
    canvas.style.setProperty('corner-shape', 'inherit')
    card.append(canvas)

    // 输入滚动区和工具栏分属不同坐标系，两者共用卡片的距离图，各自平移到局部原点
    const filters = defs.querySelectorAll('filter')
    const surfaces = Array.from(card.children).filter((child): child is HTMLElement =>
      child instanceof HTMLElement && (child.contains(editor) || child.contains(button)))
    const lenses = surfaces.map((surface, index) => {
      const filter = filters[index]
      return {
        surface, original: surface.style.filter, url: `url("#${filter.id}")`,
        image: filter.querySelector('feImage')!, slope: filter.querySelector('feFuncR')!,
      }
    })
    const clearRefraction = () => {
      for (const { surface, original, url, image } of lenses) {
        if (surface.style.filter === url) surface.style.filter = original
        image.removeAttribute('href')
      }
    }
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    const startedAt = performance.now()
    let swept = motion.matches
    let frame = 0
    let draw: ((elapsed: number) => void) | undefined
    const render = (now: number) => {
      const elapsed = Math.max(0, now - startedAt)
      if (!draw) {
        const box = card.getBoundingClientRect()
        const origin = button.getBoundingClientRect()
        const { width, height } = box
        if (width < 2 || height < 2) return
        const style = getComputedStyle(card)
        const corner = Math.min(width / 2, height / 2, parseFloat(style.borderTopLeftRadius) || 0)
        const cornerShape = style.getPropertyValue('corner-top-left-shape') || style.getPropertyValue('corner-shape')
        const scale = Math.min(2, Math.max(1.25, devicePixelRatio), Math.sqrt(400000 / (width * height)))
        canvas.width = Math.round(width * scale)
        canvas.height = Math.round(height * scale)
        const picture = context.createImageData(canvas.width, canvas.height)
        const field = !swept && elapsed < SWEEP_MS ? brush.createImageData(canvas.width, canvas.height) : undefined
        const update = createRipple({
          width, height, corner, cornerShape, light: !document.body.hasAttribute('data-ds-dark-theme'),
          buttonX: origin.left + origin.width / 2 - box.left, buttonY: origin.top + origin.height / 2 - box.top,
        }, picture, field?.data, palette)
        let refracting = false
        if (field) {
          texture.width = canvas.width
          texture.height = canvas.height
          brush.putImageData(field, 0, 0)
          const href = texture.toDataURL()
          for (const { surface, image, url } of lenses) {
            const bounds = surface.getBoundingClientRect()
            image.setAttribute('x', String(box.left - bounds.left))
            image.setAttribute('y', String(box.top - bounds.top))
            image.setAttribute('width', String(width))
            image.setAttribute('height', String(height))
            image.setAttribute('href', href)
            surface.style.filter = url
          }
          refracting = true
        }
        draw = time => {
          const slope = update(time)
          if (slope) {
            const values = slope.join(' ')
            for (const lens of lenses) lens.slope.setAttribute('tableValues', values)
          } else {
            swept = true
            if (refracting) {
              clearRefraction()
              refracting = false
            }
          }
          context.putImageData(picture, 0, 0)
        }
      }
      draw(motion.matches ? 0 : elapsed)
      if (!motion.matches) frame = requestAnimationFrame(render)
    }
    const resize = () => {
      cancelAnimationFrame(frame)
      clearRefraction()
      draw = undefined
      frame = requestAnimationFrame(render)
    }
    const observer = new ResizeObserver(resize)
    observer.observe(card)
    const theme = new MutationObserver(resize)
    theme.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    motion.addEventListener('change', resize)
    return () => {
      observer.disconnect()
      theme.disconnect()
      motion.removeEventListener('change', resize)
      cancelAnimationFrame(frame)
      clearRefraction()
      card.style.isolation = isolation
      if (swept && !motion.matches) {
        canvas.style.zIndex = '0'
        fading.current = canvas
      } else canvas.remove()
    }
  }, [active])

  useLayoutEffect(() => () => { fading.current?.remove() }, [])

  if (!active) return null
  return <svg ref={svg} width="0" height="0" aria-hidden="true" style={{ position: 'absolute', pointerEvents: 'none' }}>
    <defs>
      {['draft', 'toolbar'].map(name => <filter key={name} id={`${id}-${name}`} x="0" y="0" width="100%" height="100%"
        primitiveUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
        <feImage preserveAspectRatio="none" result="fieldMap" />
        <feColorMatrix in="fieldMap" values="0 1 0 0 0  0 0 1 0 0  0 0 0 0 0  0 0 0 1 0" result="normal" />
        <feComponentTransfer in="fieldMap" result="profile">
          <feFuncR type="table" tableValues="0.5 0.5" />
        </feComponentTransfer>
        <feColorMatrix in="profile" values="1 0 0 0 0  1 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="slope" />
        <feComposite in="normal" in2="slope" operator="arithmetic" k1="2" k2="-1" k3="-1" k4="1" />
        <feGaussianBlur stdDeviation="1.45" result="displacement" />
        <feDisplacementMap in="SourceGraphic" in2="displacement" scale={REFRACTION_SCALE} xChannelSelector="R" yChannelSelector="G" />
      </filter>)}
    </defs>
  </svg>
}
