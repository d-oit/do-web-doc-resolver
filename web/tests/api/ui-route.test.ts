import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "../../app/api/ui/route";

function get(query = ""): NextRequest {
  return new NextRequest(`http://localhost/api/ui${query}`);
}

describe("/api/ui route", () => {
  it("lists available pages and the page schema", async () => {
    const response = await GET(get());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.pages).toEqual(["home", "help", "settings"]);
    expect(body.schema.title).toBe("SDUIPage");
    expect(body.schema.$schema).toContain("json-schema.org");
  });

  it("serves known page descriptors", async () => {
    for (const page of ["home", "help", "settings"]) {
      const response = await GET(get(`?page=${page}`));
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.id).toBe(page);
      expect(body.version).toBe(1);
      expect(body.root).toBeTruthy();
    }
  });

  it("returns 404 for unknown pages", async () => {
    const response = await GET(get("?page=missing"));
    expect(response.status).toBe(404);
    const body = await response.json();
    expect(body.error).toContain("Unknown page");
  });
});
