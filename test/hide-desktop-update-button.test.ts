import { describe, expect, it } from 'vitest'
import { hideOfficialDesktopUpdateButton, isOfficialDesktopUpdateButton } from '../src/client/notifications/hide-desktop-update-button.ts'

function button(options: { dataPhase?: boolean; ariaDisabled?: boolean; className?: string } = {}) {
  const attributes = new Set<string>()
  if (options.dataPhase) attributes.add('data-phase')
  if (options.ariaDisabled) attributes.add('aria-disabled')
  return { className: options.className, hasAttribute: (name: string) => attributes.has(name) }
}

describe('hide official desktop update button', () => {
  it('只认同一行里带 indicator class 和 aria-disabled 的官方桌面更新按钮', () => {
    expect(isOfficialDesktopUpdateButton(button({ ariaDisabled: true, className: 'VUhOWa_indicator' }), false)).toBe(true)
    expect(isOfficialDesktopUpdateButton(button({ ariaDisabled: true, className: 'VUhOWa_indicator' }), true)).toBe(false)
    expect(isOfficialDesktopUpdateButton(button({ dataPhase: true, ariaDisabled: true, className: 'VUhOWa_indicator' }), false)).toBe(false)
  })

  it('不隐藏同排第三方插件的按钮，也不认缺少官方特征的普通按钮', () => {
    expect(isOfficialDesktopUpdateButton(button({ className: 'dshRemoteAccountEntryButton' }), false)).toBe(false)
    expect(isOfficialDesktopUpdateButton(button({ ariaDisabled: true, className: 'dshRemoteAccountEntryButton' }), false)).toBe(false)
    expect(isOfficialDesktopUpdateButton(button({ ariaDisabled: true, className: 'VUhOWa_indicator' }), false)).toBe(true)
  })

  it('没有浏览器文档时安全返回卸载函数', () => {
    const stop = hideOfficialDesktopUpdateButton(undefined)
    expect(stop).toBeTypeOf('function')
    expect(() => stop()).not.toThrow()
  })
})
