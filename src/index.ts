#!/usr/bin/env node

/**
 * Pro Tools MCP Server
 *
 * Enables AI assistants like Claude to control Pro Tools via PTSL
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { PTSLClient } from './grpc/client.js';
import { loadConfig, validateConfig } from './config.js';
import { allTools, handleToolCall } from './tools/index.js';
import { buildReference } from './reference.js';

async function main() {
  // Load and validate configuration
  let config;
  try {
    config = loadConfig();
    validateConfig(config);
  } catch (error) {
    console.error(`Configuration error: ${error}`);
    console.error('');
    console.error('Please set the PTSL_PROTO_PATH environment variable:');
    console.error('  export PTSL_PROTO_PATH=/path/to/PTSL.proto');
    console.error('');
    console.error('Or create ~/.protools-mcp/config.json:');
    console.error('  {');
    console.error('    "protoPath": "/path/to/PTSL.proto",');
    console.error('    "serverAddress": "localhost:31416"');
    console.error('  }');
    process.exit(1);
  }

  // Initialize PTSL client. The actual connection to Pro Tools is established
  // lazily on the first tool call, so the MCP server still starts (and stays
  // up) even if Pro Tools isn't running yet. We attempt an eager connection
  // here purely for a faster first call and clearer startup logging.
  const client = new PTSLClient(config.protoPath, config.serverAddress);
  try {
    await client.ensureReady('Pro Tools MCP Server');
  } catch (error) {
    console.error(`⚠️  Could not connect to Pro Tools yet: ${error}`);
    console.error('   The MCP server will start anyway and connect on the first tool use.');
    console.error('   Make sure Pro Tools is running with the PTSL server on '
      + `${config.serverAddress}, and that your PTSL.proto matches your Pro Tools version.`);
  }

  // Create MCP server
  const server = new Server(
    {
      name: 'protools-mcp',
      version: '0.1.0',
    },
    {
      capabilities: {
        tools: {},
        resources: {},
      },
    }
  );

  // List available tools
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: allTools,
  }));

  // List available resources
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({
    resources: [
      {
        uri: 'ptsl://reference',
        name: 'PTSL Command Reference',
        description: 'Documentation of available PTSL commands and the Pro Tools data model',
        mimeType: 'text/markdown',
      },
    ],
  }));

  // Read resource content
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    if (request.params.uri === 'ptsl://reference') {
      const content = buildReference(client);

      return {
        contents: [
          {
            uri: request.params.uri,
            mimeType: 'text/markdown',
            text: content,
          },
        ],
      };
    }

    throw new Error(`Unknown resource: ${request.params.uri}`);
  });

  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await handleToolCall(
        request.params.name,
        request.params.arguments || {},
        client
      );
    } catch (error: any) {
      return {
        content: [
          {
            type: 'text',
            text: `Error executing tool: ${error.message}`,
          },
        ],
        isError: true,
      };
    }
  });

  // Start server
  const transport = new StdioServerTransport();
  await server.connect(transport);

  console.error('Pro Tools MCP Server running');
  if (client.getSessionId()) {
    console.error(`Connected to Pro Tools with session ID: ${client.getSessionId()}`);
  } else {
    console.error('Not yet connected to Pro Tools — will connect on the first tool use.');
  }
}

main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
