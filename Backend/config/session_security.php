<?php

return [
    'idle_minutes' => (int) env('SESSION_IDLE_MINUTES', 5),
    'absolute_minutes' => (int) env('SESSION_ABSOLUTE_MINUTES', 480),
    'cookie' => [
        'token_name' => 'auth_token',
        'role_name' => 'auth_role',
        'secure' => (bool) env('AUTH_COOKIE_SECURE', true),
        'same_site' => env('AUTH_COOKIE_SAMESITE', 'strict'),
    ],
];

?>