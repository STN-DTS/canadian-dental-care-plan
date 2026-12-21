import { describe, expect, it } from 'vitest';

import {
  DYNATRACE_RUM_BEACON_PUBLIC_PATH,
  DYNATRACE_RUM_PROXY_MOUNT_PATH,
  DYNATRACE_RUM_SCRIPT_PUBLIC_PATH,
  MAX_AGENT_SCRIPT_BYTES,
  MIN_AGENT_SCRIPT_BYTES,
  classifyBeaconUpstreamResponse,
  isValidBeaconQueryForApplication,
  rewriteDynatraceBeaconResponseForProxy,
  rewriteDynatraceCompleteScriptForProxy,
  rewriteDynatraceConfigForProxy,
  validateDynatraceAgentScript,
} from '~/.server/express-server/dynatrace-rum/protocol';

const APP_ID = '4ea9adea09b9c11e';
const EMBEDDED_CONFIG = `app=${APP_ID}|srtbv=4|owasp=1|featureHash=ICA7NVfqrux|reportUrl=/rb_676a0299-9802-4933-99d4-481318a557db|rdnt=1|agentUri=/ruxitagentjs_ICA7NVfqrux_10351261123132658.js|auto=1`;

describe('protocol constants', () => {
  it('exposes the generic same-origin paths and agent script size bounds', () => {
    expect(DYNATRACE_RUM_PROXY_MOUNT_PATH).toBe('/metrics');
    expect(DYNATRACE_RUM_SCRIPT_PUBLIC_PATH).toBe('/metrics/lib.js');
    expect(DYNATRACE_RUM_BEACON_PUBLIC_PATH).toBe('/metrics/collect');
    expect(MIN_AGENT_SCRIPT_BYTES).toBe(10 * 1024);
    expect(MAX_AGENT_SCRIPT_BYTES).toBe(512 * 1024);
  });
});

describe('rewriteDynatraceConfigForProxy', () => {
  it('rewrites reportUrl, agentUri, and appends cors=1 and tp=500,50,1 when missing while preserving other tokens', () => {
    const rewritten = rewriteDynatraceConfigForProxy(EMBEDDED_CONFIG);

    expect(rewritten).toBe(`app=${APP_ID}|srtbv=4|owasp=1|featureHash=ICA7NVfqrux|reportUrl=/metrics/collect|rdnt=1|agentUri=/metrics/lib.js|auto=1|cors=1|tp=500,50,1`);
  });

  it('rewrites cors=0 and bare cors tokens to cors=1 in place without duplicating them', () => {
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|cors=0|reportUrl=/rb_123`)).toBe(`app=${APP_ID}|cors=1|reportUrl=/metrics/collect|tp=500,50,1`);
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|cors|reportUrl=/rb_123`)).toBe(`app=${APP_ID}|cors=1|reportUrl=/metrics/collect|tp=500,50,1`);
  });

  it('rewrites disabled tp= tokens to enable W3C traceparent without duplicating existing tp= entries', () => {
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|tp=500,50,0|reportUrl=/rb_123|cors=0`)).toBe(`app=${APP_ID}|tp=500,50,1|reportUrl=/metrics/collect|cors=1`);
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|tp=1000,25,0|reportUrl=/rb_123|cors=1`)).toBe(`app=${APP_ID}|tp=1000,25,1|reportUrl=/metrics/collect|cors=1`);
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|tp=500,50,0,1|reportUrl=/rb_123|cors=1`)).toBe(`app=${APP_ID}|tp=500,50,1,1|reportUrl=/metrics/collect|cors=1`);
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|tp=500,50,1|reportUrl=/rb_123|cors=1`)).toBe(`app=${APP_ID}|tp=500,50,1|reportUrl=/metrics/collect|cors=1`);
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|mytp=500,50,0|reportUrl=/rb_123|cors=1`)).toBe(`app=${APP_ID}|mytp=500,50,0|reportUrl=/metrics/collect|cors=1|tp=500,50,1`);
  });

  it('appends reportUrl, cors=1, and tp=500,50,1 when absent without synthesizing agentUri', () => {
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|auto=1`)).toBe(`app=${APP_ID}|auto=1|reportUrl=/metrics/collect|cors=1|tp=500,50,1`);
  });

  it('supports custom scriptPath and beaconPath overrides', () => {
    expect(rewriteDynatraceConfigForProxy(`app=${APP_ID}|reportUrl=/rb_1|agentUri=/ruxit.js|cors=0|tp=500,50,0`, '/custom/rum.js', '/custom/beacon')).toBe(`app=${APP_ID}|reportUrl=/custom/beacon|agentUri=/custom/rum.js|cors=1|tp=500,50,1`);
  });
});

