import type { z } from "zod";
import { problemSchema, type Problem } from "./schemas";

/*
 * Calls to the history service, shared by server components and route
 * handlers. Every response is validated; the result says what went wrong in
 * terms the page can show. Plain module (no `server-only`) so tests can import
 * it; the base URL always comes from lib/server-config.ts on the server.
 */

export type ServiceResult<T> =
  | { kind: "ok"; data: T }
  | { kind: "problem"; problem: Problem }
  | { kind: "unreachable"; message: string }
  | { kind: "invalid"; message: string };

/** Read endpoints answer from memory; anything slower means the service is stuck. */
export const READ_TIMEOUT_MS = 10_000;

/**
 * A question can take several Claude rounds; most answers take a few seconds.
 * The service gives up on a question after 200 s (QUESTION_DEADLINE_SECONDS in
 * packages/service/src/objhist_service/deadline.py) and answers 504, so the
 * relay waits longer than that and never abandons a question still running.
 */
export const ASK_TIMEOUT_MS = 240_000;

export async function parseServiceResponse<T>(
  response: Response,
  schema: z.ZodType<T>,
): Promise<ServiceResult<T>> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      kind: "invalid",
      message: `The history service sent a response that is not JSON (HTTP ${response.status}).`,
    };
  }
  if (!response.ok) {
    const problem = problemSchema.safeParse(body);
    if (problem.success) {
      return { kind: "problem", problem: problem.data };
    }
    return {
      kind: "invalid",
      message: `The history service failed with HTTP ${response.status} and an unexpected body.`,
    };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      kind: "invalid",
      message: `The history service's response did not match the expected format: ${parsed.error.issues
        .slice(0, 3)
        .map((issue) => `${issue.path.join(".") || "(root)"} ${issue.message}`)
        .join("; ")}`,
    };
  }
  return { kind: "ok", data: parsed.data };
}

export async function fetchFromService<T>(
  baseUrl: string,
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit & { timeoutMs?: number } = {},
): Promise<ServiceResult<T>> {
  const { timeoutMs = READ_TIMEOUT_MS, signal, ...rest } = init;
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      ...rest,
      signal: combined,
      cache: "no-store",
      redirect: "error",
      headers: { accept: "application/json", ...(rest.headers ?? {}) },
    });
  } catch (error) {
    if (timeout.aborted) {
      return {
        kind: "unreachable",
        message: `The history service did not answer within ${Math.round(timeoutMs / 1000)} seconds.`,
      };
    }
    if (signal?.aborted) {
      throw error;
    }
    return {
      kind: "unreachable",
      message: "The history service is not running or cannot be reached.",
    };
  }
  return parseServiceResponse(response, schema);
}

/** Builds a query string from defined values only. */
export function query(
  params: Record<string, string | null | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, value);
    }
  }
  const text = search.toString();
  return text ? `?${text}` : "";
}
