import { NextRequest, NextResponse } from "next/server";
import { HOME_PAGE } from "@/lib/sdui/descriptors/home-page";
import { HELP_PAGE } from "@/lib/sdui/descriptors/help-page";
import { SETTINGS_PAGE } from "@/lib/sdui/descriptors/settings-page";
import { SDUI_PAGE_SCHEMA, validateSduiPage } from "@/lib/sdui/schema";
import type { SduiPage } from "@/lib/sdui/types";

const PAGES: Record<string, SduiPage> = {
  home: HOME_PAGE,
  help: HELP_PAGE,
  settings: SETTINGS_PAGE,
};

/**
 * SDUI page tree endpoint.
 *
 * - `GET /api/ui` lists available pages and the page JSON Schema.
 * - `GET /api/ui?page=home|help|settings` serves that page's descriptor.
 */
export async function GET(request: NextRequest) {
  const page = request.nextUrl.searchParams.get("page");

  if (!page) {
    return NextResponse.json({
      pages: Object.keys(PAGES),
      schema: SDUI_PAGE_SCHEMA,
    });
  }

  const descriptor = Object.prototype.hasOwnProperty.call(PAGES, page) ? PAGES[page] : undefined;
  if (!descriptor) {
    return NextResponse.json({ error: `Unknown page: ${page}` }, { status: 404 });
  }

  const validation = validateSduiPage(descriptor);
  if (!validation.success) {
    return NextResponse.json(
      { error: "Invalid SDUI descriptor", details: validation.error.issues },
      { status: 500 }
    );
  }

  return NextResponse.json(descriptor);
}
