import { describe, expect, it } from 'vitest';

import {
  DYNATRACE_RUM_PROXY_MOUNT_PATH,
  DYNATRACE_RUM_SCRIPT_PUBLIC_PATH,
  MAX_AGENT_SCRIPT_BYTES,
  MIN_AGENT_SCRIPT_BYTES,
  buildDynatraceBeaconPublicPath,
  classifyBeaconUpstreamResponse,
  isValidBeaconQueryForApplication,
  validateDynatraceAgentScript,
} from '~/.server/express-server/dynatrace-rum/protocol';

const ENV_ID = '676a0299-9802-4933-99d4-481318a557db';
const APP_ID = '4ea9adea09b9c11e';

describe('protocol constants and path helpers', () => {
  it('exposes the same-origin paths, beacon path builder, and agent script size bounds', () => {
    expect(DYNATRACE_RUM_PROXY_MOUNT_PATH).toBe('/metrics');
    expect(DYNATRACE_RUM_SCRIPT_PUBLIC_PATH).toBe('/metrics/lib.js');
    expect(buildDynatraceBeaconPublicPath(ENV_ID)).toBe(`/metrics/rb_${ENV_ID}`);
    expect(MIN_AGENT_SCRIPT_BYTES).toBe(10 * 1024);
    expect(MAX_AGENT_SCRIPT_BYTES).toBe(512 * 1024);
  });
});

describe('validateDynatraceAgentScript', () => {
  const validPadding = 'a'.repeat(MIN_AGENT_SCRIPT_BYTES);

  it('accepts valid JavaScript content types with Dynatrace markers within byte bounds', () => {
    const dtScript = `var dT_ = "${validPadding}";`;

    expect(validateDynatraceAgentScript(dtScript, 'application/javascript')).toBe(true);
    expect(validateDynatraceAgentScript(dtScript, 'text/javascript; charset=utf-8')).toBe(true);
    expect(validateDynatraceAgentScript(dtScript, 'APPLICATION/X-JAVASCRIPT')).toBe(true);
    expect(validateDynatraceAgentScript(dtScript, 'text/x-javascript; charset=UTF-8')).toBe(true);
    expect(validateDynatraceAgentScript(`var ruxit = "${validPadding}";`, 'application/javascript')).toBe(true);
    expect(validateDynatraceAgentScript(`var dtConfig = "${validPadding}";`, 'application/javascript')).toBe(true);
  });

  it('rejects missing or non-JavaScript content types', () => {
    const dtScript = `var dT_ = "${validPadding}";`;

    expect(validateDynatraceAgentScript(dtScript, null)).toBe(false);
    expect(validateDynatraceAgentScript(dtScript, '')).toBe(false);
    expect(validateDynatraceAgentScript(dtScript, 'text/html; charset=utf-8')).toBe(false);
    expect(validateDynatraceAgentScript(dtScript, 'text/plain')).toBe(false);
    expect(validateDynatraceAgentScript(dtScript, 'application/json')).toBe(false);
  });

  it('rejects HTML/XML payloads even when served with a JavaScript content type', () => {
    const htmlWithMarker = `   <!DOCTYPE html><html><body>dT_${validPadding}</body></html>`;
    expect(validateDynatraceAgentScript(htmlWithMarker, 'application/javascript')).toBe(false);
    expect(validateDynatraceAgentScript(`<html>dT_${validPadding}</html>`, 'text/javascript')).toBe(false);
  });

  it('enforces minimum and maximum UTF-8 byte bounds', () => {
    const prefix = 'var dT_="';
    const suffix = '";';
    const overhead = Buffer.byteLength(prefix + suffix, 'utf8');

    const exactMin = `${prefix}${'a'.repeat(MIN_AGENT_SCRIPT_BYTES - overhead)}${suffix}`;
    const belowMin = `${prefix}${'a'.repeat(MIN_AGENT_SCRIPT_BYTES - overhead - 1)}${suffix}`;
    const exactMax = `${prefix}${'a'.repeat(MAX_AGENT_SCRIPT_BYTES - overhead)}${suffix}`;
    const aboveMax = `${prefix}${'a'.repeat(MAX_AGENT_SCRIPT_BYTES - overhead + 1)}${suffix}`;

    expect(validateDynatraceAgentScript(exactMin, 'application/javascript')).toBe(true);
    expect(validateDynatraceAgentScript(belowMin, 'application/javascript')).toBe(false);
    expect(validateDynatraceAgentScript(exactMax, 'application/javascript')).toBe(true);
    expect(validateDynatraceAgentScript(aboveMax, 'application/javascript')).toBe(false);

    // Supports custom minBytes override and measures UTF-8 byte length rather than character count.
    expect(validateDynatraceAgentScript('var dT_="éé";', 'application/javascript', 15)).toBe(true);
    expect(validateDynatraceAgentScript('var dT_="aa";', 'application/javascript', 15)).toBe(false);
  });

  it('rejects JavaScript lacking a Dynatrace agent marker', () => {
    expect(validateDynatraceAgentScript(`var regularScript = "${validPadding}";`, 'application/javascript')).toBe(false);
    // Marker must match on word boundaries.
    expect(validateDynatraceAgentScript(`var mydT_helper = "${validPadding}";`, 'application/javascript')).toBe(false);
  });
});

