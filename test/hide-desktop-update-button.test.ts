import { describe, expect, it } from 'vitest'
import { hideOfficialDesktopUpdateButton, isOfficialDesktopUpdateButton } from '../src/client/notifications/hide-desktop-update-button.ts'

function button(dataPhase: boolean) {
  return { hasAttribute: (name: string) => name === 'data-phase' && dataPhase }
}

describe('hide official desktop update button', () => {
  it('只认同一行里不是设置入口、也不是连接指示器的按钮', () => {
    expect(isOfficialDesktopUpdateButton(button(false), false)).toBe(true)
    expect(isOfficialDesktopUpdateButton(button(false), true)).toBe(false)
    expect(isOfficialDesktopUpdateButton(button(true), false)).toBe(false)
  })

  it('没有浏览器文档时安全返回卸载函数', () => {
    const stop = hideOfficialDesktopUpdateButton(undefined)
    expect(stop).toBeTypeOf('function')
    expect(() => stop()).not.toThrow()
  })
})

