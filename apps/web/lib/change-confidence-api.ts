import "server-only";
import {
  changeConfidenceSchema,
  type ChangeConfidence,
} from "./change-confidence";
import { historyApiUrl } from "./server-config";
import { fetchFromService, type ServiceResult } from "./service-client";

/**
 * Server-side call for the change estimates. Kept apart from
 * lib/change-confidence.ts because that module is also imported by the
 * client-side change log, which must not pull in `server-only` code.
 */
export async function getSessionChangeConfidence(
  session: string,
): Promise<ServiceResult<ChangeConfidence>> {
  return fetchFromService(
    await historyApiUrl(),
    `/sessions/${encodeURIComponent(session)}/change-confidence`,
    changeConfidenceSchema,
  );
}