describe('isValidBeaconQueryForApplication', () => {
  it('accepts queries with a single matching app ID (case-insensitive) and omitted or allowed type values', () => {
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}`, APP_ID)).toBe(true);
    expect(isValidBeaconQueryForApplication(`app=${APP_ID.toUpperCase()}&type=js`, APP_ID)).toBe(true);
    expect(isValidBeaconQueryForApplication(`?type=js2&app=${APP_ID}&flavor=cors`, APP_ID)).toBe(true);
    expect(isValidBeaconQueryForApplication(`?type=js3&app=${APP_ID}`, APP_ID)).toBe(true);
    expect(isValidBeaconQueryForApplication(`?type=js&type=js3&app=${APP_ID}`, APP_ID)).toBe(true);
  });

  it('rejects missing, mismatched, or duplicate app parameters', () => {
    expect(isValidBeaconQueryForApplication('', APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication('?type=js3', APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication('?app=0000000000000000&type=js3', APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&app=${APP_ID}&type=js3`, APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&app=0000000000000000`, APP_ID)).toBe(false);
  });

  it('rejects disallowed or mixed invalid type parameters', () => {
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&type=js4`, APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&type=JS3`, APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&type=mobile`, APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&type=`, APP_ID)).toBe(false);
    expect(isValidBeaconQueryForApplication(`?app=${APP_ID}&type=js3&type=evil`, APP_ID)).toBe(false);
  });
});

describe('classifyBeaconUpstreamResponse', () => {
  it('classifies 3xx statuses as redirect', () => {
    for (const status of [300, 301, 302, 307, 308, 399]) {
      expect(classifyBeaconUpstreamResponse(status, 'OK(BF)')).toEqual({ kind: 'redirect' });
    }
  });

  it('classifies non-200 non-3xx statuses as unexpected_status with accurate isInfraFailure flags', () => {
    for (const status of [401, 403, 407, 500, 502, 503, 504]) {
      expect(classifyBeaconUpstreamResponse(status, 'error')).toEqual({
        kind: 'unexpected_status',
        status,
        isInfraFailure: true,
      });
    }

    for (const status of [201, 204, 400, 404, 413, 429]) {
      expect(classifyBeaconUpstreamResponse(status, 'error')).toEqual({
        kind: 'unexpected_status',
        status,
        isInfraFailure: false,
      });
    }
  });

  it('classifies 200 OK(...) responses as ok and preserves the upstream body verbatim', () => {
    const upstreamBody = `OK(BF)|reportUrl=/metrics/rb_${ENV_ID}|agentUri=/ruxitagentjs_X_1.js|cors=1`;
    expect(classifyBeaconUpstreamResponse(200, upstreamBody)).toEqual({
      kind: 'ok',
      body: upstreamBody,
    });
  });

  it('classifies 200 FL(...) responses as rejected with a fixed static FL(BF) marker', () => {
    expect(classifyBeaconUpstreamResponse(200, 'FL(BF)|Error=Sensitive upstream diagnostic')).toEqual({
      kind: 'rejected',
      body: 'FL(BF)',
    });
  });

  it('classifies 200 responses with missing or unrecognized bodies as invalid_body', () => {
    expect(classifyBeaconUpstreamResponse(200)).toEqual({ kind: 'invalid_body' });
    expect(classifyBeaconUpstreamResponse(200, '')).toEqual({ kind: 'invalid_body' });
    expect(classifyBeaconUpstreamResponse(200, '<html><body>Proxy login</body></html>')).toEqual({ kind: 'invalid_body' });
    expect(classifyBeaconUpstreamResponse(200, 'ok(BF)')).toEqual({ kind: 'invalid_body' });
    expect(classifyBeaconUpstreamResponse(200, 'fl(BF)')).toEqual({ kind: 'invalid_body' });
  });
});
