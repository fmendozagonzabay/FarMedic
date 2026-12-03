/**
 * Cifrado del almacenamiento local del cliente (Tema 2 — Control 7.3).
 *
 * Control: ISO/IEC 27002:2022 8.24 · NIST SP 800-53 SC-28 · NCI 410-13 num. 12.
 *
 * Usa AES-GCM de 256 bits vía Web Crypto API con una clave no exportable
 * (`extractable: false`) almacenada en IndexedDB (`farmedic-keys`).
 *
 * ANÁLISIS CRÍTICO (límite frente a XSS):
 * El cifrado en `localStorage` NO protege contra un ataque XSS activo en la
 * página. Un script inyectado se ejecuta en el mismo origen y puede invocar
 * `secureGet()` igual que la aplicación; `extractable: false` impide copiar
 * los bytes de la clave, pero no impide usarla desde el mismo origen.
 * Por esta razón el token de sesión NUNCA se guarda aquí (vive en una cookie
 * HttpOnly) y la defensa contra XSS recae en la CSP con nonce.
 */

const DB_NAME = "farmedic-keys"
const DB_VERSION = 1
const STORE_NAME = "keys"
const KEY_ID = "local-storage-aes-gcm"
const PREFIX = "enc:v1:"

let cachedKeyPromise: Promise<CryptoKey | null> | null = null

function canUseCrypto(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.crypto?.subtle !== "undefined" &&
    typeof window.indexedDB !== "undefined"
  )
}

function openKeyDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = window.indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function readStoredKey(db: IDBDatabase): Promise<CryptoKey | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly")
    const req = tx.objectStore(STORE_NAME).get(KEY_ID)
    req.onsuccess = () => resolve((req.result as CryptoKey | undefined) ?? null)
    req.onerror = () => reject(req.error)
  })
}

function saveStoredKey(db: IDBDatabase, key: CryptoKey): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite")
    tx.objectStore(STORE_NAME).put(key, KEY_ID)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

async function loadOrCreateKey(): Promise<CryptoKey | null> {
  if (!canUseCrypto()) return null
  const db = await openKeyDb()
  try {
    const existing = await readStoredKey(db)
    if (existing) return existing

    const key = await window.crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false, // no exportable: ni el propio código puede leer los bytes de la clave
      ["encrypt", "decrypt"],
    )
    await saveStoredKey(db, key)
    return key
  } finally {
    db.close()
  }
}

function getKey(): Promise<CryptoKey | null> {
  if (!canUseCrypto()) return Promise.resolve(null)
  if (!cachedKeyPromise) {
    cachedKeyPromise = loadOrCreateKey().catch(() => {
      cachedKeyPromise = null
      return null
    })
  }
  return cachedKeyPromise
}

function toBase64(bytes: Uint8Array): string {
  let binary = ""
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

function fromBase64(b64: string) {
  const binary = atob(b64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

export async function secureSet(key: string, value: unknown): Promise<void> {
  try {
    const cryptoKey = await getKey()
    if (!cryptoKey) return
    const iv = window.crypto.getRandomValues(new Uint8Array(12))
    const encoded = new TextEncoder().encode(JSON.stringify(value))
    const encrypted = await window.crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      cryptoKey,
      encoded,
    )
    const payload = `${PREFIX}${toBase64(iv)}.${toBase64(new Uint8Array(encrypted))}`
    window.localStorage.setItem(key, payload)
  } catch {
    // Silencioso si el almacenamiento o Web Crypto no están disponibles.
  }
}

export async function secureGet<T>(key: string): Promise<T | null> {
  if (typeof window === "undefined") return null
  const raw = window.localStorage.getItem(key)
  if (!raw || !raw.startsWith(PREFIX)) return null

  const body = raw.slice(PREFIX.length)
  const dotIdx = body.indexOf(".")
  if (dotIdx <= 0) {
    window.localStorage.removeItem(key)
    return null
  }

  try {
    const cryptoKey = await getKey()
    if (!cryptoKey) return null
    const iv = fromBase64(body.slice(0, dotIdx))
    const cipherBytes = fromBase64(body.slice(dotIdx + 1))
    const decrypted = await window.crypto.subtle.decrypt(
      { name: "AES-GCM", iv },
      cryptoKey,
      cipherBytes,
    )
    return JSON.parse(new TextDecoder().decode(decrypted)) as T
  } catch {
    // Si el dato fue manipulado o la clave cambió, GCM falla y se descarta.
    window.localStorage.removeItem(key)
    return null
  }
}

export async function wipeSecureStorage(keys: string[] = []): Promise<void> {
  cachedKeyPromise = null
  if (typeof window === "undefined") return

  for (const k of keys) {
    window.localStorage.removeItem(k)
  }
  for (let i = window.localStorage.length - 1; i >= 0; i--) {
    const k = window.localStorage.key(i)
    if (k && k.startsWith("farmedic.")) {
      window.localStorage.removeItem(k)
    }
  }

  if (typeof window.indexedDB !== "undefined") {
    await new Promise<void>((resolve) => {
      const req = window.indexedDB.deleteDatabase(DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
  }
}
