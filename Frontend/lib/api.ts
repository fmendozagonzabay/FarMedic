/**
 * Wrapper mínimo de fetch para hablar con el backend Laravel.
 *
 * Tema 2 — la sesión viaja en una cookie HttpOnly:
 * - Ya no se lee ningún token de `localStorage`. JavaScript no tiene acceso a
 *   la cookie `auth_token`, así que un XSS no puede leerla ni exfiltrarla.
 * - `credentials: "include"` hace que el navegador adjunte esa cookie solo.
 * - Un 401 dispara `SESSION_EXPIRED_EVENT`; `hooks/use-auth.tsx` lo escucha y
 *   cierra la sesión en el cliente.
 *
 * - Resuelve la URL contra `NEXT_PUBLIC_API_URL`. Vacío = mismo origen, que es
 *   el modo normal: el rewrite de `next.config.ts` reenvía `/api/*` al backend.
 * - Lanza `ApiError` con status y payload cuando el backend responde non-2xx.
 */

export const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? ""
export const SESSION_EXPIRED_EVENT = "farmedic:session-expired"

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly payload?: unknown,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

type ApiOptions = {
  signal?: AbortSignal
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  body?: unknown
}

export async function apiFetch<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const url = `${API_BASE}/api${path.startsWith("/") ? path : `/${path}`}`

  // FormData se envía tal cual: el browser fija Content-Type con el boundary correcto.
  const isFormData = typeof FormData !== "undefined" && opts.body instanceof FormData

  const headers: HeadersInit = {
    Accept: "application/json",
    ...(opts.body !== undefined && !isFormData ? { "Content-Type": "application/json" } : {}),
  }

  const res = await fetch(url, {
    method: opts.method ?? "GET",
    headers,
    credentials: "include", // envía la cookie HttpOnly de sesión
    signal: opts.signal,
    body:
      opts.body === undefined
        ? undefined
        : isFormData
          ? (opts.body as FormData)
          : JSON.stringify(opts.body),
  })

  if (!res.ok) {
    // Sesión expirada o cookie revocada: avisar al contexto de autenticación
    // antes de lanzar, para que cierre la sesión una sola vez.
    if (res.status === 401 && typeof window !== "undefined") {
      window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))
    }

    let payload: unknown = undefined
    try {
      payload = await res.json()
    } catch {
      // sin body o no-JSON
    }
    throw new ApiError(res.status, `HTTP ${res.status} en ${path}`, payload)
  }

  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}
