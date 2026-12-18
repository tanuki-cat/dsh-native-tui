/**
 * One full-screen settings surface: pi-tui's `SettingsList` inside the shared
 * opaque dialog frame.
 *
 * The list owns search, keyboard navigation, value cycling, and submenus. This
 * wrapper adds the product-level chrome (a title that tracks staged edits, a
 * hint row) and resolves one action when the user leaves the surface. The
 * command layer owns what a value means and when it is persisted, so the same
 * wrapper serves the native terminal page and the Host namespace browser.
 *
 * @module dsh-native-tui/ui/settings-panel
 */

import {
  Input,
  SettingsList,
  Text,
  type Component,
  type SettingItem,
  type SelectList,
  type SettingsListTheme,
  type TUI,
} from '@earendil-works/pi-tui'
import type { ChoiceItem } from './dialogs.js'
import { bindAbort, dialogFrame, overlayRowLimit } from './dialogs.js'
import type { Palette } from './theme.js'
import { ChoiceList } from './choice-list.js'
import { selectionRows } from './selection-row.js'

/** Overlay height percentage `showSettingsPanel` opens with. */
const SETTINGS_OVERLAY_PERCENT = 90

/** Sentinel a field submenu returns to remove the saved override. */
export const SETTINGS_RESET = '\u0000reset'

/** How the user left one settings surface. */
export type SettingsPanelAction = 'save' | 'discard' | 'host' | 'close' | 'cancel'

/** One row the settings panel renders. */
export interface SettingsPanelItem {
  readonly id: string
  readonly label: string
  /** Static description, or a getter re-read on every frame while this row is selected. */
  readonly description?: string | (() => string)
  /** Current value text. */
  readonly value: string
  /** Cycle these values with Enter/Space. */
  readonly values?: readonly string[]
  /** Open this component when the row is activated. */
  readonly submenu?: SettingItem['submenu']
}

/** What the panel needs from its owner. */
export interface SettingsPanelSpec {
  /** Header text; called on every frame so it can report staged edits. */
  readonly title: () => string
  /** Guidance shown below the title; called on every frame so it can follow the draft state. */
  readonly guide?: () => string
  /** Hint row below the list; called on every frame. */
  readonly hint: string | (() => string)
  readonly items: readonly SettingsPanelItem[]
  /**
   * Apply one list change to the staged state.
   * @returns replacement value text, or undefined to keep what SettingsList set.
   */
  readonly onChange: (id: string, value: string) => string | undefined
}

/** Helpers the owner uses while building submenus. */
export interface SettingsPanelContext {
  /** Leave the surface with one action. */
  readonly finish: (action: SettingsPanelAction) => void
  /** Repaint after changing the title or item values. */
  readonly refresh: () => void
  readonly palette: Palette
}

function panelTheme(palette: Palette): SettingsListTheme {
  return {
    label: text => text,
    value: (text, selected) => selected ? text : palette.dim(text),
    description: text => palette.dim(text),
    cursor: '› ',
    hint: text => palette.dim(text),
  }
}

/** Component that frames a SettingsList and keeps its chrome in sync. */
class SettingsPanel implements Component {
  private readonly list: SettingsList
  private submenuOpen = false
  private readonly preferredItems: number
  constructor(
    private readonly tui: TUI,
    private readonly spec: SettingsPanelSpec,
    private readonly palette: Palette,
    private readonly onChange: (id: string, value: string) => void,
    private readonly onCancel: () => void,
  ) {
    this.preferredItems = Math.min(20, Math.max(1, spec.items.length))
    this.list = new SettingsList(
      spec.items.map(item => {
        let description: (() => string) | undefined
        if (typeof item.description === 'function') description = item.description
        else if (item.description !== undefined) {
          const text = item.description
          description = () => text
        }
        const mapped = {
          id: item.id,
          label: item.label,
          currentValue: item.value,
          ...(item.values === undefined ? {} : { values: [...item.values] }),
          ...(item.submenu === undefined ? {} : {
            submenu: (currentValue: string, done: (selectedValue?: string) => void) => {
              this.submenuOpen = true
              return item.submenu!(currentValue, value => {
                this.submenuOpen = false
                done(value)
              })
            },
          }),
        }
        if (description !== undefined) {
          Object.defineProperty(mapped, 'description', { enumerable: true, get: description })
        }
        return mapped
      }),
      this.preferredItems,
      panelTheme(palette),
      (id, value) => { onChange(id, value) },
      onCancel,
      { enableSearch: true },
    )
    // SettingsList owns its search field but exposes no options for its copy.
    // Fill the empty prompt so the blank top row reads as a filter box.
    const search = this.list as unknown as { searchInput?: Input }
    if (search.searchInput !== undefined) {
      Object.assign(search.searchInput, {
        prompt: 'search: ',
        placeholder: 'type to filter settings',
        placeholderStyle: (text: string) => palette.dim(text),
      })
    }
  }

