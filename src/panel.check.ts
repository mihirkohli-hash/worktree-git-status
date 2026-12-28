// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. The worker reads workspace.list, so each scenario seeds it.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  noWorktrees: {
    results: { 'workspace.list': { workspaces: [], truncated: false }, 'statusBar.update': { ok: true } }
  },
  notARepo: {
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'wt-tmp', kind: 'worktree', name: 'scratch', path: '/', branch: 'main', hostId: 'local' }
        ],
        truncated: false
      },
      'statusBar.update': { ok: true }
    }
  }
})
