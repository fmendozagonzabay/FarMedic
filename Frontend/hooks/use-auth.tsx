"use client"

/**
 * Contexto de autenticación del cliente (Tema 2).
 *
 * Control: cookie de sesión HttpOnly · ISO/IEC 27002:2022 8.5 y 8.26 ·
 * NIST SP 800-53 Rev. 5 SC-23 · NCI (CGE) 410-13 num. 12.
 *
 * El frontend ya NO conoce el token. Sabe que existe una sesión porque
 * `GET /api/auth/me` responde 200, y el navegador adjunta la cookie
 * `auth_token` por su cuenta. De ahí se desprenden cuatro consecuencias:
 *
 * 1. El contexto no expone `token` sino `isAuthenticated`. No hay nada que
 *    exponer: una cookie HttpOnly es ilegible para JavaScript.
 * 2. JavaScript no crea ni borra cookies de sesión. Las emite y las borra el
 *    backend con `Set-Cookie`, porque no puede hacerlo de otro modo.
 * 3. El perfil se guarda cifrado (Parte 7) solo como caché de pintado. La
 *    fuente de verdad es siempre el backend.
 * 4. Un 401 en cualquier petición cierra la sesión una sola vez, y el cierre
 *    se propaga a las demás pestañas por BroadcastChannel.
 */

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"

import { API_BASE, SESSION_EXPIRED_EVENT } from "@/lib/api"
import { secureGet, secureSet, wipeSecureStorage } from "@/lib/secure-storage"
import { useIdleLogout } from "@/hooks/use-idle-logout"

interface User {
  id: number
  nombre: string
  email: string
  rol: {
    id: number
    nombre: string
  }
  sucursal_id: number | null
  sucursal?: any
  telefono?: string | null
  direccion?: string | null
  google_oauth_id?: string | null
  created_at?: string | null
}

/** Lo único que el backend revela de la sesión. El token no se revela. */
interface SessionInfo {
  idle_minutes?: number
}

/** Motivo del cierre: decide qué se le dice al usuario. */
type LogoutReason = "manual" | "idle" | "expired"

