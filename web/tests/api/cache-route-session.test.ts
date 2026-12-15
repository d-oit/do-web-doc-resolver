import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";

import { DELETE } from "../../app/api/cache/route";
import * as cache from "../../lib/cache";
import { createSessionToken, SESSION_COOKIE, verifySessionToken } from "../../lib/session";

function descriptorFor(sessionId: string, input: string) {
  return cache.createResolutionDescriptor({
    sessionId,
    input,
    mode: "query",
    providers: ["serper"],
    profile: "balanced",
    deepResearch: false,
    maxChars: 500,
  });
}

function deleteRequest(token: string): NextRequest {
  return new NextRequest("http://localhost/api/cache", {
    method: "DELETE",
    headers: { cookie: `${SESSION_COOKIE}=${token}` },
  });
}

describe("/api/cache session-scoped DELETE", () => {
  beforeEach(() => {
    cache.clear();
  });

  it("clears only the caller's cached resolutions", async () => {
    const caller = createSessionToken();
    const other = createSessionToken();
    const callerEntry = descriptorFor(caller.sessionId, "shared query");
    const otherEntry = descriptorFor(other.sessionId, "shared query");

    await cache.set(callerEntry, { markdown: "caller result" });
    await cache.set(otherEntry, { markdown: "other result" });

    const response = await DELETE(deleteRequest(caller.token));

    expect(response.status).toBe(200);
    expect(await cache.get(callerEntry)).toBeNull();
    expect(await cache.get(otherEntry)).toEqual({ markdown: "other result" });
    expect(cache.size()).toBe(1);
    expect(verifySessionToken(response.cookies.get(SESSION_COOKIE)?.value)?.sessionId).toBe(
      caller.sessionId
    );
  });

  it("leaves legacy unscoped entries after a session DELETE", async () => {
    const caller = createSessionToken();
    const callerEntry = descriptorFor(caller.sessionId, "caller query");

    await cache.set("legacy-input", "query", { markdown: "legacy" });
    await cache.set(callerEntry, { markdown: "caller result" });

    const response = await DELETE(deleteRequest(caller.token));

    expect(response.status).toBe(200);
    expect(await cache.get(callerEntry)).toBeNull();
    expect(await cache.get("legacy-input", "query")).toEqual({ markdown: "legacy" });
    expect(cache.size()).toBe(1);
  });

  it("leaves another session's entries after a forged DELETE", async () => {
    const owner = createSessionToken();
    const ownerEntry = descriptorFor(owner.sessionId, "owner query");
    await cache.set(ownerEntry, { markdown: "owner result" });

    const forged = new NextRequest("http://localhost/api/cache", {
      method: "DELETE",
      headers: { cookie: `${SESSION_COOKIE}=${owner.sessionId}.tampered` },
    });
    const response = await DELETE(forged);

    expect(response.status).toBe(401);
    expect(await cache.get(ownerEntry)).toEqual({ markdown: "owner result" });
    expect(cache.size()).toBe(1);
  });
});