  /** Replace one row's value after an owner-side normalization. */
  updateValue(id: string, value: string): void {
    this.list.updateValue(id, value)
  }

  /**
   * Fit as many rows as the overlay can actually show.
   *
   * The selected description and the built-in hint vary in height, so start
   * from the full item count and shrink until the rendered body fits. Keeping
   * a fixed row cap hid useful settings on tall terminals.
   */
  private fitList(inner: number, available: number): string[] {
    const target = this.list as unknown as { maxVisible: number }
    let visible = Math.min(this.preferredItems, this.spec.items.length)
    target.maxVisible = visible
    let rendered = this.list.render(inner)
    while (rendered.length > available && visible > 1) {
      visible -= 1
      target.maxVisible = visible
      rendered = this.list.render(inner)
    }
    return rendered
  }

  render(width: number): string[] {
    const inner = Math.max(1, width - 4)
    const title = new Text(this.spec.title(), 0, 0).render(inner)
    const guide = this.spec.guide?.()
    const guideRows = guide === undefined || guide === '' ? [] : new Text(this.palette.dim(guide), 0, 0).render(inner)
    const hintText = typeof this.spec.hint === 'function' ? this.spec.hint() : this.spec.hint
    const hint = new Text(this.palette.dim(hintText), 0, 0).render(inner)
    // Top/bottom borders, title+guide, and the panel's blank+hint rows.
    const chrome = 2 + title.length + guideRows.length + 1 + 1 + hint.length
    const available = Math.max(1, overlayRowLimit(this.tui.terminal?.rows, SETTINGS_OVERLAY_PERCENT) - chrome)
    const rendered = this.submenuOpen ? this.list.render(inner) : this.fitList(inner, available)
    const body = this.submenuOpen ? rendered : selectionRows(rendered, inner, this.palette.autocompleteSelection, '› ')
    return dialogFrame([
      ...title,
      ...guideRows,
      '',
      ...body,
      '',
      ...hint,
    ], width, this.palette)
  }

  handleInput(data: string): void { this.list.handleInput(data) }
  invalidate(): void { this.list.invalidate() }
}

/**
 * Show one settings surface until the user leaves it.
 * @param tui - terminal overlay surface.
 * @param palette - palette the panel renders with.
 * @param build - builds the title/items/hint; receives finish and refresh.
 * @param signal - command cancellation.
 * @returns the action, or undefined when cancelled/aborted.
 */
export function showSettingsPanel(
  tui: TUI,
  palette: Palette,
  build: (context: SettingsPanelContext) => SettingsPanelSpec,
  signal?: AbortSignal,
): Promise<SettingsPanelAction | undefined> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      resolve(undefined)
      return
    }
    let settled = false
    let handle: ReturnType<TUI['showOverlay']> | undefined
    let panel: SettingsPanel | undefined
    const finish = (action: SettingsPanelAction | undefined): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbort)
      handle?.hide()
      resolve(action)
    }
    const onAbort = (): void => { finish(undefined) }
    try {
      const spec = build({
        finish: action => { finish(action) },
        refresh: () => { tui.requestRender() },
        palette,
      })
      panel = new SettingsPanel(
        tui,
        spec,
        palette,
        (id, value) => {
          const next = spec.onChange(id, value)
          if (next !== undefined) panel?.updateValue(id, next)
          tui.requestRender()
        },
        () => { finish('cancel') },
      )
      handle = tui.showOverlay(panel, { width: 88, maxHeight: '90%', anchor: 'center' })
      handle.focus()
    }
    catch (error) {
      handle?.hide()
      reject(error)
      return
    }
    bindAbort(signal, onAbort)
  })
}

