// Pure labels and lookups for the panel; nothing here reads or writes state.
import { type AgentInfo, changeCount, type ChangeKind, type CheckOutcome, type FileChange, type GitStatus, lineTotals, needsAttention, type StatusTone, type WorktreeView } from '../model'

export const FILE_CODES: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  C: 'Copied',
  T: 'Type changed',
  '?': 'Untracked',
  UU: 'Both modified',
  AA: 'Both added',
  DD: 'Both deleted',
  AU: 'Added by us',
  UA: 'Added by them',
  DU: 'Deleted by us',
  UD: 'Deleted by them'
}

export const AGENT_STATES: Record<AgentInfo['state'], { label: string; tone: 'accent' | 'warning' | 'success' }> = {
  working: { label: 'Working', tone: 'accent' },
  blocked: { label: 'Needs you', tone: 'warning' },
  waiting: { label: 'Needs you', tone: 'warning' },
  done: { label: 'Done', tone: 'success' }
}

export const SECTIONS: { kind: ChangeKind; label: string; files: (git: GitStatus) => FileChange[] }[] = [
  { kind: 'conflicted', label: 'Conflicts', files: (git) => git.conflicted },
  { kind: 'staged', label: 'Staged', files: (git) => git.staged },
  { kind: 'unstaged', label: 'Changes', files: (git) => git.unstaged },
  { kind: 'untracked', label: 'Untracked', files: (git) => git.untracked }
]

export function fileKey(workspaceId: string, kind: ChangeKind, path: string): string {
  return `${workspaceId}|${kind}|${path}`
}

export function splitPath(path: string): { name: string; dir: string } {
  const at = path.replace(/\/$/, '').lastIndexOf('/')
  return at < 0 ? { name: path, dir: '' } : { name: path.slice(at + 1), dir: path.slice(0, at) }
}

export function countsText(added: number | null, deleted: number | null): string {
  if (added === null && deleted === null) return ''
  return `+${added ?? 0} −${deleted ?? 0}`
}

export function summary(worktree: WorktreeView): string {
  const parts: string[] = []
  const git = worktree.git
  if (git) parts.push(git.branch ?? `detached at ${git.head ?? '?'}`)
  const count = changeCount(git)
  if (!git) parts.push('reading…')
  else if (count === 0) parts.push('clean')
  else {
    const totals = lineTotals(git)
    parts.push(`${count} changed`, `+${totals.added} −${totals.deleted}`)
  }
  const waiting = worktree.agents.filter(needsAttention).length
  const working = worktree.agents.filter((a) => a.state === 'working').length
  if (waiting) parts.push(`${waiting} need${waiting === 1 ? 's' : ''} you`)
  if (working) parts.push(`${working} working`)
  return parts.join(' · ')
}

export function folderName(path: string): string {
  return path.replace(/\/$/, '').split('/').pop() ?? path
}

export const STATUS_MARKS: Record<StatusTone, string> = { success: '✓', warning: '!', danger: '✕', neutral: '·' }

export const CHECK_LOOKS: Record<CheckOutcome, { icon: 'check' | 'close' | 'activity' | 'remove'; tone: StatusTone; label: string }> = {
  failed: { icon: 'close', tone: 'danger', label: 'Failing' },
  pending: { icon: 'activity', tone: 'warning', label: 'Running or queued' },
  successful: { icon: 'check', tone: 'success', label: 'Passed' },
  skipped: { icon: 'remove', tone: 'neutral', label: 'Skipped' }
}

/** How each review reads in the timeline: its badge, and the words after the reviewer's name. */
export const REVIEW_LOOKS: Record<string, { tone: 'success' | 'danger' | 'neutral'; label: string; verb: string; mark: string }> = {
  APPROVED: { tone: 'success', label: 'Approved', verb: 'approved these changes', mark: '✓' },
  CHANGES_REQUESTED: { tone: 'danger', label: 'Changes requested', verb: 'requested changes', mark: '±' },
  COMMENTED: { tone: 'neutral', label: 'Commented', verb: 'reviewed', mark: '◉' },
  DISMISSED: { tone: 'neutral', label: 'Dismissed', verb: 'left a review that was dismissed', mark: '◌' }
}

export function prFileKey(workspaceId: string, path: string): string {
  return `${workspaceId}|${path}`
}
