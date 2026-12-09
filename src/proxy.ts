import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";

const PROTECTED_PAGE_PREFIXES = [
  "/dashboard",
  "/ledger",
  "/import-export",
  "/instruments",
  "/settings",
  "/admin",
];

function isProtectedPagePath(pathname: string): boolean {
  if (pathname === "/") {
    return true;
  }
  return PROTECTED_PAGE_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export function buildSafeCallbackUrlFromPath(pathWithQuery: string): string {
  if (
    !pathWithQuery.startsWith("/") ||
    pathWithQuery.startsWith("//") ||
    pathWithQuery.startsWith("/\\")
  ) {
    return "/dashboard";
  }
  return pathWithQuery;
}

function buildSafeCallbackUrl(request: NextRequest): string {
  return buildSafeCallbackUrlFromPath(
    `${request.nextUrl.pathname}${request.nextUrl.search}`,
  );
}

export function proxy(request: NextRequest): NextResponse {
  const { pathname } = request.nextUrl;
  const requestId = request.headers.get("x-request-id")?.trim() || crypto.randomUUID();

  if (isProtectedPagePath(pathname) && !getSessionCookie(request)) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("callbackUrl", buildSafeCallbackUrl(request));
    const redirectRes = NextResponse.redirect(loginUrl);
    redirectRes.headers.set("X-Request-Id", requestId);
    return redirectRes;
  }

  const response = NextResponse.next();
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js)$).*)",
  ],
};
