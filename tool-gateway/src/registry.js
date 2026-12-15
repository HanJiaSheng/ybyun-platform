import { calculatorTool } from './tools/calculator.js';
import { timeTool } from './tools/time.js';
import { webFetchTool } from './tools/web-fetch.js';
import { webSearchTool } from './tools/web-search.js';

const BUILTIN_TOOLS = [timeTool, calculatorTool, webSearchTool, webFetchTool];

export function getToolRegistry(extraTools = []) {
  const tools = new Map();
  for (const tool of [...BUILTIN_TOOLS, ...extraTools]) {
    tools.set(tool.name, tool);
  }
  return tools;
}

export function listToolDefinitions(registry = getToolRegistry()) {
  return [...registry.values()].map((tool) => {
    const definition = {
      name: tool.name,
      description: tool.description,
      risk_level: tool.riskLevel,
      requires_confirmation: Boolean(tool.requiresConfirmation),
      parameters: tool.parameters || { type: 'object', properties: {} },
    };
    if (tool.billing?.mode === 'fixed' && tool.billing?.unit === 'call') {
      definition.billing = {
        mode: 'fixed',
        unit: 'call',
        units: 1,
      };
    }
    return definition;
  });
}
