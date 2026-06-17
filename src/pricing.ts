// Per-model pricing in USD per 1,000,000 tokens.
// Source: Claude API pricing (input / output). Cache reads bill at ~0.1x the
// input rate; cache writes (5-minute TTL) at ~1.25x the input rate.
export interface ModelRate {
  input: number; // $ / 1M input tokens
  output: number; // $ / 1M output tokens
}

export const PRICING: Record<string, ModelRate> = {
  "claude-fable-5": { input: 10, output: 50 },
  "claude-mythos-5": { input: 10, output: 50 },
  "claude-opus-4-8": { input: 5, output: 25 },
  "claude-opus-4-7": { input: 5, output: 25 },
  "claude-opus-4-6": { input: 5, output: 25 },
  "claude-opus-4-5": { input: 5, output: 25 },
  "claude-opus-4-1": { input: 15, output: 75 },
  "claude-opus-4-0": { input: 15, output: 75 },
  "claude-sonnet-4-6": { input: 3, output: 15 },
  "claude-sonnet-4-5": { input: 3, output: 15 },
  "claude-sonnet-4-0": { input: 3, output: 15 },
  "claude-haiku-4-5": { input: 1, output: 5 },
  "claude-3-5-haiku": { input: 0.8, output: 4 },
};

// Fallback when a model id isn't in the table (e.g. a date-suffixed variant or a
// model newer than this build). We strip common suffixes and try a prefix match,
// then fall back to Opus-tier pricing so estimates stay in the right ballpark.
const DEFAULT_RATE: ModelRate = { input: 5, output: 25 };

const CACHE_READ_MULTIPLIER = 0.1;
const CACHE_WRITE_5M_MULTIPLIER = 1.25;
const CACHE_WRITE_1H_MULTIPLIER = 2.0;

export function rateForModel(model: string): ModelRate {
  if (PRICING[model]) {
    return PRICING[model];
  }
  // Try matching a known id as a prefix of the given model (handles date suffixes
  // and routing variants like `claude-opus-4-8[1m]` or `-fast`).
  for (const key of Object.keys(PRICING)) {
    if (model.startsWith(key)) {
      return PRICING[key];
    }
  }
  return DEFAULT_RATE;
}

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number; // total cache-write tokens (5m + 1h)
  cacheCreation1h: number; // of the above, the 1h-TTL portion
}

export function costForUsage(model: string, u: Usage): number {
  const rate = rateForModel(model);
  const write1h = u.cacheCreation1h;
  const write5m = Math.max(0, u.cacheCreation - write1h);
  return (
    (u.input * rate.input +
      u.output * rate.output +
      u.cacheRead * rate.input * CACHE_READ_MULTIPLIER +
      write5m * rate.input * CACHE_WRITE_5M_MULTIPLIER +
      write1h * rate.input * CACHE_WRITE_1H_MULTIPLIER) /
    1_000_000
  );
}
