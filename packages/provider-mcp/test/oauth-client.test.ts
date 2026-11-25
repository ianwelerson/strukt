import { memorySecretStore } from '@strukt/providers';
import { describe, expect, it } from 'vitest';
import { KeychainOAuthProvider } from '../src/oauth';

describe('MCP OAuth client', () => {
  it('registers itself with each server unless a client document is set up', () => {
    const plain = new KeychainOAuthProvider({ serverId: 'linear-mcp', secrets: memorySecretStore() });
    // No hosted document: the SDK falls back to dynamic client registration.
    expect(plain.clientMetadataUrl).toBeUndefined();
    expect(plain.clientMetadata.client_uri).toBe('https://strukt.app/');
    const hosted = new KeychainOAuthProvider({
      serverId: 'linear-mcp',
      secrets: memorySecretStore(),
      clientMetadataUrl: 'https://example.org/oauth/client.json',
    });
    expect(hosted.clientMetadataUrl).toBe('https://example.org/oauth/client.json');
    expect(hosted.clientMetadata.client_uri).toBe('https://example.org/');
  });
});
