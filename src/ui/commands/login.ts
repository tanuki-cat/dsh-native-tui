import { showChoice } from '../dialogs.js'
import type { CommandContext } from './context.js'
import { deepSeekLoginCommand } from './deepseek-login.js'

export async function loginCommand(ctx: CommandContext, args: string): Promise<void> {
  if (ctx.signal.aborted || ctx.isCurrent?.() === false) return
  if (args.trim() !== '') {
    ctx.notice('warning', '用法：/login，请在引导窗口选择登录平台。')
    return
  }
  const provider = await showChoice(ctx.tui, ctx.palette, '选择登录平台', [
    { value: 'codebuddy', label: 'CodeBuddy / WorkBuddy', description: '通过浏览器登录' },
    { value: 'codex', label: 'ChatGPT Codex', description: '通过浏览器或设备码登录' },
    { value: 'deepseek', label: 'DeepSeek 官方', description: '通过浏览器登录官方账号' },
  ], 'Enter 选择 · Esc 取消', ctx.signal)
  if (provider === undefined || ctx.signal.aborted || ctx.isCurrent?.() === false) return

  if (provider === 'deepseek') {
    await deepSeekLoginCommand(ctx)
    return
  }
  await ctx.runCommand('/' + provider + ' login')
}