/** Component that owns a submenu SelectList and its chrome. */
class ChoiceSubmenu implements Component {
  private readonly list: SelectList
  constructor(
    private readonly title: string,
    items: readonly ChoiceItem[],
    private readonly hint: string,
    private readonly palette: Palette,
    onSelect: (value: string) => void,
    onCancel: () => void,
    selected?: string,
  ) {
    this.list = new ChoiceList(
      items,
      Math.min(10, Math.max(1, items.length)),
      palette,
    )
    if (selected !== undefined) {
      const index = items.findIndex(item => item.label === selected || item.value === selected)
      if (index >= 0) this.list.setSelectedIndex(index)
    }
    this.list.onSelect = item => { onSelect(item.value) }
    this.list.onCancel = () => { onCancel() }
  }

  render(width: number): string[] {
    return [
      ...new Text(this.palette.bold(this.title), 0, 0).render(width),
      '',
      ...this.list.render(width),
      '',
      ...new Text(this.palette.dim(this.hint), 0, 0).render(width),
    ]
  }

  handleInput(data: string): void { this.list.handleInput(data) }
  invalidate(): void { this.list.invalidate() }
}

/** Render a titled select list as a SettingsList submenu. */
export function settingsChoiceSubmenu(
  palette: Palette,
  title: string,
  items: readonly ChoiceItem[],
  onSelect: (value: string) => void,
  onCancel: () => void,
  hint = 'Enter selects · Esc back',
  selected?: string,
): Component {
  return new ChoiceSubmenu(title, items, hint, palette, onSelect, onCancel, selected)
}

/** Component that validates one text value and reports the error inline. */
class InputSubmenu implements Component {
  private readonly input: Input
  private error = ''
  constructor(
    private readonly title: string,
    private readonly hint: string,
    private readonly palette: Palette,
    placeholder: string,
    initialValue: string | undefined,
    private readonly validate: (value: string) => string | undefined,
    onSubmit: (value: string) => void,
    onCancel: () => void,
    private readonly details?: string,
  ) {
    this.input = new Input({ prompt: '› ', placeholder })
    if (initialValue !== undefined) {
      this.input.setValue(initialValue)
      // setValue places the cursor before the text; a prefilled field should
      // open at its end so typing extends the value.
      this.input.handleInput('\x05')
    }
    this.input.focused = true
    this.input.onSubmit = (raw) => {
      const value = raw.trim()
      const error = this.validate(value)
      if (error !== undefined) {
        this.error = error
        return
      }
      onSubmit(value)
    }
    this.input.onEscape = () => { onCancel() }
  }

  render(width: number): string[] {
    const detailRows = this.details === undefined || this.details === ''
      ? []
      : new Text(this.palette.dim(this.details), 0, 0).render(width)
    return [
      ...new Text(this.palette.bold(this.title), 0, 0).render(width),
      ...detailRows,
      '',
      ...this.input.render(width),
      ...(this.error === '' ? [] : ['', ...new Text(this.palette.error(this.error), 0, 0).render(width)]),
      '',
      ...new Text(this.palette.dim(this.hint), 0, 0).render(width),
    ]
  }

  handleInput(data: string): void { this.input.handleInput(data) }
  invalidate(): void { this.input.invalidate() }
}

/**
 * Render a titled text input as a SettingsList submenu.
 * @param options - current value, placeholder, hint, and validation.
 * @param options.details - optional context (default, recents, available ids) above the input.
 * @returns the submenu component.
 */
export function settingsInputSubmenu(options: {
  readonly palette: Palette
  readonly title: string
  readonly placeholder: string
  readonly hint: string
  readonly details?: string
  readonly initialValue?: string
  readonly validate?: (value: string) => string | undefined
  readonly onSubmit: (value: string) => void
  readonly onCancel: () => void
}): Component {
  return new InputSubmenu(
    options.title,
    options.hint,
    options.palette,
    options.placeholder,
    options.initialValue,
    options.validate ?? (() => undefined),
    options.onSubmit,
    options.onCancel,
    options.details,
  )
}
