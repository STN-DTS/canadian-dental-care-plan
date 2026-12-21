/** Default consecutive upstream failures required to open the beacon circuit breaker. */
export const DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 5;

/** Default duration (ms) the beacon circuit breaker remains open before allowing recovery attempts. */
export const DEFAULT_CIRCUIT_BREAKER_OPEN_MS = 30_000;

/**
 * Abstraction for upstream failure-isolation circuit breakers (DIP boundary so handlers
 * depend on an interface and can be unit-tested with lightweight stubs).
 */
export interface CircuitBreaker {
  /** Returns `true` while the breaker is open and callers should shed load immediately. */
  isOpen(): boolean;
  /** Records a confirmed upstream success (ignored if the breaker is currently open). */
  recordSuccess(): void;
  /** Records an upstream failure; returns `true` when this failure transitions the breaker to open. */
  recordFailure(): boolean;
}

/**
 * Consecutive-failure circuit breaker with cooldown recovery.
 *
 * After the cooldown expires, the handler's concurrency bulkhead bounds recovery traffic.
 * Because `consecutiveFailures` stays at threshold until a post-cooldown request succeeds,
 * the first failure after cooldown re-opens immediately, while late in-flight completions
 * arriving while the breaker is already open are ignored so they cannot prematurely close
 * or extend the open window.
 */
export class BeaconCircuitBreaker implements CircuitBreaker {
  private consecutiveFailures = 0;
  private openUntilEpochMs = 0;
  private readonly failureThreshold: number;
  private readonly openDurationMs: number;

  constructor(failureThreshold = DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD, openDurationMs = DEFAULT_CIRCUIT_BREAKER_OPEN_MS) {
    this.failureThreshold = failureThreshold;
    this.openDurationMs = openDurationMs;
  }

  isOpen(): boolean {
    return Temporal.Now.instant().epochMilliseconds < this.openUntilEpochMs;
  }

  recordSuccess(): void {
    // Ignore late completions from requests admitted before the breaker opened.
    if (this.isOpen()) {
      return;
    }

    this.consecutiveFailures = 0;
    this.openUntilEpochMs = 0;
  }

  recordFailure(): boolean {
    const nowEpochMs = Temporal.Now.instant().epochMilliseconds;

    // Ignore late failures while the breaker is already open so they don't extend the cooldown.
    if (nowEpochMs < this.openUntilEpochMs) {
      return false;
    }

    this.consecutiveFailures += 1;

    if (this.consecutiveFailures >= this.failureThreshold) {
      this.openUntilEpochMs = nowEpochMs + this.openDurationMs;
      return true;
    }

    return false;
  }
}
