<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\Rol;
use App\Models\Usuario;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;
use Laravel\Socialite\Facades\Socialite;
use Symfony\Component\HttpFoundation\Cookie;
use Symfony\Component\HttpFoundation\Response;

/**
 * Auth — login tradicional, registro de cliente, logout, OAuth Google.
 *
 * Tema 2: el token Sanctum NUNCA viaja en el body ni en la URL. Se entrega en
 * la cookie `auth_token` (HttpOnly + Secure + SameSite) para que JavaScript no
 * pueda leerlo. El body devuelve { user, session: { idle_minutes } }.
 */
class AuthController extends Controller
{
    /**
     * Construye una cookie de sesión con los atributos de config/session_security.php.
     * `$minutes` negativo la expira (logout).
     */
    private function sessionCookie(string $name, ?string $value, int $minutes): Cookie
    {
        return cookie(
            $name,
            $value,
            $minutes,
            '/',                                            // path
            null,                                           // dominio: solo el host actual
            config('session_security.cookie.secure'),       // Secure
            true,                                           // HttpOnly
            false,                                          // raw
            config('session_security.cookie.same_site'),    // SameSite
        );
    }

    /** Adjunta auth_token y auth_role (ambas HttpOnly) a la respuesta. */
    private function withSessionCookies(Response $response, string $token, Usuario $usuario): Response
    {
        $minutes = config('session_security.absolute_minutes');

        $response->headers->setCookie($this->sessionCookie(config('session_security.cookie.token_name'), $token, $minutes));
        $response->headers->setCookie($this->sessionCookie(config('session_security.cookie.role_name'), $usuario->rol?->nombre ?? '', $minutes));

        return $response;
    }

    /** Expira ambas cookies de sesión. */
    private function withoutSessionCookies(Response $response): Response
    {
        $response->headers->setCookie($this->sessionCookie(config('session_security.cookie.token_name'), null, -2628000));
        $response->headers->setCookie($this->sessionCookie(config('session_security.cookie.role_name'), null, -2628000));

        return $response;
    }

    /** Datos de sesión no sensibles que el cliente necesita (temporizador de inactividad). */
    private function sessionInfo(): array
    {
        return ['idle_minutes' => config('session_security.idle_minutes')];
    }

    /** GET /api/auth/session-config — público. El backend es la única fuente del tiempo de inactividad. */
    public function sessionConfig()
    {
        return response()->json($this->sessionInfo());
    }

    public function login(Request $request)
    {
        $credentials = $request->validate([
            'email' => ['required', 'email'],
            'password' => ['required', 'string'],
        ]);

        $usuario = Usuario::with('rol', 'sucursal')->where('email', $credentials['email'])->first();

        if (! $usuario || ! Hash::check($credentials['password'], $usuario->password)) {
            throw ValidationException::withMessages([
                'email' => ['Credenciales inválidas'],
            ])->status(401);
        }

        if (! $usuario->activo) {
            return response()->json(['message' => 'Usuario inactivo'], 403);
        }

        $token = $usuario->createToken('login-traditional')->plainTextToken;

        // El token va solo en la cookie HttpOnly, nunca en el JSON.
        return $this->withSessionCookies(response()->json([
            'user' => $usuario,
            'session' => $this->sessionInfo(),
        ]), $token, $usuario);
    }

    /**
     * Registro público — siempre crea con rol cliente. Endpoints internos
     * (admin/empleado) los crea un administrador vía POST /api/usuarios.
     */
    public function registerCliente(Request $request)
    {
        $validated = $request->validate([
            'nombre' => ['required', 'string', 'max:255'],
            'email' => ['required', 'email', 'max:255', 'unique:usuarios,email'],
            'password' => ['required', 'string', 'min:8'],
            'telefono' => ['nullable', 'string', 'max:50'],
            'direccion' => ['nullable', 'string', 'max:255'],
        ]);

        $rolCliente = Rol::where('nombre', 'cliente')->firstOrFail();

        $usuario = Usuario::create([
            'rol_id' => $rolCliente->id,
            'sucursal_id' => null,
            'nombre' => $validated['nombre'],
            'email' => $validated['email'],
            'password' => Hash::make($validated['password']),
            'telefono' => $validated['telefono'] ?? null,
            'direccion' => $validated['direccion'] ?? null,
            'activo' => true,
        ]);

        $token = $usuario->createToken('register-cliente')->plainTextToken;

        $usuario->load('rol', 'sucursal');

        return $this->withSessionCookies(response()->json([
            'user' => $usuario,
            'session' => $this->sessionInfo(),
        ], 201), $token, $usuario);
    }

