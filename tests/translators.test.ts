import { describe, expect, it } from 'vitest';
import {
  buildOpenAIChatUpstreamBody,
  createCanonicalToOpenAIChatStream,
  formatOpenAIChatResponse,
  parseOpenAIChatRequest,
  parseOpenAIChatResponse,
} from '../src/sse/translators/openai-chat';
import {
  createCanonicalToOpenAIResponsesStream,
  formatOpenAIResponsesResponse,
  parseOpenAIResponsesRequest,
} from '../src/sse/translators/openai-responses';
import {
  buildAnthropicMessagesUpstreamBody,
  createCanonicalToAnthropicStream,
  formatAnthropicMessagesResponse,
  parseAnthropicMessagesRequest,
  parseAnthropicMessagesResponse,
} from '../src/sse/translators/anthropic-messages';
import {
  buildGeminiUpstreamBody,
  createCanonicalToGeminiStream,
  formatGeminiResponse,
  parseGeminiRequest,
  parseGeminiResponse,
} from '../src/sse/translators/gemini';
import type { CanonicalResponse, CanonicalStreamChunk } from '../src/sse/translators/types';
import { sanitizeString } from '../src/lib/sanitizer';

async function drainTransformStream(
  transform: TransformStream<CanonicalStreamChunk, Uint8Array>,
  chunks: CanonicalStreamChunk[]
): Promise<string> {
  const reader = transform.readable.getReader();
  const writer = transform.writable.getWriter();

  const readAll = (async (): Promise<string> => {
    const decoder = new TextDecoder();
    let out = '';
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) out += decoder.decode(value, { stream: true });
    }
    return out;
  })();

  for (const chunk of chunks) {
    await writer.write(chunk);
  }
  await writer.close();
  return readAll;
}

