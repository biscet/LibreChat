import { Constants, FileSources } from 'librechat-data-provider';
import type { Agent, AgentModelParameters } from 'librechat-data-provider';
import type { AppConfig } from '@librechat/data-schemas';
import type { LoadAgentDeps, LoadAgentParams } from './load';
import { loadAgent, loadEphemeralAgent } from './load';

const config: AppConfig = {
  config: {},
  fileStrategy: FileSources.local,
  imageOutputType: 'png',
  webSearch: { mcpServer: 'exa' },
  modelSpecs: {
    list: [{ name: 'research', webSearch: true, preset: { endpoint: 'custom' } }],
  },
};

const modelParameters: AgentModelParameters = {
  model: 'test-model',
  temperature: 0.7,
  maxContextTokens: 32768,
  max_context_tokens: 32768,
  max_output_tokens: 8192,
  top_p: 1,
  frequency_penalty: 0,
  presence_penalty: 0,
};

function request(enabled?: boolean): LoadAgentParams['req'] {
  return {
    user: { id: 'user-1', role: 'USER' },
    config,
    body: { ephemeralAgent: { web_search: enabled, mcp: [] } },
  };
}

function dependencies(allowed = true): LoadAgentDeps {
  return {
    getAgent: async () => null,
    getMCPServerTools: async () => ({ web_search_exa_mcp_exa: {}, web_fetch_exa_mcp_exa: {} }),
    resolveToolRoleGrants: async () => ({ runCode: false, fileSearch: false, webSearch: allowed }),
  };
}

async function ephemeral(req: LoadAgentParams['req'], deps = dependencies()) {
  return loadEphemeralAgent(
    { req, spec: 'research', endpoint: 'custom', model_parameters: modelParameters },
    deps,
  );
}

describe('web-search control with an MCP provider', () => {
  it('binds Exa search and fetch when enabled and publishes server instructions', async () => {
    const req = request(true);
    const agent = await ephemeral(req);
    expect(agent?.tools).toEqual(['web_search_exa_mcp_exa', 'web_fetch_exa_mcp_exa']);
    expect(req.body?.ephemeralAgent?.mcp).toEqual(['exa']);
  });

  it('honors an explicit off toggle over the model-spec default', async () => {
    const req = request(false);
    expect((await ephemeral(req))?.tools).toEqual([]);
    expect(req.body?.ephemeralAgent?.mcp).toEqual([]);
  });

  it('uses the model-spec default when the request has no toggle', async () => {
    expect((await ephemeral(request()))?.tools).toContain('web_search_exa_mcp_exa');
  });

  it('keeps the native provider when MCP routing is not configured', async () => {
    const req = request(true);
    req.config = { ...config, webSearch: {} };
    expect((await ephemeral(req))?.tools).toEqual(['web_search']);
  });

  it('does not grant search through MCP when the role denies web search', async () => {
    expect((await ephemeral(request(true), dependencies(false)))?.tools).toEqual([]);
  });

  it('does not grant search when the deployment capability is disabled', async () => {
    const req = request(true);
    req.config = { ...config, endpoints: { agents: { capabilities: [] } } };
    expect((await ephemeral(req))?.tools).toEqual([]);
  });

  it('fails closed when the role resolver fails', async () => {
    const deps = dependencies();
    deps.resolveToolRoleGrants = async () => {
      throw new Error('Role unavailable');
    };
    expect((await ephemeral(request(true), deps))?.tools).toEqual([]);
  });

  it('routes a saved agent without modifying its stored tools', async () => {
    const saved: Agent = {
      id: 'agent_saved',
      name: 'Researcher',
      description: 'Find sources',
      created_at: 0,
      avatar: null,
      provider: 'custom',
      model: 'test-model',
      model_parameters: modelParameters,
      tools: ['web_search', 'calculator'],
    };
    const deps = dependencies();
    deps.getAgent = async () => saved;
    const agent = await loadAgent({ req: request(), agent_id: saved.id, endpoint: 'agents' }, deps);
    expect(agent?.tools).toEqual([
      'calculator',
      `${Constants.mcp_all}${Constants.mcp_delimiter}exa`,
    ]);
    expect(saved.tools).toEqual(['web_search', 'calculator']);
  });
});
