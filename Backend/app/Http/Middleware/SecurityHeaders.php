<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Tema 2 — Parte 9: cabeceras de seguridad en la API (respaldo de nginx).
 *
 * Garantiza anti-clickjacking (X-Frame-Options + frame-ancestors), nosniff y
 * CSP estricta incluso cuando el backend se ejecuta sin nginx (php artisan serve
 * o PHPUnit). Si nginx ya fijó las cabeceras, no las sobrescribe.
 */
class SecurityHeaders
{
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);

        $headers = [
            'X-Frame-Options' => 'DENY',
            'Content-Security-Policy' => "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            'X-Content-Type-Options' => 'nosniff',
            'Referrer-Policy' => 'no-referrer',
        ];

        foreach ($headers as $name => $value) {
            if (! $response->headers->has($name)) {
                $response->headers->set($name, $value);
            }
        }

        return $response;
    }
}
