---
status: draft
code_path: Frontend/next.config.ts, Frontend/components/custom/admin/sucursales/sucursales-map.tsx, Frontend/public/leaflet, Backend/.env.example, Frontend/.env.example
---

# Seguridad del cliente y gestión de sesión

Esta nota registra las decisiones del tema de seguridad del cliente y sus límites.
Su estado es `draft` mientras el equipo integra y revisa el diseño completo en la rama.

## Decisiones

| ID | Decisión | Motivo |
|---|---|---|
| D1 | El backend emite el token de sesión en una cookie `HttpOnly`, `Secure` y `SameSite=Strict`. | JavaScript no puede leer el token y el navegador limita su envío entre sitios. |
| D2 | Sanctum obtiene el token de la cookie; Bearer queda como alternativa para herramientas y pruebas. | La sesión del navegador no depende de guardar el token en código cliente. |
| D3 | Google OAuth termina en el frontend sin incluir el token en la URL. | Evita que el token quede en historial, logs o cabeceras `Referer`. |
| D4 | El frontend consulta `/api/auth/me` para recuperar al usuario y no persiste el token en `localStorage`. | Un XSS no debe poder extraer directamente el token de sesión. |
| D5 | El servidor aplica expiración por inactividad y un límite absoluto de vida de sesión. | Limita sesiones abandonadas y sesiones que permanecen abiertas indefinidamente. |
| D6 | El cliente avisa antes del cierre por inactividad y mantiene un heartbeat mientras hay actividad. | Coordina el aviso de interfaz con el límite que aplica el servidor. |
| D7 | Los datos locales de usuario y carrito se cifran con AES-GCM y se eliminan junto con su clave al cerrar sesión. | Reduce exposición de datos almacenados en el dispositivo; no protege frente a XSS activo. |
| D8 | La política CSP usa nonce por respuesta, limita conexiones al mismo origen y permite solo los recursos de imagen necesarios del mapa. | Reduce la ejecución de scripts inyectados y la salida de datos a otros sitios. |
| D9 | Las cabeceras `X-Frame-Options: DENY` y `frame-ancestors 'none'` impiden embeber la aplicación. | Mitiga clickjacking; `nosniff` y las políticas de referencia completan las cabeceras de defensa. |
| D10 | Next.js genera integridad SRI SHA-256 para los scripts del build. | El navegador rechaza un recurso cuyo contenido no coincide con el hash publicado. |
| D11 | Los iconos PNG de Leaflet se sirven desde `public/leaflet`; las teselas del mapa siguen viniendo de OpenStreetMap. | Elimina el CDN de terceros para los iconos y conserva el proveedor de teselas declarado. |
| D12 | En producción no se publican source maps; se eliminan `console` salvo errores y no se agrega un ofuscador externo. El backend se configura mediante `BACKEND_URL`. | Reduce información expuesta sin prometer confidencialidad del código cliente y permite ajustar el proxy por entorno. |

## Límite del cifrado local

El cifrado protege datos en reposo frente a lectura casual del almacenamiento del navegador.
No protege contra un XSS que se ejecuta dentro de FarMedic: ese código puede llamar a las
mismas funciones de descifrado que la aplicación. La clave no exportable impide copiarla,
pero no impide usarla desde el mismo origen. Por eso el token de sesión se excluye del
almacenamiento local.

## Riesgos residuales

- Un XSS activo puede operar con los permisos de la página y leer datos descifrados.
- Las teselas de OpenStreetMap continúan siendo solicitudes a un servicio externo.
- SRI cubre recursos con hash publicados, como los scripts del build; no sustituye la CSP
  para scripts en línea ni protege las imágenes del mapa.
- La minificación, la eliminación de source maps y de mensajes de consola dificultan el
  análisis, pero no ocultan secretos ni impiden la ingeniería inversa.
- En producción, `BACKEND_URL` debe apuntar al backend desplegado. Si no se configura, el
  frontend conserva el comportamiento actual sin proxy de backend en producción.

## Matriz de controles

| Control | Referencias del documento |
|---|---|
| Cookies de sesión y protección de autenticación | ISO/IEC 27002:2022 8.5 y 8.26; NIST SP 800-53 SC-23 y SC-8; CGE 410-13 num. 12 |
| Inactividad y expiración | ISO/IEC 27002:2022 8.1 y 8.5; NIST SP 800-53 AC-11 y AC-12; CGE 410-13 num. 3 |
| Cifrado en almacenamiento local | ISO/IEC 27002:2022 8.24; NIST SP 800-53 SC-28; CGE 410-13 num. 12 |
| CSP y recursos externos | ISO/IEC 27002:2022 8.26 y 8.28; NIST SP 800-53 SC-18 y SI-7; CGE 410-13 num. 5 |
| Anti-clickjacking y reducción de exposición del cliente | ISO/IEC 27002:2022 8.26 y 8.28; NIST SP 800-53 SA-8 y SC-30; CGE 410-08 num. 5 |
