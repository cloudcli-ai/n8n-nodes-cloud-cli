# n8n-nodes-cloud-cli

This is an n8n community node for [CloudCLI](https://cloudcli.ai). It lets you manage [cloud development environments](https://cloudcli.ai/cloud-environments) and run [AI coding agents](https://cloudcli.ai/ai-coding-agents) (Claude Code, Cursor, Codex, OpenCode) directly from your n8n workflows.

[n8n](https://n8n.io/) is a fair-code licensed workflow automation platform.

## Installation

Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/) in the n8n community nodes documentation.

## Operations

### Environment

- **Create** - Create a new development environment
- **Delete** - Delete an environment
- **Get** - Get details of a specific environment
- **Get Many** - Retrieve a list of environments
- **Start** - Start a stopped environment
- **Stop** - Stop a running environment

### Agent

- **Execute** - Start a new agent session: run Claude Code, Cursor, Codex or OpenCode on a running environment and wait for the run to finish. Optional: model, effort, project folder (or `/workspace` itself), branch and pull request

### Agent Session

- **Get** - Get one agent session and whether it is running or idle
- **Get Many** - Retrieve the agent sessions of an environment, most recently active first
- **Get Messages** - Read the messages of a session, optionally after waiting for the agent to finish
- **Send Message** - Send the next message to an existing session

A typical follow-up flow: **Agent Session → Send Message**, then **Get Messages** with *Wait Until Idle* on.

## Credentials

You need a CloudCLI API key to use this node. Get your API key from [cloudcli.ai/settings/api-keys](https://cloudcli.ai/settings/api-keys).

## Resources

- [CloudCLI integrations](https://cloudcli.ai/integrations): the n8n node, workflow templates and the REST API
- [CloudCLI API documentation](https://developer.cloudcli.ai/)
- [n8n Community Nodes Documentation](https://docs.n8n.io/integrations/community-nodes/)

## License

[MIT](LICENSE.md)
