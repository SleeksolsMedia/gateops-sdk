/**
 * GateOps SDK Configuration
 * 
 * Panel API endpoints are centralized here for easy modification.
 * Change these values if the Panel API structure changes.
 */

// Panel base URL - change this if hosting changes
export const PANEL_BASE_URL = process.env.GATEOPS_PANEL_URL || 'https://jc6jvb7x-4000.inc1.devtunnels.ms';

/**
 * Panel API Endpoints
 * 
 * Modify these paths if the Panel API structure changes.
 * All paths are relative to PANEL_BASE_URL.
 */
export const PANEL_ENDPOINTS = {
    // Verify API key during initialization
    VERIFY: '/api/sdk/verify',

    // Send batched logs to Panel
    LOGS: '/api/sdk/logs',

    // Fetch remote configuration (optional)
    CONFIG: '/api/sdk/config',

    // Send discovered endpoints/routes
    ENDPOINTS: '/api/sdk/endpoints',

    // Heartbeat/health check
    HEARTBEAT: '/api/sdk/heartbeat',

    // Register database connection string
    REGISTER_DATABASE: '/api/sdk/register-database',

    // Get SDK mode (panel_reads_db or sdk_sends_data)
    MODE: '/api/sdk/mode'
} as const;

/**
 * SDK Default Configuration
 */
export const SDK_DEFAULTS = {
    // Buffer settings
    BUFFER_MAX_SIZE: 50,           // Flush when buffer reaches this size
    BUFFER_FLUSH_INTERVAL: 10000,  // Flush every 10 seconds (ms)

    // Payload limits
    MAX_BODY_SIZE: 10240,          // 10KB max for req/res bodies

    // Log retention
    LOG_TTL_DAYS: 15,              // Auto-cleanup logs older than 15 days

    // Retry settings
    MAX_RETRY_ATTEMPTS: 3,
    RETRY_DELAY_BASE: 1000,        // Base delay for exponential backoff (ms)

    // Database
    DEFAULT_DB_PATH: '.gateops/data.sqlite',
    BUFFER_FILE_PATH: '.gateops/buffer.json',

    // Route prefix for exposed endpoints
    ROUTE_PREFIX: '/.well-known/gateops'
} as const;

/**
 * Sensitive field patterns for sanitization
 */
export const SENSITIVE_PATTERNS = {
    // Field names to redact (case-insensitive)
    FIELD_NAMES: [
        'password',
        'passwd',
        'secret',
        'token',
        'apikey',
        'api_key',
        'api-key',
        'authorization',
        'auth',
        'bearer',
        'credential',
        'private',
        'ssn',
        'credit_card',
        'creditcard',
        'card_number',
        'cvv',
        'pin'
    ],

    // Regex patterns for value-based detection
    VALUE_PATTERNS: {
        // Credit card (basic pattern)
        CREDIT_CARD: /\b\d{4}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{4}\b/g,
        // SSN pattern
        SSN: /\b\d{3}[-]?\d{2}[-]?\d{4}\b/g
    },

    // Replacement text
    REDACTED: '[REDACTED]',
    MASKED_CARD: '****-****-****-****'
} as const;

/**
 * Get full Panel endpoint URL
 */
export function getPanelUrl(endpoint: keyof typeof PANEL_ENDPOINTS): string {
    return `${PANEL_BASE_URL}${PANEL_ENDPOINTS[endpoint]}`;
}

export type PanelEndpointKey = keyof typeof PANEL_ENDPOINTS;
