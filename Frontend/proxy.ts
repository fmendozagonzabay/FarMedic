import { NextResponse, type NextRequest } from "next/server"

import { isRole, homeForRole, roleFromPathname } from "@/lib/permissions/role-routes"

const TOKEN_COOKIE = "auth_token"
const ROLE_COOKIE = "auth_role"

function buildCsp(nonce: string): string {
  const isDev = process.env.NODE_ENV === "development"
  // style-src 'unsafe-inline': Radix UI y Leaflet posicionan con atributos style.
  // El CSS no ejecuta JavaScript. El resto de la política sí es lista blanca.
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.tile.openstreetmap.org",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ")
}

/**
 * Edge-level role guard, más la CSP de cada página.
 *
 * El nonce es nuevo en cada respuesta. Next.js lo lee del header
 * Content-Security-Policy de la request y lo estampa en sus <script>.
 * Un script inyectado no puede conocer ese valor.
 *
 * Reglas del guard (sin cambios de comportamiento):
 * 1. `/admin/*`, `/empleado/*`, `/cliente/*` requieren cookie `auth_token`.
 * 2. El prefijo de la URL debe coincidir con el rol de `auth_role`.
 *    Si no coincide, redirige a la home propia del rol.
 * 3. Si un usuario autenticado visita `/login`, lo manda a su home.
 *
 * Estas cookies enrutan la UI. La autoridad real sigue siendo el backend.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64")
  const csp = buildCsp(nonce)
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set("x-nonce", nonce)
  // Next.js extrae el nonce de esta cabecera al renderizar. Sin ella,
  // los scripts del framework quedan sin nonce y el navegador los bloquea.
  requestHeaders.set("Content-Security-Policy", csp)

  const response = guard(request, requestHeaders)
  response.headers.set("Content-Security-Policy", csp)
  return response
}

function guard(request: NextRequest, requestHeaders: Headers) {
  const { pathname } = request.nextUrl
  const token = request.cookies.get(TOKEN_COOKIE)?.value
  const rawRole = request.cookies.get(ROLE_COOKIE)?.value
  const role = isRole(rawRole) ? rawRole : null
  const requestedRole = roleFromPathname(pathname)

  if (requestedRole) {
    if (!token) return redirectTo(request, "/login", pathname)
    if (role && role !== requestedRole) return redirectTo(request, homeForRole(role))
    return next(requestHeaders)
  }

  if (pathname === "/login" && token && role) {
    return redirectTo(request, homeForRole(role))
  }

  return next(requestHeaders)
}

function next(requestHeaders: Headers) {
  return NextResponse.next({ request: { headers: requestHeaders } })
}

function redirectTo(request: NextRequest, pathname: string, nextPath?: string) {
  const url = request.nextUrl.clone()
  url.pathname = pathname
  if (nextPath) {
    url.searchParams.set("next", nextPath)
  } else {
    url.search = ""
  }
  return NextResponse.redirect(url)
}

// `matcher` debe ser estático: Next.js lo parsea en build.
// Cubre todas las páginas. Deja fuera la API, los estáticos y el prefetch,
// para no fijar un nonce que el navegador cachearía.
export const config = {
  matcher: [
    {
      source: "/((?!api|_next/static|_next/image|favicon.ico).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
}
