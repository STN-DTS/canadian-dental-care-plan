import { register } from 'node:module';

// Register the OpenTelemetry ESM loader hook before importing the SDK or any instrumented libraries
// so import-in-the-middle can intercept and wrap them.
// Note: Node.js deprecates module.register() in favor of module.registerHooks(),
// but @opentelemetry/instrumentation/hook.mjs still requires module.register() per OpenTelemetry's ESM docs.
register('@opentelemetry/instrumentation/hook.mjs', import.meta.url);

// Dynamically import the SDK after register() so static ESM import hoisting cannot load modules before the hook is active.
const { startTelemetry } = await import('./telemetry-sdk.server');
startTelemetry();
