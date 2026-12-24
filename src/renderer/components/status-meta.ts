import type { AuthType, SiteFaultInfo, SiteRunStatus, VerificationLevel } from '../../shared/types'

export type StatusTone = 'success' | 'warn' | 'danger' | 'info' | 'neutral'

export function getSiteStatusMeta(
  status?: SiteRunStatus,
  siteFault?: SiteFaultInfo
): { label: string; tone: StatusTone } {
  if (status === 'failed' && siteFault) {
    return { label: '站点侧故障', tone: 'warn' }
  }
  switch (status) {
    case 'success':
      return { label: '已签到', tone: 'success' }
    case 'already_signed':
      return { label: '今日已签', tone: 'success' }
    case 'checking_auth':
      return { label: '身份预检中', tone: 'info' }
    case 'navigating':
      return { label: '访问页面中', tone: 'info' }
    case 'logging_in':
      return { label: '自动登录中', tone: 'info' }
    case 'checking_in':
      return { label: '执行签到中', tone: 'info' }
    case 'cf_waiting':
      return { label: 'CF 静默等待', tone: 'warn' }
    case 'cf_manual_required':
      return { label: '需 CF 人工确认', tone: 'warn' }
    case 'need_manual':
      return { label: '待人工接力', tone: 'warn' }
    case 'manual_opened':
      return { label: '手动窗口已开', tone: 'info' }
    case 'auth_required':
      return { label: '待登录已跳过', tone: 'danger' }
    case 'failed':
      return { label: '签到失败', tone: 'danger' }
    case 'unverified':
      return { label: '结果未验证', tone: 'warn' }
    case 'interrupted':
      return { label: '执行已中断', tone: 'warn' }
    case 'cancelled':
      return { label: '已取消', tone: 'neutral' }
    default:
      return { label: '待签到', tone: 'neutral' }
  }
}

export function getAuthTypeLabel(authType: AuthType): string {
  switch (authType) {
    case 'linuxdo':
      return 'Linux.do 登录'
    case 'github':
      return 'GitHub 登录'
    case 'session':
      return '保留登录态'
    case 'password':
      return '账号密码'
    case 'manual':
      return '手动签到'
  }
}

export function getTriggerLabel(trigger: string): string {
  switch (trigger) {
    case 'manual_all':
      return '一键全部签到'
    case 'manual_single':
      return '单站点签到'
    case 'manual_mark':
      return '手动标记已签'
    case 'resume_skipped':
      return '登录后补跑'
    case 'scheduled':
      return '每日定时执行'
    case 'catchup':
      return '启动漏签补跑'
    case 'selected':
      return '选中站点批量执行'
    case 'auto_retry':
      return '自动恢复'
    case 'recovery':
      return '未完成目标恢复'
    default:
      return trigger
  }
}

export function getVerificationBadge(
  verification?: VerificationLevel,
  status?: string
): { label: string; tone: 'verified' | 'unverified' } | null {
  if (verification === 'balance_verified') {
    return { label: '已验账', tone: 'verified' }
  }
  if (verification === 'passive_unverified') {
    return { label: '待核实', tone: 'unverified' }
  }
  if (status === 'already_signed') return { label: '今日已签', tone: 'verified' }
  if (verification === 'action_verified') return { label: '已确认', tone: 'verified' }
  return null
}
