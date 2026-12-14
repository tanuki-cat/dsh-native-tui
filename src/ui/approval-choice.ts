import { Text, isKeyRelease, matchesKey, stripTerminalSequences, truncateToWidth, visibleWidth, type TUI } from '@earendil-works/pi-tui'
import type { ChoiceItem } from './dialogs.js'
import { literalToolText } from './tool-output.js'
import type { Palette } from './theme.js'
import { ChoiceList } from './choice-list.js'

export interface ApprovalSummary {
  readonly heading: string
  readonly action?: string
  readonly detail?: string
  readonly cwd?: string
}

/** Optional remember toggle and the alternate action labels it selects. */
export interface ApprovalRememberChoice {
  readonly label: string
  readonly checked: boolean
  readonly checkedItems: readonly ChoiceItem[]
  readonly onToggle?: (checked: boolean) => void
}

/** Optional state preserved across approval overlays opened from full details. */
export interface ApprovalChoiceOptions {
  readonly remember?: ApprovalRememberChoice
  readonly selected?: string
  readonly onSelectionChange?: (value: string) => void
}

/** Numbered approval actions; number keys focus an action and Enter confirms it. */
export function showApprovalChoice(
  tui: TUI, palette: Palette, summary: ApprovalSummary, items: readonly ChoiceItem[], signal?: AbortSignal,
  options?: ApprovalChoiceOptions,
): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { resolve(undefined); return }
    let handle: ReturnType<TUI['showOverlay']> | undefined
    let settled = false
    const finish = (value?: string): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      handle?.hide()
      resolve(value)
    }
    const abort = (): void => { finish() }
    let remembered = options?.remember?.checked ?? false
    let activeItems = remembered && options?.remember !== undefined ? options.remember.checkedItems : items
    let selectedValue = options?.selected
    const makeList = (): ChoiceList => {
      const list = new ChoiceList(activeItems.map((item, index) => ({
        value: item.value, label: (index + 1) + '. ' + literalToolText(item.label),
      })), activeItems.length, palette)
      const selectedIndex = selectedValue === undefined ? 0 : activeItems.findIndex(item => item.value === selectedValue)
      if (selectedIndex >= 0) list.setSelectedIndex(selectedIndex)
      list.onSelect = item => { finish(item.value) }
      list.onCancel = abort
      list.onSelectionChange = item => {
        selectedValue = item.value
        options?.onSelectionChange?.(item.value)
      }
      return list
    }
    let list = makeList()
    const fields = [
      { text: summary.heading, style: (text: string) => palette.bold(palette.warning(text)) },
      ...(summary.action === undefined ? [] : [{ text: summary.action, style: palette.accent }]),
      ...(summary.detail === undefined ? [] : [{ text: 'Reason: ' + summary.detail, style: palette.dim }]),
      ...(summary.cwd === undefined ? [] : [{ text: 'cwd ' + summary.cwd, style: palette.dim }]),
    ]
    const component = {
      render(width: number): string[] {
        const inset = Math.min(2, Math.max(0, width - 1))
        const inner = Math.max(1, width - inset * 2)
        const rememberRows = options?.remember === undefined ? 0 : 1
        const budget = Math.max(1, Math.floor((tui.terminal?.rows ?? 30) * 0.8) - activeItems.length - 5 - rememberRows)
        const title = fields.flatMap((field, index) => {
          const lines = new Text(field.style(literalToolText(field.text)), 0, 0).render(inner)
          const limit = index === 0 ? 1 : 2
          return lines.length <= limit ? lines : [...lines.slice(0, limit - 1), truncateToWidth(lines[limit - 1] ?? '', inner, '…')]
        })
        const shown = title.length > budget && budget > 2
          ? [...title.slice(0, budget - 1), palette.dim('… View full request details')]
          : title.slice(0, budget)
        const remember = options?.remember === undefined ? []
          : [(remembered ? '[x] ' : '[ ] ') + literalToolText(options.remember.label)]
        const hint = '↑↓ / number selects · Enter confirms' + (options?.remember === undefined ? '' : ' · r toggle remember') + ' · Esc cancels'
        const lines = [palette.dim('─'.repeat(inner)), ...shown, ...remember, '', ...list.render(inner),
          palette.dim(hint), palette.dim('─'.repeat(inner))]
        return lines.map(line => {
          const clipped = truncateToWidth(line, inner, '…')
          const padded = ' '.repeat(inset) + clipped + ' '.repeat(Math.max(0, width - inset - visibleWidth(clipped)))
          const styled = palette.dialogBand(truncateToWidth(padded, width, '…'))
          return palette.plain ? stripTerminalSequences(styled) : styled
        })
      },
      handleInput(data: string): void {
        if (isKeyRelease(data)) return
        if (options?.remember !== undefined && (data === 'r' || data === 'R' || matchesKey(data, 'space'))) {
          remembered = !remembered
          options.remember.onToggle?.(remembered)
          activeItems = remembered ? options.remember.checkedItems : items
          list = makeList()
          tui.requestRender()
          return
        }
        const number = /^[1-9]$/u.test(data) ? Number(data) : 0
        if (number > 0 && number <= activeItems.length) {
          list.setSelectedIndex(number - 1)
          selectedValue = activeItems[number - 1]?.value
          if (selectedValue !== undefined) options?.onSelectionChange?.(selectedValue)
          tui.requestRender()
        } else list.handleInput(data)
      },
      invalidate(): void { list.invalidate() },
    }
    try {
      handle = tui.showOverlay(component, { width: 88, maxHeight: '80%', anchor: 'bottom-center' })
      signal?.addEventListener('abort', abort, { once: true })
      if (Boolean(signal?.aborted)) abort()
    } catch (error) { signal?.removeEventListener('abort', abort); handle?.hide(); reject(error) }
  })
}