interface AuthContextType {
  user: User | null
  /** Sustituye al antiguo `token`. El cliente solo puede saber si hay sesión. */
  isAuthenticated: boolean
  isLoading: boolean
  login: (user: User, session?: SessionInfo) => void
  logout: (reason?: LogoutReason) => Promise<void>
  /** Reemplaza el user en caché sin tocar la sesión (self-edit del perfil). */
  setUser: (user: User) => void
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

/** Caché cifrada del perfil. El prefijo `farmedic.` lo barre wipeSecureStorage. */
const USER_KEY = "farmedic.auth.usuario"
/** Claves EN CLARO que escribía la versión anterior. Se purgan al cargar. */
const LEGACY_KEYS = ["auth_token", "auth_user"]
/** Mismo canal que use-idle-logout (Parte 6), para que las pestañas se enteren. */
const SESSION_CHANNEL = "farmedic-session"
/** Respaldo si /session-config no responde. El backend es la fuente única. */
const DEFAULT_IDLE_MINUTES = 5

const LOGOUT_MESSAGES: Record<LogoutReason, string | null> = {
  manual: null,
  idle: "Sesión cerrada por inactividad",
  expired: "Tu sesión expiró. Vuelve a iniciar sesión.",
}

/** Pregunta al backend quién es el usuario. La cookie HttpOnly viaja sola. */
async function fetchMe(): Promise<User | null> {
  try {
    const res = await fetch(`${API_BASE}/api/auth/me`, {
      credentials: "include",
      headers: { Accept: "application/json" },
    })
    if (!res.ok) return null
    return (await res.json()) as User
  } catch {
    return null
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUserState] = useState<User | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [idleMinutes, setIdleMinutes] = useState(DEFAULT_IDLE_MINUTES)
  const router = useRouter()

  /**
   * Borra todo rastro local: los datos cifrados y la clave AES que los
   * descifra. Destruir la clave vuelve ilegible cualquier resto (crypto-shredding).
   */
  const clearLocal = useCallback(async () => {
    setUserState(null)
    await wipeSecureStorage(LEGACY_KEYS)
  }, [])

  // ---- 1. Recuperar la sesión al cargar la aplicación ----------------------
  useEffect(() => {
    // Restos de la versión anterior: token y perfil en claro.
    LEGACY_KEYS.forEach((k) => {
      try {
        window.localStorage.removeItem(k)
      } catch {
        // Navegación privada o almacenamiento bloqueado.
      }
    })

    let cancelled = false

    // Tiempo de inactividad: fuente única, el backend.
    void fetch(`${API_BASE}/api/auth/session-config`, {
      headers: { Accept: "application/json" },
    })
      .then((r) => (r.ok ? (r.json() as Promise<SessionInfo>) : null))
      .then((cfg) => {
        if (!cancelled && cfg?.idle_minutes) setIdleMinutes(cfg.idle_minutes)
      })
      .catch(() => {
        // Se mantiene DEFAULT_IDLE_MINUTES.
      })

    void (async () => {
      // 1) Caché cifrada: pinta sin esperar la red.
      const cached = await secureGet<User>(USER_KEY)
      if (!cancelled && cached) {
        setUserState(cached)
        setIsLoading(false)
      }

      // 2) El backend confirma contra la cookie. Es la autoridad.
      const fresh = await fetchMe()
      if (cancelled) return

      if (fresh) {
        setUserState(fresh)
        void secureSet(USER_KEY, fresh)
      } else {
        await clearLocal()
      }
      setIsLoading(false)
    })()

    return () => {
      cancelled = true
    }
  }, [clearLocal])

  // ---- 2. Login: ya no recibe ni guarda token -----------------------------
  const login = useCallback((newUser: User, session?: SessionInfo) => {
    setUserState(newUser)
    void secureSet(USER_KEY, newUser)
    if (session?.idle_minutes) setIdleMinutes(session.idle_minutes)
    setIsLoading(false)

    // Strict Mode en desarrollo y el callback de OAuth disparan esto dos veces.
    const w = window as unknown as { _last_auth_toast?: number }
    if (Date.now() - (w._last_auth_toast ?? 0) > 2000) {
      toast.success(`Bienvenido, ${newUser.nombre}`)
      w._last_auth_toast = Date.now()
    }
  }, [])

  // ---- 3. Logout: sin cabecera Bearer; el backend borra las cookies -------
  const logout = useCallback(
    async (reason: LogoutReason = "manual", broadcast = true) => {
      try {
        // Ruta pública: debe poder borrar las cookies HttpOnly aunque el
        // token ya haya expirado. JavaScript no puede borrarlas por su cuenta.
        await fetch(`${API_BASE}/api/auth/logout`, {
          method: "POST",
          credentials: "include",
          headers: { Accept: "application/json" },
        })
      } catch {
        // Sin red: el cliente se limpia igual.
      }

      await clearLocal()

      if (broadcast && typeof BroadcastChannel !== "undefined") {
        const channel = new BroadcastChannel(SESSION_CHANNEL)
        channel.postMessage({ type: "logout", reason })
        channel.close()
      }

      const message = LOGOUT_MESSAGES[reason]
      if (message) toast.info(message)

      router.push("/login")
    },
    [clearLocal, router],
  )

  // ---- 4. Escuchas: el 401 propio y el cierre en otra pestaña -------------
  useEffect(() => {
    // lib/api.ts dispara este evento ante cualquier 401.
    const onSessionExpired = () => {
      if (!user) return // un 401 en una ruta pública no cierra nada
      void logout("expired")
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired)

    const channel =
      typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(SESSION_CHANNEL) : null

    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== "logout" || !user) return
      // La otra pestaña ya avisó al backend: acá solo limpiar y redirigir.
      void clearLocal().then(() => router.push("/login"))
    }
    channel?.addEventListener("message", onMessage)

    return () => {
      window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired)
      channel?.removeEventListener("message", onMessage)
      channel?.close()
    }
  }, [user, logout, clearLocal, router])

  // ---- 5. Cierre por inactividad en el cliente (Parte 6) ------------------
  useIdleLogout({
    enabled: !!user,
    idleMinutes,
    onTimeout: () => {
      void logout("idle")
    },
  })

  const replaceUser = useCallback((next: User) => {
    setUserState(next)
    void secureSet(USER_KEY, next)
  }, [])

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isLoading,
        login,
        logout,
        setUser: replaceUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider")
  }
  return context
}
