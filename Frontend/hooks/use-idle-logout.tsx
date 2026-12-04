"use client"

/**
 * Cierre de sesión por inactividad en el cliente (Tema 2).
 *
 * Control: ISO/IEC 27002:2022 8.1 (dispositivos de usuario final) ·
 * NIST SP 800-53 AC-11 (bloqueo del dispositivo) · NCI 410-13 num. 3.
 *
 * - Mide la inactividad con marcas de tiempo, no con un setTimeout largo: los
 *   navegadores ralentizan los temporizadores de pestañas en segundo plano.
 * - Avisa `warnSeconds` antes del cierre y llama a `onTimeout` al vencer.
 * - Heartbeat: si hubo actividad real, consulta `/api/auth/me` para que el
 *   servidor (que mide la inactividad por peticiones) no expulse a un usuario
 *   que lee sin hacer peticiones. Si responde 401, la sesión ya no existe.
 * - La actividad en una pestaña mantiene vivas las demás (BroadcastChannel).
 *
 * El servidor sigue siendo la autoridad: este hook solo cubre la sesión
 * abandonada con la pestaña abierta.
 */

import { useEffect, useRef } from "react"
import { toast } from "sonner"

const CHANNEL_NAME = "farmedic-session"
const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "scroll", "touchstart"] as const
const HEARTBEAT_MS = 30_000
const CHECK_MS = 1_000
/** Evita procesar y difundir cientos de eventos por segundo (mousemove, scroll). */
const ACTIVITY_THROTTLE_MS = 1_000
const WARNING_TOAST_ID = "idle-logout-warning"

/** Mismo origen que el resto de la app: vacío = rewrite de Next.js hacia el backend. */
const API_BASE = process.env.NEXT_PUBLIC_API_URL ?? ""

interface UseIdleLogoutOptions {
  enabled: boolean
  idleMinutes: number
  onTimeout: () => void
  warnSeconds?: number
}

export function useIdleLogout({
  enabled,
  idleMinutes,
  onTimeout,
  warnSeconds = 60,
}: UseIdleLogoutOptions) {
  // Ref para que el efecto no se reinicie cada vez que cambia la función.
  const onTimeoutRef = useRef(onTimeout)
  useEffect(() => {
    onTimeoutRef.current = onTimeout
  }, [onTimeout])

  useEffect(() => {
    if (!enabled || !(idleMinutes > 0)) return

    const idleMs = idleMinutes * 60_000
    const warnMs = Math.min(warnSeconds * 1000, idleMs)

    let lastActivity = Date.now()
    let lastHeartbeat = Date.now()
    let activitySinceHeartbeat = false
    let warned = false
    let finished = false

    const channel =
      typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(CHANNEL_NAME) : null

    const finish = () => {
      if (finished) return
      finished = true
      toast.dismiss(WARNING_TOAST_ID)
      onTimeoutRef.current()
    }

    const heartbeat = async () => {
      if (!activitySinceHeartbeat || Date.now() - lastHeartbeat < HEARTBEAT_MS) return
      activitySinceHeartbeat = false
      lastHeartbeat = Date.now()
      try {
        const res = await fetch(`${API_BASE}/api/auth/me`, {
          credentials: "include", // la cookie HttpOnly de sesión viaja sola
          headers: { Accept: "application/json" },
        })
        if (res.status === 401) finish() // el servidor ya cerró la sesión
      } catch {
        // Sin red: no se cierra la sesión por un fallo de conexión.
      }
    }

    /** @param fromOtherTab la actividad llegó por el canal: no se reenvía. */
    const markActivity = (fromOtherTab = false) => {
      const now = Date.now()
      if (!fromOtherTab && now - lastActivity < ACTIVITY_THROTTLE_MS && !warned) return
      lastActivity = now
      if (warned) {
        warned = false
        toast.dismiss(WARNING_TOAST_ID)
      }
      if (fromOtherTab) return
      activitySinceHeartbeat = true
      channel?.postMessage({ type: "activity", at: now })
      void heartbeat()
    }

    const check = () => {
      if (finished) return
      const elapsed = Date.now() - lastActivity
      if (elapsed >= idleMs) {
        finish()
        return
      }
      if (elapsed >= idleMs - warnMs) {
        warned = true
        const seconds = Math.ceil((idleMs - elapsed) / 1000)
        // Mismo id: sonner actualiza el aviso existente (cuenta regresiva).
        toast.warning("Tu sesión está por cerrarse por inactividad", {
          id: WARNING_TOAST_ID,
          description: `Se cerrará en ${seconds} segundos.`,
          duration: Infinity,
          action: { label: "Seguir conectado", onClick: () => markActivity(false) },
        })
      }
    }

    const onActivity = () => markActivity(false)

    // Al volver a la pestaña primero se comprueba si ya venció: si se contara
    // como actividad antes, una sesión abandonada se "reviviría".
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return
      check()
      if (!finished) markActivity(false)
    }

    channel?.addEventListener("message", (event: MessageEvent) => {
      if (event.data?.type === "activity") markActivity(true)
    })
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true }))
    document.addEventListener("visibilitychange", onVisibilityChange)
    const interval = window.setInterval(check, CHECK_MS)

    return () => {
      window.clearInterval(interval)
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity))
      document.removeEventListener("visibilitychange", onVisibilityChange)
      channel?.close()
      toast.dismiss(WARNING_TOAST_ID)
    }
  }, [enabled, idleMinutes, warnSeconds])
}
