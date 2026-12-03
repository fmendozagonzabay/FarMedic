<?php

namespace Tests\Feature;

use App\Models\Usuario;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * Tema 2 — Parte 5: expiración de la sesión en el servidor.
 *
 * Verifica los dos relojes (inactividad y absoluto), la lectura del token
 * desde la cookie HttpOnly, el logout público y las cabeceras anti-clickjacking.
 */
class SessionSecurityTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        DB::table('roles')->delete();
        DB::table('roles')->insert([
            ['id' => 1, 'nombre' => 'administrador', 'descripcion' => 'Admin', 'created_at' => now(), 'updated_at' => now()],
        ]);

        // Valores fijos para que los tests no dependan del .env
        config([
            'session_security.idle_minutes' => 5,
            'sanctum.expiration' => 480,
        ]);
    }

    private function crearUsuario(): Usuario
    {
        return Usuario::create([
            'rol_id' => 1,
            'nombre' => 'Usuario Sesion',
            'email' => 'sesion@test.com',
            'password' => bcrypt('password123'),
            'activo' => true,
        ]);
    }

    /**
     * Crea un token y simula cuándo se creó y cuándo se usó por última vez.
     * Devuelve [token en texto plano, id del token en la BD].
     */
    private function crearToken(Usuario $usuario, int $minutosDesdeUltimoUso, int $minutosDesdeCreacion = 0): array
    {
        $nuevo = $usuario->createToken('test-token');

        $nuevo->accessToken->forceFill([
            'last_used_at' => now()->subMinutes($minutosDesdeUltimoUso),
            'created_at' => now()->subMinutes(max($minutosDesdeCreacion, $minutosDesdeUltimoUso)),
        ])->save();

        return [$nuevo->plainTextToken, $nuevo->accessToken->id];
    }

    public function test_el_token_se_acepta_desde_la_cookie_httponly()
    {
        [$token] = $this->crearToken($this->crearUsuario(), 0);

        // Solo cookie, sin cabecera Authorization
        $this->withCredentials()
            ->withUnencryptedCookie('auth_token', $token)
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('email', 'sesion@test.com');
    }

    public function test_sin_cookie_ni_bearer_responde_401()
    {
        $this->getJson('/api/auth/me')->assertStatus(401);
    }

    public function test_token_usado_hace_1_minuto_sigue_valido()
    {
        [$token] = $this->crearToken($this->crearUsuario(), 1);

        $this->withCredentials()
            ->withUnencryptedCookie('auth_token', $token)
            ->getJson('/api/auth/me')
            ->assertOk();
    }

    public function test_sesion_abandonada_mas_del_tiempo_de_inactividad_es_rechazada_y_revocada()
    {
        [$token, $tokenId] = $this->crearToken($this->crearUsuario(), 6);

        $this->withCredentials()
            ->withUnencryptedCookie('auth_token', $token)
            ->getJson('/api/auth/me')
            ->assertStatus(401);

        // El token abandonado se borra: aunque alguien copió la cookie, ya no sirve
        $this->assertDatabaseMissing('personal_access_tokens', ['id' => $tokenId]);
    }

    public function test_token_fuera_del_tiempo_absoluto_es_rechazado()
    {
        // Usado hace 1 minuto (activo), pero creado hace 481 minutos (> 480)
        [$token] = $this->crearToken($this->crearUsuario(), 1, 481);

        $this->withCredentials()
            ->withUnencryptedCookie('auth_token', $token)
            ->getJson('/api/auth/me')
            ->assertStatus(401);
    }

    public function test_session_config_expone_el_tiempo_de_inactividad_configurable()
    {
        config(['session_security.idle_minutes' => 7]);

        $this->getJson('/api/auth/session-config')
            ->assertOk()
            ->assertExactJson(['idle_minutes' => 7]);
    }

    public function test_logout_con_token_expirado_igual_borra_las_cookies()
    {
        [$token] = $this->crearToken($this->crearUsuario(), 6);

        $this->withCredentials()
            ->withUnencryptedCookie('auth_token', $token)
            ->postJson('/api/auth/logout')
            ->assertNoContent()
            ->assertCookieExpired('auth_token')
            ->assertCookieExpired('auth_role');
    }

    public function test_la_api_envia_cabeceras_anti_clickjacking()
    {
        $response = $this->getJson('/api/auth/session-config');

        $response->assertHeader('X-Frame-Options', 'DENY');
        $this->assertStringContainsString(
            "frame-ancestors 'none'",
            $response->headers->get('Content-Security-Policy')
        );
    }
}