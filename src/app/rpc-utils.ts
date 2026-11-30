// TypeScript | src/app/rpc-utils.ts | Sanitizes RPC payloads by stripping undefined properties before BB JSON validation

export function stripUndefinedJson<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedJson(item)) as unknown as T;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry !== undefined) {
      result[key] = stripUndefinedJson(entry);
    }
  }
  return result as T;
}
