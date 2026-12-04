<?php

namespace App\Providers;

use Illuminate\Http\Request;
use Illuminate\Support\ServiceProvider;
use Laravel\Sanctum\Sanctum;

class AppServiceProvider extends ServiceProvider
{
    /**
     * Register application services.
     */
    public function register(): void
    {
        //
    }

    /**
     * Bootstrap application services.
     */
    public function boot(): void
    {
        $this->configureSessionSecurity();
    }

    /**
     * Configure cookie-based authentication for Sanctum.
     */
    private function configureSessionSecurity(): void
    {
        Sanctum::getAccessTokenFromRequestUsing(function (Request $request) {
            return $request->cookie(
                config('session_security.cookie.token_name', 'auth_token')
            ) ?: $request->bearerToken();
        });

        // Configure the inactivity timeout for Sanctum tokens
        Sanctum::authenticateAccessTokensUsing(function ($accessToken, bool $isValid) {
            if (! $isValid) {
                return false;
            }

            $idle = config('session_security.idle_minutes', 5);
            $ultimoUso = $accessToken->last_used_at ?? $accessToken->created_at;

            if ($ultimoUso->lt(now()->subMinutes($idle))) {
                $accessToken->delete(); // no se puede "revivir" un token abandonado
                return false;
            }

            return true;
        });
    }
}