    /**
     * Ruta pública: si la sesión ya expiró por inactividad, el cliente igual
     * necesita que el servidor borre las cookies HttpOnly (JS no puede hacerlo).
     */
    public function logout(Request $request)
    {
        $user = auth('sanctum')->user();
        $user?->currentAccessToken()?->delete();

        return $this->withoutSessionCookies(response()->noContent());
    }

    public function me(Request $request)
    {
        return $request->user()->load('rol', 'sucursal');
    }

    /**
     * Self-update del perfil. Whitelist estricta: el caller no puede tocar
     * `sucursal_id`, `rol_id`, `activo`, `email` ni `password` desde acá.
     * `direccion` solo aplica al rol cliente (RNF-04 / [[cliente]]); en
     * administrador/empleado el campo no se usa y se ignora si llega.
     */
    public function updateMe(Request $request)
    {
        $user = $request->user();

        $rules = [
            'nombre' => ['sometimes', 'string', 'max:255'],
            'telefono' => ['sometimes', 'nullable', 'string', 'max:50'],
        ];
        if ($user->esCliente()) {
            $rules['direccion'] = ['sometimes', 'nullable', 'string', 'max:255'];
        }

        $validated = $request->validate($rules);
        $user->update($validated);

        return $user->load('rol', 'sucursal');
    }

    /**
     * Cambio de contraseña del propio usuario. Exige conocer la actual y
     * revoca el resto de los tokens (mantiene el de la sesión en curso)
     * para forzar re-login en otros dispositivos.
     */
    public function updatePassword(Request $request)
    {
        $validated = $request->validate([
            'password_actual' => ['required', 'string'],
            'password_nueva' => ['required', 'string', 'min:8', 'different:password_actual'],
        ]);

        $user = $request->user();
        if (! Hash::check($validated['password_actual'], $user->password)) {
            throw ValidationException::withMessages([
                'password_actual' => ['La contraseña actual no es correcta'],
            ]);
        }

        $user->update(['password' => Hash::make($validated['password_nueva'])]);

        $tokenActualId = $request->user()->currentAccessToken()->id;
        $user->tokens()->where('id', '!=', $tokenActualId)->delete();

        return response()->noContent();
    }

    /**
     * Inicio del flujo OAuth — redirige al consent de Google.
     * Vive en web.php (no /api) porque Google nos devuelve por HTTP 302.
     */
    public function googleRedirect()
    {
        return Socialite::driver('google')->stateless()->redirect();
    }

    /**
     * Callback de Google. Resuelve usuario (findOrCreate), emite la cookie
     * HttpOnly y redirige al frontend SIN el token en la URL (evita que quede
     * en el historial, logs del servidor o cabecera Referer).
     */
    public function googleCallback(Request $request)
    {
        try {
            $googleUser = Socialite::driver('google')->stateless()->user();
        } catch (\Throwable $e) {
            \Log::error('Google OAuth user extraction failed: ' . $e->getMessage());
            return redirect(config('services.frontend.url') . '/auth/callback?error=oauth_failed');
        }

        try {
            $rolCliente = Rol::where('nombre', 'cliente')->firstOrFail();

            // Estrategia: matchear por google_oauth_id primero, luego por email.
            $usuario = Usuario::where('google_oauth_id', $googleUser->getId())->first();

            if (! $usuario) {
                $usuario = Usuario::where('email', $googleUser->getEmail())->first();
                if ($usuario) {
                    $usuario->update(['google_oauth_id' => $googleUser->getId()]);
                } else {
                    $usuario = Usuario::create([
                        'rol_id' => $rolCliente->id,
                        'sucursal_id' => null,
                        'nombre' => $googleUser->getName() ?? $googleUser->getNickname() ?? 'Usuario Google',
                        'email' => $googleUser->getEmail(),
                        'password' => Hash::make(Str::random(40)),
                        'google_oauth_id' => $googleUser->getId(),
                        'activo' => true,
                    ]);
                }
            }

            if (! $usuario->activo) {
                return redirect(config('services.frontend.url') . '/auth/callback?error=usuario_inactivo');
            }

            $token = $usuario->createToken('google-oauth')->plainTextToken;

            // Las cookies no distinguen puertos: emitidas en localhost:4001
            // también se envían a localhost:3000.
            return $this->withSessionCookies(
                redirect(config('services.frontend.url') . '/auth/callback'),
                $token,
                $usuario,
            );

        } catch (\Throwable $e) {
            \Log::error('Google OAuth callback internal error: ' . $e->getMessage(), [
                'exception' => $e,
                'google_user_email' => $googleUser->getEmail() ?? 'unknown'
            ]);
            return redirect(config('services.frontend.url') . '/auth/callback?error=internal_error');
        }
    }
}