describe('Multi-Protocol Translators (OpenAI Chat, Responses, Anthropic Messages, Gemini)', () => {
  it('parses all 4 inbound protocols into unified CanonicalRequest IR', () => {
    const openaiChat = parseOpenAIChatRequest({
      model: 'bansos/coding',
      stream: true,
      temperature: 0.2,
      max_completion_tokens: 2048,
      reasoning_effort: 'high',
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'Implement binary search.' },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'read_file',
            description: 'Read a file',
            parameters: { type: 'object', properties: { path: { type: 'string' } } },
          },
        },
      ],
    });
    expect(openaiChat.inboundProtocol).toBe('openai-chat');
    expect(openaiChat.systemPrompt).toBe('Be terse.');
    expect(openaiChat.messages).toHaveLength(1);
    expect(openaiChat.tools?.[0]?.name).toBe('read_file');
    expect(openaiChat.reasoningEffort).toBe('high');

    const responses = parseOpenAIResponsesRequest({
      model: 'bansos/fast',
      instructions: 'System instructions',
      max_output_tokens: 1024,
      reasoning: { effort: 'medium' },
      input: [
        { role: 'user', content: [{ type: 'input_text', text: 'Ping?' }] },
        { type: 'function_call', call_id: 'call_1', name: 'ping_host', arguments: '{"host":"1.1.1.1"}' },
        { type: 'function_call_output', call_id: 'call_1', output: 'ok' },
      ],
    });
    expect(responses.inboundProtocol).toBe('openai-responses');
    expect(responses.systemPrompt).toBe('System instructions');
    expect(responses.messages).toHaveLength(3);
    expect(responses.messages[1].toolCalls?.[0]?.name).toBe('ping_host');
    expect(responses.messages[2].role).toBe('tool');

    const anthropic = parseAnthropicMessagesRequest({
      model: 'claude-sonnet-4-6',
      max_tokens: 4096,
      thinking: { type: 'enabled', budget_tokens: 2000 },
      system: [{ type: 'text', text: 'Claude sys', cache_control: { type: 'ephemeral' } }],
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Analyze logs', cache_control: { type: 'ephemeral' } }] },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Let me check', signature: 'sig1' },
            { type: 'tool_use', id: 'toolu_1', name: 'grep', input: { q: 'ERR' } },
          ],
        },
      ],
    });
    expect(anthropic.inboundProtocol).toBe('anthropic-messages');
    expect(anthropic.systemCacheControl).toEqual({ type: 'ephemeral' });
    expect(anthropic.thinkingBudgetTokens).toBe(2000);
    expect(anthropic.messages[1].toolCalls?.[0]?.name).toBe('grep');

    const gemini = parseGeminiRequest(
      {
        systemInstruction: { parts: [{ text: 'Indo sys' }] },
        generationConfig: { temperature: 0.4, maxOutputTokens: 512 },
        contents: [
          { role: 'user', parts: [{ text: 'Halo!' }] },
          { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { id: 7 } } }] },
        ],
      },
      'gemini-2.5-flash',
      false
    );
    expect(gemini.inboundProtocol).toBe('gemini');
    expect(gemini.systemPrompt).toBe('Indo sys');
    expect(gemini.messages[1].role).toBe('assistant');
    expect(gemini.messages[1].toolCalls?.[0]?.name).toBe('lookup');
  });

  it('builds upstream request bodies across OpenAI Chat, Anthropic Messages, and Gemini', () => {
    const canonical = parseAnthropicMessagesRequest({
      model: 'claude-sonnet-4-6',
      max_tokens: 2048,
      system: [{ type: 'text', text: 'Sys', cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: 'Hello world' }],
      tools: [{ name: 'calc', description: 'Add numbers', input_schema: { type: 'object' } }],
    });

    const openaiBody = buildOpenAIChatUpstreamBody(canonical, 'llama-3.3-70b-versatile');
    expect(openaiBody.model).toBe('llama-3.3-70b-versatile');
    expect((openaiBody.messages as Array<{ role: string }>)[0].role).toBe('system');
    expect((openaiBody.tools as Array<{ type: string }>)[0].type).toBe('function');

    const anthropicBody = buildAnthropicMessagesUpstreamBody(canonical, 'claude-sonnet-4-6');
    expect(anthropicBody.model).toBe('claude-sonnet-4-6');
    expect(Array.isArray(anthropicBody.system)).toBe(true);
    expect((anthropicBody.system as Array<Record<string, unknown>>)[0].cache_control).toEqual({
      type: 'ephemeral',
    });

    const geminiBody = buildGeminiUpstreamBody(canonical);
    expect(geminiBody.systemInstruction).toEqual({ parts: [{ text: 'Sys' }] });
    expect((geminiBody.contents as Array<{ role: string }>)[0].role).toBe('user');
  });

  it('parses upstream responses and formats outbound JSON across all 4 protocols', () => {
    const parsedOpenai = parseOpenAIChatResponse(
      {
        id: 'chatcmpl_1',
        model: 'llama-3.3-70b-versatile',
        choices: [{ message: { content: 'Done', reasoning_content: 'Step 1' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      },
      'fallback'
    );
    expect(parsedOpenai.content).toBe('Done');
    expect(parsedOpenai.thinking).toBe('Step 1');

    const parsedAnthropic = parseAnthropicMessagesResponse(
      {
        id: 'msg_1',
        model: 'claude-sonnet-4-6',
        content: [
          { type: 'thinking', thinking: 'Thought' },
          { type: 'text', text: 'Reply' },
        ],
        stop_reason: 'end_turn',
        usage: { input_tokens: 12, output_tokens: 6, cache_read_input_tokens: 4 },
      },
      'fallback'
    );
    expect(parsedAnthropic.usage.cachedTokens).toBe(4);

    const parsedGemini = parseGeminiResponse(
      {
        responseId: 'gem_1',
        modelVersion: 'gemini-2.5-flash',
        candidates: [{ content: { parts: [{ text: 'Think', thought: true }, { text: 'Answer' }] } }],
        usageMetadata: { promptTokenCount: 8, candidatesTokenCount: 3 },
      },
      'fallback'
    );
    expect(parsedGemini.thinking).toBe('Think');
    expect(parsedGemini.content).toBe('Answer');

    const sampleResp: CanonicalResponse = {
      id: 'res_123',
      model: 'bansos/auto',
      content: 'Success output',
      thinking: 'Reasoning step',
      toolCalls: [{ id: 'call_9', name: 'run', argumentsJson: '{"ok":true}' }],
      finishReason: 'tool_calls',
      usage: { promptTokens: 20, completionTokens: 10, cachedTokens: 2, totalTokens: 30 },
    };

    const outChat = formatOpenAIChatResponse(sampleResp);
    expect(outChat.object).toBe('chat.completion');

    const outResp = formatOpenAIResponsesResponse(sampleResp);
    expect(outResp.object).toBe('response');
    expect(outResp.output_text).toBe('Success output');

    const outAnthropic = formatAnthropicMessagesResponse(sampleResp);
    expect(outAnthropic.stop_reason).toBe('tool_use');

    const outGemini = formatGeminiResponse(sampleResp);
    expect(Array.isArray(outGemini.candidates)).toBe(true);
  });

  it('streams SSE events across all 4 outbound protocols while sanitizing leaked secrets', async () => {
    const sanitize = (t: string): string => sanitizeString(t, true).text;
    const chunks: CanonicalStreamChunk[] = [
      { type: 'start', model: 'bansos/auto', promptTokens: 10 },
      { type: 'thinking_delta', thinkingDelta: 'Plan: check token' },
      { type: 'text_delta', textDelta: 'Key is bansos_live_SecretTokenValue123456' },
      { type: 'done', finishReason: 'stop', promptTokens: 10, completionTokens: 8 },
    ];

    const sseChat = await drainTransformStream(
      createCanonicalToOpenAIChatStream('bansos/auto', sanitize),
      chunks
    );
    expect(sseChat).toContain('[REDACTED:BANSOSROUTER_KEY]');
    expect(sseChat).toContain('data: [DONE]');

    const sseResponses = await drainTransformStream(
      createCanonicalToOpenAIResponsesStream('bansos/auto', sanitize),
      chunks
    );
    expect(sseResponses).toContain('event: response.created');
    expect(sseResponses).toContain('event: response.output_text.delta');
    expect(sseResponses).toContain('[REDACTED:BANSOSROUTER_KEY]');
    expect(sseResponses).toContain('event: response.completed');

    const sseAnthropic = await drainTransformStream(
      createCanonicalToAnthropicStream('bansos/auto', sanitize),
      chunks
    );
    expect(sseAnthropic).toContain('event: message_start');
    expect(sseAnthropic).toContain('event: content_block_delta');
    expect(sseAnthropic).toContain('[REDACTED:BANSOSROUTER_KEY]');
    expect(sseAnthropic).toContain('event: message_stop');

    const sseGemini = await drainTransformStream(
      createCanonicalToGeminiStream('bansos/auto', sanitize),
      chunks
    );
    expect(sseGemini).toContain('"thought":true');
    expect(sseGemini).toContain('[REDACTED:BANSOSROUTER_KEY]');
  });
});
