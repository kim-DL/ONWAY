import { setPrivateCallableResponse } from "../shared/private-callable-response.js";
import { logger } from "firebase-functions";
import { defineSecret } from "firebase-functions/params";
import { HttpsError, onCall } from "firebase-functions/v2/https";
import { z } from "zod";

import { KakaoLocalClient, KakaoLocalClientError } from "../sync/kakao-local-client.js";
import { requireCustomerActor } from "./customer-authorization.js";
import {
  customerListPageSchema, customerLocationCandidateSchema, customerPointSchema, saveCustomerInputSchema,
  type LocationCandidate,
} from "./customer-contract.js";
import { CustomerNotFound, CustomerRequestCollision, CustomerRevisionConflict, CustomerService, customerResponse } from "./customer-service.js";
import { reverseCustomerAddress } from "./customer-location.js";
import { createRegisteredAddressResolver } from "../delivery-planning/registered-address.js";

const emulator = process.env.FUNCTIONS_EMULATOR === "true";
const kakaoRestApiKey = defineSecret("KAKAO_REST_API_KEY");
const options = { enforceAppCheck: !emulator, maxInstances: 10, region: "asia-northeast3" as const };
const locationOptions = { ...options, timeoutSeconds: 30, secrets: emulator ? [] : [kakaoRestApiKey] };


function safeCustomerError(error: unknown): HttpsError {
  if (error instanceof HttpsError) return error;
  if (error instanceof CustomerRevisionConflict) return new HttpsError("aborted", "다른 직원이 먼저 수정했습니다. 최신 정보를 확인해주세요.");
  if (error instanceof CustomerRequestCollision) return new HttpsError("already-exists", "요청 식별자가 이미 사용되었습니다.");
  if (error instanceof CustomerNotFound) return new HttpsError("not-found", "거래처를 찾을 수 없습니다.");
  if (error instanceof KakaoLocalClientError) return new HttpsError(
    error.httpStatus === 429 ? "resource-exhausted" : "unavailable", "지도 위치 검색에 연결하지 못했습니다. 잠시 후 다시 시도해주세요.",
  );
  // Raw errors can contain validation inputs and upstream URLs. Never log them.
  logger.error("Customer operation failed.", { category: error instanceof z.ZodError ? "contract" : "internal" });
  return new HttpsError("internal", "거래처 요청을 처리하지 못했습니다.");
}

export const getCustomerCatalogVersion = onCall(options, async (request) => {
  setPrivateCallableResponse(request);
  try {
    await requireCustomerActor(request);
    if (!z.object({}).strict().safeParse(request.data).success) throw new HttpsError("invalid-argument", "목록 요청을 확인해주세요.");
    const version = await new CustomerService().catalogVersion();
    await requireCustomerActor(request);
    return version;
  } catch (error) { throw safeCustomerError(error); }
});

// Only the server validates this request. Reuse the exact pagination cursor
// contract without shipping the request validator to every customer screen.
const customerListInputSchema = z.object({
  afterId: customerListPageSchema.shape.nextCursor.default(null),
  includeOverviewPhoto: z.boolean().optional(),
  includeCatalogVersion: z.literal(true).optional(),
}).strict();

export const listCustomers = onCall(options, async (request) => {
  setPrivateCallableResponse(request);
  try {
    await requireCustomerActor(request);
    const parsed = customerListInputSchema.safeParse(request.data);
    if (!parsed.success) throw new HttpsError("invalid-argument", "목록 요청을 확인해주세요.");
    const { afterId, includeOverviewPhoto, includeCatalogVersion } = parsed.data;
    const result = await new CustomerService().list(afterId, includeOverviewPhoto, includeCatalogVersion);
    // Reject data read while a session was being revoked, rather than returning
    // it based only on authorization checked before the database round-trip.
    await requireCustomerActor(request);
    return result;
  } catch (error) { throw safeCustomerError(error); }
});

export const saveCustomer = onCall(options, async (request) => {
  setPrivateCallableResponse(request);
  try {
    const actor = await requireCustomerActor(request);
    const parsed = saveCustomerInputSchema.safeParse(request.data);
    if (!parsed.success) throw new HttpsError("invalid-argument", "거래처 입력을 확인해주세요.");
    return customerResponse(await new CustomerService().save(parsed.data, actor), parsed.data.includeOverviewPhoto);
  } catch (error) { throw safeCustomerError(error); }
});

function locationClient() {
  const key = emulator ? process.env.KAKAO_REST_API_KEY?.trim() : kakaoRestApiKey.value().trim();
  if (!key) throw new HttpsError("unavailable", "지도 검색 설정이 필요합니다. 주소와 좌표를 직접 입력할 수 있습니다.");
  return new KakaoLocalClient({ restApiKey: key });
}

const resolveRegisteredAddress = createRegisteredAddressResolver(() => emulator ? process.env.KAKAO_REST_API_KEY ?? "" : kakaoRestApiKey.value());

export const searchCustomerLocations = onCall(locationOptions, async (request) => {
  setPrivateCallableResponse(request);
  try {
    await requireCustomerActor(request);
    const parsed = z.object({ query: z.string().trim().min(2).max(500), addressOnly: z.boolean().optional() }).strict().safeParse(request.data);
    if (!parsed.success) throw new HttpsError("invalid-argument", "주소 또는 장소를 두 글자 이상 입력해주세요.");
    if (parsed.data.addressOnly) {
      const point = await resolveRegisteredAddress(parsed.data.query);
      await requireCustomerActor(request);
      return point ? [{ id: "address", name: parsed.data.query, address: parsed.data.query, point }] : [];
    }
    const client = locationClient();
    const [address, places] = await Promise.allSettled([
      client.searchAddress(parsed.data.query), client.searchKeyword({ query: parsed.data.query }),
    ]);
    if (address.status === "rejected" && places.status === "rejected") throw address.reason;
    const candidates: LocationCandidate[] = [];
    if (address.status === "fulfilled" && address.value) {
      candidates.push({
        id: "address", name: address.value.roadAddress || address.value.addressName,
        address: address.value.roadAddress || address.value.addressName,
        point: { latitude: address.value.latitude, longitude: address.value.longitude },
      });
    }
    if (places.status === "fulfilled") for (const place of places.value) {
      candidates.push({ id: `place-${place.placeId}`, name: place.name,
        address: place.roadAddress || place.addressName, point: { latitude: place.latitude, longitude: place.longitude } });
    }
    if (candidates.length === 0 && (address.status === "rejected" || places.status === "rejected")) {
      throw address.status === "rejected" ? address.reason : places.status === "rejected" ? places.reason : new Error("Location search unavailable.");
    }
    await requireCustomerActor(request);
    return z.array(customerLocationCandidateSchema).max(16).parse(candidates);
  } catch (error) { throw safeCustomerError(error); }
});

export const reverseCustomerLocation = onCall(locationOptions, async (request) => {
  setPrivateCallableResponse(request);
  try {
    await requireCustomerActor(request);
    const parsed = customerPointSchema.safeParse(request.data);
    if (!parsed.success) throw new HttpsError("invalid-argument", "실제 납품지점 좌표를 확인해주세요.");
    const result = await reverseCustomerAddress(locationClient(), parsed.data);
    await requireCustomerActor(request);
    return result;
  } catch (error) { throw safeCustomerError(error); }
});
