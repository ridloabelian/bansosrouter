import { describe, expect, it } from 'vitest';
import {
  resolveActiveCompressionLayers,
  runTokenCompressionPipeline,
} from '../src/lib/compression';
import { retrieveFromCcr } from '../src/lib/compression/ccr';
import {
  applyLayer4RtkCliCompactor,
  applyLayer6HeadroomTabularCodec,
  applyLayer8Caveman,
  decodeHeadroomTabular,
} from '../src/lib/compression/layers';
import { MockKVNamespace } from './helpers/mocks';

describe('10-Layer Pure-TypeScript Token Compression Pipeline', () => {
  it('resolves exact compression layers for off, lite, balanced, aggressive, ultra, and custom profiles', () => {
    expect(resolveActiveCompressionLayers('off')).toEqual([]);
    expect(resolveActiveCompressionLayers('lite')).toEqual(['lite', 'rtk', 'headroom']);
    expect(resolveActiveCompressionLayers('balanced')).toHaveLength(6);
    expect(resolveActiveCompressionLayers('aggressive')).toHaveLength(9);
    expect(resolveActiveCompressionLayers('ultra')).toHaveLength(10);
    expect(resolveActiveCompressionLayers('custom', ['caveman', 'rtk'])).toEqual([
      'caveman',
      'rtk',
    ]);
  });

  it('compacts CLI passing test output with RTK Layer 4 while preserving failures', () => {
    const cliLog = [
      'npm warn deprecated foo@1.0.0',
      'PASS tests/a.test.ts',
      'PASS tests/b.test.ts',
      'PASS tests/c.test.ts',
      'PASS tests/d.test.ts',
      'PASS tests/e.test.ts',
      'FAIL tests/f.test.ts',
      'Expected 200, received 500',
    ].join('\n');

    const compacted = applyLayer4RtkCliCompactor(cliLog);
    expect(compacted).not.toContain('npm warn deprecated');
    expect(compacted).toContain('[RTK: ... 2 more passing test lines compacted ...]');
    expect(compacted).toContain('FAIL tests/f.test.ts');
  });

  it('losslessly encodes uniform JSON arrays via Headroom Layer 6 and decodes back identically', () => {
    const rows = [
      { id: 1, region: 'SIN', provider: 'groq', status: 'active', latency_ms: 42 },
      { id: 2, region: 'CGK', provider: 'cerebras', status: 'active', latency_ms: 35 },
      { id: 3, region: 'NRT', provider: 'gemini', status: 'active', latency_ms: 120 },
      { id: 4, region: 'FRA', provider: 'hetzner', status: 'active', latency_ms: 190 },
    ];
    const input = `Telemetry:\n${JSON.stringify(rows)}`;
    const encodedText = applyLayer6HeadroomTabularCodec(input);
    expect(encodedText).toContain('__tabular_schema');
    expect(encodedText.length).toBeLessThan(input.length);

    const jsonMatch = encodedText.match(/\{[\s\S]*\}/);
    expect(jsonMatch).not.toBeNull();
    const parsed = JSON.parse(jsonMatch?.[0] ?? '{}') as {
      __tabular_schema: string[];
      __rows: unknown[][];
    };
    const decoded = decodeHeadroomTabular(parsed);
    expect(decoded).toEqual(rows);
  });

  it('strips polite conversational filler in Caveman Layer 8 while leaving fenced code intact', () => {
    const prompt = [
      'Could you please review this snippet? Thank you so much in advance!',
      '```ts',
      '// could you please keep this code literal intact',
      'export const x = 1;',
      '```',
    ].join('\n');

    const out = applyLayer8Caveman(prompt);
    expect(out).not.toContain('Thank you so much in advance');
    expect(out).toContain('// could you please keep this code literal intact');
  });

  it('archives large blocks in CCR Layer 2 and restores them losslessly via retrieveFromCcr', async () => {
    const kv = new MockKVNamespace();
    const bigBlock = Array.from({ length: 60 }, (_, i) => `log-line-${i}: ok status=200`).join(
      '\n'
    );
    const dedupBlock = 'X'.repeat(420);

    const result = await runTokenCompressionPipeline(
      {
        model: 'bansos/coding',
        inboundProtocol: 'openai-chat',
        stream: false,
        sessionId: 'sess_test_1',
        messages: [
          { role: 'user', content: dedupBlock },
          { role: 'assistant', content: dedupBlock },
          { role: 'tool', content: bigBlock, toolCallId: 'call_1' },
          {
            role: 'user',
            content:
              'Could you please summarize these results? ' +
              JSON.stringify([
                { service: 'gateway', status: 'healthy', region: 'SIN', cost_idr: 0 },
                { service: 'router', status: 'healthy', region: 'CGK', cost_idr: 0 },
                { service: 'resilience', status: 'healthy', region: 'NRT', cost_idr: 0 },
              ]),
          },
        ],
      },
      kv,
      'ultra'
    );

    expect(result.stats.tokensSaved).toBeGreaterThan(0);
    expect(result.stats.layersApplied).toHaveLength(10);
    expect(result.request.messages[1].content).toContain('[Session-Dedup:');
    expect(result.stats.ccrArchivedIds.length).toBe(1);

    const ccrId = result.stats.ccrArchivedIds[0];
    const recalled = await retrieveFromCcr(kv, `[CCR:${ccrId}]`);
    expect(recalled).not.toBeNull();
    expect(recalled?.content).toBe(bigBlock);
  });
});