describe('rewriteDynatraceCompleteScriptForProxy', () => {
  it('rewrites only embedded quoted config literals without touching JavaScript assignments or unrelated strings', () => {
    const script = `(function(){var Va="${EMBEDDED_CONFIG}";var ta={cfg:"${EMBEDDED_CONFIG}",other:"reportUrl=/keep"};var dT_={};function f(da,g,Cd){da.agentUri=g;Cd.agentUri=Cd.agentUri||"";}})();`;
    const rewritten = rewriteDynatraceCompleteScriptForProxy(script);

    expect(rewritten).toBeDefined();
    expect(rewritten).not.toContain('reportUrl=/rb_');
    expect(rewritten).not.toContain('agentUri=/ruxitagentjs_');
    expect(rewritten?.match(/reportUrl=\/metrics\/collect/g)).toHaveLength(2);
    expect(rewritten?.match(/agentUri=\/metrics\/lib\.js/g)).toHaveLength(2);
    expect(rewritten?.match(/\|cors=1\|tp=500,50,1"/g)).toHaveLength(2);
    expect(rewritten).toContain('da.agentUri=g;Cd.agentUri=Cd.agentUri||""');
    expect(rewritten).toContain('other:"reportUrl=/keep"');
  });

  it('rewrites tp=500,50,0 to tp=500,50,1 and appends |tp=500,50,1 when missing across double- and single-quoted literals', () => {
    const withDisabledTp = `app=${APP_ID}|reportUrl=/rb_1|agentUri=/ruxit.js|tp=500,50,0`;
    const withoutTp = `app=${APP_ID}|reportUrl=/rb_2|agentUri=/ruxit.js|auto=1`;
    const script = `/* Dynatrace's RUM agent */(function(){var u=/https?:\\/\\//,q=/['"]/g,s="don't";var a="${withDisabledTp}";var b='${withDisabledTp}';var c="${withoutTp}";var d='${withoutTp}';})();`;
    const rewritten = rewriteDynatraceCompleteScriptForProxy(script);

    expect(rewritten).toBeDefined();
    expect(rewritten).toContain(`var a="app=${APP_ID}|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|tp=500,50,1|cors=1"`);
    expect(rewritten).toContain(`var b='app=${APP_ID}|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|tp=500,50,1|cors=1'`);
    expect(rewritten).toContain(`var c="app=${APP_ID}|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|auto=1|cors=1|tp=500,50,1"`);
    expect(rewritten).toContain(`var d='app=${APP_ID}|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|auto=1|cors=1|tp=500,50,1'`);
  });

  it('rewrites embedded config strings regardless of key order (such as uam=1|app=... or reportUrl before app)', () => {
    const uamFirst = `uam=1|app=${APP_ID}|ssc=1|reportUrl=/rb_21a07aef-852b-4d9b-aa87-ee5f8b79f8c9|agentUri=/ruxitagentjs_ICANVfqru_10351261123132658.js|auto=1`;
    const reportFirst = `reportUrl=/rb_other|cors=0|app=abcdef012345|agentUri=/ruxitagentjs_1.js|tp=500,50,0`;
    const script = `(function(){var a="${uamFirst}";var b="${reportFirst}";da.agentUri=g;})();`;
    const rewritten = rewriteDynatraceCompleteScriptForProxy(script);

    expect(rewritten).toBeDefined();
    expect(rewritten).toContain(`var a="uam=1|app=${APP_ID}|ssc=1|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|auto=1|cors=1|tp=500,50,1"`);
    expect(rewritten).toContain('var b="reportUrl=/metrics/collect|cors=1|app=abcdef012345|agentUri=/metrics/lib.js|tp=500,50,1"');
    expect(rewritten).toContain('da.agentUri=g;');
  });

  it('rewrites all embedded config literals even when preceded by empty strings or escaped quotes', () => {
    const cfg = `app=${APP_ID}|reportUrl=/rb_676a0299|agentUri=/ruxitagentjs_ICA_1.js`;
    const script = `(function(){var e="";var q="a\\"b";var Va=x||"${cfg}";var mid="";var ta={cfg:"${cfg}"};})();`;
    const rewritten = rewriteDynatraceCompleteScriptForProxy(script);

    expect(rewritten).toBeDefined();
    expect(rewritten).not.toContain('reportUrl=/rb_');
    expect(rewritten).not.toContain('agentUri=/ruxitagentjs_');
    expect(rewritten?.match(/reportUrl=\/metrics\/collect/g)).toHaveLength(2);
    expect(rewritten?.match(/agentUri=\/metrics\/lib\.js/g)).toHaveLength(2);
    expect(rewritten).toContain('var e="";var q="a\\"b";');
  });

  it('supports custom scriptPath and beaconPath overrides', () => {
    const script = `var cfg="app=${APP_ID}|reportUrl=/rb_1|agentUri=/ruxit.js";`;
    expect(rewriteDynatraceCompleteScriptForProxy(script, '/rum/agent.js', '/rum/collect')).toBe(`var cfg="app=${APP_ID}|reportUrl=/rum/collect|agentUri=/rum/agent.js|cors=1|tp=500,50,1";`);
  });

  it('returns undefined when no valid embedded Dynatrace config literal is present', () => {
    expect(rewriteDynatraceCompleteScriptForProxy('var dT_ = {};')).toBeUndefined();
    // Missing reportUrl token
    expect(rewriteDynatraceCompleteScriptForProxy(`var s = "app=${APP_ID}|auto=1";`)).toBeUndefined();
    // Missing pipe delimiter
    expect(rewriteDynatraceCompleteScriptForProxy(`var s = "app=${APP_ID}";`)).toBeUndefined();
    // App ID outside 12-16 lowercase hex bounds
    expect(rewriteDynatraceCompleteScriptForProxy('var s = "app=abc123|reportUrl=/rb_1";')).toBeUndefined();
    expect(rewriteDynatraceCompleteScriptForProxy('var s = "app=4EA9ADEA09B9C11E|reportUrl=/rb_1";')).toBeUndefined();
    expect(rewriteDynatraceCompleteScriptForProxy('var s = "app=4ea9adea09b9c11ef|reportUrl=/rb_1";')).toBeUndefined();
  });
});

describe('rewriteDynatraceBeaconResponseForProxy', () => {
  it('rewrites reportUrl, agentUri, cors=0, and appends |tp=500,50,1 when missing inside OK(...) responses', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|config=app=123|reportUrl=/rb_abc|agentUri=/ruxitagentjs_X_1.js|cors=0|dpvc=1')).toBe('OK(BF)|config=app=123|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|cors=1|dpvc=1|tp=500,50,1');
  });

  it('rewrites tp=500,50,0 to tp=500,50,1 inside OK(...) responses without duplicating existing tp= entries', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|config=app=123|reportUrl=/rb_abc|agentUri=/ruxitagentjs_X_1.js|tp=500,50,0|cors=0|dpvc=1')).toBe(
      'OK(BF)|config=app=123|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|tp=500,50,1|cors=1|dpvc=1',
    );
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|config=tp=500,50,0|reportUrl=/rb_abc|cors=0')).toBe('OK(BF)|config=tp=500,50,1|reportUrl=/metrics/collect|cors=1');
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|config=app=123|reportUrl=/rb_abc|tp=500,50,1|cors=1')).toBe('OK(BF)|config=app=123|reportUrl=/metrics/collect|tp=500,50,1|cors=1');
  });

  it('handles ampersand delimiters, trailing cors=0, and line endings without matching substrings', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)&reportUrl=/rb_1&agentUri=/ruxit.js&mycors=0&cors=01&cors=0\n')).toBe('OK(BF)&reportUrl=/metrics/collect&agentUri=/metrics/lib.js&mycors=0&cors=01&cors=1&tp=500,50,1\n');
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)&reportUrl=/rb_1&tp=500,50,0&cors=0\r\n')).toBe('OK(BF)&reportUrl=/metrics/collect&tp=500,50,1&cors=1\r\n');
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|cors=0')).toBe('OK(BF)|cors=1|tp=500,50,1');
  });

  it('leaves bare or non-config OK(...) acknowledgements untouched', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)')).toBe('OK(BF)');
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)\n')).toBe('OK(BF)\n');
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|p=1')).toBe('OK(BF)|p=1');
  });

  it('supports custom scriptPath and beaconPath overrides', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('OK(BF)|reportUrl=/rb_1|agentUri=/ruxit.js|cors=0', '/p/lib.js', '/p/beacon')).toBe('OK(BF)|reportUrl=/p/beacon|agentUri=/p/lib.js|cors=1|tp=500,50,1');
  });

  it('leaves non-OK responses untouched', () => {
    expect(rewriteDynatraceBeaconResponseForProxy('FL(BF)|reportUrl=/rb_abc|cors=0')).toBe('FL(BF)|reportUrl=/rb_abc|cors=0');
    expect(rewriteDynatraceBeaconResponseForProxy('')).toBe('');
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

  it('classifies 200 OK(...) responses as ok and rewrites embedded proxy URLs, cors=0, and tp=', () => {
    expect(classifyBeaconUpstreamResponse(200, 'OK(BF)|reportUrl=/rb_1|agentUri=/ruxit.js|cors=0')).toEqual({
      kind: 'ok',
      body: 'OK(BF)|reportUrl=/metrics/collect|agentUri=/metrics/lib.js|cors=1|tp=500,50,1',
    });

    expect(classifyBeaconUpstreamResponse(200, 'OK(BF)|reportUrl=/rb_1|agentUri=/ruxit.js|cors=0|tp=500,50,0', '/custom/lib.js', '/custom/collect')).toEqual({
      kind: 'ok',
      body: 'OK(BF)|reportUrl=/custom/collect|agentUri=/custom/lib.js|cors=1|tp=500,50,1',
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
