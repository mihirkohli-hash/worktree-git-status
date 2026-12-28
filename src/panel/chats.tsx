// The chats (agents) working in the worktree, as one dropdown that opens when one needs you.
import { needsAttention, type AgentInfo } from '../model'
import { AGENT_STATES } from './format'
import { Badge, Collapsible, List, ListItem, plugin, RelativeTime, Row, Text } from 'orca'
import { act } from './actions'

function chatCounts(agents: AgentInfo[]): string {
  const waiting = agents.filter(needsAttention).length
  const working = agents.filter((a) => a.state === 'working').length
  const done = agents.filter((a) => a.state === 'done').length
  return [waiting ? `${waiting} need${waiting === 1 ? 's' : ''} you` : '', working ? `${working} working` : '', done ? `${done} done` : '']
    .filter(Boolean)
    .join(' · ')
}

export function agentList(workspaceId: string, agents: AgentInfo[]) {
  if (agents.length === 0) return null
  // Chats that need a person come first.
  const ordered = [...agents].sort((a, b) => Number(needsAttention(b)) - Number(needsAttention(a)) || b.since - a.since)
  return (
    <Collapsible
      key={`chats:${workspaceId}`}
      title={`Chats (${agents.length})`}
      description={chatCounts(agents)}
      defaultOpen={agents.some(needsAttention)}
    >
      <List label="Chats">
        {ordered.map((agent) => {
          const state = AGENT_STATES[agent.state]
          const terminalId = agent.terminalId
          return (
            <ListItem
              key={`${agent.terminalId ?? ''}:${agent.title ?? ''}`}
              title={agent.title ?? agent.agent ?? 'Agent'}
              icon="agent"
              disabled={!terminalId}
              onPress={terminalId ? act(() => plugin.request('agent.focus', { terminalId })) : undefined}
            >
              <Row gap="xs">
                <Badge tone={state.tone}>{state.label}</Badge>
                <Text muted size="xs">
                  <RelativeTime at={agent.since} />
                </Text>
              </Row>
            </ListItem>
          )
        })}
      </List>
    </Collapsible>
  )
}
