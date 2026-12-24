import { registerHostExtras } from '@/features/workbench/bridge'
import { computerTarget, mcpCall, mcpList, mcpRequest, mcpRun } from './mcp'

registerHostExtras({ mcpRequest, mcpRun, mcpList, mcpCall, computerTarget })

export * from '@/features/workbench/agent/agent'
