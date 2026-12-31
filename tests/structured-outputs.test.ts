import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOpenRouterChatBody,
  isUnsupportedStructuredParamError,
  parseStructuredJson,
  type OpenRouterJsonSchemaFormat,
} from '../server/whatsapp/openrouter-gateway.js';

const WEATHER_SCHEMA: OpenRouterJsonSchemaFormat = {
  type: 'json_schema',
  json_schema: {
    name: 'weather',
    strict: true,
    schema: {
      type: 'object',
      properties: {
        location: { type: 'string' },
        temperature: { type: 'number' },
        conditions: { type: 'string' },
      },
      required: ['location', 'temperature', 'conditions'],
      additionalProperties: false,
    },
  },
};

test('buildOpenRouterChatBody includes strict json_schema, require_parameters, and response-healing plugin', () => {
  const body = buildOpenRouterChatBody({
    model: 'google/gemma-4-26b-a4b-it:free',
    messages: [{ role: 'user', content: 'Weather in London?' }],
    maxTokens: 200,
    temperature: 0.1,
    responseFormat: WEATHER_SCHEMA,
  });

  assert.deepEqual(body.response_format, WEATHER_SCHEMA);
  assert.deepEqual(body.provider, { require_parameters: true });
  assert.deepEqual(body.plugins, [{ id: 'response-healing' }]);

  const fallbackBody = buildOpenRouterChatBody({
    model: 'google/gemma-4-26b-a4b-it:free',
    messages: [{ role: 'user', content: 'Weather in London?' }],
    maxTokens: 200,
    responseFormat: WEATHER_SCHEMA,
    useStructured: false,
  });

  assert.equal('response_format' in fallbackBody, false);
  assert.equal('provider' in fallbackBody, false);
  assert.equal('plugins' in fallbackBody, false);
});

test('parseStructuredJson handles strict JSON, code fences, prose wrappers, and rejects malformed output', () => {
  assert.deepEqual(
    parseStructuredJson('{"location":"London","temperature":18,"conditions":"Drizzle"}'),
    { location: 'London', temperature: 18, conditions: 'Drizzle' }
  );
  assert.deepEqual(
    parseStructuredJson('```json\n{"location":"Nairobi","temperature":23,"conditions":"Sunny"}\n```'),
    { location: 'Nairobi', temperature: 23, conditions: 'Sunny' }
  );
  assert.deepEqual(
    parseStructuredJson('Here is the result:\n{"location":"Paris","temperature":16,"conditions":"Cloudy"}\nDone.'),
    { location: 'Paris', temperature: 16, conditions: 'Cloudy' }
  );
  assert.equal(parseStructuredJson('Not valid JSON at all'), null);
  assert.equal(parseStructuredJson(''), null);
});

test('isUnsupportedStructuredParamError distinguishes capability errors from auth/rate limits', () => {
  assert.equal(isUnsupportedStructuredParamError(400, 'Provider does not support response_format json_schema'), true);
  assert.equal(isUnsupportedStructuredParamError(404, 'No endpoints found that can handle the requested parameters'), true);
  assert.equal(isUnsupportedStructuredParamError(422, 'Unknown plugin response-healing'), true);
  assert.equal(isUnsupportedStructuredParamError(401, 'Invalid API key'), false);
  assert.equal(isUnsupportedStructuredParamError(429, 'Rate limit exceeded'), false);
  assert.equal(isUnsupportedStructuredParamError(500, 'Internal server error'), false);
});
